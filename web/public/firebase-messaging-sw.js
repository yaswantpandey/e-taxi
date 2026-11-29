/* global importScripts, firebase, clients */
// FCM background notifications. Version must match the installed `firebase` package (web/package.json).
// Firebase config arrives as query params at registration time (see src/lib/push.js) — nothing is hardcoded here.
const FIREBASE_VERSION = '13.0.0';
importScripts(
  `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app-compat.js`,
  `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-messaging-compat.js`
);

const params = new URLSearchParams(self.location.search);
const config = {};
['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId', 'measurementId'].forEach((k) => {
  const v = params.get(k);
  if (v) config[k] = v;
});

firebase.initializeApp(config);
const messaging = firebase.messaging();

// Messages with a `notification` payload are displayed by the SDK itself; data-only messages are shown here.
messaging.onBackgroundMessage((payload) => {
  if (payload.notification) return;
  const d = payload.data || {};
  self.registration.showNotification(d.title || 'E-Taxi', {
    body: d.body || '',
    tag: d.id || undefined,
    data: d,
  });
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const d = event.notification.data || {};
  const target = d.url || (d.FCM_MSG && d.FCM_MSG.data && d.FCM_MSG.data.url) || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const same = list.find((c) => new URL(c.url).origin === self.location.origin);
      if (same) {
        same.focus();
        return same.navigate ? same.navigate(target).catch(() => {}) : undefined;
      }
      return clients.openWindow(target);
    })
  );
});
