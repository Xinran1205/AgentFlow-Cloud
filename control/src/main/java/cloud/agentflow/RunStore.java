package cloud.agentflow;

import cloud.agentflow.Runs.*;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.*;

@Repository
class RunStore {
    private final JdbcClient jdbc;
    private final ObjectMapper json;
    private final int windowSeconds;
    private final int leaseSeconds;

    RunStore(JdbcClient jdbc, ObjectMapper json,
             @Value("${AF_HEARTBEAT_WINDOW_SECONDS:20}") int windowSeconds,
             @Value("${AF_ATTEMPT_LEASE_SECONDS:0}") int leaseSeconds) {
        if (leaseSeconds < 0) throw new IllegalArgumentException("租期必须为非负整数秒");
        this.leaseSeconds = leaseSeconds;
        if (windowSeconds <= 0) throw new IllegalArgumentException("心跳观察窗口必须为正整数秒");
        this.windowSeconds = windowSeconds;
        this.jdbc = jdbc;
        this.json = json;
    }

    LeaseView lease(UUID id) {
        return jdbc.sql("""
            SELECT r.attempt, r.state, a.expires_at, statement_timestamp() AS observed_at
            FROM af_run r LEFT JOIN af_attempt a ON a.run_id=r.id AND a.attempt=r.attempt
            WHERE r.id=?
            """).param(id).query((rs, i) -> {
                var expiry = rs.getTimestamp("expires_at");
                return LeaseView.observe(id, rs.getInt("attempt"), rs.getString("state"),
                    rs.getTimestamp("observed_at").toInstant(), expiry == null ? null : expiry.toInstant());
            }).optional().orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
    }

    HeartbeatView heartbeat(UUID id) {
        // 同一条语句取当前尝试、对应心跳和数据库时间，交接时也不会拼接两次尝试。
        return jdbc.sql("""
            SELECT r.attempt, r.state, a.last_heartbeat_at, statement_timestamp() AS observed_at
            FROM af_run r LEFT JOIN af_attempt a ON a.run_id=r.id AND a.attempt=r.attempt
            WHERE r.id=?
            """).param(id).query((rs, i) -> {
                var last = rs.getTimestamp("last_heartbeat_at");
                return HeartbeatView.observe(id, rs.getInt("attempt"), rs.getString("state"),
                    last == null ? null : last.toInstant(), rs.getTimestamp("observed_at").toInstant(), windowSeconds);
            }).optional().orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public UUID create(String caller, String key, Submit request) {
        var inserted = jdbc.sql("""
            INSERT INTO af_run(id, caller_id, submission_key, agent, version, input)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT (caller_id, submission_key) DO NOTHING
            RETURNING id
            """).param(UUID.randomUUID()).param(caller).param(key)
            .params(request.agent(), request.version(), request.input())
            .query(UUID.class).optional();
        if (inserted.isPresent()) return inserted.get();

        // 冲突方可能在 INSERT 等待期间才提交。用下一条语句的新快照回读，避免空更新。
        return jdbc.sql("""
            SELECT id, agent, version, input FROM af_run WHERE caller_id=? AND submission_key=?
            """).params(caller, key).query((rs, i) -> {
                var original = new Submit(rs.getString("agent"), rs.getString("version"), rs.getString("input"));
                if (!request.equals(original)) throw new ResponseStatusException(CONFLICT);
                return rs.getObject("id", UUID.class);
            }).optional().orElseThrow(() -> new ResponseStatusException(SERVICE_UNAVAILABLE));
    }

    View read(UUID id) {
        return jdbc.sql("""
            SELECT id, agent, version, state, attempt, worker, publication_id, result, failure
            FROM af_run WHERE id = ?
            """).param(id).query((rs, i) -> new View(id, rs.getString("agent"), rs.getString("version"),
                rs.getString("state"), rs.getInt("attempt"), rs.getString("worker"),
                rs.getObject("publication_id", UUID.class), decode(rs.getString("result")),
                rs.getString("failure")))
            .optional().orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
    }

    private JsonNode decode(String value) {
        if (value == null) return null;
        try {
            return json.readTree(value);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("无法解析已发布结果", e);
        }
    }

    // 领取、交接和发布都在短事务中更新同一行。事务提交后 Worker 才能拿到凭据。
    @Transactional
    public Grant claim(UUID id, Access.Worker worker, int expected) {
        return assign(id, worker, expected);
    }

    @Transactional
    public Optional<Grant> claimNext(Access.Worker worker) {
        return jdbc.sql("""
            SELECT id FROM af_run
            WHERE state='waiting' AND attempt=0
              AND agent COLLATE "C" = ? AND version COLLATE "C" = ?
            ORDER BY accepted_at ASC NULLS FIRST, id
            LIMIT 1 FOR UPDATE SKIP LOCKED
            """).params(worker.agent(), worker.version())
            .query(UUID.class).optional().map(id -> assign(id, worker, 0));
    }

    private Grant assign(UUID id, Access.Worker worker, int expected) {
        UUID grant = UUID.randomUUID();
        record Assignment(int attempt, String input) {}
        var assignment = jdbc.sql("""
            UPDATE af_run SET state='running', attempt=attempt+1, worker=?
            WHERE id=? AND attempt=? AND state=?
              AND agent COLLATE "C" = ? AND version COLLATE "C" = ?
            RETURNING attempt, input
            """).params(worker.id(), id, expected, expected == 0 ? "waiting" : "running",
                        worker.agent(), worker.version())
            .query((rs, i) -> new Assignment(rs.getInt("attempt"), rs.getString("input")))
            .optional().orElseThrow(() -> new ResponseStatusException(CONFLICT));
        return jdbc.sql("""
            INSERT INTO af_attempt(run_id, attempt, worker, grant_id, lease_seconds, expires_at)
            VALUES (?, ?, ?, ?, NULLIF(?, 0), statement_timestamp() + NULLIF(?, 0) * interval '1 second')
            RETURNING lease_seconds, expires_at
            """).params(id, assignment.attempt(), worker.id(), grant, leaseSeconds, leaseSeconds)
            .query((rs, i) -> {
                var expiry = rs.getTimestamp("expires_at");
                return new Grant(id, assignment.attempt(), grant, worker.agent(), worker.version(), assignment.input(),
                    rs.getObject("lease_seconds", Integer.class), expiry == null ? null : expiry.toInstant());
            }).single();
    }

    // 历史授权证明身份，当前是否仍然有效由持锁后的 Run 状态裁定。
    private void requireGrant(UUID id, String worker, int attempt, UUID grantId) {
        boolean authorized = jdbc.sql("""
            SELECT EXISTS(SELECT FROM af_attempt
              WHERE run_id=? AND attempt=? AND worker=? AND grant_id=?)
            """).params(id, attempt, worker, grantId).query(Boolean.class).single();
        if (!authorized) throw new ResponseStatusException(FORBIDDEN);
    }

    private record Permit(Instant now, Integer seconds) {}

    // 只有原尝试已发布时返回 empty，供 complete 比对收据。其余失权情形一律拒绝。
    private Optional<Permit> lockAttempt(UUID id, String worker, int attempt, UUID grantId) {
        requireGrant(id, worker, attempt, grantId);
        var state = jdbc.sql("""
            SELECT state FROM af_run WHERE id=? AND attempt=? AND worker=? FOR UPDATE
            """).params(id, attempt, worker).query(String.class).optional()
            .orElseThrow(() -> new ResponseStatusException(CONFLICT));
        if (!"running".equals(state)) return Optional.empty();

        // 必须是拿到 Run 行锁之后的新语句。等待期间可能已到期，也可能已有一次续约提交。
        return Optional.of(jdbc.sql("""
            SELECT lease_seconds, expires_at, statement_timestamp() AS decided_at
            FROM af_attempt WHERE run_id=? AND attempt=?
            """).params(id, attempt).query((rs, i) -> {
                var now = rs.getTimestamp("decided_at").toInstant();
                var expiry = rs.getTimestamp("expires_at");
                if (expiry != null && LeaseView.expired(now, expiry.toInstant())) {
                    throw new ResponseStatusException(CONFLICT);
                }
                return new Permit(now, rs.getObject("lease_seconds", Integer.class));
            }).single());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Renewal renew(UUID id, String worker, Proof proof) {
        var permit = lockAttempt(id, worker, proof.attempt(), proof.grantId())
            .filter(p -> p.seconds() != null).orElseThrow(() -> new ResponseStatusException(CONFLICT));
        Instant expiry = permit.now().plusSeconds(permit.seconds());
        jdbc.sql("UPDATE af_attempt SET expires_at=? WHERE run_id=? AND attempt=?")
            .params(Timestamp.from(expiry), id, proof.attempt()).update();
        return new Renewal(id, proof.attempt(), expiry);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void recordHeartbeat(UUID id, String worker, Proof beat) {
        var permit = lockAttempt(id, worker, beat.attempt(), beat.grantId())
            .orElseThrow(() -> new ResponseStatusException(CONFLICT));
        jdbc.sql("UPDATE af_attempt SET last_heartbeat_at=? WHERE run_id=? AND attempt=?")
            .params(Timestamp.from(permit.now()), id, beat.attempt()).update();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public View complete(UUID id, String worker, Completion report) {
        var permit = lockAttempt(id, worker, report.attempt(), report.grantId());
        JsonNode result = report.result() == null ? null : json.valueToTree(report.result());
        if (permit.isEmpty()) {
            var current = read(id);
            if (current.publicationId() != null && Objects.equals(current.result(), result)
                    && Objects.equals(current.failure(), report.failure())) return current;
            throw new ResponseStatusException(CONFLICT);
        }
        jdbc.sql("""
            UPDATE af_run SET state=?, result=CAST(? AS jsonb), failure=?, publication_id=? WHERE id=?
            """).param(result == null ? "failed" : "succeeded")
            .param(result == null ? null : result.toString()).param(report.failure())
            .param(UUID.randomUUID()).param(id).update();
        return read(id);
    }
}
