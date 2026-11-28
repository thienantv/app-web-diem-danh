const CACHE_NAME = "diemdanh-pwa-auto";
const ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.json",
  "./images/Logotachnen1.png",
  "./images/Logoweb.png",
  "./images/bg_church.jpg"
];

// 1. Cài đặt và lưu bộ khung ban đầu
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

// 2. Dọn dẹp các cache cũ (nếu còn sót từ v1..v5)
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// 3. Network-First + Tự động cập nhật Cache ngầm
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;

  // Chỉ cache các file cùng tên miền (bỏ qua API Google Apps Script)
  const isSameOrigin = new URL(e.request.url).origin === self.location.origin;

  e.respondWith(
    fetch(e.request)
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