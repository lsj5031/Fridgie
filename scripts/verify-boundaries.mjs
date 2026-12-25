import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";
const runtime = await localRuntime("boundaries", 18791);
const evidence = path.join(root, "docs/artifacts", `boundaries-${Date.now()}`);
await mkdir(evidence);
const checks = [], errors = [];
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await context.newPage();
page.on("pageerror", (error) => errors.push(error.message));
const shot = (name) => page.screenshot({ path: path.join(evidence, `${name}.png`) });
async function openIndex() {
  await page.locator(".card-list").waitFor();
}
async function openCardMore() {
  const menu = page.locator(".saved-card .card-more");
  if (!await menu.evaluate((el) => el.open)) await menu.locator("summary").click();
}
const poll = async (fn) => {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
  throw new Error("Observable state did not settle");
};
try {
  await page.goto(`${runtime.base}/#key=${runtime.key}`).catch(() => { throw new Error("Local navigation failed"); });
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent.includes("online"));
  await page.getByText("No pending cards.", { exact: true }).waitFor();
  assert.equal(await page.locator(".stack-edge").count(), 0);
  await shot("empty");
  pass("Empty authenticated board shows no pending cards without phantom card edges");
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  const response = await context.request.post(`${runtime.base}/api/operations`, {
    headers: { Origin: runtime.base }, data: { id: crypto.randomUUID(), type: "create", cardId: "boundary-one", base: 0, value: { title: "Only one card", body_md: "A **real** task.\n\n<script>window.fridgieXss=true</script>\n<img src=x onerror='window.fridgieXss=true'>" } },
  });
  assert.equal(response.status(), 200);
  await page.getByRole("heading", { name: "Only one card" }).waitFor();
  assert.equal(await page.locator(".stack-edge").count(), 0);
  assert.equal(await page.evaluate(() => window.fridgieXss), undefined);
  assert.equal(await page.locator(".markdown script,.markdown img").count(), 0);
  await shot("one-card");
  pass("One-card stack has no invented underlying cards; Markdown scripts and remote images removed");
  await page.getByRole("button", { name: "Later", exact: true }).click();
  await page.getByRole("heading", { name: "Only one card" }).waitFor();
  await page.getByRole("button", { name: "Later", exact: true }).click();
  await page.getByRole("heading", { name: "Pass complete." }).waitFor();
  await page.getByRole("button", { name: "Start another pass" }).click();
  await page.getByRole("heading", { name: "Only one card" }).waitFor();
  pass("Single-card left postponement terminates; explicit remainder starts a new pass");
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent.includes("online"));
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".review-card")?.dataset.textureReady === "boundary-one");
  await context.setOffline(true);
  const box = await page.locator(".review-card .card-head").boundingBox();
  await page.mouse.move(box.x + 30, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + box.height / 2, { steps: 12 }); await page.mouse.up();
  await page.getByText("No pending cards.", { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent.includes("1 saved locally"));
  await page.reload();
  await page.getByText("No pending cards saved here.", { exact: true }).waitFor();
  await shot("offline-swipe-reload");
  await context.setOffline(false); await page.locator(".connection").click();
  await poll(async () => {
    const snapshot = await (await context.request.get(`${runtime.base}/api/board`)).json();
    return snapshot.items[0].status === "done" && snapshot.items[0].rev === 2;
  });
  await page.locator(".connection").click();
  await page.waitForTimeout(200);
  const after = await (await context.request.get(`${runtime.base}/api/board`)).json();
  assert.equal(after.items[0].rev, 2);
  await shot("all-done");
  pass("Offline right swipe survives offline reload and reconnect; repeated sync does not complete twice");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await openIndex();
  await page.getByRole("button", { name: "Return to pending", exact: true }).click();
  await poll(async () => (await (await context.request.get(`${runtime.base}/api/board`)).json()).items[0].status === "open");
  await page.locator(".more-filters>summary").click();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await openIndex();
  await openCardMore();
  await page.getByRole("button", { name: "Archive", exact: true }).last().click();
  await poll(async () => (await (await context.request.get(`${runtime.base}/api/board`)).json()).items[0].status === "archived");
  await page.getByRole("button", { name: "Archive", exact: true }).first().click();
  await openIndex();
  await openCardMore();
  await page.getByRole("button", { name: "Move to Trash", exact: true }).click();
  await poll(async () => Boolean((await (await context.request.get(`${runtime.base}/api/board`)).json()).items[0].deleted_at));
  await page.locator(".app-more>summary").click();
  await page.locator(".app-more").getByRole("button", { name: "Trash", exact: true }).click();
  await openIndex();
  await page.getByRole("button", { name: "Restore card", exact: true }).click();
  await poll(async () => !(await (await context.request.get(`${runtime.base}/api/board`)).json()).items[0].deleted_at);
  pass("Done/reopen/archive/trash/recovery buttons mutate real durable state at phone width");
  assert.deepEqual(errors, []);
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ date: "2026-10-31", result: "passed", level: "rendered + synthetic; no native device", checks }, null, 2));
  console.log(`Evidence: ${path.relative(root, evidence)}`);
} catch (error) {
  await shot("failure");
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ result: "failed", checks, error: String(error).replaceAll(runtime.key, "[redacted]"), errors }, null, 2));
  throw error;
} finally { await context.close(); await browser.close(); await runtime.stop(); }
