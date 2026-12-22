package cloud.agentflow;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.annotation.JsonDeserialize;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.http.HttpHeaders;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
class Runs {
    private static final Pattern SUBMISSION_KEY = Pattern.compile("[A-Za-z0-9._-]{1,128}");

    record Submit(
        @JsonDeserialize(using=SubmissionText.class) @NotBlank @Size(max=128) String agent,
        @JsonDeserialize(using=SubmissionText.class) @NotBlank @Size(max=128) String version,
        @JsonDeserialize(using=SubmissionText.class) @NotBlank @Size(max=65536) String input) {}
    record Accepted(UUID id) {}
    record View(UUID id, String agent, String version, String state, int attempt, String worker,
                UUID publicationId, JsonNode result, String failure) {}
    record Claim(@NotNull @PositiveOrZero Integer expectedAttempt) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Grant(UUID id, int attempt, UUID grantId, String agent, String version, String input,
                 Integer leaseSeconds, Instant expiresAt) {}
    record Renewal(UUID id, int attempt, Instant expiresAt) {}
    record Proof(@Positive int attempt, @NotNull UUID grantId) {}
    record Report(@NotBlank @Size(max=65536) String body,
                  @NotEmpty @Size(max=32) List<@NotBlank @Size(max=1024) String> sources) {}
    record Completion(@Positive int attempt, @NotNull UUID grantId, @Valid Report result,
                      @Size(max=2048) String failure) {}

    private final RunStore store;
    private final Access access;

    Runs(RunStore store, Access access) {
        this.store = store;
        this.access = access;
    }

    @PostMapping("/runs")
    @ResponseStatus(HttpStatus.ACCEPTED)
    Accepted submit(@RequestHeader("Authorization") String auth, @RequestHeader HttpHeaders headers,
                    @Valid @RequestBody Submit request) {
        String caller = access.requireClient(auth);
        List<String> keys = headers.get("Idempotency-Key");
        if (keys != null && (keys.size() != 1 || !SUBMISSION_KEY.matcher(keys.getFirst()).matches())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        return new Accepted(store.create(caller, keys == null ? null : keys.getFirst(), request));
    }

    @GetMapping("/runs/{id}")
    View get(@RequestHeader("Authorization") String auth, @PathVariable UUID id) {
        access.requireClient(auth);
        return store.read(id);
    }

    @GetMapping("/runs/{id}/heartbeat")
    ResponseEntity<HeartbeatView> heartbeat(@RequestHeader("Authorization") String auth, @PathVariable UUID id) {
        access.requireClient(auth);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(store.heartbeat(id));
    }

    @GetMapping("/runs/{id}/lease")
    ResponseEntity<LeaseView> lease(@RequestHeader("Authorization") String auth, @PathVariable UUID id) {
        access.requireClient(auth);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(store.lease(id));
    }

    record Pull() {}

    @PostMapping("/worker/claim")
    ResponseEntity<Grant> claimNext(@RequestHeader("Authorization") String auth,
                                    @RequestBody(required=false) Pull request) {
        return store.claimNext(access.worker(auth)).map(ResponseEntity::ok)
            .orElseGet(() -> ResponseEntity.noContent().build());
    }

    @PostMapping("/worker/runs/{id}/claim")
    Grant claim(@RequestHeader("Authorization") String auth, @PathVariable UUID id,
                @RequestHeader(value="X-Handoff-Key", required=false) String key,
                @Valid @RequestBody Claim request) {
        Access.Worker worker = access.worker(auth);
        if (request.expectedAttempt() > 0) access.requireHandoff(key);
        return store.claim(id, worker, request.expectedAttempt());
    }

    @PostMapping("/worker/runs/{id}/heartbeat")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void recordHeartbeat(@RequestHeader("Authorization") String auth, @PathVariable UUID id,
                         @Valid @RequestBody Proof beat) {
        store.recordHeartbeat(id, access.worker(auth).id(), beat);
    }

    @PostMapping("/worker/runs/{id}/renew")
    Renewal renew(@RequestHeader("Authorization") String auth, @PathVariable UUID id,
                  @Valid @RequestBody Proof proof) {
        return store.renew(id, access.worker(auth).id(), proof);
    }

    @PostMapping("/worker/runs/{id}/complete")
    View complete(@RequestHeader("Authorization") String auth, @PathVariable UUID id,
                  @Valid @RequestBody Completion request) {
        String worker = access.worker(auth).id();
        if ((request.result() == null) == (request.failure() == null)
                || request.failure() != null && request.failure().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        return store.complete(id, worker, request);
    }
}
