// Deterministic UI/UX audit. No screenshots, no baselines, no timing:
// every check is a measured invariant with a stable expectation, so it can gate CI.
// Contrast, targets, structure, names, clipping, font size, motion and layout stability.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";

const PORT = Number(process.env.FRIDGIE_AUDIT_PORT || 18810);
const evidence = process.env.FRIDGIE_AUDIT_EVIDENCE || path.join(root, "docs/artifacts", `ui-audit-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const runtime = await localRuntime("ui-audit", PORT);
// Every response carries the baseline security policy, including API errors and assets.
const requiredHeaders = ["content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy"];
const documentResponse = await fetch(`${runtime.base}/`);
const apiResponse = await fetch(`${runtime.base}/api/board`);
assert.equal(apiResponse.status, 401);
for (const response of [documentResponse, apiResponse]) {
  for (const header of requiredHeaders) assert.ok(response.headers.get(header), `missing ${header} on ${response.url}`);
  const csp = response.headers.get("content-security-policy");
  assert.match(csp, /default-src 'self'/); assert.match(csp, /frame-ancestors 'self'/); assert.match(csp, /script-src 'self' 'unsafe-inline'/);
}
assert.equal(documentResponse.headers.get("x-frame-options"), "SAMEORIGIN");
assert.equal(documentResponse.headers.get("x-content-type-options"), "nosniff");
assert.equal(documentResponse.headers.get("referrer-policy"), "no-referrer");
// Prefer an installed Chrome; fall back to Playwright's own build so CI on Linux works.
const chrome = process.env.FRIDGIE_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch(existsSync(chrome) ? { executablePath: chrome, headless: true } : { headless: true });
const findings = [];
const checks = [];
// Collect every violation for a surface, then report them together: one run shows all of it.
function violations(name, measured, { minTarget = 24, structure = true, contrast = true } = {}) {
  const out = [];
  const add = (check, detail) => out.push({ surface: name, check, detail });
  if (structure) {
    for (const id of measured.duplicateIds) add("duplicate-id", { id });
    for (const ref of measured.danglingReferences) add("dangling-reference", ref);
    for (const html of measured.unnamed) add("unnamed-control", html);
    for (const src of measured.unnamedImages) add("missing-alt", src);
    for (const src of measured.untitledFrames) add("missing-iframe-title", src);
    for (const field of measured.smallFields) add("small-editable-font", field);
    if (measured.landmarks.main !== 1) add("main-landmark-count", measured.landmarks.main);
    const main = measured.headings.filter((heading) => !heading.modal);
    if (!main.length) add("missing-heading", "main has no heading");
    else if (main.filter((heading) => heading.level === 1).length !== 1) add("h1-count", main.filter((heading) => heading.level === 1).length);
    for (let index = 1; index < main.length; index++) if (main[index].level > main[index - 1].level + 1) add("heading-order", { from: main[index - 1], to: main[index] });
  }
  if (measured.documentWidth > measured.viewport.width) add("horizontal-overflow", { documentWidth: measured.documentWidth, viewport: measured.viewport.width });
  for (const item of measured.clipped) add("clipped-text", item);
  for (const target of measured.targets) if (!target.inline && !target.disabled && (target.width < minTarget || target.height < minTarget)) add(`target-below-${minTarget}`, target);
  if (contrast) for (const item of measured.contrast) add("contrast", item);
  if (out.length) findings.push(...out);
  return out;
}

const session = await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { Authorization: "Bearer audit", "Content-Type": "application/json" }, body: JSON.stringify({ key: runtime.key }) });
assert.equal(session.status, 200);
const { token } = await session.json();
const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
async function create(id, value) {
  const response = await api("operations", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), type: "create", cardId: id, base: 0, value }) });
  assert.equal(response.status, 200);
}
async function status(id, value) {
  const card = (await (await api("board")).json()).items.find((item) => item.id === id);
  const response = await api("operations", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), type: "status", cardId: id, base: card.rev, value: { status: value } }) });
  assert.equal(response.status, 200);
}
async function edit(id, value) {
  const card = (await (await api("board")).json()).items.find((item) => item.id === id);
  const response = await api("operations", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), type: "edit", cardId: id, base: card.rev, value }) });
  assert.equal(response.status, 200);
}

// ---- In-page measurement. One expression, no framework, no timers. ----
const MEASURE = () => {
  const parseColor = (value) => {
    const match = /^rgba?\(([^)]+)\)$/.exec(value);
    if (!match) return null;
    const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const linear = (channel) => { const c = channel / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const luminance = ({ r, g, b }) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const blend = (top, bottom) => ({
    r: Math.round(top.r * top.a + bottom.r * (1 - top.a)),
    g: Math.round(top.g * top.a + bottom.g * (1 - top.a)),
    b: Math.round(top.b * top.a + bottom.b * (1 - top.a)), a: 1,
  });
  // Effective, composited background behind an element; null when unmeasurable.
  const background = (element) => {
    const stack = [];
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") return null;
      const color = parseColor(style.backgroundColor);
      if (color && color.a > 0) { stack.push(color); if (color.a === 1) break; }
    }
    if (!stack.length) return null;
    let result = stack.pop();
    while (stack.length) result = blend(stack.pop(), result);
    return result;
  };
  const visible = (element) => {
    if (element.checkVisibility && !element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, contentVisibilityAuto: true })) return false;
    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none";
  };
  const rect = (element) => { const r = element.getBoundingClientRect(); return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2), right: +r.right.toFixed(2), bottom: +r.bottom.toFixed(2) }; };
  const name = (element) => (element.getAttribute("aria-label") || element.getAttribute("title") || element.textContent || "").replace(/\s+/g, " ").trim();
  const label = (element) => (element.tagName === "BUTTON" || element.tagName === "A" || element.tagName === "SUMMARY") ? name(element) : "<" + element.tagName.toLowerCase() + ">";

  const all = [...document.querySelectorAll("body *")].filter(visible);
  const interactiveSelector = "a[href],button,select,textarea,input:not([type=hidden]),summary,[role=button],[tabindex]:not([tabindex='-1'])";

  // 1. Text contrast against the composited background behind it.
  const contrast = [];
  for (const element of all) {
    const own = [...element.childNodes].filter((node) => node.nodeType === 3 && node.textContent.trim()).map((node) => node.textContent.trim()).join(" ");
    if (!own) continue;
    const style = getComputedStyle(element);
    if (Number(style.opacity) < 1) continue;
    if (style.textShadow !== "none") continue;
    const foreground = parseColor(style.color);
    const behind = background(element);
    if (!foreground || !behind) continue;
    const size = parseFloat(style.fontSize), bold = Number(style.fontWeight) >= 700;
    const large = size >= 24 || (size >= 18.66 && bold);
    const required = large ? 3 : 4.5;
    const value = +ratio(foreground, behind).toFixed(2);
    if (value < required) contrast.push({ label: label(element), text: own.slice(0, 40), color: style.color, background: `rgb(${behind.r}, ${behind.g}, ${behind.b})`, size, bold, ratio: value, required });
  }

  // 2. Interactive targets.
  const targets = [...document.querySelectorAll(interactiveSelector)].filter(visible).map((element) => {
    const box = rect(element), style = getComputedStyle(element);
    return { label: label(element), ...box, disabled: element.matches(":disabled,[aria-disabled=true]"), inline: style.display === "inline" && element.closest("p,li,td") !== null };
  });

  // 3. Clipped text: nowrap content wider than its box, without an intended ellipsis.
  // Visually-hidden text (the sr-only recipe) is clipped on purpose and is not a finding.
  const srOnly = (element) => {
    const style = getComputedStyle(element);
    return element.getBoundingClientRect().width <= 1 && (style.clipPath !== "none" || style.overflow === "hidden");
  };
  const clipped = [];
  for (const element of all) {
    const style = getComputedStyle(element);
    if (style.whiteSpace !== "nowrap") continue;
    if (style.textOverflow === "ellipsis") continue;
    if (srOnly(element)) continue;
    if (element.scrollWidth <= element.clientWidth + 1) continue;
    if (!element.textContent.trim()) continue;
    clipped.push({ label: label(element), text: element.textContent.trim().slice(0, 40), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth });
  }

  // 4. Structure, names and references.
  const ids = [...document.querySelectorAll("[id]")].map((element) => element.id);
  const duplicateIds = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  const danglingReferences = [];
  for (const element of document.querySelectorAll("[aria-labelledby],[aria-describedby],[aria-controls],label[for]")) {
    for (const attribute of ["aria-labelledby", "aria-describedby", "aria-controls", "for"]) {
      const value = element.getAttribute(attribute);
      if (!value) continue;
      for (const id of value.split(/\s+/).filter(Boolean)) if (!document.getElementById(id)) danglingReferences.push({ attribute, id, from: label(element) });
    }
  }
  const unnamed = [...document.querySelectorAll("button,a[href],summary,[role=button]")].filter(visible).filter((element) => !name(element)).map((element) => element.outerHTML.slice(0, 90));
  const unnamedImages = [...document.querySelectorAll("img")].filter(visible).filter((element) => !element.hasAttribute("alt")).map((element) => element.src.slice(0, 80));
  const untitledFrames = [...document.querySelectorAll("iframe")].filter(visible).filter((element) => !element.getAttribute("title")).map((element) => element.src.slice(0, 80));
  const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].filter(visible).map((element) => ({ level: Number(element.tagName[1]), text: element.textContent.trim().slice(0, 40), modal: Boolean(element.closest("dialog[open]")) }));
  const landmarks = { main: document.querySelectorAll("main").length, header: document.querySelectorAll("header").length, nav: document.querySelectorAll("nav").length };

  // 5. Editable fields below 16px trigger a zoom on iOS.
  const smallFields = [...document.querySelectorAll("input:not([type=hidden]),textarea,select")].filter(visible)
    .map((element) => ({ label: label(element), size: parseFloat(getComputedStyle(element).fontSize) }))
    .filter((entry) => entry.size < 16);

  // 6. Motion under prefers-reduced-motion.
  const moving = [...document.querySelectorAll("button,.paper,.review-card,.tabs button")].filter(visible)
    .map((element) => ({ label: label(element), transition: getComputedStyle(element).transitionDuration, animation: getComputedStyle(element).animationName }))
    .filter((entry) => entry.transition.split(",").some((value) => parseFloat(value) > 0) || entry.animation !== "none");

  return {
    viewport: { width: innerWidth, height: innerHeight },
    documentWidth: document.documentElement.scrollWidth,
    contrast, targets, clipped, duplicateIds, danglingReferences, unnamed, unnamedImages, untitledFrames,
    headings, landmarks, smallFields, moving,
    main: document.querySelector("main") ? rect(document.querySelector("main")) : null,
    dock: document.querySelector(".mobile-dock") ? rect(document.querySelector(".mobile-dock")) : null,
  };
};

// Reduced motion is a separate context so the audit of the default experience stays honest.
async function page(options = {}) {
  const context = await browser.newContext(options);
  assert.equal((await context.request.post(`${runtime.base}/api/session`, { headers: { Origin: runtime.base }, data: { key: runtime.key } })).status(), 200);
  const tab = await context.newPage();
  const errors = [];
  tab.on("pageerror", (error) => errors.push(error.message));
  await tab.goto(runtime.base, { waitUntil: "domcontentloaded" });
  await tab.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  return { context, tab, errors };
}

let outcome = "failed";
const report = { checks, findings, errors: [] };
const surfaces = [];
function record(name, measured, options = {}) {
  surfaces.push({ name, ...measured });
  checks.push(name);
  violations(name, measured, options);
}
try {
  await create("audit-1", { title: "(A) Kitchen shopping +home @shops", body_md: "Oat milk, lemons and a loaf.\n\n- Oat milk\n- Lemons", color: "sand" });
  await create("audit-2", { title: "Quarterly maintenance +home @admin", body_md: "## Filters\n\nChange the water filter and descale the kettle before winter.", kind: "note", color: "sage" });
  await create("audit-3", { title: "A deliberately long single-word household label to test wrapping +home", body_md: "Short.", color: "slate" });
  await create("audit-4", { title: "Book the chimney sweep +home @errands", body_md: "Tuesday or Thursday morning.", color: "terracotta" });
  await status("audit-4", "done");

  const touch = await page({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block" });
  const { tab } = touch;
  await tab.locator(".card-list .saved-card").first().waitFor();
  record("mobile list", await tab.evaluate(MEASURE), { minTarget: 44 });

  // A remote mutation is pushed as one item/event and applied without refetching the whole board.
  const boardFetches = [];
  tab.on("request", (request) => { if (new URL(request.url()).pathname === "/api/board") boardFetches.push(request.url()); });
  await edit("audit-2", { title: "Remote incremental update +home @admin", body_md: "## Filters\n\nUpdated remotely." });
  await tab.getByRole("button", { name: "Remote incremental update", exact: true }).waitFor();
  assert.deepEqual(boardFetches, [], "a normal remote edit should not refetch /api/board");

  // Closing details must restore focus and scroll position.
  const opener = tab.locator(".card-list .saved-card .card-open").first();
  const before = await tab.evaluate(() => ({ scrollY, row: document.querySelector(".saved-card").getBoundingClientRect().y }));
  await opener.click();
  await tab.getByRole("dialog", { name: "Card details" }).waitFor();
  record("mobile details", await tab.evaluate(MEASURE));
  assert.equal(await tab.evaluate(() => document.querySelector("dialog[open]")?.matches(":modal")), true, "details opens as a native modal");
  await tab.keyboard.press("Escape");
  await tab.getByRole("dialog").waitFor({ state: "detached" });
  const after = await tab.evaluate(() => ({ scrollY, row: document.querySelector(".saved-card").getBoundingClientRect().y }));
  assert.deepEqual(after, before, "closing details restores scroll and row position");
  assert.equal(await opener.evaluate((element) => element === document.activeElement), true, "closing details returns focus to the opener");

  await tab.getByRole("navigation", { name: "Card destinations" }).getByRole("button", { name: /Done/ }).click();
  await tab.locator(".card-list .saved-card").first().waitFor();
  record("mobile done", await tab.evaluate(MEASURE), { minTarget: 44 });

  await tab.getByRole("navigation", { name: "Card destinations" }).getByRole("button", { name: /Pending/ }).click();
  await tab.getByRole("button", { name: "Stack", exact: true }).click();
  await tab.locator(".review-card").waitFor();
  record("mobile stack", await tab.evaluate(MEASURE), { minTarget: 44 });
  // The status strip appears inside the bottom dock. It must not cover content or move controls.
  const controls = () => tab.evaluate(() => [...document.querySelectorAll(".review-actions button, .mobile-tabs button")].map((element) => { const box = element.getBoundingClientRect(); return { text: element.textContent.replace(/\s+/g, " ").trim(), x: Math.round(box.x), y: Math.round(box.y) }; }));
  const controlsBefore = await controls();
  await tab.getByRole("button", { name: "Done →", exact: true }).click();
  await tab.locator(".undo").waitFor();
  assert.ok(await tab.locator("[role=status]").count() >= 1, "status feedback is announced in a live region");
  const withStatus = await tab.evaluate(MEASURE);
  record("mobile stack with status", withStatus, { minTarget: 44 });
  assert.deepEqual(await controls(), controlsBefore, "status feedback must not move review actions or the bottom dock");
  assert.ok(withStatus.dock.y >= withStatus.main.bottom - 0.5, `bottom dock overlaps content (${withStatus.dock.y} < ${withStatus.main.bottom})`);
  assert.ok(withStatus.dock.bottom <= 844.5, "bottom dock stays inside the viewport");
  await tab.locator(".undo button").click();
  await tab.waitForFunction(() => document.querySelector(".undo")?.textContent?.includes("Undone"));

  await tab.getByRole("navigation", { name: "Card destinations" }).getByRole("button", { name: /Pending/ }).click();
  // Scroll to the very end of the list: the sticky dock must never cover the last card.
  await tab.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const bottom = await tab.evaluate(() => {
    const last = [...document.querySelectorAll(".card-list .saved-card")].at(-1)?.getBoundingClientRect();
    const dock = document.querySelector(".mobile-dock")?.getBoundingClientRect();
    return { lastBottom: last?.bottom ?? null, dockTop: dock?.top ?? null, scrollY, max: document.documentElement.scrollHeight - innerHeight };
  });
  assert.ok(bottom.scrollY >= bottom.max - 1, "the page scrolls to its end");
  assert.ok(bottom.lastBottom !== null && bottom.dockTop !== null && bottom.lastBottom <= bottom.dockTop + 0.5, `the dock covers the last card (${bottom.lastBottom} > ${bottom.dockTop})`);

  // Negative control: the detector must flag a known-bad colour, or a clean report means nothing.
  await tab.evaluate(() => {
    const probe = document.createElement("button");
    probe.dataset.auditProbe = "";
    probe.textContent = "Low contrast probe";
    probe.style.cssText = "position:fixed;left:8px;top:8px;z-index:99;background:#f1efe9;color:#e0ddd3;font-size:14px;border:0";
    document.body.append(probe);
  });
  const negative = await tab.evaluate(MEASURE);
  assert.ok(negative.contrast.some((item) => item.text === "Low contrast probe"), "contrast detector misses a known-bad pair");
  await tab.evaluate(() => document.querySelector("[data-audit-probe]")?.remove());

  await tab.getByRole("navigation", { name: "Card destinations" }).getByRole("button", { name: /New card/ }).click();
  await tab.getByRole("dialog", { name: "New card" }).waitFor();
  record("mobile editor", await tab.evaluate(MEASURE));
  await tab.locator("[name=title]").fill("+home @desk");
  await tab.locator("[name=body]").fill("Body with **markdown** and a [link](#audit).");
  assert.equal(await tab.locator("#title-error").isVisible(), true, "an invalid title is explained inline");
  record("mobile editor invalid", await tab.evaluate(MEASURE));
  await tab.keyboard.press("Escape");
  await tab.getByRole("button", { name: "Discard unsaved changes", exact: true }).click();
  await tab.getByRole("button", { name: "Confirm discard draft", exact: true }).click();
  await tab.getByRole("dialog").waitFor({ state: "detached" });
  report.errors.push(...touch.errors);
  assert.deepEqual(touch.errors, []);

  const calm = await page({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce", serviceWorkers: "block" });
  await calm.tab.locator(".card-list .saved-card").first().waitFor();
  record("reduced motion", await calm.tab.evaluate(MEASURE), { minTarget: 44 });
  assert.deepEqual((await calm.tab.evaluate(MEASURE)).moving, [], "reduced motion removes every transition and animation");
  await calm.context.close();

  for (const [width, height, minTarget] of [[320, 700, 44], [360, 640, 44], [700, 360, 44], [1024, 768, 24], [1440, 1000, 24]]) {
    const view = await page({ viewport: { width, height }, serviceWorkers: "block" });
    await view.tab.locator("main").first().waitFor();
    const measured = await view.tab.evaluate(MEASURE);
    record(`${width}x${height}`, measured, { minTarget });
    if (width >= 701) {
      assert.equal(await view.tab.locator("iframe[title='Free paper board']").count(), 1, `${width}: desktop keeps the board renderer`);
      assert.equal(await view.tab.locator(".mobile-dock").count(), 0, `${width}: the mobile dock is absent on desktop`);
    }
    report.errors.push(...view.errors);
    assert.deepEqual(view.errors, [], `${width}x${height}: page errors`);
    await view.context.close();
  }
  outcome = "passed";
} catch (error) {
  report.failure = error.message;
  console.error(`FAIL ${error.message}`);
} finally {
  await browser.close();
  await runtime.stop();
  // Keep the evidence readable: measured surfaces are summarized, full violations live in findings.
  const summary = surfaces.map(({ name, viewport, main, dock, contrast, targets, clipped, headings }) => ({ name, viewport, main, dock, contrast: contrast.length, targets: targets.length, clipped: clipped.length, headings }));
  const status = outcome === "passed" && findings.length === 0 ? "passed" : "failed";
  const payload = { status, base: runtime.base.replace(/:\d+$/, ""), checks, findings, surfaces: summary, errors: report.errors, failure: report.failure };
  const target = path.join(evidence, status === "passed" ? "results.json" : "failure.json");
  await writeFile(target, JSON.stringify(payload, null, 2));
  console.log(`${status.toUpperCase()}: ${findings.length} finding(s), evidence ${target}`);
  if (status !== "passed") process.exitCode = 1;
}
