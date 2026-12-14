import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import path from "node:path";

// Execute the same untouched Worker on both runtimes. Every run owns its state.
const runtime = process.argv[2];
assert(["celld", "wrangler"].includes(runtime));
const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.join(here, ".runs", `${runtime}-${Date.now()}`);
await mkdir(project, { recursive: true });
for (const file of ["worker.js", "wrangler.json"]) await copyFile(path.join(here, file), path.join(project, file));
const port = runtime === "celld" ? 19876 : 19877;
const base = `http://127.0.0.1:${port}`;
const headers = { Authorization: "Bearer fridgie-isolated-fixture-only", "Content-Type": "application/json" };
let child;
const checks = [];
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const { default: WebSocket } = await import(process.env.FRIDGIE_WS_MODULE || "ws");
async function start() {
  const command = runtime === "celld"
    ? process.env.CELLD_BIN || "celld"
    : path.resolve(here, "../../node_modules/.bin/wrangler");
  const args = runtime === "celld"
    ? ["dev", project, "--host", "127.0.0.1", "--port", String(port), "--logs", "--no-watch"]
    : ["dev", "--config", path.join(project, "wrangler.json"), "--ip", "127.0.0.1", "--port", String(port), "--persist-to", path.join(project, "state"), "--local"];
  console.log(JSON.stringify({ command, args, project, runtime }));
  child = spawn(command, args, {
    cwd: project,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_CF_FETCH_ENABLED: "false",
      ...(runtime === "wrangler" && process.env.FRIDGIE_RUNNER_LOGS ? { WRANGLER_LOG_PATH: path.join(process.env.FRIDGIE_RUNNER_LOGS, `fixture-${Date.now()}.wrangler.log`) } : {}),
      XDG_CONFIG_HOME: project, TMPDIR: path.join(project, "tmp"),
      ...(process.env.CELLD_ESBUILD ? { CELLD_ESBUILD: process.env.CELLD_ESBUILD } : {}),
      CELLD_TOKIO_THREADS: "2", CELLD_MAX_RESIDENT_CELLS: "4", CELLD_ACTIVATIONS: "2" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  child.on("error", (error) => console.error(error));
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) throw new Error(`Runtime exited ${child.exitCode}`);
    try { if ((await fetch(`${base}/health`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Runtime readiness timeout");
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 12000);
  await exited;
  clearTimeout(timer);
}
async function socket() {
  // Node's standard WebSocket does not expose headers. A short-lived fixture
  // protocol is not a substitute for product cookie auth; use ws for the probe.
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws`, { headers });
  await Promise.race([once(ws, "open"), new Promise((_, reject) => setTimeout(() => reject(new Error("WS timeout")), 5000).unref())]);
  return ws;
}
try {
  await mkdir(path.join(project, "tmp"));
  await start();
  assert.deepEqual(await (await fetch(`${base}/health`)).json(), { service: "fridgie-fixture", schema: 1 });
  pass("HTTP Worker dispatch");
  assert.equal((await fetch(`${base}/entries`)).status, 401);
  assert.equal((await fetch(`${base}/entries`, { headers: { ...headers, Origin: "https://invalid.example" } })).status, 403);
  const denied = new WebSocket(`${base.replace("http", "ws")}/ws`);
  const rejected = await once(denied, "unexpected-response", { signal: AbortSignal.timeout(5000) });
  assert.equal(rejected[1].statusCode, 401);
  rejected[1].resume();
  denied.on("error", () => {});
  denied.terminate();
  pass("HTTP and WebSocket authentication; origin rejection");
  assert.deepEqual(await (await fetch(`${base}/entries`, { headers })).json(), []);
  const entry = { id: "synthetic-card", body: "SQLite persistence, not user content" };
  assert.equal((await fetch(`${base}/entries`, { method: "POST", headers, body: JSON.stringify(entry) })).status, 200);
  assert.deepEqual(await (await fetch(`${base}/entries`, { headers })).json(), [entry]);
  pass("SQLite DO write and read");
  const a = await socket();
  const b = await socket();
  a.send("ping");
  assert.equal(String((await once(a, "message", { signal: AbortSignal.timeout(5000) }))[0]), "ping");
  const ma = once(a, "message", { signal: AbortSignal.timeout(5000) });
  const mb = once(b, "message", { signal: AbortSignal.timeout(5000) });
  const update = { ...entry, body: "Broadcast to both isolated clients" };
  await fetch(`${base}/entries`, { method: "POST", headers, body: JSON.stringify(update) });
  for (const message of await Promise.all([ma, mb])) assert.deepEqual(JSON.parse(String(message[0])), { type: "entry", ...update });
  a.close(); b.close();
  pass("Two authenticated WebSockets; echo and broadcast to both");
  await stop();
  await start();
  assert.deepEqual(await (await fetch(`${base}/entries`, { headers })).json(), [update]);
  pass("Whole-process restart persistence");
  console.log(JSON.stringify({ runtime, result: "passed", checks, project }));
} catch (error) {
  console.error(JSON.stringify({ runtime, result: "failed", checks, error: String(error), cause: String(error.cause || ""), stack: error.stack, project }));
  process.exitCode = 1;
} finally {
  await stop();
}
