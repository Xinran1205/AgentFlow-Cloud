package cloud.agentflow;

import java.util.Map;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.FORBIDDEN;

@Component
final class Access {
    private final String client;
    private final Map<String, Worker> workers;
    private final String handoff;

    record Worker(String id, String agent, String version) {
        Worker {
            if (agent.isBlank() || version.isBlank() || agent.length() > 128 || version.length() > 128) {
                throw new IllegalArgumentException("Worker " + id + " 的 Agent 名称和版本必须为 1 至 128 个字符且非空白");
            }
        }
    }

    Access(@Value("${AF_CLIENT_KEY}") String client,
           @Value("${AF_WORKER_A_KEY}") String workerA,
           @Value("${AF_WORKER_B_KEY}") String workerB,
           @Value("${AF_WORKER_A_AGENT:fixed}") String agentA,
           @Value("${AF_WORKER_A_VERSION:1}") String versionA,
           @Value("${AF_WORKER_B_AGENT:fixed}") String agentB,
           @Value("${AF_WORKER_B_VERSION:1}") String versionB,
           @Value("${AF_HANDOFF_KEY}") String handoff) {
        var keys = Set.copyOf(java.util.List.of(client, workerA, workerB, handoff));
        if (keys.size() != 4 || keys.stream().anyMatch(k -> !k.matches("[!-~]{24,}"))) {
            throw new IllegalArgumentException("请分别配置四个不同的随机密钥，每个至少 24 个可见 ASCII 字符");
        }
        this.client = "Bearer " + client;
        this.workers = Map.of("Bearer " + workerA, new Worker("A", agentA, versionA),
                              "Bearer " + workerB, new Worker("B", agentB, versionB));
        this.handoff = handoff;
    }

    String requireClient(String authorization) {
        if (!client.equals(authorization)) throw new ResponseStatusException(FORBIDDEN);
        // 当前只有一个可信调用方。轮换凭据不能改变既有提交键的归属。
        return "local";
    }

    Worker worker(String authorization) {
        Worker identity = workers.get(authorization);
        if (identity == null) throw new ResponseStatusException(FORBIDDEN);
        return identity;
    }

    void requireHandoff(String key) {
        if (!handoff.equals(key)) throw new ResponseStatusException(FORBIDDEN);
    }
}
