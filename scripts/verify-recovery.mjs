import assert from "node:assert/strict";
import { chromium } from "playwright";
import { writeFile, readFile, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";

const runtime = await localRuntime("recovery", 18791);
const evidence = path.join(root, "docs/artifacts", `recovery-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const checks = [], timings = [], errors = [];
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeout = 15000) {
  const start = Date.now();
  while (!await predicate()) {
    assert.ok(Date.now() - start < timeout, "Observable condition timed out");
    await sleep(100);
  }
}
function command(args, input) {
  const child = spawn(process.execPath, [path.join(root, "cli/fridgie.mjs"), ...args], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", (data) => { out += data; });
  child.stderr.on("data", (data) => { err += data; });
  const exited = once(child, "exit");
  child.stdin.end(input);
  return { child, out: () => out, err: () => err, exited };
}
async function cli(args, input) {
  const child = command(args, input);
  const [code] = await child.exited;
  assert.equal(code, 0, child.err());
  return child.out();
}
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
let watcher;
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${runtime.base}/#key=${runtime.key}`).catch(() => { throw new Error("Local navigation failed"); });
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent.includes("online"));
  // Fault injection blocks transport only. The real UI, timers, IndexedDB and server run unchanged.
  let blocked = true;
  await page.route("**/api/operations", async (route) => {
    if (blocked) { timings.push(Date.now()); await route.abort("connectionfailed"); }
    else await route.continue();
  });
  await page.getByRole("button", { name: "+ New card", exact: true }).click();
  await page.locator("[name=title]").fill("Retained through retry exhaustion");
  await page.locator("[name=body]").fill("The exact durable body.");
  await page.getByRole("button", { name: "Save card", exact: true }).click();
  await waitFor(() => timings.length >= 6, 45000);
  assert.equal(timings.length, 6);
  const gaps = timings.slice(1).map((time, i) => time - timings[i]);
  for (const [i, gap] of gaps.entries()) {
    assert.ok(gap >= 1000 * 2 ** i - 150, `Retry ${i} ran too early: ${gap}`);
    assert.ok(gap < 1000 * 2 ** i + 5000, `Retry ${i} unexpectedly delayed: ${gap}`);
  }
  await sleep(18000);
  assert.equal(timings.length, 6, "No seventh attempt after five delayed retries");
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent.includes("1 saved locally"));
  await page.screenshot({ path: path.join(evidence, "retry-exhausted.png"), fullPage: true });
  blocked = false;
  await page.locator(".connection").click();
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  let snapshot = await page.evaluate(async () => (await (await fetch("/api/board")).json()));
  assert.equal(snapshot.items.length, 1);
  assert.equal(snapshot.items[0].body_md, "The exact durable body.");
  assert.equal(snapshot.items[0].rev, 1);
  pass("Real 1/2/4/8/16-second retries exhaust exactly once; pending body retained; manual recovery commits once");
  await context.setOffline(true);
  await page.getByRole("button", { name: "+ New card", exact: true }).click();
  await page.locator("[name=title]").fill("Online-event recovery");
  await page.getByRole("button", { name: "Save card", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent.includes("saved locally"));
  await context.setOffline(false);
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  snapshot = await page.evaluate(async () => (await (await fetch("/api/board")).json()));
  assert.equal(snapshot.items.length, 2);
  assert.equal(snapshot.items[1].rev, 1);
  pass("Actual browser online event resets retry budget and drains offline operation without manual retry");

  const device = path.join(runtime.project, "device.json"), keyFile = path.join(runtime.project, "key");
  await writeFile(keyFile, runtime.key, { mode: 0o600 });
  await cli(["login", "--url", runtime.base, "--key-file", keyFile, "--device", device]);
  const args = (...values) => [...values, "--device", device];
  const body = "# Pantry\n\n- Café\n- 米\n\nTrailing newline stays.\n";
  await cli(args("note", "Stdin note", "--stdin"), body);
  let local = JSON.parse(await readFile(device, "utf8"));
  const note = local.snapshot.items.find((item) => item.title === "Stdin note");
  assert.equal(note.body_md, body);
  const replacement = "**Replacement**\n\nNo accidental trimming.\n";
  await cli(args("note", note.id, "--stdin"), replacement);
  assert.equal(JSON.parse(await cli(args("show", note.id, "--json"))).body_md, replacement);
  const invalid = command(args("note", note.id, "--body", "not accepted", "--stdin"), "not accepted either");
  assert.equal((await invalid.exited)[0], 1);
  assert.match(invalid.err(), /Choose --body or --stdin/);
  assert.equal(JSON.parse(await cli(args("show", note.id, "--json"))).body_md, replacement);
  pass("Separate CLI processes preserve exact multiline UTF-8 stdin on create/update; conflicting input flags reject without mutation");
  watcher = command(args("watch", "--json", "--snapshots"));
  await waitFor(() => watcher.out().split("\n").some((line) => line.startsWith("{")));
  await cli(args("add", "Live CLI write while watching"));
  await waitFor(() => watcher.out().includes("Live CLI write while watching"));
  pass("Watch streams authoritative JSON snapshot and does not hold the device lock against a concurrent writer");
  await runtime.stop();
  await waitFor(() => watcher.err().includes("Reconnecting"));
  await cli(args("add", "Offline CLI mutation during watch"));
  assert.equal(JSON.parse(await readFile(device, "utf8")).outbox.length, 1);
  await runtime.start();
  await waitFor(() => watcher.out().includes("Offline CLI mutation during watch"), 20000);
  local = JSON.parse(await readFile(device, "utf8"));
  assert.equal(local.outbox.length, 0);
  assert.equal(local.snapshot.items.filter((item) => item.title === "Offline CLI mutation during watch").length, 1);
  assert.ok(local.snapshot.items.some((item) => item.title === "Live CLI write while watching"));
  pass("Watch reconnects after whole-runtime restart, catches up and drains latest device outbox without clobbering concurrent writes");
  watcher.child.kill("SIGINT");
  assert.equal((await watcher.exited)[0], 0);
  const jsonLines = watcher.out().trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(jsonLines.every((line) => line.type === "snapshot" && Number.isInteger(line.seq)));
  await writeFile(path.join(evidence, "watch-summary.json"), JSON.stringify({ revisions: jsonLines.map((line) => line.seq), reconnectMessages: watcher.err().split("\n").filter(Boolean) }, null, 2));
  await cli(args("add", "CLI confirmed permanent purge"));
  const purgeCard = JSON.parse(await readFile(device, "utf8")).snapshot.items.find((item) => item.title === "CLI confirmed permanent purge");
  await cli(args("trash", purgeCard.id));
  const unconfirmed = command(args("purge", purgeCard.id));
  assert.equal((await unconfirmed.exited)[0], 1);
  assert.match(unconfirmed.err(), /requires --confirm/);
  await cli(args("purge", purgeCard.id, "--confirm"));
  local = JSON.parse(await readFile(device, "utf8"));
  assert.ok(!local.snapshot.items.some((item) => item.id === purgeCard.id));
  assert.ok(local.snapshot.purged.some((item) => item.id === purgeCard.id));
  pass("CLI permanent purge requires explicit confirmation, removes cached content and retains content-free marker");
  watcher = command(args("watch", "--json", "--snapshots"));
  await waitFor(() => watcher.out().split("\n").some((line) => line.startsWith("{")));
  assert.equal(await page.evaluate(async () => (await fetch("/api/rotate", { method: "POST" })).status), 200);
  assert.equal((await watcher.exited)[0], 1);
  assert.match(watcher.err(), /authorization expired/);
  assert.ok(!watcher.err().includes("Reconnecting"));
  pass("Live CLI watch stops on rotation with an explicit authentication error, never retries revoked credentials");
  assert.deepEqual(errors, []);
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ passed: true, checks, retryGapsMs: gaps, errors, input: "synthetic; unaccelerated real browser timers; transport fault injection", runtime: "official local Wrangler" }, null, 2));
} catch (error) {
  await writeFile(path.join(evidence, "failure.json"), JSON.stringify({ error: error.message, checks, retryGapsMs: timings.slice(1).map((time, i) => time - timings[i]), errors }, null, 2));
  throw error;
} finally {
  if (watcher?.child.exitCode === null) watcher.child.kill("SIGTERM");
  await browser.close();
  await runtime.stop();
}
