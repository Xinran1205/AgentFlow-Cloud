package cloud.agentflow;

import java.time.Instant;
import java.util.UUID;

record LeaseView(UUID id, int attempt, String status, Instant observedAt, Instant expiresAt) {
    static boolean expired(Instant now, Instant expiry) {
        return expiry != null && !now.isBefore(expiry);
    }

    static LeaseView observe(UUID id, int attempt, String state, Instant now, Instant expiry) {
        if (!"running".equals(state)) return new LeaseView(id, attempt, "inactive", now, null);
        String status = expiry == null ? "unbounded" : expired(now, expiry) ? "expired" : "active";
        return new LeaseView(id, attempt, status, now, expiry);
    }
}
