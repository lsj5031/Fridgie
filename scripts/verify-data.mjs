import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile, writeFile, stat, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";
import { parseExport } from "../shared/model.ts";

const a = await localRuntime("data-a", 18789);
let b;
const checks = [], pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
async function cli(...args) {
  const child = spawn(process.execPath, [path.join(root, "cli/fridgie.mjs"), ...args], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { output += data; });
  const [code] = await once(child, "exit");
  assert.equal(code, 0, output); return output;
}
async function login(runtime, label) {
  const keyFile = path.join(runtime.project, "synthetic-key");
  await writeFile(keyFile, runtime.key, { mode: 0o600 });
  const device = path.join(runtime.project, `${label}.device.json`);
  await cli("login", "--url", runtime.base, "--key-file", keyFile, "--device", device);
  const { token } = JSON.parse(await readFile(device, "utf8"));
  return { device, token };
}
const api = (runtime, token, route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
try {
  const source = path.join(a.project, "synthetic-board-v2.sqlite");
  const db = new DatabaseSync(source);
  db.exec(`CREATE TABLE items (
    id TEXT PRIMARY KEY, short_id TEXT, kind TEXT, status TEXT, priority TEXT,
    title TEXT, body_md TEXT, projects TEXT, contexts TEXT, metadata TEXT,
    color TEXT, pos_x REAL, pos_y REAL, rot_deg REAL, z_index INTEGER,
    peel_amount REAL, actor TEXT, created_at TEXT, updated_at TEXT,
    completed_at TEXT, deleted_at TEXT
  ); PRAGMA user_version=2;`);
  const rows = [];
  for (let i = 0; i < 4; i++) {
    const row = {
      id: `01SYNTHETICBOARD0000000${i}`, short_id: `a00${i}`,
      kind: i === 1 ? "note" : "todo", status: ["open", "done", "archived", "open"][i],
      priority: i === 0 ? "Z" : null, title: ["Buy lemons", "A long note", "Filed away", "In the trash"][i],
      body_md: `# Exact body ${i}\n\nUnicode: café, 牛奶.\n- **Markdown**\n\nA quote: "hello".\n`,
      projects: ["household", "synthetic"], contexts: ["kitchen"],
      metadata: { due: "tomorrow", custom: `value-${i}` }, color: ["cream", "sage", "slate", "sand"][i],
      pos_x: 96.25 + i * 271.5, pos_y: 120.75 + i * 10.25, rot_deg: i * .25 - .5, z_index: i + 1,
      created_at: "2026-10-01T00:00:00.000Z", updated_at: "2026-10-02T00:00:00.000Z",
      completed_at: i === 1 ? "2026-10-02T00:00:00.000Z" : null,
      deleted_at: i === 3 ? "2026-10-02T01:00:00.000Z" : null, rev: 1,
      actor: "synthetic",
    };
    rows.push(row);
    db.prepare("INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
      row.id, row.short_id, row.kind, row.status, row.priority, row.title, row.body_md,
      JSON.stringify(row.projects), JSON.stringify(row.contexts), JSON.stringify(row.metadata),
      row.color, row.pos_x, row.pos_y, row.rot_deg, row.z_index, 0, "synthetic", row.created_at, row.updated_at, row.completed_at, row.deleted_at,
    );
  }
  db.close();
  const hash = (data) => createHash("sha256").update(data).digest("hex");
  const originalHash = hash(await readFile(source));
  const first = path.join(a.project, "migration-1.json"), second = path.join(a.project, "migration-2.json");
  await cli("migrate-board", "--sqlite", source, "--file", first);
  await cli("migrate-board", "--sqlite", source, "--file", second);
  assert.equal(await readFile(first, "utf8"), await readFile(second, "utf8"));
  assert.equal(hash(await readFile(source)), originalHash);
  const expected = parseExport({ schema: 1, items: rows });
  assert.deepEqual(JSON.parse(await readFile(first, "utf8")), expected);
  pass("Repeatable read-only Board SQLite v2 migration; exact content/status/layout/count/timestamps; source hash unchanged");
  const v1Path = path.join(a.project, "synthetic-board-v1.sqlite");
  await copyFile(source, v1Path);
  const v1 = new DatabaseSync(v1Path);
  v1.exec("ALTER TABLE items DROP COLUMN deleted_at; PRAGMA user_version=1");
  v1.close();
  const v1Export = path.join(a.project, "migration-v1.json");
  await cli("migrate-board", "--sqlite", v1Path, "--file", v1Export);
  const expectedV1 = structuredClone(expected);
  for (const item of expectedV1.items) item.deleted_at = null;
  assert.deepEqual(JSON.parse(await readFile(v1Export, "utf8")), expectedV1);
  pass("Older Board schema v1 without deleted_at migrates exactly with null tombstones");
  const aa = await login(a, "a"), ab = await login(a, "b");
  const body = await readFile(first, "utf8");
  const imports = await Promise.all([api(a, aa.token, "import", { method: "POST", body }), api(a, ab.token, "import", { method: "POST", body })]);
  assert.deepEqual(imports.map((response) => response.status), [200, 200]);
  const results = await Promise.all(imports.map((response) => response.json()));
  assert.equal(results.filter((result) => result.duplicate).length, 1);
  let snapshot = await (await api(a, aa.token, "board")).json();
  assert.deepEqual(parseExport(snapshot), expected); assert.equal(snapshot.seq, 1);
  await cli("import", "--file", second, "--device", aa.device);
  assert.equal((await (await api(a, aa.token, "board")).json()).seq, 1);
  pass("Concurrent and repeat imports deduplicate atomically; no duplicated cards or change sequence");
  const backup = path.join(a.project, "board-backup.json");
  await cli("export", "--file", backup, "--device", aa.device);
  assert.equal((await stat(backup)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(backup, "utf8")), expected);
  b = await localRuntime("data-b", 18790);
  const ba = await login(b, "restore");
  await cli("import", "--file", backup, "--device", ba.device);
  assert.deepEqual(parseExport(await (await api(b, ba.token, "board")).json()), expected);
  pass("0600 logical backup exported and restored to a separate isolated board with exact roundtrip parity");
  const modified = structuredClone(expected); modified.items[0].title = "Must not overwrite";
  assert.equal((await api(b, ba.token, "import", { method: "POST", body: JSON.stringify(modified) })).status, 409);
  assert.deepEqual(parseExport(await (await api(b, ba.token, "board")).json()), expected);
  assert.equal((await api(b, ba.token, "import", { method: "POST", body: JSON.stringify({ schema: 99, items: [] }) })).status, 400);
  pass("Changed existing-ID import rejected atomically; unknown schema rejected; existing data retained");
  const trashed = expected.items.find((card) => card.deleted_at);
  await cli("restore", trashed.id, "--device", ba.device);
  await cli("import", "--file", backup, "--device", ba.device);
  snapshot = await (await api(b, ba.token, "board")).json();
  assert.equal(snapshot.items.find((card) => card.id === trashed.id).deleted_at, null);
  assert.equal(snapshot.items.find((card) => card.id === trashed.id).rev, 2);
  pass("Repeated old migration cannot overwrite newer recovery or reset revisions");
  await writeFile(path.join(root, `docs/artifacts/data-${Date.now()}-results.json`), JSON.stringify({
    date: new Date().toISOString(), result: "passed", level: "runtime", checks,
    source: "Generated synthetic SQLite only; no user database accessed",
    sourceSHA256: originalHash, actorPreserved: true, sourceSchemas: [1, 2], exportSchema: 1,
  }, null, 2));
} finally { if (b) await b.stop(); await a.stop(); }
