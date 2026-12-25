import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";

const evidence = process.env.FRIDGIE_INTERACTIONS_EVIDENCE || path.join(root, "docs/artifacts", `interactions-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const runtime = await localRuntime("interactions", 18810);
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const checks = [], errors = [], receipts = [];
let result = "failed", failure, release;
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const wait = async (fn) => {
  for (let i = 0; i < 150; i++) { if (await fn()) return; await new Promise((resolve) => setTimeout(resolve, 50)); }
  throw new Error("Interaction condition timed out");
};
// A native modal blocks the page without setting the inert property, so test
// the behavior: a background control cannot take focus while a dialog is open.
const backgroundBlocked = (page, blocked = true) => page.evaluate((blocked) => {
  const live = document.activeElement, background = document.querySelector(".board-content .connection");
  background.focus();
  const actual = document.activeElement !== background;
  if (live instanceof HTMLElement) live.focus();
  return actual === blocked;
}, blocked);
try {
  const exchange = await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { Authorization: "Bearer exchange", "Content-Type": "application/json" }, body: JSON.stringify({ key: runtime.key }) });
  const { token } = await exchange.json();
  const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  const board = async () => (await (await api("board")).json()).items;
  async function send(type, cardId, value = {}) {
    const card = (await board()).find((card) => card.id === cardId);
    const response = await api("operations", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), type, cardId, base: card?.rev || 0, value }) });
    assert.equal(response.status, 200);
  }
  for (const [id, title] of [["open-a", "Buy milk"], ["open-b", "Water herbs"], ["done-a", "Clean windows"], ["done-b", "Book dentist"], ["archive", "Weekend ideas"], ["trash", "Old list"]]) {
    await send("create", id, { title: `${title} +home @weekend due:later`, body_md: "[Local reading link](#reading-link)\n\nA synthetic household note.\n\n" + Array(12).fill("Read all the details without losing your place.").join("\n\n"), pos_x: 100 + (await board()).length * 300, pos_y: 120 });
  }
  await send("status", "done-a", { status: "done" }); await send("status", "done-b", { status: "done" });
  await send("status", "archive", { status: "archived" }); await send("delete", "trash");
  const original = await board();
  async function device(width, height, touch = false, record = false, configure) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: "block",
      recordVideo: record ? { dir: path.join(evidence, "recordings"), size: { width, height } } : undefined });
    assert.equal((await context.request.post(`${runtime.base}/api/session`, { headers: { Origin: runtime.base }, data: { key: runtime.key } })).status(), 200);
    const page = await context.newPage(); page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    await configure?.(page);
    await page.goto(runtime.base);
    await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
    return { context, page };
  }
  const { context, page } = await device(390, 844, true, true);
  const shot = async (name, target = page) => {
    await target.screenshot({ path: path.join(evidence, `${name}.png`), fullPage: false });
    if (process.env.FRIDGIE_CAPTURE === "1") await target.waitForTimeout(2000);
  };
  const nav = (name) => page.getByRole("navigation").getByRole("button", { name, exact: true });
  const row = (id, target = page) => target.locator(`.index-row[data-id="${id}"]`);
  const top = (text) => page.waitForFunction((text) => document.querySelector(".review-card h1")?.textContent === text, text);
  const more = async (target = page) => { await target.locator(".app-more>summary").click(); };
  const local = (target = page) => target.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open("fridgie-v1", 1); req.onsuccess = () => {
      const db = req.result, read = db.transaction("state").objectStore("state").get("board");
      read.onsuccess = () => { resolve(read.result); db.close(); };
    };
  }));
  await page.getByLabel("Sort cards").selectOption("oldest");
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  await top("Buy milk"); await shot("01-mobile-pending");
  const detailsButton = page.getByRole("button", { name: "Details", exact: true });
  await detailsButton.focus(); await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Card details" }).waitFor();
  assert.ok(await page.getByRole("dialog").getByRole("button", { name: "Mark complete", exact: true }).isVisible());
  await page.keyboard.press("Shift+Tab");
  const detailMenu = page.getByRole("dialog").locator(".card-more>summary");
  assert.equal(await detailMenu.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press("Enter"); await page.keyboard.press("Tab");
  assert.equal(await page.getByRole("dialog").getByRole("button", { name: "Archive", exact: true }).evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  assert.equal(await detailsButton.evaluate((el) => el === document.activeElement), true);
  const cdp = await context.newCDPSession(page);
  const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const b = await page.locator(".card-reading h1").boundingBox();
  const start = { x: b.x + 24, y: b.y + 12, id: 1 };
  await touch("touchStart", [start]);
  for (let i = 1; i <= 8; i++) { await touch("touchMove", [{ ...start, x: start.x + i * 14 }]); await page.waitForTimeout(25); }
  assert.equal(await page.locator(".review-surface").getAttribute("data-phase"), "tear");
  assert.deepEqual(await board(), original);
  await shot("02-body-drag-held");
  await touch("touchEnd", []);
  await wait(async () => (await board()).find((card) => card.id === "open-a").status === "done");
  await page.getByRole("button", { name: "Undo complete", exact: true }).click();
  await top("Buy milk");
  pass("Mobile Pending retains trusted BODY tear with no held write and contextual guarded Undo");
  await detailsButton.click();
  const actionDetail = page.getByRole("dialog", { name: "Card details" });
  const actionNode = await actionDetail.elementHandle();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    window.restoreInteractionStorage = () => { IDBObjectStore.prototype.put = put; };
    IDBObjectStore.prototype.put = function () { throw new DOMException("Synthetic quota", "QuotaExceededError"); };
  });
  await actionDetail.getByRole("button", { name: "Mark complete", exact: true }).click();
  await actionDetail.getByRole("alert").filter({ hasText: "Could not save on this device" }).waitFor();
  assert.equal((await board()).find((card) => card.id === "open-a").status, "open");
  assert.equal(await actionDetail.getByRole("status").count(), 0);
  await page.evaluate(() => window.restoreInteractionStorage());
  await actionDetail.getByRole("button", { name: "Mark complete", exact: true }).click();
  await wait(async () => (await board()).find((card) => card.id === "open-a").status === "done");
  await actionDetail.getByRole("status").filter({ hasText: "Completed “Buy milk”" }).scrollIntoViewIfNeeded();
  await shot("02b-detail-complete-feedback");
  await actionDetail.getByRole("button", { name: "Return to pending", exact: true }).click();
  await wait(async () => (await board()).find((card) => card.id === "open-a").status === "open");
  await actionDetail.getByRole("status").filter({ hasText: "Returned “Buy milk” to pending" }).waitFor();
  assert.deepEqual(await actionNode.evaluate((el) => ({ connected: el.isConnected, active: document.activeElement?.tagName, inside: el.contains(document.activeElement) })), { connected: true, active: "BUTTON", inside: true });
  await page.keyboard.press("Escape");
  pass("Detail status actions save through the guarded path; success and retryable local-storage errors are announced inside the modal without false success");

  await nav("Done").click(); await page.reload();
  await page.locator(".connection").filter({ hasText: "online" }).waitFor();
  assert.equal(await page.locator(".desktop iframe").count(), 0);
  assert.equal(await page.locator(".card-index").count(), 0);
  assert.ok(await row("done-a").getByRole("button", { name: "Return to pending", exact: true }).isVisible());
  await shot("03-done-after-reload-direct-return");
  await page.route("**/api/operations", async (route) => {
    await new Promise((resolve) => { release = resolve; }); await route.continue();
  });
  await row("done-a").getByRole("button", { name: "Return to pending", exact: true }).click();
  await wait(() => Boolean(release));
  const otherControl = row("done-b").locator(".card-open");
  await otherControl.focus();
  const controlNode = await otherControl.elementHandle();
  release(); release = undefined;
  await wait(async () => (await board()).find((card) => card.id === "done-a").status === "open");
  await wait(async () => !(await local()).outbox.length);
  assert.equal(await controlNode.evaluate((el) => el.isConnected && el === document.activeElement), true);
  await page.unroute("**/api/operations");
  assert.match(await page.locator(".undo").innerText(), /Returned “Clean windows” to pending/);
  assert.ok(await page.getByRole("button", { name: "Undo return to pending", exact: true }).isVisible());
  await shot("04-returned-to-pending-feedback");
  await page.getByRole("button", { name: "Undo return to pending", exact: true }).click();
  await wait(async () => (await board()).find((card) => card.id === "done-a").status === "done");
  pass("Done is a readable scrollable list after reload, with directly visible Return to pending and explicit inverse feedback");

  let offline = true;
  await page.route("**/api/**", (route) => offline ? route.abort("internetdisconnected") : route.continue());
  await row("done-b").getByRole("button", { name: "Return to pending", exact: true }).click();
  await wait(async () => (await local()).outbox.length === 1);
  assert.equal((await board()).find((card) => card.id === "done-b").status, "done");
  await shot("05-offline-return-saved");
  await page.reload();
  await wait(async () => (await local()).outbox.length === 1);
  await nav("Pending").click();
  assert.equal(await page.getByLabel("Sort cards").inputValue(), "oldest");
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  await wait(async () => await page.locator(".view-count").innerText() === "3 to review");
  offline = false; await page.locator(".connection").click();
  await wait(async () => (await local()).outbox.length === 0);
  assert.equal((await board()).find((card) => card.id === "done-b").status, "open");
  receipts.push({ point: "offline-return-reload-reconnect", card: (await board()).find((card) => card.id === "done-b"), outbox: [] });
  await page.unroute("**/api/**");
  pass("Offline Return to pending survives reload in the durable outbox and drains once without losing review eligibility");

  await nav("Done").click();
  const opener = row("done-a").getByRole("button", { name: "Clean windows", exact: true });
  await opener.focus(); await page.keyboard.press("Enter");
  const detail = page.getByRole("dialog", { name: "Card details", exact: true });
  await detail.waitFor();
  assert.equal(await backgroundBlocked(page), true);
  assert.ok(await detail.getByRole("button", { name: "Return to pending", exact: true }).isVisible());
  await shot("05b-mobile-full-read-details");
  await detail.getByRole("link", { name: "Local reading link", exact: true }).focus(); await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => location.hash), "#reading-link");
  await detail.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("dialog", { name: "Edit card", exact: true }).waitFor();
  assert.equal(await backgroundBlocked(page), true);
  assert.equal(await page.locator("[name=title]").evaluate((el) => el === document.activeElement), true);
  await shot("05c-mobile-editor");
  await page.locator("[name=body]").fill("Edited synthetic note with a [working link](#edited).");
  await page.keyboard.press("Escape");
  await detail.waitFor();
  assert.equal(await backgroundBlocked(page), true);
  await wait(async () => await detail.getByRole("button", { name: "Edit", exact: true }).evaluate((el) => el === document.activeElement));
  await wait(async () => (await board()).find((card) => card.id === "done-a").body_md.startsWith("Edited synthetic"));
  await page.keyboard.press("Escape");
  assert.equal(await opener.evaluate((el) => el === document.activeElement), true);
  assert.equal(await backgroundBlocked(page, false), true);
  pass("Shared read/detail → Edit → Escape flushes the owned draft, returns focus to Edit, then back to the original card; Markdown links work");

  let held = false;
  await page.route("**/api/operations", async (route) => {
    if (!held) { held = true; await new Promise((resolve) => { release = resolve; }); }
    await route.continue();
  });
  await row("done-a").locator(".card-open").click();
  await detail.getByRole("button", { name: "Return to pending", exact: true }).click();
  await wait(() => Boolean(release));
  await send("edit", "done-a", { title: "Clean windows", body_md: "A newer shared edit must survive." });
  release(); release = undefined;
  await wait(async () => (await local()).drafts.length === 1);
  await detail.getByRole("status").filter({ hasText: "could not be shared" }).waitFor();
  assert.equal((await board()).find((card) => card.id === "done-a").status, "done");
  assert.equal((await board()).find((card) => card.id === "done-a").body_md, "A newer shared edit must survive.");
  await page.keyboard.press("Escape");
  await page.unroute("**/api/operations");
  pass("A concurrent newer revision rejects Return to pending, keeps the conflict draft and announces that nothing was overwritten");

  const search = page.getByRole("searchbox", { name: "Search cards", exact: true });
  assert.equal(await page.getByRole("searchbox").count(), 1);
  assert.equal(await page.getByRole("button", { name: "Find any card", exact: true }).count(), 0);
  await search.fill("Buy milk");
  await page.getByText("No cards match this search.", { exact: true }).waitFor();
  await page.keyboard.press("Meta+k");
  assert.equal(await search.evaluate((el) => el === document.activeElement), true);
  assert.equal(await page.getByLabel("Search scope", { exact: true }).inputValue(), "all");
  await row("open-a").waitFor();
  await search.fill("household");
  const matches = await page.locator(".card-list .saved-card").evaluateAll((rows) => rows.map((row) => row.dataset.id));
  assert.ok(matches.length > 1);
  assert.equal(await page.locator(".card-list .card-open[aria-current=true]").count(), 0);
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator(".card-list .card-open[aria-current=true]").locator("..").getAttribute("data-id"), matches[0]);
  await page.keyboard.press("ArrowUp");
  assert.equal(await page.locator(".card-list .card-open[aria-current=true]").locator("..").getAttribute("data-id"), matches.at(-1));
  await search.fill(""); await search.fill("household"); await page.keyboard.press("ArrowUp");
  assert.equal(await page.locator(".card-list .card-open[aria-current=true]").locator("..").getAttribute("data-id"), matches.at(-1));
  const archive = (await board()).find((card) => card.id === "archive");
  await search.fill(`#${archive.short_id}`);
  await row("archive").waitFor();
  assert.equal(await page.locator(".card-list .index-row").count(), 1);
  await search.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
  await detail.waitFor(); assert.ok(await detail.getByRole("button", { name: "Return to pending", exact: true }).isVisible());
  assert.equal((await board()).find((card) => card.id === "archive").status, "archived");
  await shot("06-global-search-shared-detail");
  await page.keyboard.press("Escape");
  assert.equal(await search.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press("Escape");
  assert.equal(await page.getByLabel("Search scope", { exact: true }).inputValue(), "view");
  await search.fill("");
  pass("One search entry preserves current-view filtering and accessible Cmd-K global #identity search, keyboard selection, IME safety, scope return and archived status");

  await more(); await page.locator(".app-more").getByRole("button", { name: "Trash", exact: true }).click();
  await row("trash").waitFor();
  assert.equal(await page.locator("iframe").count(), 0);
  await shot("07-mobile-trash-direct-restore");
  await row("trash").getByRole("button", { name: "Restore card", exact: true }).click();
  await wait(async () => !(await board()).find((card) => card.id === "trash").deleted_at);
  await page.getByRole("button", { name: "Undo restore", exact: true }).click();
  await wait(async () => Boolean((await board()).find((card) => card.id === "trash").deleted_at));
  await more(); await page.locator(".app-more").getByRole("button", { name: "Share board", exact: true }).click();
  await page.getByRole("button", { name: "Close sharing", exact: true }).click();
  assert.equal(await page.locator(".app-more>summary").evaluate((el) => el === document.activeElement), true);
  await more(); await page.getByText("Keyboard help", { exact: true }).click();
  assert.ok(await page.locator(".shortcuts[open]").isVisible());
  await more();
  pass("Trash is a canvas-free recovery list with direct Restore and guarded Undo; Share and keyboard help are secondary More actions with focus return");

  await nav("Pending").click(); await page.locator(".more-filters>summary").click();
  await nav("Notes").click();
  assert.ok(await page.locator(".card-list").isVisible());
  await page.getByLabel("Project or context filter", { exact: true }).selectOption("project:home");
  assert.equal(await page.locator(".card-list .index-row").count(), (await board()).filter((card) => card.status === "open" && !card.deleted_at).length);
  await page.getByLabel("Project or context filter", { exact: true }).selectOption("context:weekend");
  assert.ok(await page.locator(".card-list .index-row").count() > 0);
  await page.keyboard.press("Meta+k"); await search.fill("Weekend ideas");
  await row("archive").waitFor();
  await page.getByLabel("Project or context filter", { exact: true }).selectOption("project:home");
  assert.equal(await page.getByLabel("Search scope", { exact: true }).inputValue(), "view");
  assert.equal(await row("archive").count(), 0);
  await search.fill("");
  await nav("Archive").click(); await row("archive").waitFor();
  await page.locator(".more-filters>summary").click();
  pass("Notes, project, context and Archive capabilities remain progressively disclosed and usable on mobile");

  for (const [width, height] of [[320,700], [700,360], [390,844]]) {
    await page.setViewportSize({ width, height }); await nav("Done").click();
    const geometry = await page.evaluate(() => ({
      width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
      buttons: [...document.querySelectorAll("nav button,.card-list button,header summary")].filter((el) => el.checkVisibility())
        .map((el) => ({ text: el.textContent, width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height })),
    }));
    assert.ok(geometry.scrollWidth <= width);
    assert.ok(geometry.buttons.every((button) => button.width >= 44 && button.height >= 44), JSON.stringify(geometry));
    await shot(`08-done-${width}x${height}`);
    await row("done-a").locator(".card-open").click();
    const box = await detail.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= height);
    await detail.getByRole("button", { name: "Return to pending", exact: true }).scrollIntoViewIfNeeded();
    await shot(`08-detail-${width}x${height}`);
    await page.keyboard.press("Escape");
  }
  await context.close();
  await page.video().saveAs(path.join(evidence, "mobile-flow.webm"));
  const desktop = await device(1440, 1000), dp = desktop.page;
  await dp.getByRole("navigation").getByRole("button", { name: "Pending", exact: true }).click();
  await dp.locator(".desktop iframe").waitFor();
  await dp.locator(".card-index>summary").click();
  await row("open-a", dp).getByRole("button", { name: "Buy milk", exact: true }).click();
  await dp.getByRole("dialog", { name: "Card details", exact: true }).waitFor();
  assert.ok(await dp.getByRole("dialog").getByRole("button", { name: "Mark complete", exact: true }).isVisible());
  await shot("09-desktop-shared-details", dp);
  await dp.keyboard.press("Escape");
  await dp.getByRole("navigation").getByRole("button", { name: "Done", exact: true }).click();
  assert.ok(await row("done-a", dp).getByRole("button", { name: "Return to pending", exact: true }).isVisible());
  await shot("10-desktop-done-direct-return", dp);
  await desktop.context.close();
  assert.deepEqual((await board()).map((card) => [card.id,card.pos_x,card.pos_y]), original.map((card) => [card.id,card.pos_x,card.pos_y]));
  pass("Desktop retains the spatial Pending board and identical shared details/status; Done recovery is visible; all saved coordinates remain exact");

  await send("create", "regression-first", { title: "Regression first" });
  await send("create", "regression-second", { title: "Regression second" });
  const regression = await device(390, 844, true, false, async (page) => {
    await page.route("**/api/board", async (route) => {
      const snapshot = await route.fetch();
      await send("create", "socket-gap", { title: "Regression socket gap" });
      await route.fulfill({ response: snapshot });
    }, { times: 1 });
    await page.addInitScript(() => {
      // Hold the tear until another client's update is visible in this browser.
      const schedule = window.setTimeout;
      window.setTimeout = (fn, delay, ...args) => {
        if (window === window.top && delay === 260 && typeof fn === "function") {
          window.finishTear = () => fn(...args);
          return 0;
        }
        return schedule(fn, delay, ...args);
      };
    });
  });
  const rp = regression.page;
  await wait(async () => (await local(rp)).snapshot.items.some((card) => card.id === "socket-gap"));
  pass("Opening the WebSocket catches a commit made after the first board snapshot");

  await rp.getByRole("searchbox", { name: "Search cards" }).fill("regression");
  await rp.getByLabel("Sort cards").selectOption("oldest");
  await rp.getByRole("button", { name: "Stack", exact: true }).click();
  await rp.getByRole("heading", { name: "Regression first", exact: true }).waitFor();
  await rp.getByRole("button", { name: "Done →", exact: true }).click();
  await rp.waitForFunction(() => typeof window.finishTear === "function");
  await send("status", "regression-second", { status: "done" });
  await wait(async () => (await local(rp)).snapshot.items.find((card) => card.id === "regression-second").status === "done");
  await rp.evaluate(() => window.finishTear());
  await rp.getByRole("heading", { name: "Regression socket gap", exact: true }).waitFor();
  pass("A remote completion during the tear stays out of the local Pending queue");

  await rp.getByRole("button", { name: "Details", exact: true }).click();
  const activeDetails = rp.getByRole("dialog", { name: "Card details" });
  await activeDetails.waitFor();
  await send("delete", "socket-gap"); await send("purge", "socket-gap");
  await activeDetails.waitFor({ state: "hidden" });
  await rp.keyboard.press("Control+n");
  const newCard = rp.getByRole("dialog", { name: "New card" });
  await newCard.waitFor();
  pass("A remote purge of the open card closes Details and restores global shortcuts");

  const oversized = "家".repeat(55000);
  await newCard.getByRole("textbox", { name: "Title" }).fill("Large note");
  await newCard.getByRole("textbox", { name: "Notes" }).fill(oversized);
  await newCard.getByRole("button", { name: "Save card" }).click();
  await newCard.getByRole("alert").filter({ hasText: "too large to sync" }).waitFor();
  await newCard.getByRole("button", { name: "Keep draft & leave" }).click();
  await newCard.waitFor({ state: "hidden" });
  const state = await local(rp);
  assert.ok(Object.values(state.editors).some((draft) => draft.value.body_md === oversized));
  assert.ok(!state.outbox.some((operation) => operation.value.body_md === oversized));
  // Simulate already-saved outbox entries from before browser validation.
  await rp.evaluate((oversized) => new Promise((resolve, reject) => {
    const request = indexedDB.open("fridgie-v1", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction("state", "readwrite");
      const store = tx.objectStore("state"), read = store.get("board");
      read.onsuccess = () => {
        const state = read.result;
        state.outbox.push(
          { id: "legacy-large", cardId: "legacy-large", base: 0, type: "create", value: { title: "Legacy large note", body_md: oversized } },
          { id: "legacy-invalid", cardId: "legacy-invalid", base: 0, type: "create", value: { title: "Legacy invalid note", body_md: "x".repeat(100001) } },
          { id: "valid-after", cardId: "valid-after", base: 0, type: "create", value: { title: "Valid after rejected notes" } },
        );
        store.put(state, "board");
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), oversized);
  await rp.locator(".connection").click();
  await wait(async () => (await board()).some((card) => card.id === "valid-after"));
  const recovered = await local(rp);
  assert.equal(recovered.drafts.find((draft) => draft.operation.id === "legacy-large").operation.value.body_md, oversized);
  assert.ok(recovered.drafts.some((draft) => draft.operation.id === "legacy-invalid"));
  pass("Oversized edits stay recoverable, and legacy HTTP 400/413 rejects do not block a later card");
  await regression.context.close();
  assert.deepEqual(errors, []);
  result = "passed";
} catch (error) { failure = error.message; throw error; }
finally {
  release?.(); await browser.close(); await runtime.stop();
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ status: result, checks, errors, failure, receipts, serversStopped: true,
    level: "Synthetic isolated board; rendered Chrome on macOS with trusted emulated touch, keyboard and mouse, not hardware iOS/Android/VoiceOver" }, null, 2));
}
