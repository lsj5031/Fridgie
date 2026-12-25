import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";
const exec = promisify(execFile);
const builds = path.join(root, ".fixtures", `origin-builds-${Date.now()}`);
const evidence = path.join(root, "docs/artifacts", `origins-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const checks = [], errors = [], runtimes = [];
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
let browser;
try {
  for (const name of ["Kitchen", "Garden"]) {
    await exec(path.join(root, "node_modules/.bin/vite"), ["build", "--outDir", path.join(builds, name)], {
      cwd: root, env: { ...process.env, VITE_BOARD_NAME: name, VITE_BOARD_ID: name.toLowerCase() },
    });
  }
  runtimes.push(await localRuntime("origin-kitchen", 18796, { name: "Kitchen", assets: path.join(builds, "Kitchen") }));
  // Cookies ignore ports, so real deployment isolation must also use different
  // hostnames, not two ports on the same host.
  runtimes.push(await localRuntime("origin-garden", 18797, { name: "Garden", hostname: "localhost", assets: path.join(builds, "Garden") }));
  browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pages = [], identities = [];
  for (const [i, runtime] of runtimes.entries()) {
    const page = await context.newPage();
    pages.push(page);
    page.on("pageerror", (error) => errors.push(error.message.replaceAll(runtime.key, "[redacted]")));
    await page.goto(`${runtime.base}/#key=${runtime.key}`).catch(() => { throw new Error("Local origin navigation failed"); });
    await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
    const identity = await page.evaluate(async () => ({
      origin: location.origin, title: document.title, brand: document.querySelector(".brand")?.textContent,
      manifest: await (await fetch("/manifest.webmanifest")).json(), icon: await (await fetch("/icon.svg")).text(),
    }));
    identities.push(identity);
    assert.equal(identity.title, i === 0 ? "Kitchen" : "Garden");
    assert.equal(identity.manifest.name, identity.title);
    await page.getByRole("button", { name: "+ New card", exact: true }).click();
    await page.locator("[name=title]").fill(`${identity.title} only card`);
    await page.locator("[name=body]").fill(`Belongs only to ${identity.title}.`);
    await page.getByRole("button", { name: "Save card", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
    await page.waitForFunction(async () => (await (await fetch("/api/board")).json()).items.length === 1);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await page.screenshot({ path: path.join(evidence, `${identity.title.toLowerCase()}.png`), fullPage: true });
  }
  assert.notEqual(identities[0].origin, identities[1].origin);
  assert.notEqual(identities[0].manifest.id, identities[1].manifest.id);
  assert.notEqual(identities[0].icon, identities[1].icon);
  pass("Separate actual local origins serve distinct Kitchen/Garden builds, titles, brands, manifest IDs and PWA icon artwork");
  const cookies = await Promise.all(runtimes.map((runtime) => context.cookies(runtime.base)));
  assert.ok(cookies[0].find((cookie) => cookie.name === "fridgie")?.value !== cookies[1].find((cookie) => cookie.name === "fridgie")?.value, "Host-only sessions must remain distinct");
  for (const [i, page] of pages.entries()) {
    const board = await page.evaluate(async () => (await (await fetch("/api/board")).json()));
    assert.equal(board.items.length, 1);
    assert.equal(board.items[0].title, i === 0 ? "Kitchen only card" : "Garden only card");
    assert.equal(board.name, i === 0 ? "Kitchen" : "Garden");
  }
  pass("Same browser profile holds distinct host-only sessions and independent authenticated Durable Object contents without cross-board overwrite");
  await context.setOffline(true);
  for (const [i, page] of pages.entries()) {
    await page.reload();
    await page.waitForFunction((title) => document.querySelector(".card-list .card-open")?.textContent === title, i === 0 ? "Kitchen only card" : "Garden only card");
    assert.equal(await page.title(), i === 0 ? "Kitchen" : "Garden");
  }
  await context.setOffline(false);
  assert.deepEqual(errors, []);
  pass("Each origin retains its own service-worker shell and IndexedDB board through an actual offline reload");
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({
    passed: true, checks, errors, origins: identities.map(({ origin, title, manifest }) => ({ origin, title, manifest })),
    installation: "not_run; genuine separate-origin browser/offline proof, not installed native PWA evidence",
  }, null, 2));
} catch (error) {
  let message = error.message;
  for (const runtime of runtimes) message = message.replaceAll(runtime.key, "[redacted]");
  await writeFile(path.join(evidence, "failure.json"), JSON.stringify({ error: message, checks, errors }, null, 2));
  throw new Error(message);
} finally { await browser?.close(); for (const runtime of runtimes) await runtime.stop(); }
