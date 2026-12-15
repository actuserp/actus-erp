// Actus offline pages (Dec 15, 2026): serves pages the user marked
// "Available offline" from the actus-offline-pages cache when the
// network is unreachable. Online requests always go to the network
// first so signed-in data is never stale while connected.
self.addEventListener("install", function () {
  self.skipWaiting();
});
self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});
self.addEventListener("fetch", function (event) {
  if (event.request.method !== "GET") return;
  event.respondWith(
    fetch(event.request).catch(function () {
      return caches.open("actus-offline-pages").then(function (cache) {
        return cache.match(event.request, { ignoreSearch: true }).then(function (cached) {
          if (cached) return cached;
          if (event.request.mode === "navigate") {
            return cache.match("/erp", { ignoreSearch: true }).then(function (shell) {
              return shell || Response.error();
            });
          }
          return Response.error();
        });
      });
    })
  );
});
