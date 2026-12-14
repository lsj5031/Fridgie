import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile, copyFile } from "node:fs/promises";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { get as httpsGet } from "node:https";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export async function localRuntime(label, port = 18787, options = {}) {
  const tls = options.tls;
  const project = path.join(root, ".fixtures", `${label}-${Date.now()}`);
  await mkdir(path.join(project, "tmp"), { recursive: true, mode: 0o700 });
  const key = randomBytes(32).toString("hex"); // synthetic, never logged
  const config = JSON.parse(await readFile(path.join(root, "wrangler.json"), "utf8"));
  // Freeze the source under test. Development HMR must not change an in-flight
  // acceptance run or race shutdown when another test writes project artifacts.
  for (const file of ["worker/index.ts", "shared/model.ts"]) {
    await mkdir(path.dirname(path.join(project, file)), { recursive: true });
    await copyFile(path.join(root, file), path.join(project, file));
  }
  config.main = path.join(project, "worker/index.ts");
  config.assets.directory = options.assets || path.join(root, "dist");
  if (options.name) config.vars.BOARD_NAME = options.name;
  await writeFile(path.join(project, "wrangler.json"), JSON.stringify(config), { mode: 0o600 });
  await writeFile(path.join(project, ".dev.vars"), `BOARD_KEY="${key}"\n`, { mode: 0o600 });
  const base = `${tls ? "https" : "http"}://${options.hostname || "127.0.0.1"}:${port}`;
  const ca = tls ? await readFile(tls.cert) : undefined;
  let child;
  async function start() {
    // Never mistake a different writer's authenticated fixture for our own.
    await new Promise((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen(port, "127.0.0.1", () => probe.close(resolve));
    });
    const args = ["dev", "--config", path.join(project, "wrangler.json"), "--ip", "127.0.0.1", "--port", String(port), "--local", "--persist-to", path.join(project, "state"), "--log-level", "warn"];
    if (tls) args.push("--local-protocol", "https", "--https-key-path", tls.key, "--https-cert-path", tls.cert);
    console.log(JSON.stringify({ runtime: "official-wrangler-local", args, syntheticState: project }));
    child = spawn(path.join(root, "node_modules/.bin/wrangler"), args, {
      cwd: project,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_CF_FETCH_ENABLED: "false", ...(process.env.FRIDGIE_RUNNER_LOGS ? { WRANGLER_LOG_PATH: path.join(process.env.FRIDGIE_RUNNER_LOGS, `${label}-${Date.now()}.wrangler.log`) } : {}), XDG_CONFIG_HOME: project, TMPDIR: path.join(project, "tmp") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (data) => process.stdout.write(String(data).replaceAll(key, "[synthetic-key-redacted]")));
    child.stderr.on("data", (data) => process.stderr.write(String(data).replaceAll(key, "[synthetic-key-redacted]")));
    child.on("error", (error) => console.error(error.message));
    for (let i = 0; i < 120; i++) {
      if (child.exitCode !== null) throw new Error(`Runtime exited ${child.exitCode}`);
      try {
        const status = tls ? await new Promise((resolve, reject) => {
          const request = httpsGet(`${base}/api/board`, { ca }, (response) => { response.resume(); resolve(response.statusCode); });
          request.on("error", reject);
        }) : (await fetch(`${base}/api/board`)).status;
        if (status === 401) return;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error("Local runtime readiness timeout");
  }
  async function stop() {
    if (!child || child.exitCode !== null) return;
    const done = once(child, "exit");
    child.kill("SIGINT");
    const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
    await done; clearTimeout(timer);
  }
  try { await start(); }
  catch (error) { await stop(); throw error; }
  return { project, key, base, start, stop };
}
