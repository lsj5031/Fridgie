// Offline shell only. Never cache session exchange or API responses here.
const CACHE = "fridgie-shell-v4";
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    // Initial HTML/JS loads before this worker controls the page. Precache the
    // actual build assets now, rather than requiring a second online visit.
    const response = await fetch("/shell-assets.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Offline asset inventory unavailable");
    const assets = await response.json();
    if (!Array.isArray(assets) || assets.some((file) => typeof file !== "string" || !file.startsWith("/assets/") || file.includes(".."))) throw new Error("Invalid offline asset inventory");
    const cache = await caches.open(CACHE);
    await cache.addAll(["/", "/icon.svg", "/apple-touch-icon-180.png", "/icon-192.png", "/icon-512.png", "/manifest.webmanifest", "/board-board.html", "/board-board.html?review", "/board-bridge.js", ...assets]);
  })());
  self.skipWaiting();
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then(async (keys) => {
    await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  }));
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== "GET" || url.pathname.startsWith("/api/")) return;
  event.respondWith(fetch(event.request).then((response) => {
    if (response.ok) { const copy = response.clone(); void caches.open(CACHE).then((cache) => cache.put(event.request, copy)); }
    return response;
  }).catch(async () => (await caches.match(event.request)) || (event.request.mode === "navigate" ? await caches.match("/") : Response.error())));
});
