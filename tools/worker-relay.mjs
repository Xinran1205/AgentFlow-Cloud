import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";

export async function withWorkerRelay({ port, runtime, stop }, verify) {
  const sim = {};
  // 分开计数。心跳超时在转发前注入，授权和收据丢失在上游成功后注入。
  const events = [], beats = [];
  const pulses = id => beats.filter(e => e.path === `/worker/runs/${id}/heartbeat`);
  let relayError;
  const relay = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const event = { path: req.url, at: performance.now() };
      if (req.url.endsWith("/heartbeat")) {
        beats.push(event);
        if (sim.fault === "timeout") {
          res.once("close", () => event.disconnected = true);
          return;
        }
      } else {
        events.push(event);
      }
      const renew = req.url.endsWith("/renew");
      if (renew) sim.renewals = (sim.renewals ?? 0) + 1;
      if (renew && ["renewTimeout", "timeoutOnce"].includes(sim.fault)) {
        if (sim.fault === "timeoutOnce") sim.fault = undefined;
        res.once("close", () => event.disconnected = true);
        return;
      }
      if (renew && sim.fault === "rejectRenew") {
        event.status = 409;
        res.writeHead(409).end();
        return;
      }
      const response = await fetch(`http://127.0.0.1:${port}${req.url}`, {
        method: "POST", body: Buffer.concat(chunks), signal: AbortSignal.timeout(8000),
        headers: { Authorization: req.headers.authorization, "Content-Type": "application/json" },
      });
      const body = await response.text();
      event.status = response.status;
      if (renew && sim.fault === "dropRenew") return res.destroy();
      if (renew && ["wrongRenew", "staleRenew"].includes(sim.fault)) {
        const override = sim.fault === "wrongRenew" ? { attempt: 99 } : { expiresAt: events[0].expiresAt };
        res.writeHead(200).end(JSON.stringify({ ...JSON.parse(body), ...override }));
        return;
      }
      if (req.url.endsWith("/claim") && response.status === 200) {
        event.expiresAt = JSON.parse(body).expiresAt;
      }
      if (sim.fault === "drop" && response.status === 200) return res.destroy();
      if (sim.fault === "lostReceipt" && req.url.endsWith("/complete")) return res.destroy();
      res.writeHead(response.status, { "Content-Type": "application/json" });
      res.end(sim.fault === "invalid" ? "null" : body);
    } catch (error) {
      relayError = error;
      res.destroy();
    }
  });

  async function run(token, args, check, endpoint = relay.address().port) {
    const child = spawn("python", ["worker/fixed_worker.py", ...args,
      "--heartbeat-interval", "1", "--port", String(endpoint)],
      { windowsHide: true, timeout: 20000, env: { ...runtime, PYTHONUTF8: "1", AF_WORKER_KEY: token } });
    let output = "", errors = "";
    child.stdout.setEncoding("utf8").on("data", text => output += text);
    child.stderr.setEncoding("utf8").on("data", text => errors += text);
    const closed = once(child, "close");
    try {
      if (check) {
        await check(child, () => output, closed);
      } else {
        assert.equal((await closed)[0], 1, errors);
        assert.doesNotMatch(output, /execute |succeeded /);
        assert.ok(!errors.includes(token));
      }
      if (relayError) throw relayError;
      return errors;
    } finally {
      await stop(child);
      await closed;
      assert.ok(child.exitCode !== null || child.signalCode !== null);
    }
  }

  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  try {
    await verify({ run, events, pulses, sim });
  } finally {
    const closed = once(relay, "close");
    relay.close();
    relay.closeAllConnections();
    await closed;
  }
}
