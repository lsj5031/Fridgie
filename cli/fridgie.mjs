#!/usr/bin/env node
import { readFile, writeFile, mkdir, chmod, rename, mkdtemp, rm, stat } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { TextDecoder } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";
import { applyOperation, parseTitle, titleSyntax, matchesCard, parseOperation, parseExport, displayOrder, resolveCard, validateOperationSize, operationRejection } from "../shared/model.ts";

const args = process.argv.slice(2);
const requested = args[0] === "--help" ? (args.shift(), "help") : args[0]?.startsWith("--") ? "list" : args.shift() || "list";
let command = ({ a: "add", do: "done", ls: "list", n: "note", p: "priority", pri: "priority", dp: "depri",
  app: "append", prep: "prepend", rm: "trash", del: "trash", "--help": "help" })[requested] || requested;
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
    const rejection = operationRejection(response.status);
    if (!rejection && ![200, 409].includes(response.status)) throw new Error(`API ${response.status}; outbox retained`);
    const result = rejection ?? await response.json();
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
  const json = flag("json"), snapshots = flag("snapshots");
  const from = option("after");
  if (from !== undefined && (!/^\d+$/.test(from) || !Number.isSafeInteger(Number(from)))) throw new Error("Invalid event cursor");
  let cursor = from === undefined ? undefined : Number(from);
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
        if (snapshots) console.log(json ? JSON.stringify({ type: "snapshot", ...latest.snapshot }) : `Revision ${latest.snapshot.seq}`);
        else {
          while (!stopped && cursor < latest.snapshot.eventSeq) {
            const response = await fetch(`${latest.url}/api/journal?after=${cursor}&limit=100`, {
              headers: { Authorization: `Bearer ${latest.token}` }, signal: AbortSignal.timeout(5000),
            });
            if (!response.ok) throw new Error("Journal unavailable");
            const { events } = await response.json();
            for (const event of events) {
              console.log(json ? JSON.stringify(event) : `${event.created_at} [${event.actor}] ${event.action} #${event.short_id}`);
              cursor = event.seq;
            }
            if (events.length < 100) break;
          }
        }
      } finally { await release(); }
    }).catch(() => report("Sync failed; local changes retained. Run fridgie sync to retry."));
  }
  async function connect() {
    try {
      const latest = JSON.parse(await readFile(devicePath, "utf8"));
      if (stopped) return;
      if (cursor === undefined && !snapshots) {
        const response = await fetch(`${latest.url}/api/board`, { headers: { Authorization: `Bearer ${latest.token}` }, signal: AbortSignal.timeout(5000) });
        if ([401, 403].includes(response.status)) { report("Watch authorization expired. Log in again; local changes retained."); process.exitCode = 1; stop(); return; }
        if (!response.ok) throw new Error("Board unavailable");
        cursor = (await response.json()).eventSeq;
      }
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
fridgie add|a TITLE [--body TEXT] [--color COLOR] [--actor NAME] [--json]
fridgie list|ls [TERMS] [--all] [--notes] [--json] [--status open|done|archived|trash|all]
fridgie edit ID TITLE [--body TEXT]
fridgie note|n TITLE_OR_ID --body TEXT|--stdin|--edit
fridgie show ID [--markdown|--json]
fridgie priority|p ID A|none; depri|dp IDS...
fridgie append|app|prepend|prep|replace ID TEXT
fridgie done|do|reopen|trash|del|rm|restore IDS... [--actor NAME]
fridgie archive [ID]
fridgie purge ID --confirm
fridgie move ID --x X --y Y [--color COLOR] (or ID X Y)
fridgie sync|drafts|watch [--json] [--after SEQ] [--snapshots]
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
  let device = JSON.parse(await readFile(devicePath, "utf8"));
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
    const all = flag("all"), json = flag("json");
    const status = option("status", all ? "all" : "open"), search = option("search", "").toLowerCase();
    const project = option("project"), context = option("context"), notes = flag("notes");
    if (!["open", "done", "archived", "trash", "all"].includes(status)) throw new Error("Invalid status");
    if (args.some((arg) => arg.startsWith("--"))) throw new Error("Unknown list option");
    // Parse options before collecting positional search terms.
    const terms = args.filter((arg) => !arg.startsWith("--")).join(" ");
    const open = displayOrder(view(device).filter((card) => !card.deleted_at && card.status === "open"));
    const items = displayOrder(view(device).filter((card) => (status === "trash" ? card.deleted_at : !card.deleted_at && (status === "all" || card.status === status)) &&
      matchesCard(card, [search, terms].filter(Boolean).join(" ")) &&
      (!project || card.projects.includes(project)) && (!context || card.contexts.includes(context)) && (!notes || card.kind === "note" || Boolean(card.body_md.trim()))))
      .map((card) => ({ ...card, display_index: open.findIndex((item) => item.id === card.id) + 1 || null }));
    if (json) console.log(JSON.stringify(items, null, 2));
    else for (const card of items) console.log(`${card.status === "open" ? "" : card.status === "archived" ? "x (archived) " : "x "}${card.display_index === null ? "--" : String(card.display_index).padStart(2, "0")} ${card.priority ? `(${card.priority})` : "   "} [${card.short_id}] ${card.title}${card.projects.map((tag) => ` +${tag}`).join("")}${card.contexts.map((tag) => ` @${tag}`).join("")}`);
    return;
  }
  let body = option("body");
  if (flag("stdin")) {
    if (body !== undefined) throw new Error("Choose --body or --stdin");
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 100000) throw new Error("Stdin body exceeds 100000 bytes; card unchanged");
      chunks.push(chunk);
    }
    body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  }
  const opId = option("op-id", randomUUID()), actor = option("actor", "user"), color = option("color"), json = flag("json"), edit = flag("edit");
  const x = option("x"), y = option("y"), confirm = flag("confirm");
  if (command === "trash" && flag("purge")) command = "purge";
  const markdown = flag("markdown");
  if (args.some((arg) => arg.startsWith("--"))) throw new Error("Unknown option");
  try { await sync(device); }
  catch { console.error("Offline or unauthorized: using saved local data; outbox retained."); }
  const items = view(device);
  const identifier = args[0];
  const current = command !== "add" && identifier ? resolveCard(items, identifier, ["restore", "purge"].includes(command), command !== "restore") : undefined;
  if (command === "show") {
    if (!current) throw new Error("Card ID missing or ambiguous");
    if (markdown && json) throw new Error("Choose --json or --markdown");
    if (json) console.log(JSON.stringify(current, null, 2));
    else if (markdown) process.stdout.write([
      "---", `id: ${current.short_id}`, `kind: ${current.kind}`, `status: ${current.status}`,
      ...(current.priority ? [`priority: ${current.priority}`] : []),
      ...(current.projects.length ? [`projects: ${current.projects.join(", ")}`] : []),
      ...(current.contexts.length ? [`contexts: ${current.contexts.join(", ")}`] : []),
      `color: ${current.color}`, `created: ${current.created_at}`, `updated: ${current.updated_at}`,
      "---", "", `# ${current.title}`, "", current.body_md,
    ].join("\n") + (current.body_md.endsWith("\n") ? "" : "\n"));
    else console.log([
      `${current.title}${current.status === "open" ? "" : " [done]"}`,
      `id ${current.id} | alias #${current.short_id} | index ${displayOrder(items.filter((item) => !item.deleted_at && item.status === "open")).findIndex((item) => item.id === current.id) + 1 || "-"}`,
      ...(current.priority ? [`priority (${current.priority})`] : []),
      ...(current.projects.length ? [`projects +${current.projects.join(" +")}`] : []),
      ...(current.contexts.length ? [`contexts @${current.contexts.join(" @")}`] : []),
      `created ${current.created_at} | updated ${current.updated_at}`,
      ...(Object.keys(current.metadata).length ? [`tags ${Object.entries(current.metadata).map(([key, value]) => `${key}:${value}`).join(" ")}`] : []),
      ...(current.body_md ? ["", current.body_md.trimEnd()] : []),
    ].join("\n"));
    return;
  }
  if (command === "note") {
    if (!identifier) throw new Error("Which note? Pass an identity or title");
    if (Number(body !== undefined) + Number(edit) !== 1) throw new Error("Pass exactly one of --body, --stdin or --edit");
    if (edit) {
      // External editors do not own the shared device file while a person types.
      await release?.(); release = undefined;
      body = await editInEditor(current?.body_md || "");
      release = await acquireDevice();
      device = JSON.parse(await readFile(devicePath, "utf8"));
    }
  } else if (edit) throw new Error("--edit is only supported for note");
  if (["done", "reopen", "depri", "trash", "restore", "purge"].includes(command) || command === "archive" && !identifier) {
    if (command === "purge" && !confirm) throw new Error("Permanent deletion requires --confirm; trash the card first");
    const batch = command === "archive" ? items.filter((item) => item.status === "done" && !item.deleted_at) :
      [...new Map(args.map((token) => {
        const item = resolveCard(items, token, ["restore", "purge"].includes(command), command !== "restore");
        if (!item) throw new Error(`No card matches ${token}`);
        return [item.id, item];
      })).values()];
    if (command !== "archive" && !batch.length) throw new Error("Which item? Pass an identity or display index");
    const operations = batch.map((item) => {
      const type = ({ done: "status", reopen: "status", archive: "status", depri: "edit", trash: "delete", restore: "restore", purge: "purge" })[command];
      const value = type === "status" ? { status: ({ done: "done", reopen: "open", archive: "archived" })[command] } :
        command === "depri" ? { title: titleSyntax({ ...item, priority: null }) } : {};
      const after = device.outbox.findLast((entry) => entry.cardId === item.id)?.id;
      const operation = parseOperation({ id: batch.length === 1 ? opId : randomUUID(), cardId: item.id, base: item.rev, type, value, actor, ...(after ? { after } : {}) });
      const result = applyOperation(item, operation, new Date().toISOString(), items.length);
      if (!result.ok) throw new Error(result.error);
      return operation;
    });
    device.outbox.push(...operations); // Whole batch resolves and validates before any local mutation.
    await finishMutation(device, operations.map((op) => op.cardId), json);
    return;
  }
  let type, cardId, base, value;
  if (command === "add" || command === "note" && !current) {
    type = "create"; cardId = randomUUID(); base = 0; value = { title: args.join(" "), body_md: body || "", kind: command === "note" ? "note" : "todo", ...(color ? { color } : {}) };
  } else {
    if (!current) throw new Error("Card ID missing or ambiguous");
    cardId = current.id; base = current.rev;
    if (command === "edit") { type = "edit"; value = { title: args.slice(1).join(" "), ...(body !== undefined ? { body_md: body } : {}) }; }
    else if (command === "note") { type = "edit"; value = { title: titleSyntax(current), body_md: body }; }
    else if (command === "priority") {
      const priority = args[1] === "none" ? null : args[1]?.trim().toUpperCase();
      if (priority !== null && !/^[A-Z]$/.test(priority || "")) throw new Error("Priority must be A-Z or none");
      type = "edit"; value = { title: titleSyntax({ ...current, priority }) };
    }
    else if (["append", "prepend", "replace"].includes(command)) {
      const text = args.slice(1).join(" ");
      const raw = command === "replace" ? text : command === "append" ? `${current.title} ${text}` : `${text} ${current.title}`;
      const parsed = parseTitle(raw);
      // Native CLI set_title replaces only explicitly provided tag sets. Its
      // editor uses authoritative sets instead; do not conflate the two paths.
      type = "edit"; value = { title: titleSyntax({ ...current, ...parsed,
        priority: parsed.priority || current.priority,
        projects: parsed.projects.length ? parsed.projects : current.projects,
        contexts: parsed.contexts.length ? parsed.contexts : current.contexts,
      }) };
    }
    else if (command === "move") { type = "move"; value = { pos_x: Number(x ?? args[1]), pos_y: Number(y ?? args[2]), ...(color ? { color } : {}) }; }
    else if (command === "archive") { type = "status"; value = { status: "archived" }; }
    else throw new Error("Unknown command. Run fridgie help.");
  }
  const after = device.outbox.findLast((entry) => entry.cardId === cardId)?.id;
  const operation = parseOperation({ id: opId, cardId, base, type, value, actor, ...(after ? { after } : {}) });
  validateOperationSize(operation);
  const result = applyOperation(current, operation, new Date().toISOString(), items.length);
  if (!result.ok) throw new Error(result.error);
  device.outbox.push(operation);
  await finishMutation(device, [cardId], json);
}
async function finishMutation(device, cardIds, json) {
  await saveDevice(device); // durable before network; explicit sync retries it.
  const draftsBefore = device.drafts.length;
  try {
    await sync(device);
    if (device.drafts.length > draftsBefore) {
      console.error("Conflict retained as a draft; server card was not overwritten. Run fridgie drafts.");
      process.exitCode = 2;
    } else if (json) printCards();
    else console.log(`Saved ${cardIds.length} card(s).`);
  }
  catch { console.error("Saved locally. Run fridgie sync to retry."); if (json) printCards(); }
  function printCards() {
    const items = view(device);
    const cards = cardIds.map((id) => items.find((card) => card.id === id) || { purged: id });
    console.log(JSON.stringify(cardIds.length === 1 ? cards[0] : cards, null, 2));
  }
}
async function editInEditor(initial) {
  const directory = await mkdtemp(path.join(tmpdir(), "fridgie-note-"));
  const file = path.join(directory, "note.md");
  try {
    await chmod(directory, 0o700);
    await writeFile(file, initial, { mode: 0o600, flag: "wx" });
    // Treat VISUAL/EDITOR as one executable, never shell-evaluate configuration.
    const child = spawn(process.env.VISUAL || process.env.EDITOR || "vi", [file], { stdio: ["inherit", "inherit", "inherit"] });
    let canceled, timer;
    function interrupt(signal) {
      canceled = signal;
      child.kill(signal);
      timer ||= setTimeout(() => child.kill("SIGKILL"), 1000);
    }
    const onInt = () => interrupt("SIGINT"), onTerm = () => interrupt("SIGTERM");
    process.on("SIGINT", onInt);
    process.on("SIGTERM", onTerm);
    try {
      const [code, signal] = await once(child, "exit");
      if (canceled || code !== 0) throw new Error(`Editor canceled or failed (${canceled || signal || code}); card unchanged`);
    } finally {
      clearTimeout(timer);
      process.off("SIGINT", onInt);
      process.off("SIGTERM", onTerm);
    }
    if ((await stat(file)).size > 100000) throw new Error("Editor body exceeds 100000 bytes; card unchanged");
    return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file));
  } finally { await rm(directory, { recursive: true, force: true }); }
}
let release;
try {
  if (!["help", "init", "migrate-board", "watch"].includes(command)) release = await acquireDevice();
  await run();
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { await release?.(); }
