import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";

const evidence = process.env.FRIDGIE_REVIEW_UNDO_EVIDENCE || path.join(root, "docs/artifacts", `review-undo-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const runtime = await localRuntime("review-undo", 18808);
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const checks = [], errors = [];
let result = "failed", failure;
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const wait = async (fn) => {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((resolve) => setTimeout(resolve, 50)); }
  throw new Error("Review Undo condition timed out");
};
try {
  const response = await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { Authorization: "Bearer exchange", "Content-Type": "application/json" }, body: JSON.stringify({ key: runtime.key }) });
  const { token } = await response.json();
  const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  const board = async () => (await (await api("board")).json()).items;
  const send = async (type, cardId, value) => {
    const card = (await board()).find((card) => card.id === cardId);
    const response = await api("operations", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), type, cardId, base: card?.rev || 0, value }) });
    assert.equal(response.status, 200);
  };
  for (const [id, title] of [["matching", "Milk"], ["excluded", "Laundry"], ["done", "Milk finished"], ["trash", "Milk discarded"]]) {
    await send("create", id, { title, body_md: "Synthetic filter regression only." });
  }
  await send("status", "done", { status: "done" });
  await send("delete", "trash", {});
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  assert.equal((await context.request.post(`${runtime.base}/api/session`, { headers: { Origin: runtime.base }, data: { key: runtime.key } })).status(), 200);
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  const search = page.getByRole("searchbox", { name: "Search cards" });
  const later = page.getByRole("button", { name: "Later", exact: true });
  const undo = page.locator(".undo").getByRole("button", { name: /^Undo / });
  const top = async (title) => page.waitForFunction((title) => document.querySelector(".review-card h1")?.textContent === title, title);
  const queueOne = async () => assert.equal(await page.locator(".view-count").innerText(), "1 to review");
  const reload = async () => {
    await page.goto(runtime.base);
    await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
    await search.fill("Milk");
    await page.getByRole("button", { name: "Stack", exact: true }).click();
    await top("Milk");
  };
  await reload();
  await page.evaluate(() => {
    window.reviewTitles = [];
    new MutationObserver(() => {
      const title = document.querySelector(".review-card h1")?.textContent;
      if (title) window.reviewTitles.push(title);
    }).observe(document.querySelector("main"), { childList: true, subtree: true, characterData: true });
  });
  const beforeLater = await board();
  await later.click();
  await page.getByRole("button", { name: "Undo next card", exact: true }).click();
  await top("Milk");
  await page.screenshot({ path: path.join(evidence, "later-undo.png"), fullPage: true });
  await queueOne();
  await later.click(); await top("Milk"); await queueOne();
  assert.equal(await search.inputValue(), "Milk");
  assert.ok((await page.evaluate(() => window.reviewTitles)).every((title) => title === "Milk"), "Excluded card never enters the rendered review");
  assert.deepEqual(await board(), beforeLater, "Later and Undo Later write nothing");
  pass("Active Milk search: Later → Undo Later → Later retains only Milk; Laundry, Done and Trash never appear; no server writes");

  await reload();
  await page.getByRole("button", { name: "Done →", exact: true }).click();
  await wait(async () => (await board()).find((card) => card.id === "matching").status === "done");
  await undo.click(); await top("Milk"); await queueOne();
  await later.click(); await top("Milk"); await queueOne();
  pass("Completion Undo immediately includes the restored matching open card, excluding nonmatching, Done and Trash cards");

  await reload();
  await page.getByRole("button", { name: "Done →", exact: true }).click();
  await wait(async () => (await board()).find((card) => card.id === "matching").status === "done");
  await search.fill("Laundry"); await top("Laundry");
  await undo.click();
  await wait(async () => (await board()).find((card) => card.id === "matching").status === "open");
  await top("Laundry"); await queueOne();
  await later.click(); await top("Laundry"); await queueOne();
  assert.equal(await search.inputValue(), "Laundry");
  pass("Completion Undo uses the current search, not the saved search; restored Milk stays outside the Laundry review");

  await reload();
  await page.getByRole("button", { name: "Done →", exact: true }).click();
  await wait(async () => (await board()).find((card) => card.id === "matching").status === "done");
  await page.getByRole("navigation").getByRole("button", { name: "Done", exact: true }).click();
  await undo.click();
  await wait(async () => (await board()).find((card) => card.id === "matching").status === "open");
  await wait(async () => await page.locator(".index-row").filter({ has: page.getByRole("button", { name: "Milk", exact: true }) }).count() === 0);
  assert.equal(await page.locator(".review-card").count(), 0);
  assert.equal(await page.getByRole("navigation").getByRole("button", { name: "Done", exact: true }).getAttribute("aria-pressed"), "true");
  await page.getByRole("navigation").getByRole("button", { name: "Pending", exact: true }).click();
  await search.fill("Milk");
  await page.getByRole("button", { name: "Stack", exact: true }).click();
  await top("Milk"); await queueOne();
  await later.click(); await top("Milk"); await queueOne();
  await page.screenshot({ path: path.join(evidence, "completion-undo-current-scope.png"), fullPage: true });
  pass("Completion Undo preserves the current Done scope; restored open Milk becomes review-eligible only on returning to Pending");
  assert.deepEqual(errors, []);
  await context.close();
  result = "passed";
} catch (error) {
  failure = error.message;
  throw error;
} finally {
  await browser.close(); await runtime.stop();
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ status: result, checks, errors, failure, serversStopped: true, level: "Local synthetic API/IndexedDB board, Playwright Chrome on macOS, not hardware touch" }, null, 2));
}
