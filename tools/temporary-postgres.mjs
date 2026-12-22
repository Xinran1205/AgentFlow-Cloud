// 每次测试创建独立 PostgreSQL 实例，不读取业务数据库配置。
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../.local/pg-proof/", import.meta.url));
const { Client } = createRequire(join(root, "package.json"))("pg");
const bin = join(root, "node_modules/@embedded-postgres/windows-x64/native/bin");
// 将数据库生命周期留在父进程。即使运行 HTTP 测试的 Node 进程异常退出，
// 父进程也能回收实例，并把失败原样报告给调用者。
export async function withIsolatedSuite(entry, verify) {
  if (process.send && process.argv[2] === "--suite-child") {
    const [config] = await once(process, "message");
    process.disconnect();
    await withClients(config, verify);
    return;
  }
  await withPostgres(async ({ connect, ...config }) => {
    const suite = fork(entry, ["--suite-child"], { windowsHide: true, timeout: 180000 });
    const done = once(suite, "exit");
    suite.send(config);
    const [code, signal] = await done;
    if (code !== 0) throw new Error(`HTTP 测试子进程退出，退出码 ${code}，信号 ${signal}`);
  });
}

async function withClients(config, verify) {
  const clients = new Set();
  async function connect() {
    const db = new Client({
      ...config, ssl: false,
      connectionTimeoutMillis: 5000, statement_timeout: 6000, lock_timeout: 4000,
      options: "-c default_transaction_isolation=read\\ committed",
    });
    await db.connect();
    clients.add(db);
    return db;
  }
  try {
    await verify({ ...config, connect });
  } finally {
    await Promise.allSettled([...clients].map(db => db.end()));
  }
}

export async function withPostgres(verify) {
  const host = "127.0.0.1";
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once("error", reject).listen(0, host, resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));

  const dir = mkdtempSync(join(root, "trial-"));
  const password = randomBytes(32).toString("hex");
  const data = join(dir, "data");
  const run = (file, ...args) => execFileSync(join(bin, file + ".exe"), args, {
    cwd: root, windowsHide: true, timeout: 30000, encoding: "utf8",
    // Windows 上服务器可能继承 pg_ctl 的管道，导致父进程一直等不到 EOF。
    stdio: args.at(-1) === "start" ? "ignore" : "pipe",
  });

  try {
    const pw = join(dir, "pw");
    writeFileSync(pw, password + "\n", { mode: 0o600 });
    run("initdb", "-D", data, "-U", "experiment", "--pwfile=" + pw,
      "--auth=scram-sha-256", "--encoding=UTF8", "--locale=C");
    rmSync(pw);
    run("pg_ctl", "-D", data, "-l", join(dir, "db.log"), "-w", "-t", "15",
      "-o", `-h ${host} -p ${port} -c max_connections=10 -c shared_buffers=16MB`, "start");
    await withClients({ host, port, password, user: "experiment", database: "postgres" }, verify);
  } finally {
    if (existsSync(join(data, "postmaster.pid"))) {
      run("pg_ctl", "-D", data, "-m", "fast", "-w", "stop");
    }
    // 只清理本轮创建的目录。Windows 上等 pg_ctl 退出后仍可能有文件句柄待释放。
    if (dirname(realpathSync(dir)) !== realpathSync(root) || existsSync(join(data, "postmaster.pid"))) {
      throw new Error("临时目录路径异常或数据库仍在运行，保留现场");
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
}
