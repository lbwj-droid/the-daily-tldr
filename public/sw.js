// Service worker: only shows issue reminders (api/cron-push.js) and opens the issue when one is tapped.
// It caches nothing, so the page always loads fresh.
self.addEventListener("push", function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {}
  event.waitUntil(
    self.registration.showNotification(data.title || "The Daily TL;DR", {
      body: data.body || "A new issue is out.",
      icon: "/icons/icon-180.png",
      tag: "issue",
      data: { url: data.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) if ("focus" in list[i]) { list[i].navigate(url); return list[i].focus(); }
      return self.clients.openWindow(url);
    })
  );
});
