// Opens the app without a signal: keeps the last version of its page and files
// on the device. Only /app, and never the API, so nothing personal is in here.
//
// Two rules keep it from ever showing a broken app:
// - while the server answers, the page comes from the server;
// - a page is kept only once every file it names is, so the two always match.
//
// To switch it off for everybody, replace this file's contents with the two
// lines below. Do not delete it: a browser that gets no file keeps the old one.
//   self.addEventListener("install", () => self.skipWaiting());
//   self.addEventListener("activate", (e) => e.waitUntil(caches.delete("app").then(() => self.registration.unregister())));

const CACHE = "app";
const PAGE = "/app";
/** A weak signal can hold a request for minutes: after this long, what is kept. */
const SLOW_MS = 4000;

const inCache = (key) => caches.match(key, { cacheName: CACHE, ignoreVary: true }).catch(() => undefined);

async function keepPage(response) {
  if (!response.ok || response.redirected) return;
  const html = await response.clone().text();
  const files = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(([, path]) => path))];
  const kept = await inCache(PAGE);
  if (files.length === 0 || (kept && (await kept.text()) === html)) return;
  const cache = await caches.open(CACHE);
  await cache.addAll(files); // all of them, or none and the old page stays
  await cache.put(PAGE, response);
  for (const { url } of await cache.keys()) {
    const { pathname } = new URL(url);
    if (pathname !== PAGE && !files.includes(pathname)) await cache.delete(url);
  }
}

async function page(fresh) {
  const kept = await inCache(PAGE);
  if (!kept) return fresh;
  const slow = new Promise((resolve) => setTimeout(resolve, SLOW_MS, kept));
  return Promise.race([fresh, slow]).catch(() => kept);
}

// A file's name changes with its contents, so a kept one is never out of date.
// This also keeps what the page does not name itself, such as the fonts.
async function file(event) {
  const kept = await inCache(event.request);
  if (kept) return kept;
  const response = await fetch(event.request);
  if (response.ok) {
    const copy = response.clone();
    event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => undefined));
  }
  return response;
}

self.addEventListener("install", () => self.skipWaiting());

// The visit that installs this did not pass through it, so it asks for the page
// once more.
self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim().then(() => fetch(PAGE)).then(keepPage).catch(() => undefined));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== self.location.origin) return;
  if (request.mode === "navigate" && (pathname === PAGE || pathname.startsWith(`${PAGE}/`))) {
    const fresh = fetch(request);
    event.waitUntil(fresh.then((response) => keepPage(response.clone())).catch(() => undefined));
    event.respondWith(page(fresh));
  } else if (pathname.startsWith("/assets/")) {
    event.respondWith(file(event));
  }
});
