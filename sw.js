const CACHE_NAME = "diemdanh-pwa-auto-v2";
const ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.json",
  "./images/Logotachnen1.png",
  "./images/Logoweb.png",
  "./images/bg_church.jpg",
  "./images/nen2.jpg"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;

  const isSameOrigin = new URL(e.request.url).origin === self.location.origin;

  // Đối với file cùng tên miền (HTML, CSS, JS), ép bỏ qua HTTP cache của trình duyệt
  const fetchRequest = isSameOrigin
    ? new Request(e.request, { cache: "no-store" })
    : e.request;

  e.respondWith(
    fetch(fetchRequest)
      .then((networkRes) => {
        if (isSameOrigin && networkRes && networkRes.status === 200) {
          const resClone = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(e.request, resClone));
        }
        return networkRes;
      })
      .catch(() => caches.match(e.request))
  );
});