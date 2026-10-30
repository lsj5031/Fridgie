import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile, readFile, stat, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";
import { applyOperation } from "../shared/model.ts";

const runtime = await localRuntime("cli-parity", 18798);
const evidence = path.join(root, "docs/artifacts", `cli-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const checks = [], processes = new Set();
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const device = path.join(runtime.project, "device.json"), keyFile = path.join(runtime.project, "key");
await writeFile(keyFile, runtime.key, { mode: 0o600 });
function start(args, env = {}, input) {
  const child = spawn(process.execPath, [path.join(root, "cli/fridgie.mjs"), ...args, "--device", device], {
    cwd: root, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"],
  });
  processes.add(child);
  let out = "", err = "";
  child.stdout.on("data", (data) => { out += data; });
  child.stderr.on("data", (data) => { err += data; });
  const exited = once(child, "exit").then(([code]) => { processes.delete(child); return code; });
  child.stdin.end(input);
  return { child, out: () => out, err: () => err, exited };
}
async function cli(args, env, input) {
  const process = start(args, env, input);
  assert.equal(await process.exited, 0, process.err());
  return process.out();
}
async function rejects(args, pattern, env) {
  const process = start(args, env);
  assert.equal(await process.exited, 1, process.err());
  assert.match(process.err(), pattern);
}
async function waitFor(fn, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (!await fn()) {
    assert.ok(Date.now() < deadline, "Observable CLI condition timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const local = async () => JSON.parse(await readFile(device, "utf8"));
let token;
const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
const board = async () => (await (await api("board")).json());
const events = async (after = 0, limit = 100) => (await (await api(`journal?after=${after}&limit=${limit}`)).json());
const send = (op) => api("operations", { method: "POST", body: JSON.stringify(op) });
const op = (type, id, base, value = {}, actor = "user") => ({ id: crypto.randomUUID(), type, cardId: id, base, value, actor });
try {
  await cli(["login", "--url", runtime.base, "--key-file", keyFile]);
  token = (await local()).token;
  // Known synthetic identities exercise numeric short IDs without relying on hashes.
  const fixture = [["aaaa", "(A) First"], ["0001", "(B) Intended"], ["cccc", "(C) Third"]].map(([short_id, title], index) => ({
    ...applyOperation(undefined, op("create", `fixture-${index}`, 0, { title, body_md: "Searchable café body" }), `2026-01-01T00:00:0${index}Z`).item, short_id,
  }));
  assert.equal((await api("import", { method: "POST", body: JSON.stringify({ schema: 1, items: fixture }) })).status, 200);
  await cli(["sync"]);
  assert.equal(JSON.parse(await cli(["show", "0001", "--json"])).id, fixture[1].id);
  const listed = JSON.parse(await cli(["ls", "--json"]));
  assert.deepEqual(listed.map((row) => row.short_id), ["aaaa", "0001", "cccc"]);
  assert.deepEqual(listed.map((row) => row.display_index), [1, 2, 3]);
  assert.match(await cli([]), /^01 \(A\) \[aaaa\] First/m);
  assert.equal(JSON.parse(await cli(["list", "café", "Intended", "--json"])).length, 1);
  assert.equal(JSON.parse(await cli(["ls", "--notes", "--json"])).length, 3);
  const numericTitle = JSON.parse(await cli(["a", "1", "--json"]));
  assert.equal(numericTitle.title, "1", "Add title is never resolved as a display index");
  await cli(["rm", numericTitle.id]);
  assert.ok(!/\x1b/.test(await cli(["ls"], { NO_COLOR: "1", TERM: "dumb" })));
  pass("Default list, ls/list, ordered display indexes, numeric exact-ID precedence, all-term body search, Notes and clean piped text");
  const before = await board();
  for (const action of ["do", "dp", "rm", "restore"]) {
    await rejects([action, "aaaa", "missing"], /No card matches/);
    assert.deepEqual(await board(), before);
  }
  await rejects(["do", "0"], /positive/);
  await cli(["do", "1", "2", "aaaa", "--actor", "agent"]);
  const completed = await board();
  assert.equal(completed.items.find((row) => row.short_id === "aaaa").status, "done");
  assert.equal(completed.items.find((row) => row.short_id === "0001").status, "done");
  assert.equal(completed.items.find((row) => row.short_id === "0001").actor, "agent");
  assert.equal(completed.items.find((row) => row.short_id === "cccc").status, "open");
  const completionEvents = (await events(before.eventSeq)).events;
  assert.equal(completionEvents.length, 2);
  assert.ok(completionEvents.every((event) => event.action === "completed" && event.actor === "agent"));
  assert.equal(JSON.parse(await cli(["ls", "--all", "--json"])).filter((row) => row.display_index === null).length, 2);
  await cli(["reopen", "aaaa", "0001"]);
  await cli(["dp", "1", "2"]);
  assert.equal(JSON.parse(await cli(["show", "cccc", "--json"])).priority, "C");
  pass("Entire batch resolves before writes, duplicate identities dedup, failed/zero batches leave board and journal exact; membership/priority reorder cannot redirect indexes");
  await cli(["rm", "0001"]);
  const trashed = await board();
  for (const args of [["show", "0001"], ["n", "0001", "--body", "wrong"], ["do", "aaaa", "0001"], ["p", "0001", "D"]]) {
    await rejects(args, /in trash/);
    assert.deepEqual(await board(), trashed);
  }
  await cli(["restore", "0001"]);
  const added = JSON.parse(await cli(["a", "(D) Colored +home @desk", "--color", "sage", "--body", "Body", "--actor", "agent", "--json"]));
  assert.equal(added.color, "sage");
  assert.equal(added.actor, "agent");
  await cli(["move", added.short_id, "--x", "420", "--y", "260", "--color", "terracotta"]);
  const moved = JSON.parse(await cli(["show", added.id, "--json"]));
  assert.deepEqual([moved.pos_x, moved.pos_y, moved.color, moved.body_md], [420, 260, "terracotta", "Body"]);
  assert.equal(moved.actor, "user");
  await cli(["app", added.id, "continued +new"]);
  assert.deepEqual(JSON.parse(await cli(["show", added.id, "--json"])).projects, ["new"]);
  await cli(["prep", added.id, "Draft"]);
  const prepended = JSON.parse(await cli(["show", added.id, "--json"]));
  assert.deepEqual(prepended.projects, ["new"]);
  assert.deepEqual(prepended.contexts, ["desk"]);
  assert.equal(prepended.priority, "D");
  await cli(["p", added.id, "z"]);
  await cli(["replace", added.id, "(B) Replacement +replaced"]);
  const markdown = await cli(["show", added.id, "--markdown"]);
  assert.match(markdown, /# Replacement/);
  assert.match(markdown, new RegExp(`id: ${added.short_id}`));
  assert.match(markdown, /priority: B\nprojects: replaced\ncontexts: desk\ncolor: terracotta/);
  assert.match(await cli(["show", added.id]), /priority \(B\)\nprojects \+replaced\ncontexts @desk/);
  await rejects(["a", "bad", "--color", "invalid"], /Invalid color/);
  await rejects(["a", "bad", "--actor", "\nsecret"], /Invalid actor/);
  pass("Trash identities never fall through to indexes/new notes; aliases, color/actor, title retagging, movement and Markdown work with stable full/short identities");
  const note = JSON.parse(await cli(["n", "External editor", "--body", "# Exact café\n\n", "--json"]));
  const editor = path.join(runtime.project, "editor-stub");
  const tempRoot = path.join(runtime.project, "editor-tmp");
  await mkdir(tempRoot, { mode: 0o700 });
  const editorEnv = { VISUAL: editor, EDITOR: "/not-used", TMPDIR: tempRoot };
  await writeFile(editor, `#!/usr/bin/env node
import("node:fs").then(fs => {
  const file = process.argv[2];
  if ((fs.statSync(file).mode & 0o777) !== 0o600 || (fs.statSync(requireDirectory(file)).mode & 0o777) !== 0o700) process.exit(9);
  if (fs.readFileSync(file, "utf8") !== "# Exact café\\n\\n") process.exit(8);
});
function requireDirectory(file) { return file.slice(0, file.lastIndexOf("/")); }
`, { mode: 0o700 });
  assert.equal(JSON.parse(await cli(["note", note.id, "--edit", "--json"], editorEnv)).body_md, "# Exact café\n\n");
  assert.deepEqual(await readdir(tempRoot), []);
  await writeFile(editor, "#!/bin/sh\n: > \"$1\"\n", { mode: 0o700 });
  assert.equal(JSON.parse(await cli(["n", note.id, "--edit", "--json"], editorEnv)).body_md, "");
  for (const [script, pattern] of [
    ["#!/bin/sh\nexit 7\n", /canceled or failed/],
    ["#!/bin/sh\nkill -TERM $$\n", /canceled or failed \(SIGTERM\)/],
    ["#!/bin/sh\nprintf '\\377' > \"$1\"\n", /encoded data/],
    ["#!/usr/bin/env node\nimport('node:fs').then(fs => fs.writeFileSync(process.argv[2], 'x'.repeat(100001)));\n", /exceeds/],
  ]) {
    const before = await board();
    await writeFile(editor, script, { mode: 0o700 });
    await rejects(["note", note.id, "--edit"], pattern, editorEnv);
    assert.deepEqual(await board(), before);
    assert.deepEqual(await readdir(tempRoot), []);
  }
  await rejects(["note", note.id], /exactly one/);
  await rejects(["note", note.id, "--body", "bad", "--edit"], /exactly one/);
  const invalidStdin = start(["note", note.id, "--stdin"], {}, Buffer.from([255]));
  assert.equal(await invalidStdin.exited, 1);
  assert.match(invalidStdin.err(), /encoded data/);
  assert.equal(JSON.parse(await cli(["show", note.id, "--json"])).body_md, "");
  pass("VISUAL precedence, exact initial body, intentional clear, private exclusive editor files, nonzero/cancel, invalid UTF-8/oversize and ambiguous input reject without mutation and clean temporary files");
  const ready = path.join(runtime.project, "editor-ready"), resume = path.join(runtime.project, "editor-resume");
  await writeFile(editor, `#!/usr/bin/env node
import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(ready)}, "ready");
while (!fs.existsSync(${JSON.stringify(resume)})) await new Promise(r => setTimeout(r, 30));
fs.writeFileSync(process.argv[2], "Local external editor draft");
`, { mode: 0o700 });
  const editing = start(["note", note.id, "--edit"], editorEnv);
  await waitFor(async () => (await readdir(runtime.project)).includes("editor-ready"));
  await cli(["note", note.id, "--body", "Concurrent winner"]);
  await writeFile(resume, "resume");
  assert.equal(await editing.exited, 2);
  assert.equal((await board()).items.find((row) => row.id === note.id).body_md, "Concurrent winner");
  assert.equal((await local()).drafts.at(-1).operation.value.body_md, "Local external editor draft");
  assert.deepEqual(await readdir(tempRoot), []);
  pass("External editor releases device lock; concurrent writer commits; stale edited body becomes a durable conflict draft rather than overwriting");
  const canceledReady = path.join(runtime.project, "cancel-ready");
  await writeFile(editor, `#!/usr/bin/env node
import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(canceledReady)}, "ready");
setInterval(() => {}, 1000);
`, { mode: 0o700 });
  const canceled = start(["note", note.id, "--edit"], editorEnv);
  await waitFor(async () => (await readdir(runtime.project)).includes("cancel-ready"));
  canceled.child.kill("SIGINT");
  assert.equal(await canceled.exited, 1);
  assert.match(canceled.err(), /canceled or failed \(SIGINT\)/);
  assert.equal((await board()).items.find((row) => row.id === note.id).body_md, "Concurrent winner");
  assert.deepEqual(await readdir(tempRoot), []);
  const cursor = (await board()).eventSeq;
  const watcher = start(["watch", "--json"]);
  await waitFor(() => watcher.err().includes("Watching board"));
  assert.equal(watcher.out(), "", "No snapshot or banner on historical-event stdout");
  const watched = JSON.parse(await cli(["a", "Watched event", "--actor", "agent", "--json"]));
  await cli(["note", watched.id, "--body", "Journal must not retain this private body"]);
  await cli(["do", watched.id, "--actor", "agent"]);
  await waitFor(() => watcher.out().trim().split("\n").length === 3);
  await runtime.stop();
  await waitFor(() => watcher.err().includes("Reconnecting"));
  await cli(["reopen", watched.id]);
  await runtime.start();
  await waitFor(() => watcher.out().trim().split("\n").length === 4);
  watcher.child.kill("SIGINT");
  assert.equal(await watcher.exited, 0);
  const journal = watcher.out().trim().split("\n").map(JSON.parse);
  assert.deepEqual(journal.map((row) => row.action), ["created", "updated", "completed", "updated"]);
  assert.deepEqual(journal.map((row) => row.actor), ["agent", "user", "agent", "user"]);
  assert.equal(new Set(journal.map((row) => row.seq)).size, 4);
  assert.deepEqual(journal, (await events(cursor)).events);
  assert.ok(journal.every((row) => row.short_id === watched.short_id && row.payload && row.created_at));
  const replay = start(["watch", "--json", "--after", String(cursor)]);
  await waitFor(() => replay.out().trim().split("\n").length === 4);
  replay.child.kill("SIGINT");
  assert.equal(await replay.exited, 0);
  assert.deepEqual(replay.out().trim().split("\n").map(JSON.parse), journal);
  pass("Genuine action/actor/payload/sequence journal stdout, no banner/snapshots, whole-runtime reconnect and offline catch-up exactly once, explicit cursor replay");
  const recent = (await board()).items.find((row) => row.id === watched.id);
  const move = op("move", watched.id, recent.rev, { pos_x: 500, pos_y: 300 }, "agent");
  const oldSeq = (await board()).eventSeq;
  assert.equal((await send(move)).status, 200);
  assert.equal((await send(move)).status, 200);
  assert.equal((await board()).eventSeq, oldSeq + 1);
  const paginationStart = (await board()).eventSeq;
  for (let i = 0; i < 103; i++) assert.equal((await send(op("create", `pagination-${i}`, 0, { title: `Event ${i}` }, "agent"))).status, 200);
  const first = await events(paginationStart);
  const second = await events(first.events.at(-1).seq);
  assert.deepEqual([first.events.length, second.events.length], [100, 3]);
  assert.equal(new Set([...first.events, ...second.events].map((row) => row.seq)).size, 103);
  for (const query of ["after=-1", "after=NaN", "after=9007199254740992", "limit=101", "limit=0"]) assert.equal((await api(`journal?${query}`)).status, 400);
  let burst = (await board()).items.find((card) => card.id === "pagination-102");
  const update = async () => {
    const response = await send(op("edit", burst.id, burst.rev, { title: "Repeated agent save" }, "agent"));
    assert.equal(response.status, 200);
    burst = (await response.json()).item;
  };
  await update();
  const stableActivity = (await board()).activity.map((event) => event.item_id);
  for (let i = 0; i < 250; i++) await update();
  assert.deepEqual((await board()).activity.map((event) => event.item_id), stableActivity, "Long repeated bursts do not evict unrelated activity");
  await cli(["sync"]);
  await cli(["rm", watched.id]);
  await cli(["del", watched.id, "--purge", "--confirm"]);
  const allEvents = [];
  let after = 0;
  for (;;) { const page = await events(after); allEvents.push(...page.events); if (page.events.length < 100) break; after = page.events.at(-1).seq; }
  assert.ok(!JSON.stringify(allEvents).includes("Journal must not retain this private body"));
  assert.ok(!JSON.stringify(allEvents).includes(token));
  assert.equal(allEvents.at(-1).action, "purged");
  await runtime.stop();
  let inspected = false;
  for (const file of (await readdir(path.join(runtime.project, "state"), { recursive: true })).filter((name) => name.endsWith(".sqlite"))) {
    const db = new DatabaseSync(path.join(runtime.project, "state", file));
    try {
      if (!db.prepare("SELECT name FROM sqlite_master WHERE name='item_events'").get()) continue;
      inspected = true;
      assert.equal(db.prepare("SELECT version FROM schema_version").get().version, 3);
      assert.ok(!JSON.stringify(db.prepare("SELECT * FROM item_events").all()).includes("Journal must not retain this private body"));
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity").get().n, 24);
      db.exec("DROP TABLE item_events; DROP TABLE activity; DELETE FROM schema_version; INSERT INTO schema_version VALUES(2);");
    } finally { db.close(); }
  }
  assert.ok(inspected);
  await runtime.start();
  assert.equal((await board()).eventSeq, 0, "Upgrade does not invent historical events");
  assert.ok((await board()).items.length > 100);
  pass("Bounded 100-event pagination/cursors, 250 repeated saves coalesce without evicting older activity, dedup emits once, purge is content-free; schema-2 upgrade fabricates no history");
  assert.equal((await stat(device)).mode & 0o777, 0o600);
  await writeFile(path.join(evidence, "journal-sample.json"), JSON.stringify(journal, null, 2));
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ passed: true, checks, level: "separate-process CLI + official local Wrangler + synthetic persisted SQLite", nativeEditor: "isolated stub executable, not a user's editor" }, null, 2));
} catch (error) {
  await writeFile(path.join(evidence, "failure.json"), JSON.stringify({ error: error.message, checks }, null, 2));
  throw error;
} finally {
  for (const child of processes) child.kill("SIGTERM");
  await runtime.stop();
}
