// Opens the app without a signal: keeps the last version of its page and files
// on the device. Only /app, and never the API, so nothing personal is in here.
//
// Two rules keep it from ever showing a broken app:
// - while the server answers in time, the page comes from the server;
// - a page is kept only once every file it names is, so the two always match.
//
// To switch it off for everybody, replace this file's contents with the two
// lines below. Do not delete it: a browser that gets no file keeps the old one.
// In the same PR delete src/sw.test.ts and the step of e2e/signup.mjs that
// stops the frontend, or CI holds the merge.
//   self.addEventListener("install", () => self.skipWaiting());
//   self.addEventListener("activate", (e) => e.waitUntil(caches.delete("app").then(() => self.registration.unregister())));

const CACHE = "app";
const PAGE = "/app";
/** A weak signal can hold a request for minutes: after this long, what is kept. */
const SLOW_MS = 4000;

const inCache = (key) => caches.match(key, { cacheName: CACHE, ignoreVary: true }).catch(() => undefined);
const filesOf = (html) => [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(([, path]) => path))];

async function keepPage(response) {
  if (!response.ok || response.redirected) return;
  const html = await response.text();
  const files = filesOf(html);
  const before = await (await inCache(PAGE))?.text();
  if (files.length === 0 || html === before) return;
  const cache = await caches.open(CACHE);
  await cache.addAll(files); // all of them, or none and the old page stays
  // A new response: the one from the server carries the address it was asked
  // under, and that can be a link with a password reset token in it.
  await cache.put(PAGE, new Response(html, { headers: response.headers }));
  // The last version's files stay for a page of it that is open or opening.
  const wanted = [PAGE, ...files, ...filesOf(before ?? "")];
  for (const { url } of await cache.keys()) {
    if (!wanted.includes(new URL(url).pathname)) await cache.delete(url);
  }
}

/** `fresh` is the server's page, `ready` the same one with its files here. A
 *  weak signal brings the small page but not its files, so once a page is kept,
 *  the new one has to have both in time. */
async function page(fresh, ready) {
  const kept = await inCache(PAGE);
  if (!kept) return fresh;
  const slow = new Promise((resolve) => setTimeout(resolve, SLOW_MS, kept));
  // TypeError: no answer. Anything else is the storage, full for one: then the
  // server's page, or this device would stay on the old one for good.
  return Promise.race([ready, slow]).catch((error) => (error instanceof TypeError ? kept : fresh));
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

// The visit that installs this did not pass through it, so it asks for the page
// once more. Not in "activate": requests of an open page wait for that to end.
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(fetch(PAGE).then(keepPage).catch(() => undefined));
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** Links that work once. Without a signal the browser's own error page keeps
 *  their address, so a reload still works; the app would take it out and fail. */
const ONE_TIME = /[?&](verify_token|reset_token|invite|join|billing)=/;

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname, search } = new URL(request.url);
  if (request.method !== "GET" || origin !== self.location.origin) return;
  if (request.mode === "navigate" && (pathname === PAGE || pathname.startsWith(`${PAGE}/`))) {
    if (ONE_TIME.test(search)) return;
    const fresh = fetch(request);
    const ready = fresh.then(async (response) => {
      await keepPage(response.clone());
      return response;
    });
    event.waitUntil(ready.catch(() => undefined));
    event.respondWith(page(fresh, ready));
  } else if (pathname.startsWith("/assets/")) {
    event.respondWith(file(event));
  }
});
