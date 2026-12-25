import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";

const evidence = process.env.FRIDGIE_MOBILE_EVIDENCE || path.join(root, "docs/artifacts", `mobile-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const runtime = await localRuntime("mobile", 18806);
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const checks = [], errors = [], geometry = [];
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const wait = async (fn) => {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
  throw new Error("Mobile observable condition timed out");
};
const exchange = await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { Authorization: "Bearer exchange", "Content-Type": "application/json" }, body: JSON.stringify({ key: runtime.key }) });
const { token } = await exchange.json();
const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
const board = async () => (await (await api("board")).json()).items;
const shot = (page, name) => page.screenshot({ path: path.join(evidence, `${name}.png`), fullPage: true });
async function device(touch = false, width = 390, height = 844) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: "block" });
  assert.equal((await context.request.post(`${runtime.base}/api/session`, { headers: { Origin: runtime.base }, data: { key: runtime.key } })).status(), 200);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(runtime.base);
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  if (width <= 700) {
    const sort = page.getByLabel("Sort cards");
    assert.equal(await sort.inputValue(), "newest");
    assert.equal(await page.locator(".card-list .saved-card").first().getAttribute("data-id"), "mobile-3");
    assert.equal(await page.locator(".tear-renderer").count(), 0);
    await sort.selectOption("oldest");
    assert.equal(await page.locator(".card-list .saved-card").first().getAttribute("data-id"), "mobile-1");
    await page.getByRole("button", { name: "Stack", exact: true }).click();
    await page.locator(".review-card").waitFor();
  }
  return { context, page };
}
async function startDrag(page, dx, dy = 0, selector = ".review-card .card-head") {
  const el = page.locator(selector);
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  const x = dx < 0 ? box.x + box.width - 24 : box.x + 24, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
}
async function unchanged(page, before) {
  await page.waitForFunction(() => document.querySelector(".review-surface")?.dataset.phase === "rest");
  assert.deepEqual(await board(), before);
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await page.locator(".review-surface").getAttribute("data-phase"), "rest");
}
let outcome = "failed";
try {
  for (let i = 1; i <= 3; i++) {
    const response = await api("operations", { method: "POST", body: JSON.stringify({
      id: crypto.randomUUID(), type: "create", cardId: `mobile-${i}`, base: 0,
      value: { title: `${String.fromCharCode(64 + i)} synthetic household task +home @weekend`,
        body_md: i === 1 ? "[Local reading link](#reading-link)\n\nCopy this household note.\n\n" + Array(16).fill("A quiet place for the details. Keep reading without moving the paper.").join("\n\n") : "A small synthetic note.",
        pos_x: 120 + (i - 1) * 350, pos_y: 100 },
    }) });
    assert.equal(response.status, 200);
  }
  const original = await board();
  const { context, page } = await device();
  await page.locator(".review-card").waitFor();
  // Precise mouse reading stays native; trusted touch body swipes have their own suite.
  await page.locator(".card-reading a").click();
  assert.equal(await page.evaluate(() => location.hash), "#reading-link");
  await page.locator(".card-reading a").focus(); await page.keyboard.press("Enter");
  assert.equal(await page.getByRole("dialog").count(), 0);
  await startDrag(page, 140, 0, ".card-reading h1"); await page.mouse.up();
  await unchanged(page, original);
  await page.evaluate(() => window.getSelection().removeAllRanges());
  const copy = page.locator(".card-reading p").filter({ hasText: "Copy this household note." });
  const b = await copy.boundingBox();
  await page.mouse.move(b.x + 2, b.y + 10); await page.mouse.down();
  await page.mouse.move(b.x + 150, b.y + 10, { steps: 12 }); await page.mouse.up();
  assert.match(await page.evaluate(() => String(window.getSelection())), /Copy/);
  await page.locator(".review-card .card-foot").click();
  assert.equal(await page.getByRole("dialog").count(), 0, "Selection must not open editor");
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await page.locator(".card-reading").hover(); await page.mouse.wheel(0, 300);
  await wait(() => page.locator(".card-reading").evaluate((el) => el.scrollTop > 0));
  await unchanged(page, original);
  await shot(page, "01-native-reading-selection");
  pass("Precise mouse selection/body drag, link click/Enter and native wheel reading never edit or mutate");

  for (const end of ["pointercancel", "lostcapture", "second-pointer", "blur"]) {
    await startDrag(page, 130);
    assert.equal(await page.locator(".review-surface").getAttribute("data-phase"), "tear");
    if (end === "pointercancel") await page.locator(".review-card").dispatchEvent("pointercancel", { pointerId: 1 });
    if (end === "lostcapture") await page.locator(".review-card").evaluate((el) => el.releasePointerCapture(1));
    if (end === "second-pointer") await page.locator(".review-card .card-head").dispatchEvent("pointerdown", { pointerId: 42, isPrimary: false, pointerType: "touch", button: 0 });
    if (end === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.mouse.up(); await unchanged(page, original);
  }
  await startDrag(page, 40); await page.mouse.up(); await unchanged(page, original);
  await startDrag(page, 5, 70); await page.mouse.up(); await unchanged(page, original);
  await startDrag(page, 130); await page.setViewportSize({ width:390,height:840 });
  await page.waitForFunction(() => document.querySelector(".review-surface")?.dataset.phase === "rest");
  await page.mouse.up();
  await unchanged(page, original);
  pass("Captured swipe cancellation, capture loss, second pointer, blur, subthreshold and vertical chrome drags write nothing");

  await startDrag(page, 130);
  assert.deepEqual(await board(), original, "No completion while held");
  // A full-page capture temporarily resizes the viewport, cancelling a held gesture.
  await page.screenshot({ path:path.join(evidence,"02-original-tear-held.png"),fullPage:false });
  await page.mouse.up();
  await wait(async () => (await board()).find((c) => c.id === "mobile-1").status === "done");
  await page.waitForTimeout(8300);
  await page.locator(".undo").getByRole("button", { name: /^Undo / }).click();
  await wait(async () => (await board()).find((c) => c.id === "mobile-1").status === "open");
  await page.waitForFunction(() => document.querySelector(".review-card h1")?.textContent === "A synthetic household task");
  const beforeLater = await board();
  await startDrag(page, -130); await page.mouse.up();
  await page.getByRole("button", { name: "Undo next card", exact: true }).waitFor();
  assert.deepEqual(await board(), beforeLater);
  await page.getByRole("button", { name: "Undo next card", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".review-card h1")?.textContent === "A synthetic household task");
  pass("Original right tear commits only on release; Undo survives 8.3s; left Later/Undo remain server-write-free");

  const peels = [];
  await page.exposeFunction("recordPeel", (progress) => peels.push(progress));
  await page.evaluate(() => {
    const target = document.querySelector(".tear-renderer").contentWindow;
    const post = target.postMessage.bind(target);
    target.postMessage = (...args) => {
      if (args[0]?.message?.type === "review_peel") window.recordPeel(args[0].message.progress);
      return post(...args);
    };
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await startDrag(page, -130);
  assert.equal(await page.locator(".review-surface").evaluate((el) => getComputedStyle(el).transform), "none");
  await page.mouse.up(); await page.getByRole("button", { name: "Undo next card", exact: true }).click();
  await page.getByRole("button", { name: "Done →", exact: true }).click();
  await page.locator(".undo").getByRole("button", { name: /^Undo / }).waitFor();
  assert.ok(peels.length > 0); assert.ok(peels.every((p) => p === 0), JSON.stringify(peels));
  await page.locator(".undo").getByRole("button", { name: /^Undo / }).click();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  pass("In-session reduced motion removes left transform and all host completion/progressive curl");

  // Short viewports approximate available space, not an iOS keyboard or actual browser zoom.
  for (const [width, height] of [[320,700],[390,320],[700,360],[844,390],[720,500],[1440,1000]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => {
      for (const [edge, value] of Object.entries({ top: 24, right: 20, bottom: 18, left: 20 })) document.documentElement.style.setProperty(`--safe-${edge}`, `${value}px`);
    });
    await page.locator(".more-filters>summary").click();
    const measurement = await page.evaluate(() => {
      const rect = (el) => { const r = el.getBoundingClientRect(); return { x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height }; };
      return { width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,nav:rect(document.querySelector("nav")),main:rect(document.querySelector("main")),
        headerPadding:getComputedStyle(document.querySelector("header")).paddingTop,
        targets:[...document.querySelectorAll("header button,header summary,nav button,nav summary,nav select,.review-actions button")].filter((el) => el.checkVisibility()).map((el) => ({ label:el.textContent.trim(),...rect(el) })) };
    });
    geometry.push(measurement);
    assert.ok(measurement.scrollWidth <= width);
    assert.ok(measurement.main.y >= measurement.nav.bottom);
    for (const target of measurement.targets) {
      assert.ok(target.width >= 44 && target.height >= 44, target.label);
      assert.ok(target.x >= 20 && target.right <= width - 20, target.label);
    }
    await page.locator(".more-filters>summary").click();
    // Closed <details> descendants can retain rectangles in Chrome's hidden
    // content box. Measure the menu only when it is actually visible.
    await page.locator(".app-more>summary").click();
    const menu = await page.locator(".app-more-content").boundingBox();
    assert.ok(menu.x >= 20 && menu.x + menu.width <= width - 20);
    assert.ok(menu.y >= 24 && menu.y + menu.height <= height - 18);
    for (const button of await page.locator(".app-more-content>button").all()) {
      const box = await button.boundingBox(); assert.ok(box.width >= 44 && box.height >= 44);
    }
    await page.locator(".app-more>summary").click();
    // Search is now the single inline field, not a second modal/search entry.
    await page.keyboard.press("Meta+k");
    assert.equal(await page.locator("[name=search]").evaluate((el) => el === document.activeElement), true);
    await page.keyboard.press("Escape");
    for (const dialog of ["editor","sharing"]) {
      if (dialog === "sharing") await page.locator(".app-more>summary").click();
      const opener = dialog === "editor" ? page.getByRole("button", { name:"+ New card",exact:true }) : page.getByRole("button", { name:"Share board",exact:true });
      await opener.click();
      const surface = page.getByRole("dialog");
      const box = await surface.boundingBox();
      assert.ok(box.y >= 24 && box.y + box.height <= height - 18 + 1, `${dialog} viewport ${width}×${height}`);
      const close = page.getByRole("button", { name:dialog === "editor" ? "Close editor" : "Close sharing",exact:true });
      await close.scrollIntoViewIfNeeded();
      assert.ok((await close.boundingBox()).y >= 24);
      if (dialog === "editor") {
        const save = page.getByRole("button", { name:"Save card",exact:true });
        await save.scrollIntoViewIfNeeded();
        const sb = await save.boundingBox();
        assert.ok(sb.y >= 24 && sb.y + sb.height <= height - 18);
      }
      if (width === 390) await shot(page, `short-${dialog}`);
      await close.click();
    }
  }
  assert.deepEqual((await board()).map((c) => [c.id,c.pos_x,c.pos_y]), original.map((c) => [c.id,c.pos_x,c.pos_y]));
  pass("Six portrait/short/landscape/desktop reflows with injected four-edge insets: no overflow, 44px targets, reachable first/last dialog controls, exact saved positions");
  await context.close();

  const touch = await device(true);
  const tp = touch.page;
  const policies = await tp.evaluate(() => ({
    coarse:matchMedia("(pointer:coarse)").matches,hover:matchMedia("(hover:hover)").matches,
    touch:getComputedStyle(document.querySelector(".review-card")).touchAction,
    reading:getComputedStyle(document.querySelector(".card-reading")).userSelect,
    root:getComputedStyle(document.documentElement).overscrollBehaviorY,
    scheme:getComputedStyle(document.documentElement).colorScheme,
    viewport:document.querySelector("meta[name=viewport]").content,
  }));
  assert.equal(policies.coarse,true); assert.equal(policies.hover,false);
  assert.match(policies.touch,/pan-y/); assert.match(policies.touch,/pinch-zoom/);
  assert.equal(policies.reading,"text"); assert.equal(policies.root,"none"); assert.equal(policies.scheme,"light");
  assert.match(policies.viewport,/interactive-widget=resizes-content/); assert.doesNotMatch(policies.viewport,/maximum-scale|user-scalable/);
  await tp.locator(".more-filters>summary").tap();
  assert.ok(await tp.locator(".more-filters select").evaluate((el) => parseFloat(getComputedStyle(el).fontSize) >= 16));
  await tp.locator(".more-filters>summary").tap();
  await tp.locator(".card-reading a").tap();
  assert.equal(await tp.evaluate(() => location.hash),"#reading-link");
  assert.equal(await tp.getByRole("dialog").count(),0);
  await tp.getByRole("button",{name:"Details",exact:true}).tap();
  await tp.getByRole("dialog",{name:"Card details"}).getByRole("button",{name:"Edit",exact:true}).tap();
  for (const selector of [".editor textarea[name=title]",".editor textarea[name=body]",".editor select"]) {
    for (const font of await tp.locator(selector).evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el).fontSize)))) assert.ok(font >= 16);
  }
  await tp.getByRole("button",{name:"Close editor",exact:true}).tap();
  await tp.getByRole("button",{name:"Close details",exact:true}).tap();
  await tp.locator(".app-more>summary").tap();
  const share = tp.getByRole("button",{name:"Share board",exact:true});
  const unpressed = await share.evaluate((el) => getComputedStyle(el).backgroundColor);
  await share.hover();
  assert.equal(await share.evaluate((el) => getComputedStyle(el).backgroundColor),unpressed,"No emulated sticky hover");
  const shareBox = await share.boundingBox();
  await tp.mouse.move(shareBox.x+10,shareBox.y+10);await tp.mouse.down();
  assert.equal(await share.evaluate((el) => getComputedStyle(el).backgroundColor),"rgb(217, 242, 79)");
  assert.equal(await tp.getByRole("dialog").count(),0,"Press feedback precedes click action");
  await tp.mouse.up();
  await tp.getByRole("button",{name:"Close sharing",exact:true}).tap();
  await shot(tp,"03-touch-emulated-mobile");
  pass("Chrome coarse/no-hover capability context: trusted link/control taps, >=16px editable fonts, selectable reading, pinch/scroll/light policy and unrestricted viewport");
  await touch.context.close();

  const desktop = await device(false,1440,1000), dp = desktop.page;
  const touchIcon = dp.locator('link[rel="apple-touch-icon"]');
  assert.equal(await touchIcon.getAttribute("sizes"), "180x180");
  const icon = await dp.request.get(new URL(await touchIcon.getAttribute("href"), dp.url()).href);
  assert.equal(icon.status(), 200);
  assert.equal(icon.headers()["content-type"].split(";")[0], "image/png");
  const png = await icon.body();
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [180, 180]);
  const manifest = await (await dp.request.get(new URL("/manifest.webmanifest", dp.url()).href)).json();
  for (const [size, purpose] of [[192, "any"], [512, "any maskable"]]) {
    const entry = manifest.icons.find((candidate) => candidate.sizes === `${size}x${size}` && candidate.type === "image/png");
    assert.ok(entry, `Manifest declares a ${size}px PNG icon`);
    assert.equal(entry.purpose, purpose);
    const response = await dp.request.get(new URL(entry.src, dp.url()).href);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()["content-type"].split(";")[0], "image/png");
    const bytes = await response.body();
    assert.equal(bytes.toString("ascii", 12, 16), "IHDR");
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [size, size]);
  }
  pass("The page links a served 180 × 180 Apple Home Screen PNG and the manifest serves 192/512 PNG icons");
  await dp.waitForFunction(() => Boolean(document.querySelector("iframe")?.contentWindow?.Board));
  const frame = await (await dp.locator(".desktop iframe").elementHandle()).contentFrame();
  assert.ok(frame);
  await frame.waitForFunction(() => window.Board.stats().notes === 3);
  const beforeKeys = await frame.evaluate(() => window.Board.stats());
  for (const scope of [dp,frame]) {
    const keys = await scope.evaluate(() => ["+","=","-","0"].flatMap((key) => [false,true].map((meta) => {
      const event = new KeyboardEvent("keydown",{ key,ctrlKey:!meta,metaKey:meta,bubbles:true,cancelable:true });
      document.body.dispatchEvent(event); return { key,meta,prevented:event.defaultPrevented };
    })));
    assert.ok(keys.every((event) => !event.prevented),JSON.stringify(keys));
  }
  const afterKeys = await frame.evaluate(() => window.Board.stats());
  assert.equal(beforeKeys.zoom,afterKeys.zoom);
  assert.deepEqual(beforeKeys.pan,afterKeys.pan);
  const zoom = await frame.locator("#stage").evaluate((el) => {
    const board = window.Board;
    const clientX = 240, clientY = 180;
    const wheel = (deltaY, modifiers, deltaMode = 0) => !el.dispatchEvent(new WheelEvent("wheel", {
      deltaY, deltaMode, clientX, clientY, ...modifiers, bubbles: true, cancelable: true,
    }));
    const gesture = (type, scale) => !el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      scale, clientX, clientY,
    }));
    // Isolate the wheel maths from the reset's note-centering pan.
    board.dispatch({ type: "viewport", zoom: 1, pan_x: 0, pan_y: 0 });
    const intercepted = [wheel(100, { metaKey: true }), wheel(100, { ctrlKey: true })];
    const oneStep = board.stats();
    intercepted.push(wheel(100, { ctrlKey: true }));
    const twoSteps = board.stats();
    intercepted.push(wheel(-200, { ctrlKey: true }));
    const back = board.stats();
    intercepted.push(wheel(3, { ctrlKey: true }, 1));
    const lineStep = board.stats();
    intercepted.push(wheel(1, { ctrlKey: true }, 2));
    const pageStep = board.stats();
    board.dispatch({ type: "viewport", zoom: 1, pan_x: 0, pan_y: 0 });
    intercepted.push(wheel(5, { ctrlKey: true }));
    const pinchWheel = board.stats();
    // The HUD percentage is a reset control, not just a readout.
    board.dispatch({ type: "viewport", zoom: 1.5, pan_x: 40, pan_y: 40 });
    document.getElementById("hud-scale").click();
    const hudReset = board.stats();
    intercepted.push(gesture("gesturestart", 1), gesture("gesturechange", 1.3));
    const safariAbove = board.stats().zoom;
    intercepted.push(gesture("gesturechange", 0.8));
    return { intercepted, oneStep, twoSteps, lineStep, pageStep, pinchWheel, back, hudReset, safariAbove,
      safariBelow: board.stats().zoom, clientX, clientY, view: { width: innerWidth, height: innerHeight } };
  });
  assert.deepEqual(zoom.intercepted, [false, true, true, true, true, true, true, true, true, true]);
  assert.equal(zoom.oneStep.zoom, 0.75);
  assert.equal(zoom.twoSteps.zoom, 0.5);
  assert.equal(zoom.lineStep.zoom, 0.75);
  assert.equal(zoom.pageStep.zoom, 0.5);
  assert.equal(zoom.back.zoom, 1);
  assert.ok(zoom.pinchWheel.zoom > 0.9 && zoom.pinchWheel.zoom < 1);
  assert.equal(zoom.hudReset.zoom, 1);
  for (const { pan, zoom: scale } of [zoom.oneStep, zoom.twoSteps, zoom.lineStep, zoom.pageStep, zoom.pinchWheel, zoom.back]) {
    // The public camera stats round the pan to whole board units.
    assert.ok(Math.abs(pan.x + zoom.clientX / scale - zoom.clientX) <= 0.5);
    assert.ok(Math.abs(pan.y + zoom.clientY / scale - zoom.clientY) <= 0.5);
  }
  // Reset is 100% and centres the three synthetic cards (120..1060 × 100..340).
  assert.ok(Math.abs(zoom.hudReset.pan.x - (590 - zoom.view.width / 2)) <= 1);
  assert.ok(Math.abs(zoom.hudReset.pan.y - (220 - zoom.view.height / 2)) <= 1);
  assert.ok(zoom.safariAbove > 1 && zoom.safariBelow < 1);
  await frame.evaluate(() => window.Board.dispatch({ type: "camera", action: "reset" }));
  const canvas = await frame.locator("#stage").boundingBox();
  const point = { x: Math.round(canvas.x + 240), y: Math.round(canvas.y + 180) };
  await dp.mouse.move(point.x, point.y);
  const desktopCDP = await desktop.context.newCDPSession(dp);
  for (const [scaleFactor, direction] of [[0.65, -1], [2, 1]]) {
    await desktopCDP.send("Input.synthesizePinchGesture", { ...point, scaleFactor, gestureSourceType: "mouse" });
    const cameraZoom = await frame.evaluate(() => window.Board.stats().zoom);
    assert.ok(direction * (cameraZoom - 1) > 0);
  }
  assert.equal(await dp.evaluate(() => visualViewport.scale), 1);
  await shot(dp,"04-desktop");
  pass("Fixed 50–240% stops step once per normalized wheel notch (pixels, lines, pages), HUD reset centres cards at 100%, Safari pinch stays continuous, and trusted Chromium pinch spans 100% around the pointer");
  await desktop.context.close();
  assert.deepEqual(errors,[]);
  outcome = "passed";
} finally {
  await browser.close(); await runtime.stop();
  await writeFile(path.join(evidence,"results.json"),JSON.stringify({ status:outcome,checks,errors,geometry,serversStopped:true,
    evidenceLevel:"Playwright Chrome on macOS; mouse/keyboard/wheel, trusted emulated touch taps, synthetic cancellation/zoom events; injected safe-area variables",
    gaps:["No iOS/Safari/Android hardware or installed PWA","Short viewport is not software-keyboard verification","Zoom default handling and touch-action policy are not measured physical pinch/browser zoom","Hybrid any-pointer:coarse source policy only; no attached touch + trackpad"] },null,2));
}
