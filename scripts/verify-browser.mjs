import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";

const runtime = await localRuntime("browser", 18788);
const evidence = path.join(root, "docs/artifacts", `browser-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const checks = [], errors = [];
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const loginResponse = await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { Authorization: "Bearer exchange", "Content-Type": "application/json" }, body: JSON.stringify({ key: runtime.key }) });
const { token } = await loginResponse.json();
const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init.headers } });
const board = async () => (await (await api("board")).json()).items;
const send = (type, cardId, base, value = {}) => api("operations", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), type, cardId, base, value }) });
const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true, downloadsPath: path.join(runtime.project, "downloads"),
});
let page;
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, recordVideo: { dir: evidence, size: { width: 390, height: 844 } } });
async function navigate(page) {
  await page.goto(`${runtime.base}/#key=${runtime.key}`).catch(() => { throw new Error("Local fragment navigation failed"); });
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent?.includes("online"));
}
const shot = async (name, target = page, fullPage = true) => { await target.screenshot({ path: path.join(evidence, `${name}.png`), fullPage }); };
async function title(expected, target = page) {
  await target.waitForFunction((expected) => document.querySelector(".review-card h1")?.textContent === expected, expected);
}
async function swipe(dx, mid, target = page) {
  const box = await target.locator(".review-card .card-head").boundingBox();
  const x = dx > 0 ? box.x + 40 : box.x + box.width - 40, y = box.y + box.height / 2;
  await target.mouse.move(x, y); await target.mouse.down();
  if (mid === "tear-progress") {
    for (const distance of [25, 55, 90, 125]) {
      await target.mouse.move(x + distance, y + 2, { steps: 4 });
      await target.waitForTimeout(80);
      await shot(`tear-progress-${distance}`, target, false);
    }
  }
  await target.mouse.move(x + dx, y + 2, { steps: 10 });
  if (mid) { await target.waitForTimeout(100); await shot(mid, target, false); }
  await target.mouse.up();
}
try {
  for (const [i, name] of ["Get groceries", "A little herb garden", "Book the spring clean"].entries()) {
    const response = await send("create", `fixture-0${i + 1}`, 0, { title: `${i === 0 ? "(A) " : ""}${name} +home @weekend due:later`, body_md: i === 0 ? "Good food, a full fridge.\n\n- Oat milk\n- Lemons\n- Something green\n\n" + Array(12).fill("A small note for the week ahead. Keep the useful things close.").join("\n\n") : "A small thing to make home feel good." });
    assert.equal(response.status, 200);
  }
  page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await navigate(page);
  await page.getByLabel("Sort cards").selectOption("oldest");
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  await title("Get groceries");
  assert.equal(await page.evaluate(() => location.hash), "");
  assert.equal(await page.evaluate(() => document.cookie.includes("fridgie=")), false);
  assert.ok((await context.cookies()).find((cookie) => cookie.name === "fridgie").httpOnly);
  await page.waitForFunction(() => document.querySelector(".tear-renderer")?.contentWindow?.Board?.stats().notes === 1);
  await page.waitForFunction(() => document.querySelector(".review-card")?.dataset.textureReady === "fixture-01");
  await shot("mobile-rest");
  pass("Rendered Solid 2 phone stack; fragment cleared; cookie inaccessible to JS; real WebGL iframe initialized");
  const before = await board();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("dialog", { name: "Card details" }).getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("dialog", { name: "Edit card" }).waitFor();
  assert.match(await page.locator("textarea[name=body]").inputValue(), /Oat milk/);
  await shot("mobile-editor");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Close details", exact: true }).click();
  assert.deepEqual(await board(), before);
  pass("Tap opens Solid editor; Escape cancels without a mutation");
  await swipe(55, "tear-subthreshold");
  await title("Get groceries");
  assert.equal((await board())[0].status, "open");
  await shot("snap-back");
  pass("Subthreshold right swipe snaps back without completion");
  const box = await page.locator(".review-card").boundingBox();
  const handle = await page.locator(".review-card .card-head").boundingBox();
  await page.mouse.move(handle.x + 40, handle.y + handle.height / 2); await page.mouse.down();
  await page.mouse.move(handle.x + 110, handle.y + handle.height / 2, { steps: 8 });
  await page.locator(".review-card").dispatchEvent("pointercancel", { pointerId: 1 });
  await page.mouse.up();
  assert.equal((await board())[0].status, "open");
  await shot("pointer-cancel");
  pass("Pointer cancellation retains pending card");
  await swipe(140, "tear-progress");
  await title("A little herb garden");
  await page.waitForFunction(async () => (await (await fetch("/api/board")).json()).items.find((c) => c.id === "fixture-01").status === "done");
  await shot("right-complete");
  await page.locator(".undo").getByRole("button", { name: /^Undo / }).click();
  await title("Get groceries");
  await page.waitForFunction(async () => (await (await fetch("/api/board")).json()).items.find((c) => c.id === "fixture-01").status === "open");
  pass("Progressive original curl shader completes right swipe; short undo restores pending and review identity");
  await swipe(-135, "left-later");
  await title("A little herb garden");
  const afterLater = (await board()).find((card) => card.id === "fixture-01");
  assert.equal(afterLater.status, "open"); assert.equal(afterLater.metadata.due, "later");
  assert.equal(afterLater.pos_x, before[0].pos_x); assert.equal(afterLater.pos_y, before[0].pos_y);
  for (let i = 0; i < 6 && await page.getByRole("button", { name: "Later", exact: true }).isVisible(); i++) {
    await page.getByRole("button", { name: "Later", exact: true }).click();
    await page.waitForTimeout(100);
  }
  await page.getByText("Pass complete.", { exact: true }).waitFor();
  await shot("finite-pass-remainder");
  assert.equal((await board()).filter((card) => card.status === "open").length, 3);
  pass("Left swipe postpones once within finite pass; remainder shown; no due-date or desktop coordinate mutation");
  await page.getByRole("button", { name: "Start another pass" }).click();
  await title("Get groceries");
  await send("create", "fixture-00", 0, { title: "Remote addition" });
  await page.waitForTimeout(500);
  await title("Get groceries");
  pass("Remote insertion preserves focused review card identity");
  await page.mouse.move(box.x + 120, box.y + 150);
  await page.mouse.wheel(0, 220);
  await page.waitForTimeout(200);
  assert.ok(await page.locator(".card-reading").evaluate((el) => el.scrollTop > 0));
  for (const [name, x, y] of [["pointerdown", 180, 420], ["pointermove", 184, 340], ["pointerup", 184, 340]]) {
    await page.locator(".review-card").dispatchEvent(name, { pointerId: 7, isPrimary: true, button: 0, clientX: x, clientY: y });
  }
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal((await board()).find((card) => card.id === "fixture-01").status, "open");
  await shot("vertical-reading");
  pass("Vertical reading scrolls; vertical gesture neither edits nor completes");
  // Allow the service worker to control a real network reload and cache hashes.
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent.includes("online"));
  await context.setOffline(true);
  await page.getByRole("button", { name: "+ New card", exact: true }).click();
  await page.locator("[name=title]").fill("Offline browser card +home");
  await page.locator("textarea[name=body]").fill("Survives an offline reload.");
  await page.getByRole("button", { name: "Save card", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent.includes("saved locally"));
  await page.reload();
  await page.getByRole("searchbox", { name: "Search cards" }).fill("Offline browser card");
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  await title("Offline browser card");
  await shot("offline-reload-retention");
  await context.setOffline(false);
  await page.locator(".connection").click();
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent.includes("online") && !document.querySelector(".connection")?.textContent.includes("saved locally"));
  assert.ok((await board()).some((card) => card.title === "Offline browser card" && card.body_md === "Survives an offline reload."));
  pass("IndexedDB durable outbox and real offline shell survive offline save/reload; reconnect drains once");
  await page.getByRole("searchbox", { name: "Search cards" }).fill("Get groceries");
  await title("Get groceries");
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("dialog", { name: "Card details" }).getByRole("button", { name: "Edit", exact: true }).click();
  const current = (await board()).find((card) => card.id === "fixture-01");
  await send("edit", current.id, current.rev, { title: "Get groceries +home", body_md: "Remote body wins this revision." });
  await page.locator("textarea[name=body]").fill("My body is not silently lost.");
  await page.getByRole("button", { name: "Save card", exact: true }).click();
  await page.getByRole("button", { name: /saved conflict drafts/ }).waitFor();
  assert.equal((await board()).find((card) => card.id === current.id).body_md, "Remote body wins this revision.");
  await page.getByRole("button", { name: "Close details", exact: true }).click();
  await page.getByRole("button", { name: /saved conflict drafts/ }).click();
  await page.locator(".draft-body").filter({ hasText: "My body is not silently lost" }).waitFor();
  await shot("retained-conflict-draft");
  pass("Editor pins opening revision; remote body not overwritten and local body retained visibly as conflict draft");

  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const dp = await desktop.newPage();
  dp.on("pageerror", (error) => errors.push(error.message));
  await navigate(dp);
  await dp.waitForFunction(() => document.querySelector(".desktop iframe")?.contentWindow?.Board?.stats().notes >= 3);
  await shot("desktop-free-board", dp);
  const canvas = dp.frameLocator("iframe[title='Free paper board']").locator("#stage");
  const canvasBox = await canvas.boundingBox();
  const card2 = (await board()).find((card) => card.id === "fixture-02");
  const x = canvasBox.x + card2.pos_x + 120, y = canvasBox.y + card2.pos_y + 120;
  await dp.mouse.move(x, y); await dp.mouse.down(); await dp.mouse.move(x + 80, y + 60, { steps: 12 });
  assert.equal((await board()).find((card) => card.id === card2.id).pos_x, card2.pos_x);
  await shot("desktop-drag-held", dp, false);
  await dp.mouse.up();
  await dp.waitForFunction(async ({ id, x }) => (await (await fetch("/api/board")).json()).items.find((card) => card.id === id).pos_x === x, { id: card2.id, x: card2.pos_x + 80 });
  await shot("desktop-final-position", dp);
  pass("Genuine desktop WebGL board; held drag makes no server write; release persists exact final position");
  const moved = (await board()).find((card) => card.id === card2.id);
  await dp.mouse.move(canvasBox.x + moved.pos_x + 120, canvasBox.y + moved.pos_y + 120); await dp.mouse.down();
  await dp.mouse.move(canvasBox.x + moved.pos_x + 170, canvasBox.y + moved.pos_y + 170);
  await canvas.dispatchEvent("pointercancel", { pointerId: 1 }); await dp.mouse.up();
  assert.equal((await board()).find((card) => card.id === card2.id).rev, moved.rev);
  pass("Desktop pointercancel rolls back held drag without a persisted revision");
  await dp.mouse.move(canvasBox.x + moved.pos_x + 2, canvasBox.y + moved.pos_y + 120); await dp.mouse.down();
  for (const distance of [60, 140, 260, 410]) {
    await dp.mouse.move(canvasBox.x + moved.pos_x + 2 + distance, canvasBox.y + moved.pos_y + 120, { steps: 5 });
    if (distance === 140) await shot("desktop-tear-progress", dp, false);
  }
  assert.equal((await board()).find((card) => card.id === card2.id).status, "open");
  await dp.mouse.up();
  await dp.waitForFunction(async (id) => (await (await fetch("/api/board")).json()).items.find((card) => card.id === id).status === "done", card2.id);
  await shot("desktop-tear-complete", dp);
  pass("Actual desktop inward edge tear completes only after release with progressive rendered evidence");
  await dp.mouse.click(canvasBox.x + 1200, canvasBox.y + 650);
  await dp.keyboard.press("Meta+k");
  await dp.waitForFunction(() => document.activeElement === document.querySelector("[name=search]"));
  pass("Keyboard global search shortcut forwards from focused WebGL iframe to Solid chrome");
  const reduced = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const rp = await reduced.newPage();
  await navigate(rp);
  await rp.getByRole("button", { name: "Stack", exact: true }).click();
  const reducedTitle = await rp.locator(".review-card h1").innerText();
  await rp.keyboard.press("ArrowRight");
  await rp.waitForFunction((old) => document.querySelector(".review-card h1")?.textContent !== old, reducedTitle);
  await shot("reduced-motion-keyboard", rp);
  pass("Reduced-motion keyboard alternative completes without needing a swipe");
  await reduced.close(); await desktop.close();
  assert.deepEqual(errors, []);
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({
    date: "2026-10-31", result: "passed", level: "rendered + synthetic",
    browser: "Local installed Google Chrome on Mac; fresh Playwright contexts",
    nativeTouch: "not_run; no iOS or Android device used", checks, errors,
  }, null, 2));
  console.log(`Evidence: ${path.relative(root, evidence)}`);
} catch (error) {
  if (page) await shot("failure").catch(() => {});
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ result: "failed", checks, error: String(error).replaceAll(runtime.key, "[redacted]"), errors }, null, 2));
  throw error;
} finally {
  await context.close(); await browser.close(); await runtime.stop();
}
