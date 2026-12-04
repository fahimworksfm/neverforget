/* global self, clients */

const DEFAULT_PAYLOAD = {
  title: 'Timesheet',
  body: 'Unconfirmed.',
  url: '/',
};

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = DEFAULT_PAYLOAD;
  try {
    if (event.data) data = { ...DEFAULT_PAYLOAD, ...event.data.json() };
  } catch {
    if (event.data) data = { ...DEFAULT_PAYLOAD, body: event.data.text() };
  }

  // Both escape hatches live on the notification itself, so the timesheet can
  // be opened -- or the week closed out -- without opening the app at all.
  const actions = data.stage
    ? [
        { action: 'open', title: 'Open timesheet' },
        { action: 'confirm', title: 'I submitted it' },
      ]
    : data.kind === 'confirmed'
      ? [{ action: 'highfive', title: 'Send a high five' }]
      : [];

  event.waitUntil(
    Promise.all([setBadge(data.badge), self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag || 'timesheet',
      renotify: Boolean(data.renotify),
      requireInteraction: Boolean(data.requireInteraction),
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-72.png',
      vibrate: data.requireInteraction ? [300, 120, 300, 120, 300] : [200],
      data: { url: data.url || '/', stage: data.stage, weekKey: data.weekKey },
      actions,
    })])
  );
});

// The app-icon badge: hours left until the deadline, or a plain dot once it
// has passed. Supported for home-screen web apps on iPhone and Android; a
// no-op anywhere else.
function setBadge(badge) {
  const nav = self.navigator;
  if (badge === undefined || badge === null || !nav?.setAppBadge) return Promise.resolve();
  return (badge === 'dot' ? nav.setAppBadge() : nav.setAppBadge(badge)).catch(() => {});
}

function clearBadge() {
  return self.navigator?.clearAppBadge?.().catch(() => {}) ?? Promise.resolve();
}

// Open the notification's target.
//
// For a same-origin target, reuse an existing window and navigate it there --
// focusing without navigating would land her back on the app instead of the
// timesheet, which is the one journey the notification exists to shorten.
//
// For an external target (the real Deloitte timesheet) always open a new
// window. Navigating our own window off-origin would consume the only
// same-origin client we have, so every later notification tap would spawn a
// fresh window instead of reusing this one.
async function openTarget(url) {
  const target = new URL(url || '/', self.location.origin);
  if (target.origin !== self.location.origin) {
    return clients.openWindow(target.href);
  }

  const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const c of all) {
    if (!c.url.startsWith(self.location.origin)) continue;
    if ('navigate' in c) {
      try {
        const navigated = await c.navigate(target.href);
        return (navigated || c).focus();
      } catch {
        return c.focus();
      }
    }
    if ('focus' in c) return c.focus();
  }
  return clients.openWindow(target.href);
}

self.addEventListener('notificationclick', (event) => {
  const { url } = event.notification.data || {};
  event.notification.close();

  if (event.action === 'confirm') {
    event.waitUntil(
      fetch('/api/confirm', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
        .then((res) => {
          if (!res.ok) throw new Error('confirm failed');
          clearBadge();
          return self.registration.showNotification('Confirmed ✅', {
            body: 'Logged. Reminders stop until next Friday.',
            tag: 'timesheet-confirmed',
            icon: '/icons/icon-192.png',
          });
        })
        .catch(() =>
          // Never silently swallow it -- a confirm she thinks landed but did
          // not would be the single worst failure this app could have.
          self.registration.showNotification('Could not confirm', {
            body: 'Tap to open the app and confirm there.',
            tag: 'timesheet-confirm-failed',
            requireInteraction: true,
            icon: '/icons/icon-192.png',
            data: { url: '/' },
          })
        )
    );
    return;
  }

  // The partner's well done, straight from the "submitted" notification.
  if (event.action === 'highfive') {
    event.waitUntil(
      fetch('/api/highfive', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
        .then((res) =>
          self.registration.showNotification(res.ok ? 'High five sent' : 'High five not sent', {
            body: res.ok ? 'She will see it on her Done screen.' : 'Open the app to try again.',
            tag: 'highfive-result',
            icon: '/icons/icon-192.png',
            data: { url: '/partner' },
          })
        )
        .catch(() => {})
    );
    return;
  }

  // Default tap and the explicit "open" action both go straight to the
  // timesheet, because the gap between intent and action is where this fails.
  event.waitUntil(openTarget(url));
});
