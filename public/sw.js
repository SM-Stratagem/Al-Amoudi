/* A small service worker: the shell is cached so the app opens offline, and
   the last answer for a page is kept so it can be shown with a stale notice. */
const SHELL = "pc-shell-v1";
const DATA = "pc-data-v1";
const OFFLINE = "/offline";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll([OFFLINE, "/manifest.webmanifest", "/icon.svg"])));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== SHELL && k !== DATA).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;

  /* data: answer from the network, keep the last good one for offline */
  if (url.pathname.startsWith("/api/data/")) {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(DATA).then((c) => c.put(e.request, copy)); }
          return res;
        })
        .catch(() => caches.match(e.request).then((hit) => hit ?? new Response(
          JSON.stringify({ error: "You are not connected, and we have nothing saved for this." }),
          { status: 503, headers: { "content-type": "application/json" } },
        ))),
    );
    return;
  }

  /* pages: network first, the offline page as the last resort */
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).catch(() => caches.match(OFFLINE).then((hit) => hit ?? Response.error())));
  }
});
