/*
 * service-worker.js — Karaboudjan.art Web Push receiver.
 * Registered from `push-lib.js`. Serves ONLY as a push listener; no
 * offline caching (keeps behaviour predictable).
 */
self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = { title: "Karaboudjan.art", body: "Você tem uma nova notificação.", url: "/" };
  if (event.data) {
    try { data = { ...data, ...event.data.json() }; }
    catch { data.body = event.data.text() || data.body; }
  }
  const options = {
    body: data.body,
    icon: "/assets/img/logo.svg",
    badge: "/assets/img/logo.svg",
    data: { url: data.url || "/" },
    tag: data.tag || "karaboudjan-notif",
    renotify: false,
  };
  event.waitUntil(self.registration.showNotification(data.title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes(url.split("?")[0]) && "focus" in client) return client.focus();
      }
      return self.clients.openWindow(url);
    })
  );
});
