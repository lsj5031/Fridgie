#!/usr/bin/env node
import { readFile, writeFile, mkdir, chmod, rename } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";
import { applyOperation, titleSyntax, matchesCard, parseOperation, parseExport } from "../shared/model.ts";

const args = process.argv.slice(2);
const command = args.shift() || "help";
function option(name, fallback) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  if (!args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`--${name} requires a value`);
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
}
function flag(name) {
  const index = args.indexOf(`--${name}`);
  if (index < 0) return false;
  args.splice(index, 1); return true;
}
const devicePath = path.resolve(option("device", path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"), "fridgie/device.json")));
async function acquireDevice() {
  await mkdir(path.dirname(devicePath), { recursive: true, mode: 0o700 });
  return lockfile.lock(devicePath, { realpath: false, retries: { retries: 10, minTimeout: 100, maxTimeout: 500 }, stale: 10000 });
}
async function saveDevice(device) {
  await mkdir(path.dirname(devicePath), { recursive: true, mode: 0o700 });
  const temp = `${devicePath}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(device), { mode: 0o600, flag: "wx" });
  await rename(temp, devicePath);
  await chmod(devicePath, 0o600);
}
function view(device) {
  const purged = new Set(device.snapshot.purged?.map((item) => item.id));
  const cards = new Map(device.snapshot.items.filter((item) => !purged.has(item.id)).map((item) => [item.id, item]));
  for (const op of device.outbox) {
    if (purged.has(op.cardId)) continue;
    const result = applyOperation(cards.get(op.cardId), op, new Date().toISOString(), cards.size);
    if (result.ok && result.item) cards.set(op.cardId, result.item);
    if (result.ok && result.purged) { cards.delete(op.cardId); purged.add(op.cardId); }
  }
  return [...cards.values()];
}
async function sync(device) {
  for (const op of [...device.outbox]) {
    const response = await fetch(`${device.url}/api/operations`, {
      method: "POST", headers: { Authorization: `Bearer ${device.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(op), signal: AbortSignal.timeout(5000),
    });
    if (![200, 409].includes(response.status)) throw new Error(`API ${response.status}; outbox retained`);
    const result = await response.json();
    if (result.purged) {
      device.snapshot.purged = [...(device.snapshot.purged || []).filter((entry) => entry.id !== result.purged.id), result.purged];
      device.snapshot.items = device.snapshot.items.filter((item) => item.id !== result.purged.id);
    }
    if (result.item) {
      const index = device.snapshot.items.findIndex((item) => item.id === result.item.id);
      if (index < 0) device.snapshot.items.push(result.item);
      else if (device.snapshot.items[index].rev <= result.item.rev) device.snapshot.items[index] = result.item;
    }
    if (!result.ok) device.drafts.push({ operation: op, error: result.error });
    device.outbox = device.outbox.filter((entry) => entry.id !== op.id);
    await saveDevice(device);
  }
  const response = await fetch(`${device.url}/api/board`, { headers: { Authorization: `Bearer ${device.token}` }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`API ${response.status}`);
  device.snapshot = await response.json();
  await saveDevice(device);
}
async function watch() {
  const { default: WebSocket } = await import("ws");
  const json = flag("json");
  let socket, timer, stopped = false, retries = 0, work = Promise.resolve();
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const report = (message) => (json ? console.error : console.log)(message);
  function stop() {
    stopped = true;
    clearTimeout(timer);
    socket?.close();
    finish();
  }
  function refresh() {
    work = work.then(async () => {
      const release = await acquireDevice();
      try {
        // Never reuse the startup device object over another process's writes.
        const latest = JSON.parse(await readFile(devicePath, "utf8"));
        await sync(latest);
        console.log(json ? JSON.stringify({ type: "snapshot", ...latest.snapshot }) : `Revision ${latest.snapshot.seq}`);
      } finally { await release(); }
    }).catch(() => report("Sync failed; local changes retained. Run fridgie sync to retry."));
  }
  async function connect() {
    try {
      const latest = JSON.parse(await readFile(devicePath, "utf8"));
      if (stopped) return;
      socket = new WebSocket(`${latest.url.replace(/^http/, "ws")}/api/events`, { headers: { Authorization: `Bearer ${latest.token}` } });
      socket.on("open", () => {
        retries = 0;
        report("Watching board. Ctrl-C to stop.");
        refresh(); // Catch up changes missed while disconnected, even without a new event.
      });
      socket.on("message", refresh);
      socket.on("unexpected-response", (_request, response) => {
        response.resume();
        if ([401, 403].includes(response.statusCode)) {
          report("Watch authorization expired. Log in again; local changes retained.");
          process.exitCode = 1;
          stop();
        } else socket.terminate();
      });
      socket.on("error", () => { /* Close schedules bounded reconnect, without printing credential-bearing errors. */ });
      socket.on("close", (code) => {
        if (stopped) return;
        if (code === 4001) {
          report("Watch authorization expired. Log in again; local changes retained.");
          process.exitCode = 1;
          stop();
        } else reconnect();
      });
    } catch { reconnect(); }
  }
  function reconnect() {
    if (stopped) return;
    if (retries >= 5) {
      report("Watch retry budget exhausted. Run watch again to reconnect; local changes retained.");
      process.exitCode = 1;
      stop();
      return;
    }
    const delay = 1000 * 2 ** retries++;
    report(`Disconnected. Reconnecting in ${delay}ms.`);
    timer = setTimeout(() => void connect(), delay);
  }
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try { await connect(); await done; await work; }
  finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
async function run() {
  if (command === "help") {
    console.log(`fridgie init --dir PATH
fridgie login --url URL --key-file FILE [--device FILE]
fridgie add TITLE [--body TEXT] [--device FILE]
fridgie list [--status open|done|archived|trash|all] [--search TEXT]
fridgie edit ID TITLE [--body TEXT]
fridgie note TITLE_OR_ID [--body TEXT|--stdin]
fridgie show ID [--markdown]
fridgie priority ID A|none
fridgie append|prepend|replace ID TEXT
fridgie done|reopen|archive|trash|restore ID
fridgie purge ID --confirm
fridgie move ID X Y
fridgie sync|drafts|watch [--json]
fridgie export --file FILE
fridgie import --file FILE
fridgie migrate-board --sqlite FILE --file EXPORT_FILE
Device credentials and durable outbox are stored with mode 0600.
Keys are read from explicit files, never command arguments or printed.`);
    return;
  }
  if (command === "init") {
    const directory = path.resolve(option("dir", ".fixtures/local"));
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const name = option("name", "Fridgie");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const key = randomBytes(32).toString("hex");
    await writeFile(path.join(directory, "board-key"), key + "\n", { flag: "wx", mode: 0o600 });
    await writeFile(path.join(directory, ".dev.vars"), `BOARD_KEY="${key}"\n`, { flag: "wx", mode: 0o600 });
    const template = JSON.parse(await readFile(path.join(root, "wrangler.json"), "utf8"));
    template.main = path.join(root, "worker/index.ts");
    template.assets.directory = path.join(root, "dist");
    template.vars.BOARD_NAME = name;
    await writeFile(path.join(directory, "wrangler.json"), JSON.stringify(template, null, 2), { flag: "wx", mode: 0o600 });
    console.log(`Local board initialized at ${directory}. Key saved privately in board-key; not printed.`);
    return;
  }
  if (command === "migrate-board") {
    const sqlite = option("sqlite"), file = option("file");
    if (!sqlite || !file) throw new Error("--sqlite and --file required");
    const { DatabaseSync } = await import("node:sqlite");
    const source = new DatabaseSync(path.resolve(sqlite), { readOnly: true });
    try {
      const version = source.prepare("PRAGMA user_version").get().user_version;
      if (![1, 2].includes(Number(version))) throw new Error(`Unsupported Board schema ${version}; source unchanged`);
      const rows = source.prepare("SELECT * FROM items ORDER BY id").all();
      const items = rows.map((row) => ({
        ...row, projects: JSON.parse(row.projects), contexts: JSON.parse(row.contexts), metadata: JSON.parse(row.metadata),
        deleted_at: row.deleted_at ?? null, completed_at: row.completed_at ?? null, rev: 1,
      }));
      const exported = parseExport({ schema: 1, items });
      await writeFile(path.resolve(file), JSON.stringify(exported, null, 2), { flag: "wx", mode: 0o600 });
      console.log(`Migrated ${exported.items.length} cards from a read-only SQLite connection. Source unchanged.`);
    } finally { source.close(); }
    return;
  }
  if (command === "login") {
    const url = new URL(option("url", "http://127.0.0.1:8787"));
    if (url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("HTTPS required outside loopback");
    const keyFile = option("key-file");
    if (!keyFile) throw new Error("--key-file required; never pass a key on the command line");
    const key = (await readFile(path.resolve(keyFile), "utf8")).trim();
    const response = await fetch(`${url.origin}/api/session`, {
      method: "POST", headers: { Authorization: "Bearer device-exchange", "Content-Type": "application/json" }, body: JSON.stringify({ key }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`Login ${response.status}`);
    const { token } = await response.json();
    const device = { schema: 1, url: url.origin, token, snapshot: { schema: 1, seq: 0, items: [] }, outbox: [], drafts: [] };
    // Do not replace an existing outbox by logging in again.
    try {
      const old = JSON.parse(await readFile(devicePath, "utf8"));
      if (old.url !== device.url) throw new Error("Use a different device file for another board");
      Object.assign(device, { snapshot: old.snapshot, outbox: old.outbox, drafts: old.drafts });
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    await saveDevice(device);
    await sync(device);
    console.log("Device authenticated. Credential saved with mode 0600.");
    return;
  }
  const device = JSON.parse(await readFile(devicePath, "utf8"));
  if (command === "import") {
    const file = option("file");
    if (!file) throw new Error("--file required");
    if (device.outbox.length) throw new Error("Sync local outbox before importing");
    const exported = parseExport(JSON.parse(await readFile(path.resolve(file), "utf8")));
    const response = await fetch(`${device.url}/api/import`, { method: "POST", headers: { Authorization: `Bearer ${device.token}`, "Content-Type": "application/json" }, body: JSON.stringify(exported), signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Import ${response.status}; existing cards unchanged`);
    const result = await response.json();
    await sync(device);
    console.log(`Imported ${result.count} cards${result.duplicate ? " (already imported; no changes)" : ""}.`);
    return;
  }
  if (command === "sync") { await sync(device); console.log(`Synced ${device.snapshot.items.length} cards; ${device.drafts.length} conflict drafts retained.`); return; }
  if (command === "drafts") { console.log(JSON.stringify(device.drafts, null, 2)); return; }
  if (command === "watch") {
    return watch();
  }
  if (command === "list" || command === "export") {
    try { await sync(device); } catch { console.error("Offline or unauthorized: reading saved local data; outbox retained."); }
    if (command === "export") {
      const file = option("file");
      if (!file) throw new Error("--file required");
      if (device.outbox.length) throw new Error("Sync pending changes before a canonical export");
      await writeFile(path.resolve(file), JSON.stringify(parseExport({ schema: 1, items: device.snapshot.items }), null, 2), { mode: 0o600 });
      console.log("Board exported.");
      return;
    }
    const status = option("status", "open"), search = option("search", "").toLowerCase();
    const project = option("project"), context = option("context"), notes = flag("notes");
    const items = view(device).filter((card) => (status === "trash" ? card.deleted_at : !card.deleted_at && (status === "all" || card.status === status)) &&
      matchesCard(card, search) &&
      (!project || card.projects.includes(project)) && (!context || card.contexts.includes(context)) && (!notes || card.kind === "note"));
    console.log(JSON.stringify(items, null, 2));
    return;
  }
  let body = option("body");
  if (flag("stdin")) {
    if (body !== undefined) throw new Error("Choose --body or --stdin");
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    body = Buffer.concat(chunks).toString("utf8");
  }
  const opId = option("op-id", randomUUID());
  const items = view(device);
  const identifier = args[0];
  const matches = items.filter((item) => item.id === identifier || item.short_id === identifier);
  const current = matches.length === 1 ? matches[0] : undefined;
  if (command === "show") {
    if (!current) throw new Error("Card ID missing or ambiguous");
    console.log(flag("markdown") ? `---\nid: ${current.short_id}\nkind: ${current.kind}\nstatus: ${current.status}\n---\n\n# ${current.title}\n\n${current.body_md}` : JSON.stringify(current, null, 2));
    return;
  }
  if (command === "archive" && !identifier) {
    device.outbox.push(...items.filter((item) => item.status === "done" && !item.deleted_at).map((item) => ({
      id: randomUUID(), cardId: item.id, base: item.rev, type: "status", value: { status: "archived" },
    })));
    await saveDevice(device);
    try { await sync(device); console.log("Completed cards archived."); }
    catch { console.error("Archive operations saved locally; run sync to retry."); }
    return;
  }
  let type, cardId, base, value;
  if (command === "add" || command === "note" && !current) {
    type = "create"; cardId = randomUUID(); base = 0; value = { title: args.join(" "), body_md: body || "", kind: command === "note" ? "note" : "todo" };
  } else {
    if (!current) throw new Error("Card ID missing or ambiguous");
    cardId = current.id; base = current.rev;
    if (command === "edit") { type = "edit"; value = { title: args.slice(1).join(" "), ...(body !== undefined ? { body_md: body } : {}) }; }
    else if (command === "note") { type = "edit"; value = { title: titleSyntax(current), body_md: body ?? current.body_md, kind: "note" }; }
    else if (command === "priority") {
      const priority = args[1] === "none" ? null : args[1];
      if (priority !== null && !/^[A-Z]$/.test(priority || "")) throw new Error("Priority must be A-Z or none");
      type = "edit"; value = { title: titleSyntax({ ...current, priority }) };
    }
    else if (["append", "prepend", "replace"].includes(command)) {
      const text = args.slice(1).join(" ");
      const title = command === "replace" ? text : titleSyntax({ ...current, title: command === "append" ? `${current.title} ${text}` : `${text} ${current.title}` });
      type = "edit"; value = { title };
    }
    else if (command === "move") { type = "move"; value = { pos_x: Number(args[1]), pos_y: Number(args[2]) }; }
    else if (command === "purge") {
      if (!flag("confirm")) throw new Error("Permanent deletion requires --confirm; trash the card first");
      type = "purge"; value = {};
    }
    else if (["trash", "restore"].includes(command)) { type = command === "trash" ? "delete" : "restore"; value = {}; }
    else if (["done", "reopen", "archive"].includes(command)) { type = "status"; value = { status: { done: "done", reopen: "open", archive: "archived" }[command] }; }
    else throw new Error("Unknown command. Run fridgie help.");
  }
  const after = device.outbox.findLast((entry) => entry.cardId === cardId)?.id;
  const operation = parseOperation({ id: opId, cardId, base, type, value, ...(after ? { after } : {}) });
  const result = applyOperation(current, operation, new Date().toISOString(), items.length);
  if (!result.ok) throw new Error(result.error);
  device.outbox.push(operation);
  await saveDevice(device); // durable before network; explicit sync retries it.
  const draftsBefore = device.drafts.length;
  try {
    await sync(device);
    if (device.drafts.length > draftsBefore) {
      console.error("Conflict retained as a draft; server card was not overwritten. Run fridgie drafts.");
      process.exitCode = 2;
    } else console.log(`Saved card ${cardId}.`);
  }
  catch { console.error(`Saved locally: ${cardId}. Run fridgie sync to retry.`); }
}
let release;
try {
  if (!["help", "init", "migrate-board", "watch"].includes(command)) release = await acquireDevice();
  await run();
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { await release?.(); }
