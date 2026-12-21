package cloud.agentflow;

import cloud.agentflow.Runs.*;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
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

    RunStore(JdbcClient jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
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
        Grant assignment = jdbc.sql("""
            UPDATE af_run SET state='running', attempt=attempt+1, worker=?
            WHERE id=? AND attempt=? AND state=?
              AND agent COLLATE "C" = ? AND version COLLATE "C" = ?
            RETURNING attempt, agent, version, input
            """).params(worker.id(), id, expected, expected == 0 ? "waiting" : "running",
                        worker.agent(), worker.version())
            .query((rs, i) -> new Grant(id, rs.getInt("attempt"), grant,
                rs.getString("agent"), rs.getString("version"), rs.getString("input")))
            .optional().orElseThrow(() -> new ResponseStatusException(CONFLICT));
        jdbc.sql("INSERT INTO af_attempt(run_id, attempt, worker, grant_id) VALUES (?, ?, ?, ?)")
            .params(id, assignment.attempt(), worker.id(), grant).update();
        return assignment;
    }

    @Transactional
    public View complete(UUID id, String worker, Completion report) {
        // 凭据绑定到不可变的历史尝试。是否仍然有效由下面的条件更新裁定。
        boolean authorized = jdbc.sql("""
            SELECT EXISTS(SELECT FROM af_attempt
              WHERE run_id=? AND attempt=? AND worker=? AND grant_id=?)
            """).params(id, report.attempt(), worker, report.grantId()).query(Boolean.class).single();
        if (!authorized) throw new ResponseStatusException(FORBIDDEN);

        JsonNode result = report.result() == null ? null : json.valueToTree(report.result());
        int changed = jdbc.sql("""
            UPDATE af_run SET state=?, result=CAST(? AS jsonb), failure=?, publication_id=?
            WHERE id=? AND state='running' AND attempt=? AND worker=?
            """).param(result == null ? "failed" : "succeeded")
            .param(result == null ? null : result.toString()).param(report.failure())
            .param(UUID.randomUUID()).param(id).param(report.attempt()).param(worker).update();
        View current = read(id);
        if (changed == 1) return current;
        // 更新零行也可能是确认丢失。只有同一有效提交的完全相同内容能取回原收据。
        if (current.publicationId() != null && current.attempt() == report.attempt()
                && Objects.equals(current.result(), result)
                && Objects.equals(current.failure(), report.failure())) {
            return current;
        }
        throw new ResponseStatusException(CONFLICT);
    }
}
