package cloud.agentflow;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class LeaseViewTest {
    private final UUID id = UUID.randomUUID();
    private final Instant expiry = Instant.parse("2026-12-21T08:00:00Z");

    @Test
    void expiryIsExclusive() {
        assertEquals("active", LeaseView.observe(id, 1, "running", expiry.minusNanos(1000), expiry).status());
        assertEquals("expired", LeaseView.observe(id, 1, "running", expiry, expiry).status());
        assertEquals("expired", LeaseView.observe(id, 1, "running", expiry.plusNanos(1000), expiry).status());
    }

    @Test
    void onlyRunningAttemptsHaveALease() {
        assertEquals("unbounded", LeaseView.observe(id, 1, "running", expiry, null).status());
        for (String state : new String[]{"waiting", "succeeded", "failed"}) {
            var view = LeaseView.observe(id, 1, state, expiry, expiry);
            assertEquals("inactive", view.status());
            assertNull(view.expiresAt());
        }
    }
}
