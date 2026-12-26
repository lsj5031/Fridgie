import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFile, stat, readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import WebSocket from "ws";
import { localRuntime, root } from "./local-runtime.mjs";

const runtime = await localRuntime("product", 18787);
const checks = [];
function pass(name) { checks.push(name); console.log(`PASS ${name}`); }
async function exchange(key = runtime.key, browser = false) {
  return fetch(`${runtime.base}/api/session`, {
    method: "POST", headers: { "Content-Type": "application/json", ...(browser ? { Origin: runtime.base } : { Authorization: "Bearer exchange" }) },
    body: JSON.stringify({ key }),
  });
}
const login = async () => (await (await exchange()).json()).token;
let token = await login();
let tokenB = await login();
const request = (route, init = {}, credential = token) => fetch(`${runtime.base}/api/${route}`, {
  ...init, headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json", ...init.headers },
});
const op = (type, cardId, base, value = {}) => ({ id: crypto.randomUUID(), type, cardId, base, value });
const send = (operation, credential) => request("operations", { method: "POST", body: JSON.stringify(operation) }, credential);
async function socket(credential) {
  const ws = new WebSocket(`${runtime.base.replace("http", "ws")}/api/events`, { headers: { Authorization: `Bearer ${credential}` } });
  await once(ws, "open", { signal: AbortSignal.timeout(5000) });
  return ws;
}
async function cli(...args) {
  const child = spawn(process.execPath, [path.join(root, "cli/fridgie.mjs"), ...args], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { output += data; });
  const [code] = await once(child, "exit");
  assert.equal(code, 0, output);
  return output;
}
try {
  const initialized = path.join(runtime.project, "cli-initialized");
  const initOutput = await cli("init", "--dir", initialized);
  const generated = (await readFile(path.join(initialized, "board-key"), "utf8")).trim();
  assert.ok(/^[a-f0-9]{64}$/.test(generated));
  assert.equal(initOutput.includes(generated), false);
  assert.equal((await stat(path.join(initialized, "board-key"))).mode & 0o777, 0o600);
  assert.equal((await stat(path.join(initialized, ".dev.vars"))).mode & 0o777, 0o600);
  pass("Actual CLI init creates a private 256-bit board key without printing it");
  assert.equal((await fetch(`${runtime.base}/api/board`)).status, 401);
  assert.equal((await request("board", {}, "invalid")).status, 401);
  assert.equal((await request("operations", { method: "POST", headers: { Origin: "https://other.invalid" }, body: "{}" })).status, 403);
  assert.equal((await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 403);
  const browserSession = await exchange(runtime.key, true);
  const cookie = browserSession.headers.get("Set-Cookie");
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/); assert.match(cookie, /Path=\//);
  assert.equal((await fetch(`${runtime.base}/api/operations`, { method: "POST", headers: { Cookie: cookie.split(";")[0], "Content-Type": "application/json" }, body: "{}" })).status, 403);
  pass("API auth, exact origin/CSRF and HttpOnly SameSite cookie");
  const a = await socket(token), b = await socket(tokenB);
  const create = op("create", "synthetic-a", 0, { title: "(A) Get milk +home @shops due:today", body_md: "**Oat** milk", pos_x: 120, pos_y: 96 });
  const messages = [once(a, "message", { signal: AbortSignal.timeout(5000) }), once(b, "message", { signal: AbortSignal.timeout(5000) })];
  const duplicates = await Promise.all([send(create), send(create, tokenB)]);
  const results = await Promise.all(duplicates.map((res) => res.json()));
  assert.deepEqual(results[0], results[1]); assert.equal(results[0].item.rev, 1);
  for (const [message] of await Promise.all(messages)) {
    const parsed = JSON.parse(message);
    assert.equal(parsed.type, "changed"); assert.equal(parsed.seq, 1);
    assert.equal(parsed.item.id, "synthetic-a"); assert.equal(parsed.item.rev, 1);
    assert.equal(parsed.event.action, "created"); assert.equal(parsed.event.seq, 1);
  }
  const reused = await send({ ...create, value: { title: "different" } });
  assert.equal(reused.status, 409);
  let snapshot = await (await request("board")).json();
  assert.equal(snapshot.items.length, 1); assert.equal(snapshot.seq, 1);
  pass("Two authenticated clients broadcast; concurrent duplicate IDs commit once; ID reuse rejected");
  const concurrent = await Promise.all([
    send(op("edit", "synthetic-a", 1, { title: "Device A", body_md: "First draft" })),
    send(op("edit", "synthetic-a", 1, { title: "Device B", body_md: "Second draft" }), tokenB),
  ]);
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409]);
  const outcomes = await Promise.all(concurrent.map((r) => r.json()));
  assert.ok(outcomes.find((r) => !r.ok).draft.value.body_md);
  assert.equal(outcomes.find((r) => r.ok).item.rev, 2);
  pass("Concurrent body edit has one winner and complete retained losing draft");
  const moved = await (await send(op("move", "synthetic-a", 2, { pos_x: 420, pos_y: 360 }))).json();
  assert.equal(moved.item.pos_x, 420); assert.equal(moved.item.rev, 3);
  const deleted = await (await send(op("delete", "synthetic-a", 3))).json();
  assert.ok(deleted.item.deleted_at);
  const stale = await (await send(op("edit", "synthetic-a", 3, { title: "Old offline body", body_md: "retained" }))).json();
  assert.equal(stale.error, "deleted"); assert.equal(stale.draft.value.body_md, "retained");
  assert.ok((await (await request("board")).json()).items[0].deleted_at);
  assert.equal((await send(op("restore", "synthetic-a", 4))).status, 200);
  pass("Final move persists; deletion tombstone rejects stale offline edit; explicit recovery succeeds");
  a.close(1000); b.close(1000);
  await runtime.stop(); await runtime.start();
  snapshot = await (await request("board")).json();
  assert.equal(snapshot.items[0].pos_x, 420); assert.equal(snapshot.items[0].rev, 5);
  assert.equal((await (await send(create)).json()).item.rev, 1);
  assert.equal((await (await request("board")).json()).items[0].rev, 5);
  pass("Product whole-process restart retains board, session and duplicate-operation receipts");
  const device = path.join(runtime.project, "cli-device.json");
  const keyFile = path.join(runtime.project, "synthetic-key");
  await writeFile(keyFile, runtime.key, { mode: 0o600 });
  await cli("login", "--url", runtime.base, "--key-file", keyFile, "--device", device);
  assert.equal((await stat(device)).mode & 0o777, 0o600);
  await cli("add", "CLI card +home", "--body", "CLI body", "--device", device);
  assert.match(await cli("list", "--search", "CLI card", "--json", "--device", device), /CLI body/);
  await runtime.stop();
  await cli("add", "Offline CLI survives", "--body", "Durable outbox", "--device", device);
  const offline = JSON.parse(await readFile(device, "utf8"));
  assert.equal(offline.outbox.length, 1);
  await runtime.start();
  await cli("sync", "--device", device);
  assert.equal(JSON.parse(await readFile(device, "utf8")).outbox.length, 0);
  assert.equal((await (await request("board")).json()).items.length, 3);
  pass("CLI mode 0600 credential; CRUD and offline outbox survive separate processes/reconnect");
  await Promise.all([
    cli("add", "Concurrent CLI one", "--device", device),
    cli("add", "Concurrent CLI two", "--device", device),
  ]);
  assert.equal((await (await request("board")).json()).items.length, 5);
  assert.equal(JSON.parse(await readFile(device, "utf8")).outbox.length, 0);
  pass("Concurrent CLI processes serialize one device file without lost outbox entries");
  await cli("note", "CLI reference note +project @desk due:tomorrow", "--body", "Long Markdown body", "--device", device);
  const note = (await (await request("board")).json()).items.find((card) => card.kind === "note");
  await cli("priority", note.id, "Z", "--device", device);
  await cli("append", note.id, "continued", "--device", device);
  await cli("prepend", note.id, "A", "--device", device);
  const retagged = JSON.parse(await cli("show", note.id, "--json", "--device", device));
  assert.deepEqual(retagged.projects, ["project"]);
  assert.equal(retagged.priority, "Z");
  assert.match(await cli("show", note.id, "--markdown", "--device", device), /Long Markdown body/);
  const listed = JSON.parse(await cli("list", "--notes", "--project", "project", "--context", "desk", "--json", "--device", device));
  assert.equal(listed.length, 1); assert.equal(listed[0].priority, "Z");
  assert.equal(listed[0].metadata.due, "tomorrow");
  await cli("done", note.id, "--device", device);
  await cli("archive", "--device", device);
  assert.equal((await (await request("board")).json()).items.find((card) => card.id === note.id).status, "archived");
  await cli("trash", note.id, "--device", device);
  await cli("restore", note.id, "--device", device);
  assert.equal((await (await request("board")).json()).items.find((card) => card.id === note.id).deleted_at, null);
  pass("CLI notes, priority, append/prepend, Markdown show, tag filters, archive and trash recovery");
  const active = await socket(tokenB);
  const closed = once(active, "close", { signal: AbortSignal.timeout(15000) });
  const rotationResponse = await request("rotate", { method: "POST" });
  assert.equal(rotationResponse.status, 200);
  const rotated = await rotationResponse.json();
  assert.equal(typeof rotated.key, "string");
  console.log("Rotation HTTP returned a new key; awaiting WS revocation close");
  assert.equal((await closed)[0], 4001);
  assert.equal((await request("board")).status, 401);
  assert.equal((await request("board", {}, tokenB)).status, 401);
  assert.equal((await exchange(runtime.key)).status, 401);
  assert.equal((await exchange(rotated.key)).status, 200);
  pass("Rotation invalidates both sessions, closes existing WS and rejects previous board key");
  let limited;
  for (let i = 0; i < 11; i++) limited = await exchange("synthetic-wrong-key");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "60");
  pass("Key exchange is rate limited");
  await writeFile(path.join(root, `docs/artifacts/product-${Date.now()}-results.json`), JSON.stringify({ date: new Date().toISOString(), level: "runtime", result: "passed", checks, isolatedState: path.relative(root, runtime.project) }, null, 2));
} finally { await runtime.stop(); }
