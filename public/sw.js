/* A small service worker: the shell is cached so the app opens offline, and
   the offline page is shown when there is no network at all.

   It never stores an /api/ answer. It used to keep every data response on
   disk for offline use, ignoring "no-store", and sign-out did not clear it:
   on a shop PC shared between people, the last person's costs, HR records
   and customer credit stayed in the browser and were served to whoever came
   next. A data answer is only ever the network's. */
const SHELL = "pc-shell-v2";
const OFFLINE = "/offline";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll([OFFLINE, "/manifest.webmanifest", "/icon.png"])));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  /* Everything but the current shell goes, including the old data cache
     (pc-data-v1) that earlier versions filled. */
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/* Sign-out (lib/sx/api.ts) asks for anything personal to be dropped. The
   shell holds nothing personal, so it stays and the app still opens offline. */
self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "clear-data") {
    e.waitUntil(caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k)))));
  }
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;

  /* data: straight to the network, never stored. Offline, a plain JSON
     answer the page already knows how to show. */
  if (url.pathname.startsWith("/api/")) {
    e.respondWith(
      fetch(e.request).catch(() => new Response(
        JSON.stringify({ error: "You are not connected. Check your connection and try again." }),
        { status: 503, headers: { "content-type": "application/json", "cache-control": "no-store" } },
      )),
    );
    return;
  }

  /* pages: network first, the offline page as the last resort */
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).catch(() => caches.match(OFFLINE).then((hit) => hit ?? Response.error())));
  }
});

/* App notifications (server/webpush.ts). The payload is JSON:
   { title, body, url, tag }. A tag makes a newer one replace an older one
   with the same tag, so a second code takes the first one's place. */
self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; }
  catch { data = { body: e.data ? e.data.text() : "" }; }
  const title = typeof data.title === "string" && data.title ? data.title : "New notification";
  const options = {
    body: typeof data.body === "string" ? data.body : "",
    icon: "/icon.png",
    badge: "/icon.png",
    data: { url: typeof data.url === "string" ? data.url : "/dashboard" },
  };
  if (typeof data.tag === "string" && data.tag) {
    options.tag = data.tag;
    options.renotify = true;
  }
  e.waitUntil(self.registration.showNotification(title, options));
});

/* A tap opens the page the notification is about: an open window of this
   app if there is one, a new one if not. Only ever a page on this site. */
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  let target = new URL("/dashboard", location.origin);
  try {
    const asked = new URL((e.notification.data && e.notification.data.url) || "/dashboard", location.origin);
    if (asked.origin === location.origin) target = asked;
  } catch { /* keep the dashboard */ }
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of open) {
      if (new URL(c.url).origin !== location.origin) continue;
      await c.focus();
      if ("navigate" in c) {
        try { await c.navigate(target.href); } catch { /* not ours to steer */ }
      }
      return;
    }
    await self.clients.openWindow(target.href);
  })());
});
