package cloud.agentflow;

import java.time.Instant;
import java.util.UUID;

record HeartbeatView(UUID id, int attempt, String status, Instant lastHeartbeatAt,
                     Instant observedAt, int windowSeconds) {
    static HeartbeatView observe(UUID id, int attempt, String state, Instant last, Instant now, int window) {
        if (!"running".equals(state)) {
            return new HeartbeatView(id, attempt, "inactive", null, now, window);
        }
        String status = last == null ? "unobserved"
            : last.isAfter(now.minusSeconds(window)) ? "recent" : "stale";
        return new HeartbeatView(id, attempt, status, last, now, window);
    }
}
