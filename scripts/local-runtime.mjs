import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export async function localRuntime(label, port = 18787) {
  const project = path.join(root, ".fixtures", `${label}-${Date.now()}`);
  await mkdir(path.join(project, "tmp"), { recursive: true, mode: 0o700 });
  const key = randomBytes(32).toString("hex"); // synthetic, never logged
  const config = JSON.parse(await readFile(path.join(root, "wrangler.json"), "utf8"));
  config.main = path.join(root, "worker/index.ts");
  config.assets.directory = path.join(root, "dist");
  await writeFile(path.join(project, "wrangler.json"), JSON.stringify(config), { mode: 0o600 });
  await writeFile(path.join(project, ".dev.vars"), `BOARD_KEY="${key}"\n`, { mode: 0o600 });
  const base = `http://127.0.0.1:${port}`;
  let child;
  async function start() {
    const args = ["dev", "--config", path.join(project, "wrangler.json"), "--ip", "127.0.0.1", "--port", String(port), "--local", "--persist-to", path.join(project, "state"), "--log-level", "warn"];
    console.log(JSON.stringify({ runtime: "official-wrangler-local", args, syntheticState: project }));
    child = spawn(path.join(root, "node_modules/.bin/wrangler"), args, {
      cwd: project,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_CF_FETCH_ENABLED: "false", WRANGLER_LOG_PATH: `~/code/fridgie-runner/logs/${label}-${Date.now()}.wrangler.log`, XDG_CONFIG_HOME: project, TMPDIR: path.join(project, "tmp") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (data) => process.stdout.write(String(data).replaceAll(key, "[synthetic-key-redacted]")));
    child.stderr.on("data", (data) => process.stderr.write(String(data).replaceAll(key, "[synthetic-key-redacted]")));
    child.on("error", (error) => console.error(error.message));
    for (let i = 0; i < 120; i++) {
      if (child.exitCode !== null) throw new Error(`Runtime exited ${child.exitCode}`);
      try { if ((await fetch(`${base}/api/board`)).status === 401) return; } catch {}
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error("Local runtime readiness timeout");
  }
  async function stop() {
    if (!child || child.exitCode !== null) return;
    const done = once(child, "exit");
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
    await done; clearTimeout(timer);
  }
  try { await start(); }
  catch (error) { await stop(); throw error; }
  return { project, key, base, start, stop };
}
