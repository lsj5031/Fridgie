import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";

const runtime = await localRuntime("ux", 18804);
const evidence = process.env.FRIDGIE_UX_EVIDENCE || path.join(root, "docs/artifacts", `ux-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const checks = [], errors = [], geometry = [];
const report = { level: "Rendered synthetic local board, real API/IndexedDB/WebGL; Chrome on macOS",
  checks, errors, geometry, gaps: ["Native iOS / Android / VoiceOver unavailable", "Not arbitrary edit undo", "Last-action Undo and Later queue are session-local; Done/Trash recovery survives reload"] };
const pass = async (name) => {
  checks.push(name); console.log(`PASS ${name}`);
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ ...report, status: "running" }, null, 2));
};
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const exchange = await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { Authorization: "Bearer exchange", "Content-Type": "application/json" }, body: JSON.stringify({ key: runtime.key }) });
assert.equal(exchange.status, 200);
const { token } = await exchange.json();
const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
const board = async () => (await (await api("board")).json()).items;
async function send(type, cardId, value = {}) {
  const card = (await board()).find((card) => card.id === cardId);
  const response = await api("operations", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), type, cardId, base: card?.rev || 0, value }) });
  assert.equal(response.status, 200); return response.json();
}
const wait = async (fn) => {
  for (let i = 0; i < 150; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("Observable UX condition timed out");
};
async function local(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open("fridgie-v1", 1);
    req.onsuccess = () => {
      const db = req.result, read = db.transaction("state").objectStore("state").get("board");
      read.onsuccess = () => { resolve(read.result); db.close(); }; read.onerror = () => reject(read.error);
    };
  }));
}
async function device(width = 390, height = 844, video = false) {
  const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block",
    ...(video ? { recordVideo: { dir: evidence, size: { width, height } } } : {}) });
  assert.equal((await context.request.post(`${runtime.base}/api/session`, { headers: { Origin: runtime.base }, data: { key: runtime.key } })).status(), 200);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  return { context, page };
}
const ready = async (page) => { await page.goto(runtime.base); await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online"); };
const shot = (page, name) => page.screenshot({ path: path.join(evidence, `${name}.png`), fullPage: true });
const nav = (page, name) => name === "Trash" ? { click: async () => {
  await page.locator(".app-more>summary").click();
  await page.locator(".app-more").getByRole("button", { name: "Trash", exact: true }).click();
} } : page.getByRole("navigation").getByRole("button", { name, exact: true });
const row = (page, title) => page.locator(".index-row").filter({ has: page.getByRole("button", { name: title, exact: true }) });
const undo = (page) => page.locator(".undo").getByRole("button", { name: /^Undo / });
const status = async (id, value) => wait(async () => (await board()).find((card) => card.id === id)?.status === value);
async function swipe(page, dx) {
  const box = await page.locator(".review-card .card-head").boundingBox();
  const x = dx > 0 ? box.x + 35 : box.x + box.width - 35, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + 2, { steps: 12 }); await page.mouse.up();
}
let release, terminalResult;
try {
  // Slow hydration AND slow network: never show pass complete before knowing either state.
  const loading = await device();
  await loading.page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      const req = open.apply(this, args);
      let success;
      Object.defineProperty(req, "onsuccess", { get: () => success, set: (fn) => {
        success = fn; req.addEventListener("success", (event) => setTimeout(() => fn?.call(req, event), 700), { once: true });
      } });
      return req;
    };
  });
  await loading.page.route("**/api/board", async (route) => { await new Promise((r) => { release = r; }); await route.continue(); });
  await loading.page.goto(runtime.base);
  await loading.page.getByText("Loading saved cards…", { exact: true }).waitFor();
  assert.equal(await loading.page.getByRole("heading", { name: /complete|clear|No pending/ }).count(), 0);
  await shot(loading.page, "01-loading");
  await wait(() => Boolean(release)); release(); release = undefined;
  await loading.page.getByRole("heading", { name: "No pending cards.", exact: true }).waitFor();
  await shot(loading.page, "02-empty");
  await loading.context.close();
  await pass("Delayed IndexedDB hydration and remote read show loading, then truly empty, never premature all-clear");

  for (let i = 1; i <= 3; i++) await send("create", `ux-${i}`, {
    title: `${String.fromCharCode(64 + i)} synthetic household task +home @weekend`,
    body_md: i === 1 ? "Only synthetic data.\n\n- Oat milk\n- Lemons\n\nA short note for the household." : "A synthetic note.",
    pos_x: 120 + (i - 1) * 350, pos_y: 100,
  });
  const phone = await device(390, 844, true), { page, context } = phone;
  await ready(page);
  await shot(page, "03-mobile-rest");
  await page.getByLabel("Sort cards").selectOption("oldest");
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  const restingTop = (await page.locator(".review-card").boundingBox()).y;
  const original = await board();
  await page.getByRole("button", { name: "Done →", exact: true }).click();
  await status("ux-1", "done");
  await page.locator(".undo").waitFor();
  assert.equal((await page.locator(".review-card").boundingBox()).y, restingTop, "Status strip must not move the review card");
  assert.ok((await page.locator(".undo").boundingBox()).height <= 60, "Status strip fits the row reserved for it on phones");
  await page.waitForTimeout(8300);
  assert.equal(await undo(page).isVisible(), true);
  await shot(page, "04-mobile-undo-after-8s");
  await page.keyboard.press("Meta+z"); await status("ux-1", "open");
  await page.waitForFunction(() => document.querySelector(".review-card h1")?.textContent === "A synthetic household task");
  await swipe(page, 140); await status("ux-1", "done");
  await undo(page).click(); await status("ux-1", "open");
  await pass("Done button and synthesized right swipe complete; persistent mobile Undo survives 8.3s and Cmd-Z restores the same Pending card");
  const beforeSwipeLater = await board();
  await swipe(page, -140);
  await page.getByRole("button", { name: "Undo next card", exact: true }).waitFor();
  assert.deepEqual(await board(), beforeSwipeLater, "Later is a local queue operation");
  assert.deepEqual((await board()).map((c) => [c.id, c.pos_x, c.pos_y, c.metadata]), original.map((c) => [c.id, c.pos_x, c.pos_y, c.metadata]));
  await page.getByRole("button", { name: "Undo next card", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".review-card h1")?.textContent === "A synthetic household task");
  const beforeLater = await board();
  for (let i = 0; i < 6; i++) { await page.getByRole("button", { name: "Later", exact: true }).click(); await page.waitForTimeout(50); }
  await page.getByRole("heading", { name: "Pass complete.", exact: true }).waitFor();
  assert.deepEqual(await board(), beforeLater);
  await shot(page, "05-pass-end-later-recovery");
  await page.getByRole("button", { name: "Undo next card", exact: true }).click();
  await page.locator(".review-card").waitFor();
  await pass("Later feedback and Undo Later work at pass end; finite pass remains server-write-free with exact metadata and coordinates");

  await page.getByRole("searchbox", { name: "Search cards" }).fill("no-such-synthetic-task");
  await page.getByRole("heading", { name: "No matching cards.", exact: true }).waitFor();
  await shot(page, "06-no-search-matches");
  await page.getByRole("button", { name: "Clear search", exact: true }).click();
  // Offline inverse must depend on its original operation, not a newer matching revision.
  let offline = true;
  await page.route("**/api/**", (route) => offline ? route.abort("internetdisconnected") : route.continue());
  const reviewTitle = await page.locator(".review-card h1").innerText();
  const reviewCard = (await board()).find((card) => card.title === reviewTitle);
  await page.getByRole("button", { name: "Done →", exact: true }).click();
  await wait(async () => (await local(page)).outbox.length === 1);
  await undo(page).click();
  await wait(async () => (await local(page)).outbox.length === 2);
  let state = await local(page);
  assert.equal(state.outbox[1].after, state.outbox[0].id);
  assert.equal(state.outbox[1].base, state.outbox[0].base + 1);
  offline = false; await page.locator(".connection").click();
  await wait(async () => (await local(page)).outbox.length === 0);
  await status(reviewCard.id, "open");
  await page.locator(".undo").filter({ hasText: "Undone: Completed" }).waitFor();
  await page.unroute("**/api/**");
  await pass("Offline complete/Undo enqueues a guarded predecessor chain and reconnect drains once to Pending");

  let held = false;
  await page.route("**/api/operations", async (route) => {
    if (!held) { held = true; await new Promise((r) => { release = r; }); }
    await route.continue();
  });
  await page.getByRole("button", { name: "Done →", exact: true }).click();
  await wait(() => Boolean(release));
  await undo(page).click();
  await wait(async () => (await local(page)).outbox.length === 2);
  state = await local(page);
  assert.equal(state.outbox[1].after, state.outbox[0].id);
  // Concurrent edit defeats the first op, even if its revision matches the inverse's base.
  await send("edit", reviewCard.id, { title: reviewTitle, body_md: "Newer shared edit must survive." });
  release(); release = undefined;
  await wait(async () => (await local(page)).drafts.length === 2);
  await page.locator(".undo").filter({ hasText: "Undo could not be shared" }).waitFor();
  assert.equal((await board()).find((c) => c.id === reviewCard.id).body_md, "Newer shared edit must survive.");
  assert.deepEqual((await local(page)).drafts.map((d) => d.error), ["conflict", "predecessor-failed"]);
  await page.unroute("**/api/operations");
  await page.getByRole("button", { name: /saved conflict drafts/ }).click();
  await page.getByText("This card changed elsewhere. Your version is kept here; nothing was overwritten.", { exact: true }).first().waitFor();
  assert.equal(await page.locator(".drafts details[open]").count(), 0);
  await shot(page, "07-readable-conflict");
  await page.getByRole("button", { name: "Close drafts", exact: true }).click();
  await pass("In-flight complete/Undo rejects conflict and failed predecessor; readable recovery retains both changes without overwriting the newer edit");

  // Durable routes, not a fabricated undo history.
  await nav(page, "Done").click();
  await page.locator(".card-list").waitFor();
  await nav(page, "Pending").click();
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  await page.getByRole("button", { name: "Done →", exact: true }).click();
  await wait(async () => (await board()).some((c) => c.status === "done"));
  await page.reload(); await page.locator(".connection").filter({ hasText: "online" }).waitFor();
  await nav(page, "Done").click();
  await page.locator(".card-list").getByRole("button", { name: "Return to pending", exact: true }).click();
  await wait(async () => (await board()).every((c) => c.status === "open"));
  await nav(page, "Pending").click();
  await page.locator(".more-filters>summary").click();
  await nav(page, "All").click();
  const titleA = "A synthetic household task";
  await row(page, titleA).locator(".card-more>summary").click();
  await row(page, titleA).getByRole("button", { name: "Move to Trash", exact: true }).click();
  await wait(async () => Boolean((await board()).find((c) => c.id === "ux-1").deleted_at));
  await page.waitForTimeout(8300);
  await undo(page).click();
  await wait(async () => !(await board()).find((c) => c.id === "ux-1").deleted_at);
  await row(page, titleA).locator(".card-more>summary").click();
  await row(page, titleA).getByRole("button", { name: "Move to Trash", exact: true }).click();
  await wait(async () => Boolean((await board()).find((c) => c.id === "ux-1").deleted_at));
  await page.reload(); await nav(page, "Trash").click();
  await row(page, titleA).getByRole("button", { name: "Restore card", exact: true }).click();
  await wait(async () => !(await board()).find((c) => c.id === "ux-1").deleted_at);
  await pass("Delete Undo survives 8.3s; Done/Reopen and Trash/Restore recover exact cards after reload on mobile");

  await nav(page, "Pending").click();
  const opener = page.getByRole("button", { name: "+ New card", exact: true });
  await opener.click();
  assert.equal(await page.locator("[name=title]").getAttribute("aria-invalid"), "false");
  assert.equal(await page.locator("#title-error").count(), 0);
  await page.locator("[name=body]").fill("Untitled synthetic notes stay recoverable.");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Keep draft & leave", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.reload();
  await page.getByRole("button", { name: "Recover in editor", exact: true }).click();
  assert.equal(await page.locator("[name=body]").inputValue(), "Untitled synthetic notes stay recoverable.");
  await page.locator("[name=title]").fill("+home @desk");
  assert.equal(await page.locator("[name=title]").getAttribute("aria-invalid"), "true");
  assert.equal(await page.locator("#title-error").isVisible(), true);
  await page.getByRole("button", { name: "Save card", exact: true }).click();
  await page.getByRole("button", { name: "Discard unsaved changes", exact: true }).click();
  await page.getByRole("button", { name: "Confirm discard draft", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal((await board()).length, 3);
  assert.equal(Object.keys((await local(page)).editors).length, 0);
  await pass("Untitled and metadata-only editor offers durable leave/reload recovery or confirmed discard; no invalid card or duplicate recovery owner");
  // Inject only the write boundary. The mounted editor keeps its exact text.
  await opener.click();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    window.restoreUXStorage = () => { IDBObjectStore.prototype.put = put; };
    IDBObjectStore.prototype.put = function () { throw new DOMException("Synthetic quota", "QuotaExceededError"); };
  });
  await page.locator("[name=body]").fill("Exact text through a synthetic storage failure.");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Keep draft & leave", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Could not save on this device" }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 1);
  assert.equal(await page.locator("[name=body]").inputValue(), "Exact text through a synthetic storage failure.");
  assert.equal(await page.getByText("Draft kept on this device", { exact: true }).count(), 0);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy text", exact: true }).click();
  await page.getByText("Text copied. You can paste it somewhere safe.", { exact: true }).waitFor();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Exact text through/);
  await shot(page, "08-storage-failure-retains-text");
  await page.evaluate(() => window.restoreUXStorage());
  await page.getByRole("button", { name: "Keep draft & leave", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Recover in editor", exact: true }).click();
  await page.locator("[name=title]").fill("Recovered valid title");
  await page.getByRole("button", { name: "Save card", exact: true }).click();
  await wait(async () => (await board()).some((c) => c.title === "Recovered valid title"));
  await pass("Failed local writes retain exact editor text, announce no false success, copy works, and retry leaves a recoverable draft");

  // Focus contract includes links in Markdown preview and background exclusion.
  await opener.click();
  await page.locator("[name=title]").fill("Modal link test");
  await page.locator("[name=body]").fill("[Synthetic preview link](#synthetic-link)");
  await page.locator("[name=body]").focus();
  await page.keyboard.press("End"); await page.keyboard.type(" native text undo probe");
  await page.keyboard.press("Meta+z");
  assert.equal((await page.locator("[name=body]").inputValue()).includes("native text undo probe"), false);
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const link = page.getByRole("link", { name: "Synthetic preview link", exact: true });
  await link.focus(); await page.keyboard.press("Tab");
  assert.equal(await page.getByRole("dialog").evaluate((el) => el.contains(document.activeElement)), true);
  await page.getByRole("button", { name: "Save card", exact: true }).focus(); await page.keyboard.press("Tab");
  assert.equal(await page.getByRole("button", { name: "Close editor", exact: true }).evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.getByRole("button", { name: "Save card", exact: true }).evaluate((el) => el === document.activeElement), true);
  assert.equal(await page.evaluate(() => {
    const live = document.activeElement, background = document.querySelector(".board-content .connection");
    background.focus();
    const blocked = document.activeElement !== background;
    if (live instanceof HTMLElement) live.focus();
    return blocked;
  }), true);
  await page.keyboard.press("Escape"); await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal(await opener.evaluate((el) => el === document.activeElement), true);
  await page.getByRole("searchbox", { name: "Search cards" }).fill("Modal link test");
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  await page.locator(".review-card .markdown a").click();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await page.evaluate(() => location.hash), "#synthetic-link");
  await page.getByRole("searchbox", { name: "Search cards" }).fill("");
  await page.keyboard.press("Meta+k");
  await page.waitForFunction(() => document.activeElement === document.querySelector("[name=search]"));
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("[name=search]").evaluate((el) => el === document.activeElement), true);
  await pass("Native editor text Undo stays native; preview links participate in Tab containment; review link taps do not open editor; background inert; editor/search entry, Escape and focus return work");
  await context.close();

  const desktop = await device(1440, 1000), dp = desktop.page;
  await ready(dp);
  await shot(dp, "09-desktop-rest");
  await dp.locator(".card-index>summary").click();
  await dp.locator(".activity-feed>summary").click();
  await shot(dp, "10-desktop-expanded-utilities");
  const positions = (await board()).map((c) => [c.id, c.pos_x, c.pos_y]);
  const a = await dp.locator(".card-index").boundingBox(), b = await dp.locator(".activity-feed").boundingBox();
  assert.ok(a.x + a.width <= b.x);
  await row(dp, titleA).getByRole("button", { name: "Mark complete", exact: true }).click();
  await status("ux-1", "done");
  await dp.locator("iframe[title='Free paper board']").focus();
  await dp.keyboard.press("Control+z"); await status("ux-1", "open");
  await row(dp, titleA).getByRole("button", { name: "Mark complete", exact: true }).click(); await status("ux-1", "done");
  await dp.getByRole("searchbox", { name: "Search cards" }).focus();
  await dp.keyboard.type("native search typing");
  await dp.keyboard.press("Meta+z");
  assert.equal((await board()).find((c) => c.id === "ux-1").status, "done");
  await dp.getByRole("searchbox", { name: "Search cards" }).fill("");
  // A newer server edit invalidates a session Undo before inverse enqueue.
  await send("edit", "ux-1", { title: titleA, body_md: "A newer edit after completion." });
  await wait(async () => (await local(dp)).snapshot.items.find((c) => c.id === "ux-1").body_md === "A newer edit after completion.");
  await undo(dp).click();
  await dp.getByText(/This card changed since that action/).waitFor();
  assert.equal((await board()).find((c) => c.id === "ux-1").status, "done");
  assert.equal((await board()).find((c) => c.id === "ux-1").body_md, "A newer edit after completion.");
  await pass("Desktop Ctrl-Z forwards from board iframe, native search undo stays native, and newer revision refuses Undo without overwriting");
  // Measure rendered layouts, not source declarations; include narrow + short and zoom-equivalent CSS viewport.
  for (const [width, height] of [[320, 700], [390, 844], [700, 360], [720, 500]]) {
    await dp.setViewportSize({ width, height });
    for (const scope of ["Pending", "Done", "Trash"]) {
      await nav(dp, scope).click();
      if (scope !== "Pending") await dp.locator(".card-list").waitFor();
      await dp.locator(".more-filters>summary").click();
      const measured = await dp.evaluate(() => {
        const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
        return { viewport: { width: innerWidth, height: innerHeight }, documentWidth: document.documentElement.scrollWidth,
          nav: rect(document.querySelector("nav")), main: rect(document.querySelector("main")),
          targets: [...document.querySelectorAll("header button,nav button,nav summary,nav select,.review-actions button,.card-index>summary,.activity-feed>summary")]
            .filter((el) => el.checkVisibility()).map((el) => ({ label: el.textContent.trim(), ...rect(el) })) };
      });
      geometry.push({ scope, ...measured });
      assert.ok(measured.documentWidth <= width);
      assert.ok(measured.main.y >= measured.nav.y + measured.nav.height);
      for (const target of measured.targets) { assert.ok(target.height >= 44, target.label); assert.ok(target.width >= 44, target.label); }
      await shot(dp, `layout-${width}x${height}-${scope.toLowerCase()}`);
      await dp.locator(".more-filters>summary").click();
    }
  }
  assert.deepEqual((await board()).map((c) => [c.id, c.pos_x, c.pos_y]), positions);
  await pass("320/390, short 700×360 and 720×500 (200%-equivalent) layouts: measured 44px targets, zero horizontal overflow, expanded scopes and Done/Trash controls; saved positions unchanged");
  await desktop.context.close();

  const sharing = await device(), sp = sharing.page;
  await ready(sp);
  const shareButton = sp.getByRole("button", { name: "Share board", exact: true });
  await sp.locator(".app-more>summary").click();
  await shareButton.click();
  await sp.waitForFunction(() => document.activeElement === document.querySelector(".sharing input"));
  await sp.keyboard.press("Shift+Tab");
  assert.equal(await sp.getByRole("button", { name: "Close sharing", exact: true }).evaluate((el) => el === document.activeElement), true);
  await sp.getByRole("button", { name: "Change board key…", exact: true }).focus(); await sp.keyboard.press("Tab");
  assert.equal(await sp.getByRole("button", { name: "Close sharing", exact: true }).evaluate((el) => el === document.activeElement), true);
  await sp.keyboard.press("Escape");
  assert.equal(await sp.locator(".app-more>summary").evaluate((el) => el === document.activeElement), true);
  await sp.locator(".app-more>summary").click();
  await shareButton.click();
  let requests = 0, failRotation = true;
  await sp.route("**/api/rotate", async (route) => {
    requests++;
    await new Promise((r) => { release = r; });
    if (failRotation) await route.fulfill({ status: 503, body: "{}" }); else await route.continue();
  });
  await sp.getByRole("button", { name: "Change board key…", exact: true }).click();
  assert.equal(requests, 0);
  await sp.getByRole("button", { name: "Cancel key change", exact: true }).click();
  assert.equal(requests, 0);
  await sp.getByRole("button", { name: "Change board key…", exact: true }).click();
  await sp.getByRole("button", { name: "Change key & sign out other devices", exact: true }).dblclick({ force: true });
  await wait(() => Boolean(release));
  assert.equal(requests, 1);
  assert.equal(await sp.getByRole("button", { name: "Change key & sign out other devices", exact: true }).isDisabled(), true);
  await sp.keyboard.press("Tab");
  assert.equal(await sp.getByRole("dialog").evaluate((el) => el.contains(document.activeElement)), true, "Busy sharing retains focus even with every control disabled");
  release(); release = undefined;
  await sp.getByRole("dialog").getByRole("alert").filter({ hasText: "Could not change the key" }).waitFor();
  await shot(sp, "11-sharing-local-error");
  failRotation = false;
  await sp.getByRole("button", { name: "Change key & sign out other devices", exact: true }).click();
  await wait(() => Boolean(release)); release(); release = undefined;
  await sp.getByRole("img", { name: "Board access QR code", exact: true }).waitFor();
  assert.equal(requests, 2);
  await sp.getByRole("button", { name: "Close sharing", exact: true }).click();
  assert.equal(await sp.locator(".app-more>summary").evaluate((el) => el === document.activeElement), true);
  await sharing.context.close();
  await pass("Sharing focus trap/return/Escape, deliberate cancel/confirm, in-dialog failure, slow duplicate-submit prevention and successful SYNTHETIC-only key rotation");
  assert.deepEqual(errors, []);
  terminalResult = { ...report, status: "passed" };
  console.log(`Evidence: ${evidence}`);
} catch (error) {
  terminalResult = { ...report, status: "failed", error: error.message.replaceAll(runtime.key, "[redacted]") };
  throw error;
} finally {
  release?.(); await browser.close(); await runtime.stop();
  if (terminalResult) await writeFile(path.join(evidence, "results.json"), JSON.stringify({ ...terminalResult, serversStopped: true }, null, 2));
}
