package cloud.agentflow;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class HeartbeatViewTest {
    private final UUID id = UUID.randomUUID();
    private final Instant now = Instant.parse("2026-12-21T08:00:00Z");

    @Test
    void exactBoundaryIsStale() {
        Instant edge = now.minusSeconds(20);
        assertEquals("recent", HeartbeatView.observe(id, 1, "running", edge.plusNanos(1000), now, 20).status());
        assertEquals("stale", HeartbeatView.observe(id, 1, "running", edge, now, 20).status());
        assertEquals("stale", HeartbeatView.observe(id, 1, "running", edge.minusNanos(1000), now, 20).status());
    }

    @Test
    void missingAndInactiveAreDistinct() {
        assertEquals("unobserved", HeartbeatView.observe(id, 1, "running", null, now, 20).status());
        for (String state : new String[]{"waiting", "succeeded", "failed"}) {
            var view = HeartbeatView.observe(id, 1, state, now, now, 20);
            assertEquals("inactive", view.status());
            assertNull(view.lastHeartbeatAt());
        }
    }
}
