// ═══════════════════════════════════════════════════════════════
// ══  FIREBASE MESSAGING SERVICE WORKER
// ══  Place this file at the ROOT of your project: /firebase-messaging-sw.js
// ══  The web app registers it for "/", the ERP portal for "/portal/"
// ══  (a tap then opens the portal; see self.registration.scope).
// ══
// ══  CRITICAL — Double-notification fix:
// ══    This SW must NOT postMessage('PUSH_RECEIVED') or call
// ══    any equivalent that triggers a banner in the app.
// ══    The app's onMessage() handler (in fcm.js) is the ONLY
// ══    source of foreground in-app banners.
// ══
// ══    This SW is responsible for:
// ══      1. Background push → show OS notification (app closed/hidden)
// ══      2. Notification click → postMessage NOTIF_CLICK to app
// ══         so fcm.js can navigate to the right screen
// ══
// ══    When the app IS in the foreground, Firebase SDK suppresses
// ══    the OS notification automatically and fires onMessage()
// ══    instead — so we never show a banner here in that case.
// ═══════════════════════════════════════════════════════════════

importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey:            'AIzaSyC0cO3x4Oqi8GBUhzON-InN3YZTm-RfMyA',
  authDomain:        'stfm-sales.firebaseapp.com',
  projectId:         'stfm-sales',
  storageBucket:     'stfm-sales.firebasestorage.app',
  messagingSenderId: '53800678989',
  appId:             '1:53800678989:web:bce1be11a8beb92c084e04',
});

// ── Notification tap handler ──────────────────────────────────
// Fires when the user taps the OS notification banner.
// Focuses or opens the app, then posts NOTIF_CLICK so fcm.js
// can navigate to the right screen.
// One-tap approvals (functions/quick-approve.js): ✅ Approve posts the
// alert's single-use token to the server, which checks the chain of command
// again and answers with what happened; that is shown as a notification.
// Nothing else is sent: the token is the person's, for that request only.
function quickApprove(data) {
  return fetch(data.qurl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: data.qt }) })
    .then((r) => r.json())
    .catch(() => ({ ok: false, title: 'Could not approve', text: 'No connection. Open the ERP to decide.' }))
    .then((out) => self.registration.showNotification(out.title || (out.ok ? 'Approved' : 'Could not approve'), {
      body: out.text || out.body || '', icon: '/icon-192.png', tag: (data.notifId || 'apr') + '_done',
      data: out.ok ? {} : { screen: 'approvals', type: 'approval', kind: data.kind, id: data.id },
    }));
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  // Shown by the Firebase SDK itself: the push is under FCM_MSG.
  const raw    = event.notification.data || {};
  const data   = raw.FCM_MSG ? (raw.FCM_MSG.data || {}) : raw;
  if (event.action === 'approve' && data.qt && /^https:\/\/[a-z0-9.-]+\.cloudfunctions\.net\/quickDecision$/.test(data.qurl || '')) {
    event.waitUntil(quickApprove(data));
    return;
  }
  const screen = data.screen || null;
  const notifId = data.notifId || null;
  // Everything the app needs to open the exact record (order, outlet,
  // the request an approval alert is about …).
  const target = {};
  ['screen', 'type', 'orderId', 'outletId', 'collectionId', 'notifId', 'kind', 'id'].forEach((k) => { if (data[k]) target[k] = String(data[k]).slice(0, 200); });

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // Re-use an existing open tab if possible
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          // Tell fcm.js which screen to navigate to
          client.postMessage({
            type:    'NOTIF_CLICK',
            screen,
            notifId,
            data:    target,
          });
          return;
        }
      }
      // No existing tab — open a new one (with ?screen= so fcm.js
      // can pick it up after the app finishes initialising)
      const url = Object.keys(target).length
        ? `${self.registration.scope}?notif=${encodeURIComponent(JSON.stringify(target))}`
        : self.registration.scope;
      return clients.openWindow(url);
    })
  );
});

const messaging = firebase.messaging();

// ── Background push handler ───────────────────────────────────
// Fires when the app is closed or in the background.
// When the app IS open, Firebase SDK intercepts the push and fires
// onMessage() in the page instead — this handler does NOT run.
messaging.onBackgroundMessage((payload) => {
  console.log('[SW] Background push received:', payload);
  // A push with a notification part is already shown by the Firebase SDK:
  // showing it again here made two notifications in the browser.
  if (payload.notification) return undefined;

  const title = payload.notification?.title || payload.data?.title || 'STSB';
  const body  = payload.notification?.body  || payload.data?.body  || '';
  const icon  = payload.notification?.icon  || '/icon-192.png';
  const data  = payload.data || {};

  // ── IMPORTANT: do NOT postMessage('PUSH_RECEIVED') here. ──
  // If the app is open, Firebase SDK already called onMessage()
  // in the page. If the app is closed, there's no page to receive
  // a postMessage anyway. Either way, posting here causes duplicates.

  return self.registration.showNotification(title, {
    body,
    icon,
    badge:  '/icon-96.png',
    tag:    data.notifId || title,  // same tag = replaces duplicate OS toasts
    renotify: false,
    data,   // passed through to notificationclick event below
  });
});

