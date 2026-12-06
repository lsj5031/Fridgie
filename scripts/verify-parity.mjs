import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";
const runtime = await localRuntime("parity", 18793);
const evidence = path.join(root, "docs/artifacts", `parity-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const checks = [], errors = [];
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const response = await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { Authorization: "Bearer exchange", "Content-Type": "application/json" }, body: JSON.stringify({ key: runtime.key }) });
const { token } = await response.json();
const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
const snapshot = async () => (await (await api("board")).json());
const board = async () => (await snapshot()).items;
const operation = (type, cardId, base, value = {}) => ({ id: crypto.randomUUID(), type, cardId, base, value });
const send = (op) => api("operations", { method: "POST", body: JSON.stringify(op) });
async function waitFor(fn) {
  for (let i = 0; i < 150; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("Observable parity condition timed out");
}
let page;
try {
  const creates = {};
  for (const id of ["alpha", "beta", "finished", "archived", "discarded"]) {
    creates[id] = operation("create", id, 0, { title: `${id} +home @desk`, body_md: id === "beta" ? "Purge this exact private test body." : "Searchable notes", kind: "todo" });
    assert.equal((await send(creates[id])).status, 200);
  }
  await send(operation("status", "finished", 1, { status: "done" }));
  await send(operation("status", "archived", 1, { status: "archived" }));
  await send(operation("delete", "discarded", 1));
  const beforeUpgrade = await board();
  await runtime.stop();
  for (const file of (await readdir(path.join(runtime.project, "state"), { recursive: true })).filter((name) => name.endsWith(".sqlite"))) {
    const db = new DatabaseSync(path.join(runtime.project, "state", file));
    try {
      if (!db.prepare("SELECT name FROM sqlite_master WHERE name='schema_version'").all().length) continue;
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM purged").get().n, 0);
      // Exact previous schema: only the empty v2 table/version are removed.
      db.exec("BEGIN; DROP TABLE purged; DELETE FROM schema_version; INSERT INTO schema_version VALUES (1); COMMIT;");
    } finally { db.close(); }
  }
  await runtime.start();
  assert.deepEqual(await board(), beforeUpgrade);
  assert.equal((await send(creates.alpha)).status, 200);
  pass("Actual persisted schema-1 fixture upgrades additively to schema 3 with exact cards, sessions and dedup receipts retained");
  page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${runtime.base}/#key=${runtime.key}`).catch(() => { throw new Error("Local navigation failed"); });
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  await page.keyboard.press("Meta+k");
  await page.locator("[name=search]").fill("archived");
  await page.locator(".card-list .card-open").filter({ hasText: "archived" }).waitFor();
  assert.equal(await page.locator(".card-list .card-open").filter({ hasText: "discarded" }).count(), 0);
  await page.screenshot({ path: path.join(evidence, "global-archived-search.png"), fullPage: true });
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Card details" }).getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("dialog", { name: "Edit card" }).waitFor();
  assert.equal((await board()).find((card) => card.id === "archived").status, "archived");
  await page.locator("[name=body]").fill("Dirty archived owner saved before board navigation.");
  await page.keyboard.press("Meta+1");
  await waitFor(async () => (await board()).find((card) => card.id === "archived").body_md === "Dirty archived owner saved before board navigation.");
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal((await board()).find((card) => card.id === "archived").status, "archived");
  pass("Global palette selects archived card without reopening it; dirty Cmd-1 saves its owner before returning to Pending");
  const done = (await board()).find((card) => card.id === "finished");
  await page.keyboard.press("Meta+k");
  await page.locator("[name=search]").fill("#" + done.short_id);
  await page.locator("[name=search]").dispatchEvent("compositionstart");
  await page.locator("[name=search]").dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.locator("[name=search]").dispatchEvent("compositionend");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Card details" }).getByRole("button", { name: "Edit", exact: true }).click();
  assert.equal(await page.locator("[name=title]").inputValue(), "finished +home @desk");
  await page.keyboard.press("Meta+Shift+p");
  assert.equal(await page.getByRole("button", { name: "Preview", exact: true }).getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Meta+Shift+p");
  await page.keyboard.press("Meta+1");
  assert.equal((await board()).find((card) => card.id === "finished").status, "done");
  pass("Short-ID global search, wrapping arrows and IME-safe Enter retain Done status; preview shortcut works in editor");
  const camera = () => page.frameLocator("iframe[title='Free paper board']").locator("body").evaluate(() => window.Board.stats());
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await waitFor(async () => (await camera()).notes === 2);
  await page.frameLocator("iframe[title='Free paper board']").locator("body").evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.locator(".desktop iframe").focus();
  const beforeCamera = await camera();
  assert.equal(beforeCamera.zoom, 1);
  await page.keyboard.press("Meta+Alt+ArrowRight");
  await waitFor(async () => (await camera()).pan.x === beforeCamera.pan.x + 96);
  await page.keyboard.press("Meta+Alt+=");
  await waitFor(async () => (await camera()).zoom === 1.25);
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await waitFor(async () => (await camera()).zoom === 1.5);
  await page.getByRole("button", { name: "Reset view", exact: true }).click();
  await waitFor(async () => (await camera()).zoom === 1);
  await page.keyboard.press("Meta+Alt+0");
  await waitFor(async () => (await camera()).zoom === 1);
  await page.keyboard.press("Meta+Shift+f");
  await page.waitForFunction(() => document.activeElement === document.querySelector("nav button"));
  await page.keyboard.press("Meta+Alt+ArrowDown");
  await page.waitForFunction(() => [...document.querySelectorAll(".filters button")].find((button) => button.textContent === "Done")?.getAttribute("aria-pressed") === "true");
  pass("Focused iframe forwards native camera/filter shortcuts; exact 96px pan, fixed zoom stops, visible Reset view and filter focus are observable");
  await page.getByRole("button", { name: "Pending", exact: true }).click();
  await page.locator(".more-filters>summary").click();
  await page.getByRole("combobox", { name: "Project or context filter" }).selectOption("project:home");
  await page.locator(".card-index>summary").click();
  assert.equal(await page.locator(".index-row").count(), 2);
  await page.getByRole("combobox", { name: "Project or context filter" }).selectOption("");
  const row = (name) => page.locator(".index-row").filter({ has: page.getByRole("button", { name, exact: true }) });
  await row("alpha").getByRole("button", { name: "Mark complete", exact: true }).click();
  await row("beta").locator(".card-more>summary").click();
  await row("beta").getByRole("button", { name: "Move to Trash", exact: true }).click();
  await waitFor(async () => (await board()).find((card) => card.id === "alpha").status === "done" && (await board()).find((card) => card.id === "beta").deleted_at);
  await page.locator(".undo").getByRole("button", { name: /^Undo / }).click();
  await waitFor(async () => !(await board()).find((card) => card.id === "beta").deleted_at);
  await page.getByRole("navigation").getByRole("button", { name: "Done", exact: true }).click();
  await row("alpha").getByRole("button", { name: "Return to pending", exact: true }).click();
  await waitFor(async () => (await board()).find((card) => card.id === "alpha").status === "open");
  await page.getByRole("navigation").getByRole("button", { name: "Pending", exact: true }).click();
  await page.screenshot({ path: path.join(evidence, "last-action-recovery.png"), fullPage: true });
  pass("Project/context counts agree; persistent last-action Undo restores deletion; Done/Reopen recovers the superseded completion");
  const staleContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const stale = await staleContext.newPage();
  await stale.goto(`${runtime.base}/#key=${runtime.key}`).catch(() => { throw new Error("Local second-client navigation failed"); });
  await stale.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  await stale.locator(".card-index>summary").click();
  await staleContext.setOffline(true);
  await stale.getByRole("button", { name: "beta", exact: true }).click();
  await stale.getByRole("dialog", { name: "Card details" }).getByRole("button", { name: "Edit", exact: true }).click();
  await stale.locator("[name=body]").fill("My stale offline draft is not silently lost.");
  await stale.keyboard.press("Escape");
  await stale.getByRole("button", { name: "Close details", exact: true }).click();
  await row("beta").locator(".card-more>summary").click();
  await row("beta").getByRole("button", { name: "Move to Trash", exact: true }).click();
  await page.locator(".app-more>summary").click();
  await page.locator(".app-more").getByRole("button", { name: "Trash", exact: true }).click();
  await row("beta").locator(".card-more>summary").click();
  await row("beta").getByRole("button", { name: "Delete forever", exact: true }).click();
  await row("beta").getByRole("button", { name: "Keep in Trash", exact: true }).click();
  assert.ok((await board()).find((card) => card.id === "beta").deleted_at);
  await row("beta").getByRole("button", { name: "Delete forever", exact: true }).click();
  await page.screenshot({ path: path.join(evidence, "purge-confirmation.png"), fullPage: true });
  await row("beta").getByRole("button", { name: "Confirm delete forever", exact: true }).click();
  await waitFor(async () => !(await board()).some((card) => card.id === "beta"));
  await waitFor(async () => await page.getByRole("button", { name: "beta", exact: true }).count() === 0);
  const marker = (await snapshot()).purged.find((entry) => entry.id === "beta");
  assert.ok(marker.rev > 1);
  await staleContext.setOffline(false);
  await stale.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  await stale.getByRole("button", { name: /saved conflict drafts/ }).waitFor();
  assert.equal(await stale.getByRole("button", { name: "beta", exact: true }).count(), 0);
  await stale.screenshot({ path: path.join(evidence, "purged-offline-client-recovery.png"), fullPage: true });
  await staleContext.close();
  pass("Previously offline browser drops purged cached card on reconnect; its stale edit remains a conflict draft rather than resurrecting content");
  for (const op of [creates.beta, operation("create", "beta", 0, { title: "Cannot recreate" }), operation("edit", "beta", marker.rev, { title: "Cannot edit", body_md: "stale" }), operation("restore", "beta", marker.rev)]) {
    assert.equal((await send(op)).status, 409);
  }
  const importResponse = await api("import", { method: "POST", body: JSON.stringify({ schema: 1, items: [{ ...(await board())[0], id: "beta" }] }) });
  assert.equal(importResponse.status, 409);
  const exported = await (await api("export")).json();
  assert.ok(!exported.items.some((card) => card.id === "beta"));
  pass("Confirmed purge removes content and all stale create/edit/restore/import paths reject; canonical export excludes purged card");
  await runtime.stop();
  const files = await readdir(path.join(runtime.project, "state"), { recursive: true });
  let checked = false;
  for (const file of files.filter((name) => name.endsWith(".sqlite"))) {
    const db = new DatabaseSync(path.join(runtime.project, "state", file), { readOnly: true });
    try {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE name='operations'").all();
      if (!tables.length) continue;
      const receipts = db.prepare("SELECT payload,response FROM operations").all();
      assert.ok(!JSON.stringify(receipts).includes("Purge this exact private test body."));
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM items WHERE id='beta'").get().n, 0);
      assert.equal(db.prepare("SELECT version FROM schema_version").get().version, 3);
      checked = true;
    } finally { db.close(); }
  }
  assert.ok(checked, "Inspected real persisted synthetic SQLite, not just HTTP response");
  await runtime.start();
  assert.ok((await snapshot()).purged.some((entry) => entry.id === "beta"));
  assert.equal((await send(operation("restore", "beta", marker.rev))).status, 409);
  pass("Whole-process restart preserves purged-ID protection; actual SQLite active rows and historical receipts no longer contain removed body");
  assert.deepEqual(errors, []);
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ passed: true, checks, errors, input: "synthetic keyboard/mouse; real Chrome/WebGL/Worker/SQLite" }, null, 2));
} catch (error) {
  await page?.screenshot({ path: path.join(evidence, "failure.png"), fullPage: true }).catch(() => {});
  await writeFile(path.join(evidence, "failure.json"), JSON.stringify({ error: error.message, checks, errors }, null, 2));
  throw error;
} finally { await browser.close(); await runtime.stop(); }
