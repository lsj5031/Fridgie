import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";
const runtime = await localRuntime("editor", 18792);
const evidence = path.join(root, "docs/artifacts", `editor-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const checks = [], errors = [];
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const response = await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { Authorization: "Bearer exchange", "Content-Type": "application/json" }, body: JSON.stringify({ key: runtime.key }) });
const { token } = await response.json();
const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
const board = async () => (await (await api("board")).json()).items;
const send = (type, cardId, base, value = {}) => api("operations", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), type, cardId, base, value }) });
async function waitFor(fn) {
  for (let i = 0; i < 150; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("Observable editor condition timed out");
}
async function local(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("fridgie-v1", 1);
    request.onsuccess = () => {
      const db = request.result, read = db.transaction("state").objectStore("state").get("board");
      read.onsuccess = () => { resolve(read.result); db.close(); };
      read.onerror = () => reject(read.error);
    };
  }));
}
async function editCard(page, name) {
  await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("dialog", { name: "Card details" }).getByRole("button", { name: "Edit", exact: true }).click();
}
async function leaveEditor(page) {
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Edit card" }).waitFor({ state: "detached" });
  const detail = page.getByRole("dialog", { name: "Card details" });
  if (await detail.count()) await detail.getByRole("button", { name: "Close details" }).click();
}
let release, page;
try {
  for (const id of ["owner-a", "owner-b"]) assert.equal((await send("create", id, 0, { title: id, body_md: "Original body" })).status, 200);
  page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${runtime.base}/#key=${runtime.key}`).catch(() => { throw new Error("Local navigation failed"); });
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  await page.locator(".card-index>summary").click();
  await editCard(page, "owner-a");
  await page.locator("[name=body]").fill("Autosaved without pressing Save.");
  await waitFor(async () => (await board()).find((card) => card.id === "owner-a").body_md === "Autosaved without pressing Save.");
  assert.equal(await page.getByRole("dialog", { name: "Edit card" }).count(), 1);
  await page.screenshot({ path: path.join(evidence, "autosaved-editor.png"), fullPage: true });
  pass("380ms autosave persists through real API while editor remains open");
  await leaveEditor(page);
  await page.frameLocator("iframe[title='Free paper board']").locator("#stage").dblclick({ position: { x: 1000, y: 400 } });
  await page.getByRole("dialog", { name: "New card" }).waitFor();
  await page.locator("[name=title]").fill("Positioned autosave owner");
  await page.locator("[name=body]").fill("Created at a free-board position.");
  await waitFor(async () => (await board()).some((card) => card.title === "Positioned autosave owner"));
  const placed = (await board()).find((card) => card.title === "Positioned autosave owner");
  await page.locator("[name=body]").fill("Later content must not become a placement edit.");
  await leaveEditor(page);
  await waitFor(async () => (await board()).find((card) => card.id === placed.id).body_md === "Later content must not become a placement edit.");
  const placedAgain = (await board()).find((card) => card.id === placed.id);
  assert.equal(placedAgain.pos_x, placed.pos_x); assert.equal(placedAgain.pos_y, placed.pos_y);
  await editCard(page, "owner-a");
  pass("Free-board positioned creation autosaves repeatedly without mixing create-only placement fields into later content edits");
  let blocked = false;
  await page.route("**/api/operations", async (route) => {
    if (!blocked) {
      blocked = true;
      await new Promise((resolve) => { release = resolve; });
    }
    await route.continue();
  });
  await page.locator("[name=body]").fill("First delayed save.");
  await waitFor(() => blocked);
  await page.locator("[name=body]").fill("Newer typing while first save is pending.");
  await waitFor(async () => (await local(page)).outbox.length === 2);
  let state = await local(page);
  assert.equal(state.outbox[1].after, state.outbox[0].id);
  assert.ok(state.outbox[1].base > state.outbox[0].base);
  const current = (await board()).find((card) => card.id === "owner-a");
  await send("edit", current.id, current.rev, { title: current.title, body_md: "Concurrent server body must survive." });
  await leaveEditor(page);
  await editCard(page, "owner-b");
  await page.locator("[name=body]").fill("Different owner draft.");
  release(); release = undefined;
  await waitFor(async () => (await board()).find((card) => card.id === "owner-b").body_md === "Different owner draft.");
  await waitFor(async () => (await local(page)).drafts.length === 2);
  assert.equal((await board()).find((card) => card.id === "owner-a").body_md, "Concurrent server body must survive.");
  assert.equal(await page.locator("[name=body]").inputValue(), "Different owner draft.");
  state = await local(page);
  assert.deepEqual(state.drafts.map((draft) => draft.error), ["conflict", "predecessor-failed"]);
  assert.equal(state.drafts[1].operation.value.body_md, "Newer typing while first save is pending.");
  pass("Continued typing forms causal revision chain; failed predecessor cannot overwrite matching remote revision; delayed ack cannot clear another owner");
  await leaveEditor(page);
  await context.setOffline(true);
  await editCard(page, "owner-b");
  await page.locator("[name=body]").fill("Offline generation one.");
  await waitFor(async () => (await local(page)).outbox.length === 1);
  await page.locator("[name=body]").fill("Offline generation two is the final body.");
  await waitFor(async () => (await local(page)).outbox.length === 2);
  await leaveEditor(page);
  await context.setOffline(false);
  await page.reload();
  await waitFor(async () => (await board()).find((card) => card.id === "owner-b").body_md === "Offline generation two is the final body.");
  await waitFor(async () => (await local(page)).outbox.length === 0);
  pass("Multiple offline autosaves survive close/reload, then replay in order with exact final body");
  assert.equal(await page.locator(".card-index").evaluate((element) => element.open), true, "Card index disclosure persists across reload");
  await editCard(page, "owner-a");
  await page.locator("[name=title]").fill("");
  await page.locator("[name=body]").fill("Invalid title draft must remain recoverable.");
  await page.keyboard.press("Escape");
  await page.getByText("Leave without saving a card?", { exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 1);
  await waitFor(async () => Object.values((await local(page)).editors || {}).some((draft) => draft.value.body_md === "Invalid title draft must remain recoverable."));
  await page.screenshot({ path: path.join(evidence, "dirty-close-choice.png"), fullPage: true });
  await page.getByRole("button", { name: "Keep draft & leave", exact: true }).click();
  await page.getByRole("dialog", { name: "Card details" }).getByRole("button", { name: "Close details" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  page.on("dialog", (dialog) => dialog.accept());
  await page.reload();
  await page.getByRole("region", { name: "Unsaved editor drafts" }).waitFor();
  await page.getByRole("button", { name: "Recover in editor" }).click();
  assert.equal(await page.locator("[name=body]").inputValue(), "Invalid title draft must remain recoverable.");
  await page.locator("[name=title]").fill("Recovered owner-a");
  await page.keyboard.press("Escape");
  await waitFor(async () => (await board()).find((card) => card.id === "owner-a").body_md === "Invalid title draft must remain recoverable.");
  pass("Dirty invalid close offers deliberate leave with durable owner-bound draft; reload recovery retains exact text");
  assert.deepEqual(errors, []);
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ passed: true, checks, errors, level: "rendered synthetic; real API/IndexedDB; delayed transport" }, null, 2));
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, "failure.png"), fullPage: true }).catch(() => {});
    await writeFile(path.join(evidence, "local-failure.json"), JSON.stringify(await local(page), null, 2)).catch(() => {});
  }
  await writeFile(path.join(evidence, "failure.json"), JSON.stringify({ error: error.message, checks, errors }, null, 2));
  throw error;
} finally {
  release?.();
  await browser.close();
  await runtime.stop();
}
