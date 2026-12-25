import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";

const evidence = process.env.FRIDGIE_SWIPE_EVIDENCE || path.join(root, "docs/artifacts", `swipe-body-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const runtime = await localRuntime("swipe-body", 18809);
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const checks = [], errors = [], events = [], receipts = [];
let result = "failed", failure;
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const wait = async (fn) => {
  for (let i = 0; i < 120; i++) { if (await fn()) return; await new Promise((resolve) => setTimeout(resolve, 50)); }
  throw new Error("Body swipe condition timed out");
};
try {
  const exchange = await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { Authorization: "Bearer exchange", "Content-Type": "application/json" }, body: JSON.stringify({ key: runtime.key }) });
  const { token } = await exchange.json();
  const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  const board = async () => (await (await api("board")).json()).items;
  for (let i = 1; i <= 3; i++) {
    const response = await api("operations", { method: "POST", body: JSON.stringify({
      id: crypto.randomUUID(), type: "create", cardId: `body-${i}`, base: 0,
      value: { title: `${String.fromCharCode(64 + i)} body swipe task +home @weekend due:later`,
        body_md: "Swipe this prose naturally.\n\n[Local reading link](#reading-link)\n\n" + Array(16).fill("Scroll these details vertically without moving the paper.").join("\n\n"),
        pos_x: 100 + i * 300, pos_y: 120 },
    }) });
    assert.equal(response.status, 200);
  }
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    serviceWorkers: "block", recordVideo: { dir: evidence, size: { width: 390, height: 844 } } });
  assert.equal((await context.request.post(`${runtime.base}/api/session`, { headers: { Origin: runtime.base }, data: { key: runtime.key } })).status(), 200);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction("recordSwipeEvent", (event) => events.push(event));
  await page.addInitScript(() => {
    // Evidence-only contact ring follows actual trusted input, never creates it.
    const contacts = new Map();
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "gotpointercapture", "lostpointercapture"]) {
      document.addEventListener(type, (event) => {
        window.recordSwipeEvent({ type, trusted: event.isTrusted, pointerType: event.pointerType, id: event.pointerId,
          target: event.target.tagName, x: event.clientX, y: event.clientY, prevented: event.defaultPrevented });
        if (!event.isTrusted || !["touch", "pen"].includes(event.pointerType)) return;
        if (type === "pointerdown") {
          const ring = document.createElement("div");
          ring.style.cssText = "position:fixed;width:22px;height:22px;border:2px solid #2545d8;border-radius:50%;background:#2545d826;pointer-events:none;z-index:10000;transform:translate(-50%,-50%)";
          ring.setAttribute("aria-hidden", "true"); document.body.append(ring); contacts.set(event.pointerId, ring);
        }
        const ring = contacts.get(event.pointerId);
        if (ring && ["pointerdown", "pointermove"].includes(type)) { ring.style.left = `${event.clientX}px`; ring.style.top = `${event.clientY}px`; }
        if (["pointerup", "pointercancel"].includes(type)) { ring?.remove(); contacts.delete(event.pointerId); }
      });
    }
  });
  await page.goto(runtime.base);
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  await page.getByLabel("Sort cards").selectOption("oldest");
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".review-card")?.dataset.textureReady === "body-1");
  await page.evaluate(() => {
    const target = document.querySelector(".tear-renderer").contentWindow;
    const post = target.postMessage.bind(target);
    window.swipePeels = [];
    target.postMessage = (...args) => {
      if (args[0]?.message?.type === "review_peel") window.swipePeels.push(args[0].message.progress);
      return post(...args);
    };
  });
  const cdp = await context.newCDPSession(page);
  const shot = (name) => page.screenshot({ path: path.join(evidence, `${name}.png`), fullPage: false });
  const phase = () => page.locator(".review-surface").getAttribute("data-phase");
  const rest = () => page.waitForFunction(() => document.querySelector(".review-surface")?.dataset.phase === "rest");
  const title = (expected) => page.waitForFunction((text) => document.querySelector(".review-card h1")?.textContent === text, expected);
  const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  async function drag(selector, dx, dy = 0, frames = false) {
    const box = await page.locator(selector).first().boundingBox();
    assert.ok(box);
    const x = dx < 0 ? box.x + box.width - 24 : box.x + 24;
    const y = box.y + Math.min(box.height / 2, 12);
    const point = { x, y, id: 1 };
    await touch("touchStart", [point]);
    if (frames) await shot("01-body-title-contact");
    for (let i = 1; i <= 12; i++) {
      point.x = x + dx * i / 12; point.y = y + dy * i / 12;
      await touch("touchMove", [point]); await page.waitForTimeout(30);
      if (frames && [4, 7].includes(i)) await shot(`02-title-right-progress-${i}`);
    }
    return point;
  }
  const original = await board();
  await shot("01-body-start");
  await drag(".card-reading h1", 140, 0, true);
  await page.waitForTimeout(250);
  await shot("02-title-right-held");
  assert.deepEqual(await board(), original, "Holding a body swipe must not write");
  assert.equal(await phase(), "tear", "Trusted touch from the card title must start the original tear");
  const feedbackBox = await page.locator(".swipe-feedback").boundingBox();
  const actionsBox = await page.locator(".review-actions").boundingBox();
  assert.ok(feedbackBox.y + feedbackBox.height < actionsBox.y, "Progress must not overlap the fallback buttons");
  await touch("touchEnd", []);
  await wait(async () => (await board()).find((card) => card.id === "body-1").status === "done");
  await title("B body swipe task");
  await shot("03-title-right-persisted");
  receipts.push({ point: "title-completed", board: await board() });
  pass("Trusted CDP touch starts on BODY title, holds original tear without a write, completes on release");
  assert.ok(events.some((event) => event.type === "pointerdown" && event.target === "H1" && event.trusted && event.pointerType === "touch"));
  const undo = () => page.locator(".undo").getByRole("button", { name: /^Undo / }).click();
  const undoLater = () => page.getByRole("button", { name: "Undo next card", exact: true }).click();
  const prose = ".card-reading .markdown p:first-child";
  const currentLocal = () => page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("fridgie-v1", 1);
    request.onsuccess = () => {
      const db = request.result, read = db.transaction("state").objectStore("state").get("board");
      read.onsuccess = () => { resolve(read.result); db.close(); }; read.onerror = () => reject(read.error);
    };
  }));
  await undo(); await title("A body swipe task");
  await wait(async () => (await board()).find((card) => card.id === "body-1").status === "open");
  for (const [selector, name] of [[".card-reading h1", "title"], [prose, "prose"]]) {
    const before = await board();
    let writes = 0;
    const count = (request) => { if (request.url().endsWith("/api/operations") && request.method() === "POST") writes++; };
    page.on("request", count);
    await drag(selector, -140);
    assert.equal(await phase(), "later");
    assert.match(await page.locator(".swipe-feedback").innerText(), /Next card.*Release/);
    assert.deepEqual(await board(), before);
    await shot(`04-${name}-left-held`);
    await touch("touchEnd", []);
    await title("B body swipe task");
    assert.deepEqual(await board(), before, "Left must preserve every server field, including revision, due date and position");
    assert.equal((await currentLocal()).outbox.length, 0);
    assert.equal(writes, 0);
    page.off("request", count);
    await shot(`05-${name}-left-next`);
    receipts.push({ point: `${name}-left-next`, title: await page.locator(".review-card h1").innerText(), serverUnchanged: true, writes, outbox: [] });
    await undoLater(); await title("A body swipe task");
  }
  pass("Title AND prose left swipes visibly advance the queue; zero operation requests/outbox/date/revision/coordinate writes; Undo Later restores identity");

  const beforeProse = await board();
  await drag(prose, 120);
  assert.equal(await phase(), "tear");
  assert.match(await page.locator(".swipe-feedback").innerText(), /Complete.*Release/);
  assert.deepEqual(await board(), beforeProse);
  await shot("06-prose-right-held");
  await touch("touchEnd", []);
  await wait(async () => (await board()).find((card) => card.id === "body-1").status === "done");
  await title("B body swipe task");
  receipts.push({ point: "prose-completed", board: await board() });
  await shot("07-prose-right-persisted");
  await undo(); await title("A body swipe task");
  await wait(async () => (await board()).find((card) => card.id === "body-1").status === "open");
  pass("Prose right swipe retains real paper tear, writes done only after release and supports Undo");

  // Protect both sides of the release threshold, including visible springback.
  for (const dx of [45, -45, 95, -95]) {
    const before = await board();
    await drag(prose, dx);
    assert.equal(await phase(), dx > 0 ? "tear" : "later");
    assert.match(await page.locator(".swipe-feedback").innerText(), /Keep swiping/);
    await page.evaluate(() => {
      window.swipePeels = []; window.springSteps = [];
      const el = document.querySelector(".review-surface");
      window.springObserver = new MutationObserver(() => window.springSteps.push(el.style.transform));
      window.springObserver.observe(el, { attributes: true, attributeFilter: ["style"] });
    });
    await touch("touchEnd", []);
    await rest();
    const spring = await page.evaluate(() => {
      window.springObserver.disconnect();
      return { peels: window.swipePeels, transforms: window.springSteps };
    });
    if (dx > 0) assert.ok(spring.peels.some((p) => p > 0 && p < dx / 160), "Right curl must progressively spring back");
    else assert.ok(spring.transforms.some((value) => {
      const x = Number(/translateX\(([^p]+)px\)/.exec(value)?.[1]);
      return x < 0 && x > dx;
    }), "Left paper must progressively spring back");
    assert.deepEqual(await board(), before);
    await title("A body swipe task");
  }
  // No application capture or prevention while intent is still undecided.
  const box = await page.locator(prose).boundingBox();
  const start = { x: box.x + 24, y: box.y + 12, id: 1 };
  const eventStart = events.length;
  await touch("touchStart", [start]);
  await touch("touchMove", [{ ...start, x: start.x + 5 }]);
  assert.equal(await phase(), "rest");
  const pendingId = events.filter((event) => event.type === "pointerdown").at(-1).id;
  assert.equal(await page.locator(".review-card").evaluate((el, id) => el.hasPointerCapture(id), pendingId), false);
  await touch("touchEnd", []);
  assert.ok(events.slice(eventStart).filter((event) => event.type === "pointerdown" || event.type === "pointermove").every((event) => !event.prevented));
  pass("Both subthreshold directions spring back without writes; initial 5px touch remains unprevented with no application capture");

  const beforeCancel = await board();
  for (const end of ["pointercancel", "lostcapture", "second-touch", "blur", "resize"]) {
    const point = await drag(prose, 120);
    assert.equal(await phase(), "tear", `${end} must interrupt a real body gesture`);
    if (end === "pointercancel") await touch("touchCancel", []);
    if (end === "lostcapture") {
      const id = events.filter((event) => event.type === "pointerdown").at(-1).id;
      await page.locator(".review-card").evaluate((el, id) => el.releasePointerCapture(id), id);
      await touch("touchMove", [{ ...point, x: point.x + 1 }]);
    }
    if (end === "second-touch") await touch("touchStart", [point, { x: 290, y: point.y + 30, id: 2 }]);
    if (end === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    if (end === "resize") await page.setViewportSize({ width: 390, height: 840 });
    if (end !== "pointercancel") await touch("touchEnd", []);
    await rest(); assert.deepEqual(await board(), beforeCancel); await title("A body swipe task");
    if (end === "resize") await page.setViewportSize({ width: 390, height: 844 });
  }
  pass("Real body drag safely cancels on trusted touchcancel/capture loss/second touch and synthetic blur/viewport resize; release never completes");

  const reading = page.locator(".card-reading");
  const rb = await reading.boundingBox();
  const vertical = { x: rb.x + 130, y: rb.y + rb.height - 30, id: 1 };
  await touch("touchStart", [vertical]);
  for (let i = 1; i <= 10; i++) {
    await touch("touchMove", [{ ...vertical, x: vertical.x + 2, y: vertical.y - i * 12 }]);
    await page.waitForTimeout(20);
  }
  await touch("touchEnd", []);
  await wait(() => reading.evaluate((el) => el.scrollTop > 50));
  await rest(); assert.deepEqual(await board(), beforeCancel);
  await shot("08-native-vertical-body-scroll");
  await reading.evaluate((el) => { el.scrollTop = 0; });
  await page.waitForTimeout(150);
  // Once vertical intent wins, horizontal travel cannot steal it back.
  await touch("touchStart", [start]);
  await touch("touchMove", [{ ...start, y: start.y + 15 }]);
  await touch("touchMove", [{ ...start, x: start.x + 120, y: start.y + 15 }]);
  await touch("touchEnd", []);
  await rest(); assert.deepEqual(await board(), beforeCancel);
  pass("Trusted vertical body touch actually scrolls long Markdown; vertical-first then horizontal never moves/completes the card");

  const link = page.locator(".card-reading a");
  await link.tap();
  assert.equal(await page.evaluate(() => location.hash), "#reading-link");
  await page.evaluate(() => history.replaceState(null, "", location.pathname));
  await link.focus(); await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => location.hash), "#reading-link");
  await drag(".card-reading a", 120); await touch("touchEnd", []);
  await rest(); assert.deepEqual(await board(), beforeCancel);
  assert.equal(await page.getByRole("dialog").count(), 0);
  pass("Actual Markdown link tap and keyboard Enter navigate; a horizontal drag starting on the link is excluded and never edits/completes");

  const holdBox = await page.locator(prose).boundingBox();
  const hold = { x: holdBox.x + 24, y: holdBox.y + 12, id: 1 };
  await touch("touchStart", [hold]); await page.waitForTimeout(550);
  await touch("touchMove", [{ ...hold, x: hold.x + 120 }]); await touch("touchEnd", []);
  await rest(); assert.deepEqual(await board(), beforeCancel);
  await page.evaluate(() => window.getSelection().removeAllRanges());
  // Native selection becoming noncollapsed also relinquishes a pending touch.
  await touch("touchStart", [hold]);
  await reading.evaluate((el) => {
    const range = document.createRange(); range.selectNodeContents(el.querySelector("h1"));
    window.getSelection().removeAllRanges(); window.getSelection().addRange(range);
  });
  await touch("touchMove", [{ ...hold, x: hold.x + 120 }]); await touch("touchEnd", []);
  await rest(); assert.deepEqual(await board(), beforeCancel);
  await page.evaluate(() => window.getSelection().removeAllRanges());
  pass("Stationary 550ms hold and native selection state yield to reading instead of becoming delayed body completion (physical selection handles remain unverified)");

  const pinchBox = await reading.boundingBox();
  const p1 = { x: pinchBox.x + 100, y: pinchBox.y + 70, id: 1 };
  const p2 = { x: pinchBox.x + 180, y: pinchBox.y + 70, id: 2 };
  await touch("touchStart", [p1, p2]);
  for (let i = 1; i <= 8; i++) {
    await touch("touchMove", [{ ...p1, x: p1.x - i * 8 }, { ...p2, x: p2.x + i * 8 }]);
    await page.waitForTimeout(20);
  }
  await touch("touchEnd", []);
  const scale = await page.evaluate(() => visualViewport.scale);
  assert.ok(scale > 1, `Emulated two-finger pinch must zoom browser content, scale=${scale}`);
  await rest(); assert.deepEqual(await board(), beforeCancel);
  receipts.push({ point: "trusted-emulated-pinch", scale });
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  pass("Trusted emulated two-finger body pinch actually increases visual viewport scale without a card write");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await drag(prose, -120);
  assert.equal(await page.locator(".review-surface").evaluate((el) => getComputedStyle(el).transform), "none");
  assert.match(await page.locator(".swipe-feedback").innerText(), /Next card/);
  await touch("touchEnd", []); await title("B body swipe task");
  await undoLater(); await title("A body swipe task");
  await drag(prose, 120);
  assert.equal(await page.locator(".review-card").evaluate((el) => getComputedStyle(el).opacity), "1");
  await touch("touchEnd", []);
  await wait(async () => (await board()).find((card) => card.id === "body-1").status === "done");
  await undo(); await title("A body swipe task");
  await wait(async () => (await board()).find((card) => card.id === "body-1").status === "open");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  pass("Reduced motion keeps body swipe actions and progress labels, without translated paper or progressive curl");

  const beforeOffline = await board();
  let offline = true;
  await page.route("**/api/**", (route) => offline ? route.abort("internetdisconnected") : route.continue());
  await drag(prose, 120); await touch("touchEnd", []);
  await wait(async () => (await currentLocal()).outbox.length === 1);
  await title("B body swipe task");
  await shot("09-offline-body-complete-saved");
  await undo(); await title("A body swipe task");
  await wait(async () => (await currentLocal()).outbox.length === 2);
  const queued = (await currentLocal()).outbox;
  assert.equal(queued[1].after, queued[0].id); assert.equal(queued[1].base, queued[0].base + 1);
  assert.deepEqual(await board(), beforeOffline);
  receipts.push({ point: "offline-complete-undo", outbox: queued });
  await shot("10-offline-body-undo-queued");
  offline = false; await page.locator(".connection").click();
  await wait(async () => (await currentLocal()).outbox.length === 0);
  assert.equal((await board()).find((card) => card.id === "body-1").status, "open");
  await page.unroute("**/api/**");
  receipts.push({ point: "reconnected", board: await board(), outbox: [] });
  pass("Offline BODY completion and Undo retain guarded predecessor/revision chain, drain once after reconnect, finish open");

  await page.getByRole("searchbox", { name: "Search cards" }).fill("body-1");
  await title("A body swipe task");
  await drag(".card-reading h1", -120); await touch("touchEnd", []);
  assert.equal(await page.locator(".view-count").innerText(), "1 to review");
  await undoLater(); await title("A body swipe task");
  await drag(".card-reading h1", 120); await touch("touchEnd", []);
  await wait(async () => (await board()).find((card) => card.id === "body-1").status === "done");
  await undo(); await title("A body swipe task");
  assert.equal(await page.getByRole("searchbox", { name: "Search cards" }).inputValue(), "body-1");
  assert.equal(await page.locator(".view-count").innerText(), "1 to review");
  await shot("11-body-undo-active-search");
  pass("Active search remains eligible after BODY Later/Undo Later and complete/Undo; excluded cards never enter queue");

  // CDP also produces trusted pen PointerEvents without routing through mouse selection.
  const penBox = await page.locator(".card-reading h1").boundingBox();
  const pen = { x: penBox.x + 24, y: penBox.y + 12, pointerType: "pen" };
  await cdp.send("Input.dispatchMouseEvent", { ...pen, type: "mouseMoved" });
  await cdp.send("Input.dispatchMouseEvent", { ...pen, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 12; i++) {
    await cdp.send("Input.dispatchMouseEvent", { ...pen, x: pen.x + i * 10, type: "mouseMoved", button: "left", buttons: 1 });
    await page.waitForTimeout(20);
  }
  assert.equal(await phase(), "tear");
  await cdp.send("Input.dispatchMouseEvent", { ...pen, x: pen.x + 120, type: "mouseReleased", button: "left", buttons: 0, clickCount: 1 });
  await wait(async () => (await board()).find((card) => card.id === "body-1").status === "done");
  assert.ok(events.some((event) => event.type === "pointerdown" && event.pointerType === "pen" && event.trusted && event.target === "H1"));
  await undo(); await title("A body swipe task");
  pass("Trusted CDP pen body input completes, independently of precise mouse selection policy");
  assert.deepEqual(errors, []);
  await context.close();
  result = "passed";
} catch (error) {
  failure = error.message;
  throw error;
} finally {
  await browser.close(); await runtime.stop();
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ status: result, checks, errors, failure, events, receipts, serversStopped: true,
    level: "Chrome on macOS, trusted CDP emulated touch/pen on a synthetic local API/IndexedDB board; not physical iOS/Android",
    annotation: "Evidence-only blue contact rings follow trusted PointerEvents; they are not shipped app UI" }, null, 2));
}
