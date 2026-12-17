// Adding a card from the header must leave the rest of the board on screen.
// Regression for: a new card appeared alone, Reset view did nothing, and only
// Tidy board brought the other cards back.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";

const runtime = await localRuntime("reveal", 18832);
const evidence = path.join(root, "docs/artifacts", `reveal-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const checks = [], errors = [];
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
await context.request.post(`${runtime.base}/api/session`, { headers: { Origin: runtime.base }, data: { key: runtime.key } });
const exchange = await fetch(`${runtime.base}/api/session`, { method: "POST", headers: { Authorization: "Bearer exchange", "Content-Type": "application/json" }, body: JSON.stringify({ key: runtime.key }) });
const { token } = await exchange.json();
const api = (route, init = {}) => fetch(`${runtime.base}/api/${route}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
const board = async () => (await (await api("board")).json()).items;
let board_items = [];
const send = (type, cardId, value = {}) => api("operations", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), type, cardId, base: board_items.find((card) => card.id === cardId)?.rev ?? 0, value }) });
const create = async (id, value) => {
  assert.equal((await send("create", id, value)).status, 200);
  board_items = await board();
};
const page = await context.newPage();
page.on("pageerror", (error) => errors.push(error.message));
let result = "failed", failure;
try {
  // A realistically full board: two screens of cards, so a slot counted by
  // index lands below the fold.
  for (let i = 0; i < 16; i++) {
    await create(`card-${i}`, { title: `Household card ${i}`, pos_x: 96 + (i % 4) * 272, pos_y: 96 + Math.floor(i / 4) * 264 });
  }
  await page.goto(runtime.base);
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  await page.waitForFunction(() => document.querySelector(".desktop iframe")?.contentWindow?.Board?.stats().notes === 16);
  const frame = await (await page.locator(".desktop iframe").elementHandle()).contentFrame();
  const camera = () => frame.evaluate(() => window.Board.stats());
  const view = await frame.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const visible = (stats, cards) => {
    const rect = { x: stats.pan.x, y: stats.pan.y, w: view.w / stats.zoom, h: view.h / stats.zoom };
    return cards.filter((card) => card.pos_x + 240 > rect.x && card.pos_x < rect.x + rect.w &&
      card.pos_y + 240 > rect.y && card.pos_y < rect.y + rect.h);
  };
  await frame.evaluate(() => window.Board.dispatch({ type: "camera", action: "reset" }));
  const open = () => board_items.filter((card) => card.status === "open" && !card.deleted_at);
  const before = visible(await camera(), open());
  assert.ok(before.length > 0, "the board starts with cards on screen");

  // Exactly the user's path: the header button, not a double-click.
  await page.getByRole("button", { name: "+ New card" }).click();
  await page.getByRole("dialog", { name: "New card" }).waitFor();
  await page.locator("[name=title]").fill("Brand new card");
  await page.locator("[name=body]").fill("Added from the header.");
  await page.getByRole("button", { name: "Save card", exact: true }).click();
  await page.getByRole("dialog", { name: "New card" }).waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector(".desktop iframe").contentWindow.Board.stats().notes === 17, null, { timeout: 5000 })
    .catch(async () => { assert.equal((await camera()).notes, 17, "the new card reached the board"); });
  board_items = await board();
  const created = board_items.find((card) => card.title === "Brand new card");
  assert.ok(created, "the card was saved");

  await page.waitForTimeout(1500); // Let the placement move commit and settle.
  board_items = await board();
  const placed = board_items.find((card) => card.id === created.id);
  const after = await camera();
  const openNow = open();
  const stillThere = visible(after, openNow.filter((card) => card.id !== created.id));
  await page.screenshot({ path: path.join(evidence, "after-add.png") });
  console.log(`before: ${before.length} cards visible; new card stored at ${placed.pos_x},${placed.pos_y}; after: camera ${after.pan.x},${after.pan.y}@${after.zoom}, ${stillThere.length} of ${openNow.length - 1} other cards visible`);
  assert.ok(visible(after, [placed]).length === 1, `the new card is on screen at ${placed.pos_x},${placed.pos_y} (camera ${after.pan.x},${after.pan.y} @${after.zoom})`);
  // The complaint: the board vanished and only the new card remained.
  assert.ok(stillThere.length >= before.length - 1,
    `the board is still on screen after saving: ${stillThere.length} of the ${before.length} cards that were visible (camera ${after.pan.x},${after.pan.y} @${after.zoom})`);
  pass("A card added from the header appears without hiding the rest of the board");

  // Reset view must restore the board, not leave the camera stranded.
  await page.getByRole("button", { name: "Reset view", exact: true }).click();
  await page.waitForTimeout(500);
  const reset = await camera();
  const resetVisible = visible(reset, openNow);
  console.log(`after Reset view: camera ${reset.pan.x},${reset.pan.y}@${reset.zoom}, ${resetVisible.length} of ${openNow.length} cards visible`);
  assert.ok(resetVisible.length >= before.length,
    `Reset view shows the board again: ${resetVisible.length} cards (camera ${reset.pan.x},${reset.pan.y})`);
  pass("Reset view brings the board back after adding a card");

  // A second card, then Reset view must not be the only way back.
  await page.getByRole("button", { name: "+ New card" }).click();
  await page.locator("[name=title]").fill("Second new card");
  await page.getByRole("button", { name: "Save card", exact: true }).click();
  await page.getByRole("dialog", { name: "New card" }).waitFor({ state: "detached" });
  await page.waitForTimeout(1200);
  board_items = await board();
  const second = board_items.find((card) => card.title === "Second new card");
  const twice = await camera();
  assert.ok(visible(twice, [second]).length === 1, "the second card is on screen");
  assert.ok(visible(twice, open().filter((card) => card.id !== second.id)).length > 0, "the board is still visible after a second add");
  pass("Adding several cards in a row keeps the board in view");

  assert.deepEqual(errors, []);
  result = "passed";
} catch (error) {
  failure = error.message;
  await page.screenshot({ path: path.join(evidence, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await writeFile(path.join(evidence, "result.json"), JSON.stringify({ result, checks, failure, errors }, null, 2));
  await browser.close();
  await runtime.stop();
}