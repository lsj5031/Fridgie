import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, mkdtemp, rm, writeFile, readFile, chmod, unlink } from "node:fs/promises";
import { X509Certificate, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { request } from "node:http";
import path from "node:path";
import { localRuntime, root } from "./local-runtime.mjs";
const exec = promisify(execFile);
await mkdir(path.join(root, ".fixtures"), { recursive: true, mode: 0o700 });
const privateDir = await mkdtemp(path.join(root, ".fixtures", "tls-material-"));
try {
const cert = path.join(privateDir, "cert.pem"), key = path.join(privateDir, "key.pem"), qrFile = path.join(privateDir, "qr.png");
const config = path.join(privateDir, "openssl.cnf");
await writeFile(config, `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n`, { mode: 0o600 });
await exec("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-keyout", key, "-out", cert, "-config", config]);
await chmod(key, 0o600);
const tls = await localRuntime("tls", 18794, { tls: { cert, key } });
const plain = await localRuntime("http-host", 18795);
const evidence = path.join(root, "docs/artifacts", `tls-qr-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const checks = [], errors = [];
const pass = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const spki = new X509Certificate(await readFile(cert)).publicKey.export({ type: "spki", format: "der" });
const pin = createHash("sha256").update(spki).digest("base64");
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: [`--ignore-certificate-errors-spki-list=${pin}`] });
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message.replaceAll(tls.key, "[redacted]")));
  await page.goto(`${tls.base}/#key=${tls.key}`).catch(() => { throw new Error("Local TLS navigation failed"); });
  await page.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  const cookie = (await context.cookies()).find((cookie) => cookie.name === "fridgie");
  assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === "Strict");
  assert.equal(await page.evaluate(() => document.cookie.includes("fridgie=")), false);
  const tlsHeaders = await page.evaluate(async () => {
    const response = await fetch(location.href);
    return { hsts: response.headers.get("strict-transport-security"), csp: response.headers.get("content-security-policy") };
  });
  assert.match(tlsHeaders.hsts || "", /max-age=31536000/);
  assert.match(tlsHeaders.csp || "", /upgrade-insecure-requests/);
  assert.equal(await page.evaluate(() => new Promise((resolve) => {
    const socket = new WebSocket(`wss://${location.host}/api/events`);
    const timer = setTimeout(() => { socket.close(); resolve(false); }, 10000);
    socket.onopen = () => socket.send("ping");
    socket.onmessage = (event) => { clearTimeout(timer); socket.close(1000); resolve(event.data === "pong"); };
    socket.onerror = () => { clearTimeout(timer); resolve(false); };
  })), true);
  await page.screenshot({ path: path.join(evidence, "local-tls-board.png"), fullPage: true });
  pass("Real local TLS Worker exchange sets Secure/HttpOnly/SameSite Strict cookie; authenticated browser and WSS become online");
  const status = await new Promise((resolve, reject) => {
    const req = request(`${plain.base}/api/session`, { method: "POST", headers: { Host: "household.test", Authorization: "Bearer exchange", "Content-Type": "application/json" } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject);
    req.end(JSON.stringify({ key: plain.key }));
  });
  assert.equal(status, 403);
  pass("Non-loopback HTTP hostname rejected through actual HTTP request, without exposing listener outside loopback");
  await page.locator(".app-more>summary").click();
  await page.getByRole("button", { name: "Share board" }).click();
  await page.locator(".sharing input").fill(tls.key);
  await page.locator("img.qr").waitFor();
  // Keep the key-bearing QR private and ephemeral, never in committed screenshots.
  const dataURL = await page.locator("img.qr").getAttribute("src");
  await writeFile(qrFile, Buffer.from(dataURL.split(",")[1], "base64"), { mode: 0o600 });
  let decoded;
  try {
    const output = await exec("/usr/bin/swift", [path.join(root, "scripts/decode-qr.swift"), qrFile], {
      env: { ...process.env, CLANG_MODULE_CACHE_PATH: path.join(privateDir, "clang-cache"), SWIFT_MODULECACHE_PATH: path.join(privateDir, "swift-cache") },
      maxBuffer: 1024 * 1024,
    });
    decoded = output.stdout.trim();
  } catch { throw new Error("Offline Vision QR decoding failed; private payload not logged"); }
  assert.ok(decoded === `${tls.base}/#key=${encodeURIComponent(tls.key)}`, "Decoded QR must match local fragment URL");
  const fresh = await browser.newContext({ ignoreHTTPSErrors: true });
  const scanned = await fresh.newPage();
  let leaked = false;
  scanned.on("request", (request) => { if (request.url().includes(tls.key)) leaked = true; });
  await scanned.goto(decoded).catch(() => { throw new Error("Decoded local QR navigation failed"); });
  await scanned.waitForFunction(() => document.querySelector(".connection")?.textContent === "online");
  assert.equal(await scanned.evaluate(() => location.hash), "");
  assert.equal(leaked, false);
  assert.ok((await fresh.cookies()).find((cookie) => cookie.name === "fridgie")?.secure);
  pass("Actual UI-generated QR decoded offline by macOS Vision; fresh browser exchanges fragment, clears it and never sends key in request URL");
  assert.deepEqual(errors, []);
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ passed: true, checks, errors, tls: "self-signed local test certificate; browser test context explicitly trusts it", qr: "actual generated PNG decoded by Vision, not native phone scan" }, null, 2));
} catch (error) {
  await writeFile(path.join(evidence, "failure.json"), JSON.stringify({ error: error.message.replaceAll(tls.key, "[redacted]").replaceAll(plain.key, "[redacted]"), checks, errors }, null, 2));
  throw new Error(error.message.replaceAll(tls.key, "[redacted]").replaceAll(plain.key, "[redacted]"));
} finally {
  await browser.close();
  await tls.stop(); await plain.stop();
  for (const file of [key, cert, qrFile, config]) await unlink(file).catch((error) => { if (error.code !== "ENOENT") throw error; });
}
} finally {
  // This exclusive mkdtemp directory contains only this run's private test
  // certificate, QR and native compiler caches.
  await rm(privateDir, { recursive: true });
}
