// ═══════════════════════════════════════════════════════════════
// ══  FCM PUSH NOTIFICATION SYSTEM
// ══
// ══  FIXES APPLIED:
// ══
// ══  FIX A — PWA foreground double-banner
// ══    Root cause: Firebase onMessage AND the service-worker
// ══    postMessage both called _showInAppNotif for the same push.
// ══    Fix: onMessage is the sole foreground-banner source.
// ══    SW postMessage handles NOTIF_CLICK (tap navigation) ONLY.
// ══    _isDuplicate() marks the id so any late SW echo is dropped.
// ══
// ══  FIX B — Capacitor APK not receiving notifications
// ══    Root cause: window.Capacitor.isNativePlatform() was called
// ══    synchronously before the native bridge finished injecting
// ══    the PushNotifications plugin into window.Capacitor.Plugins.
// ══    Fix: _capacitorReady() polls up to 3 s for the plugin to
// ══    appear before proceeding, then falls through to web path
// ══    if still unavailable.
// ══
// ══  FIX C — Duplicate OS notifications (Android tray)
// ══    Root cause: Token stored in TWO Firestore locations:
// ══      • fcmTokens/{uid}.token   (written by _saveTokenToFirestore)
// ══      • users/{uid}.fcmToken    (old field, written elsewhere)
// ══    Cloud Function _getNotifTokens() read BOTH locations. If
// ══    they held different values (stale vs fresh token), it sent
// ══    two separate FCM requests → 2 OS notifications per event.
// ══    Fix: _saveTokenToFirestore now writes both locations in one
// ══    batch so they are always identical. Dedup-by-value in
// ══    _getNotifTokens() then collapses them to a single send.
// ═══════════════════════════════════════════════════════════════
let _fcmToken     = null;

// ─────────────────────────────────────────────────────────────
// FIX 2: DEDUP GUARDS — prevents "open app 10x = 10 banners"
//
// Root cause: onSnapshot listeners always replay the entire
// collection on first attach. Every app open = full replay.
//
// Guard A — _appOpenedAt: ignore any doc created before this
//           page load (± 5 s buffer). New docs pass through.
//
// Guard B — _shownNotifIds: a Set that tracks every notification
//           ID shown this session. Prevents the same push
//           arriving twice (e.g. mirror-write race condition).
// ─────────────────────────────────────────────────────────────
const _shownNotifIds = new Set();
const _appOpenedAt   = Date.now();  // timestamp when page loaded

function _isDuplicate(id) {
  if (!id) return false;
  if (_shownNotifIds.has(id)) return true;
  _shownNotifIds.add(id);
  return false;
}

function _isTooOld(createdAt) {
  if (!createdAt) return false;
  const ms = createdAt.toMillis  ? createdAt.toMillis()
           : createdAt.seconds   ? createdAt.seconds * 1000
           : Number(createdAt);
  return ms < (_appOpenedAt - 5000); // older than page load → skip
}

function _getMessagingInstance() {
  return window.__SF && window.__SF.messaging ? window.__SF.messaging : null;
}

// ── Save token to Firestore (shared by web + native paths) ───
// ─────────────────────────────────────────────────────────────
// FIX C (duplicate OS notifications — token stored in two places):
//
// Root cause: The Cloud Function's _getNotifTokens() collects tokens
// from BOTH users/{uid}.fcmToken AND fcmTokens/{uid}.token.
// If these two locations held different values (e.g. stale web token
// on the user doc vs fresh APK token in fcmTokens), the function
// sent separate FCM requests for each → 2 OS notifications per event.
//
// Fix: Always write the token to BOTH locations in one batch so they
// are always identical. _getNotifTokens() dedup-by-value then
// collapses them to a single send regardless of which path it uses.
// ─────────────────────────────────────────────────────────────
//
// Every device keeps its own token in fcmTokens/{uid}.devices (js/push-devices.js),
// so the phone app, the web app and the ERP portal all get notifications,
// not only the device that signed in last. `token` is the newest one.
async function _saveTokenToFirestore(token, app) {
  try {
    const batch = window.__SF.writeBatch(window.__SF.db);
    const ref = window.__SF.doc(window.__SF.db, 'fcmTokens', CU.uid);
    let devices = {};
    try { const cur = await window.__SF.getDoc(ref); if (cur.exists()) devices = cur.data().devices || {}; } catch (e) { /* first time */ }
    const device = navigator.userAgent.slice(0, 120);
    devices = PushDevices.addDevice(devices, PushDevices.deviceKey(app || 'web', window.localStorage), { token, app: app || 'web', device }, Date.now());

    // Primary store — read by the Cloud Functions that send pushes
    batch.set(ref, {
      token,
      devices,
      uid:       CU.uid,
      name:      CU.name,
      role:      CU.role,
      zoneId:    CU.zoneId || null,
      updatedAt: window.__SF.serverTimestamp(),
      device,
    });

    // Mirror onto user doc — keeps users/{uid}.fcmToken in sync so
    // _getNotifTokens() primary-path dedup-by-value always collapses
    // both locations to one token and one send.
    batch.update(
      window.__SF.doc(window.__SF.db, 'users', CU.uid),
      { fcmToken: token }
    );

    await batch.commit();
    console.log('[FCM] Token saved to Firestore ✅');
  } catch(e) {
    console.warn('[FCM] Token save failed:', e.message);
  }
}

// ── Navigate to a screen by name ─────────────────────────────
// FIX 1: Called when notification is tapped (from SW postMessage
//        or from Capacitor pushNotificationActionPerformed).
// Map screen names to your actual page-switching function.
function _navigateToScreen(screen) { openNotifTarget({ screen }); }

// ── Open exactly what a tapped notification is about ─────────
// Every tap path (Android app, browser, in-app banner, app opened from a
// notification) lands here with the push data. Until the app has finished
// starting (logged in, data loaded, last page restored) the tap is kept
// and opened by _flushPendingNotif() from boot.js, so it is never lost or
// overwritten by the start-up page.
let _pendingNotif = null;
function openNotifTarget(data) {
  data = data || {};
  if (!(typeof CU !== 'undefined' && CU && window.__bootDone)) { _pendingNotif = data; return; }
  _pendingNotif = null;
  const t = NotifTarget.resolveNotifTarget(data, {
    role: CU.role, admin: isAdmin(),
    hasPage: pg => !!document.getElementById('page' + pg.charAt(0).toUpperCase() + pg.slice(1)),
  });
  console.log('[FCM] Opening', t);
  // A window left open would hide what was tapped.
  document.querySelectorAll('.moverlay.show').forEach(m => { if (m.id) closeM(m.id); });
  try { goPage(t.page); } catch (e) { console.warn('[FCM] goPage', t.page, e.message); }
  const later = fn => setTimeout(() => { Promise.resolve().then(fn).catch(e => console.warn('[FCM] open', t, e.message)); }, 250);
  if (t.action === 'order') later(async () => {
    const s = await window.__SF.getDoc(docRef('orders', t.id)).catch(() => null);
    if (s && s.exists()) return viewOrder(t.id);
    showToast('That order is no longer available', 'warn');
  });
  else if (t.action === 'outlet') later(() => {
    if (allOutlets.some(o => o.id === t.id)) return viewOutlet(t.id);
    showToast('That outlet is not in your list', 'warn');
  });
  else if (t.action === 'deviceRequests') later(() => loadDeviceRequests());
  else if (t.action === 'shopChat') later(() => openShopChat(t.id));
  else if (t.action === 'staffChat') later(() => openStaffChat(t.id));
  // HR chain of command: a leave / claim / overtime / advance waiting at my step → My HR → Team.
  if (data.type === 'approval' && ['leave', 'claim', 'overtime', 'advance'].includes(data.kind) && typeof loadMyHr === 'function' && document.getElementById('pageMyhr')) {
    later(() => { _hrTab = 'team'; goPage('myhr'); });
  }
  if (data.screen === 'discountChain' && typeof window.openDiscountChain === 'function') later(() => window.openDiscountChain());
}
// Called by boot.js once the app is ready: a tap that came in while it was
// starting, or the app opened by a notification (?notif=… / ?screen=…).
function _flushPendingNotif() {
  try {
    const url = new URL(window.location.href);
    const raw = url.searchParams.get('notif'), screen = url.searchParams.get('screen');
    if (raw || screen) {
      let d = { screen };
      try { if (raw) d = JSON.parse(raw); } catch (e) {}
      url.searchParams.delete('notif'); url.searchParams.delete('screen');
      window.history.replaceState({}, '', url);
      if (!_pendingNotif) _pendingNotif = d;
    }
  } catch (e) {}
  if (_pendingNotif) openNotifTarget(_pendingNotif);
}

// ── Native Capacitor push (Android/iOS APK) ──────────────────
const PUSH_MIN_NATIVE_BUILD = 6;
async function _initCapacitorPush() {
  // ─────────────────────────────────────────────────────────────
  // FIX (Capacitor): Capacitor plugins are injected asynchronously
  // by the native bridge. Polling up to 3 s gives the bridge time
  // to register PushNotifications before we give up.
  // ─────────────────────────────────────────────────────────────
  const _capacitorReady = () => new Promise((resolve) => {
    // Already available — resolve immediately
    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.PushNotifications) {
      return resolve(true);
    }
    // Not a native platform at all — no point waiting
    if (window.Capacitor && !window.Capacitor.isNativePlatform?.()) {
      return resolve(false);
    }
    // Wait for the bridge to finish injecting plugins (up to 3 s)
    let elapsed = 0;
    const interval = setInterval(() => {
      elapsed += 100;
      if (window.Capacitor?.Plugins?.PushNotifications) {
        clearInterval(interval);
        resolve(true);
      } else if (elapsed >= 3000) {
        clearInterval(interval);
        resolve(false);
      }
    }, 100);
  });

  const isReady = await _capacitorReady();
  if (!isReady) return false;

  // Native push needs Firebase built into the installed APK. Without it
  // PushNotifications.register() crashes the whole app (FirebaseApp not
  // initialised), so skip native push and stay quiet instead.
  // __PUSH_APP_IDS only says what the web bundle was built with; this code
  // also reaches older APKs over the air, so check the APK's own build too:
  // APK 1.5 (build 6) is the first with Firebase for com.sairah.stfm.
  try {
    const info = await window.Capacitor.Plugins.App?.getInfo?.();
    const ids = window.__PUSH_APP_IDS || [];
    if (!info?.id || !ids.includes(info.id)) {
      console.warn('[FCM] Push disabled: no Firebase config for app id', info?.id);
      return true; // native app — don't fall through to web push
    }
    if ((parseInt(info.build, 10) || 0) < PUSH_MIN_NATIVE_BUILD) {
      console.warn('[FCM] Push disabled: APK build', info.build, 'has no Firebase (needs', PUSH_MIN_NATIVE_BUILD + ')');
      return true;
    }
  } catch (e) {
    console.warn('[FCM] Push disabled: app id check failed:', e.message);
    return true;
  }

  try {
    const { PushNotifications } = window.Capacitor.Plugins;
    if (!PushNotifications) {
      console.warn('[FCM] PushNotifications plugin not found');
      return false;
    }

    // One permission question at a time: the location question first
    // (js/tracking.js), at most 20 s.
    if (window.__locPermReady) await Promise.race([window.__locPermReady.catch(() => {}), new Promise(r => setTimeout(r, 20000))]);
    const permResult = await PushNotifications.requestPermissions();
    if (permResult.receive !== 'granted') {
      console.log('[FCM] Native push permission denied');
      return true; // still handled by native path — don't fall through to web
    }

    await PushNotifications.register();

    PushNotifications.addListener('registration', async (token) => {
      console.log('[FCM] Native token:', token.value);
      _fcmToken = token.value;
      await _saveTokenToFirestore(token.value, 'apk');
    });

    PushNotifications.addListener('registrationError', (err) => {
      console.warn('[FCM] Native registration error:', err.error);
    });

    // Foreground notification — dedup before showing
    PushNotifications.addListener('pushNotificationReceived', (notification) => {
      const id = notification.id || notification.data?.notifId || notification.title;
      if (_isDuplicate(id)) return;
      _showInAppNotif(notification.title, notification.body, notification.data || {});
    });

    // FIX 1 (native): notification tapped → navigate to correct screen
    PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
      const data = (action.notification && action.notification.data) || {};
      if (data.notifId) _isDuplicate(data.notifId);
      openNotifTarget(data);
    });

    console.log('[FCM] Capacitor native push initialized ✅');
    return true;
  } catch(e) {
    console.warn('[FCM] Capacitor push init error:', e.message);
    return false;
  }
}

// ── Init FCM: native APK first, web PWA fallback ─────────────
// interactive: the person tapped "🔔 Turn on notifications" (iPhone asks
// only after a tap, and only in the app added to the Home Screen).
let _webPushListening = false;
function _pushEnv() {
  return {
    ua: navigator.userAgent, touch: (navigator.maxTouchPoints || 0) > 1,
    standalone: !!((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone),
    hasNotification: 'Notification' in window, hasServiceWorker: 'serviceWorker' in navigator, hasPush: 'PushManager' in window,
  };
}
// Menu → 🔔 Notifications: shows what is needed on this device (hidden once on).
function _showPushNav(state) {
  const el = document.getElementById('pushNav');
  if (!el) return;
  el.style.display = state === 'on' || state === 'unsupported' ? 'none' : '';
  const lbl = el.querySelector('[data-push]');
  if (lbl) lbl.textContent = state === 'home_screen' ? 'Notifications (add to Home Screen)' : state === 'denied' ? 'Notifications blocked' : 'Turn on notifications';
}
function enablePushNotifications() { return initFCM(true); }

// The owner pastes the Web Push key once (Firebase console → Project
// settings → Cloud Messaging → Web Push certificates → Key pair).
async function _askVapidKey() {
  const k = (prompt('Web notifications need the Web Push key.\n\nFirebase console → Project settings → Cloud Messaging → Web Push certificates → "Generate key pair", then copy the key pair and paste it here:') || '').trim();
  if (!k) return null;
  if (!/^[A-Za-z0-9_-]{60,120}$/.test(k)) { alert('That does not look like a Web Push key (about 87 letters and numbers).'); return null; }
  await window.__SF.setDoc(window.__SF.doc(window.__SF.db, 'config', 'webPush'), { vapidKey: k, updatedAt: new Date().toISOString() });
  return k;
}

async function initFCM(interactive) {
  const handledByNative = await _initCapacitorPush();
  if (handledByNative) return;

  // Web PWA path
  try {
    const support = PushDevices.webSupport(_pushEnv());
    if (support !== 'ok') {
      _showPushNav(support);
      if (interactive) alert(PushDevices.HELP[support]);
      return;
    }
    if (Notification.permission === 'denied') {
      _showPushNav('denied');
      if (interactive) alert(PushDevices.HELP.denied);
      return;
    }
    if (Notification.permission !== 'granted') {
      // iPhone and iPad ask only after a tap: wait for the menu button.
      if (!interactive && /iPhone|iPad|iPod/.test(navigator.userAgent)) { _showPushNav('ask'); return; }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        console.log('[FCM] Notification permission denied');
        _showPushNav(permission === 'denied' ? 'denied' : 'ask');
        return;
      }
    }

    const reg = await navigator.serviceWorker.register('/firebase-messaging-sw.js');

    // The public Web Push key: config/webPush (anyone signed in), else the older config/app.
    let vapidKey = null;
    for (const id of ['webPush', 'app']) {
      try {
        const cfgSnap = await window.__SF.getDoc(window.__SF.doc(window.__SF.db, 'config', id));
        if (cfgSnap.exists()) vapidKey = cfgSnap.data().vapidKey || cfgSnap.data().fcmVapidKey || null;
      } catch(e) { /* no access */ }
      if (vapidKey) {
        // Key only in the older place: the owner copies it where ERP staff can read it.
        if (id === 'app' && CU && CU.isOwner) window.__SF.setDoc(window.__SF.doc(window.__SF.db, 'config', 'webPush'), { vapidKey, updatedAt: new Date().toISOString() }).catch(() => {});
        break;
      }
    }

    if (!vapidKey && interactive && CU && CU.isOwner) vapidKey = await _askVapidKey();
    if (!vapidKey) {
      console.warn('[FCM] No vapidKey in Firestore config/app — push disabled');
      _showPushNav('ask');
      if (interactive) alert(CU && CU.isOwner ? 'Web notifications are not set up yet.' : 'Web notifications are not set up yet. Ask the owner to turn them on (Menu → Turn on notifications).');
      return;
    }

    const messaging = _getMessagingInstance();
    if (!messaging) { console.warn('[FCM] Firebase Messaging not available'); return; }

    const token = await window.__SF.getToken(messaging, { vapidKey, serviceWorkerRegistration: reg });
    if (!token) { console.warn('[FCM] No token received'); return; }
    _fcmToken = token;
    await _saveTokenToFirestore(token, 'web');
    console.log('[FCM] Token registered ✅');
    _showPushNav('on');
    if (interactive) showToast('🔔 Notifications are on for this device', 'success');
    if (_webPushListening) return;
    _webPushListening = true;

    // ─────────────────────────────────────────────────────────────
    // FIX (PWA double-banner):
    //
    // Root cause: Two paths both call _showInAppNotif for the same
    // foreground message:
    //   Path A — Firebase onMessage (fires while app is open)
    //   Path B — SW postMessage (the service worker also fires a
    //             message event for every push, even in foreground)
    //
    // Fix: onMessage is the ONLY source of foreground banners.
    // SW postMessage is used ONLY for NOTIF_CLICK (tap navigation).
    // We also register the messageId in _shownNotifIds inside
    // onMessage so that any late SW echo is silently dropped by
    // _isDuplicate().
    // ─────────────────────────────────────────────────────────────
    if (typeof window.__SF.onMessage === 'function') {
      window.__SF.onMessage(messaging, payload => {
        const id = payload.messageId || payload.data?.notifId || payload.notification?.title;
        if (_isDuplicate(id)) return;          // marks id as seen
        const { title, body } = payload.notification || {};
        _showInAppNotif(title, body, payload.data || {});
      });
    }

    // FIX 1 (web): SW postMessage — ONLY handle tap navigation, never show banners here
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'NOTIF_CLICK') {
        // Also mark as seen so onMessage doesn't re-show if app was backgrounded
        if (event.data?.notifId) _isDuplicate(event.data.notifId);
        openNotifTarget(event.data.data || { screen: event.data.screen });
      }
      // All other SW message types (e.g. PUSH_RECEIVED) are intentionally ignored here
      // to prevent duplicate banners. onMessage above is the sole foreground banner source.
    });

    // ?notif= / ?screen= (app opened by a tap) is handled by _flushPendingNotif().

  } catch(e) {
    console.warn('[FCM] initFCM error:', e.message);
  }
}

// ── In-app notification banner (foreground) ──────────────────
function _showInAppNotif(title, body, data={}) {
  const wrap = document.createElement('div');
  wrap.style.cssText = `
    position:fixed;top:16px;right:16px;z-index:99999;
    background:var(--s1);border:1px solid var(--bdr);
    border-left:4px solid var(--acc);
    border-radius:var(--r);padding:14px 16px;
    max-width:320px;box-shadow:0 8px 24px rgba(0,0,0,.35);
    animation:slideInRight .3s ease;font-family:'DM Sans',sans-serif;
    cursor:pointer;
  `;
  wrap.innerHTML = `
    <div style="display:flex;align-items:flex-start;gap:10px">
      <div style="font-size:22px;flex-shrink:0">🔔</div>
      <div style="flex:1;min-width:0">
        <div style="font-weight:700;font-size:13px;color:var(--tx);margin-bottom:3px">${title||'STSB'}</div>
        <div style="font-size:12px;color:var(--tx2);line-height:1.4">${body||''}</div>
      </div>
      <button onclick="this.parentElement.parentElement.remove()" style="background:none;border:none;color:var(--tx3);cursor:pointer;font-size:16px;padding:0;flex-shrink:0">✕</button>
    </div>
  `;

  // Tapping the banner body navigates to the screen
  wrap.addEventListener('click', (e) => {
    if (e.target.tagName === 'BUTTON') return;
    openNotifTarget(data);
    wrap.remove();
  });

  if (!document.getElementById('notifStyle')) {
    const s = document.createElement('style');
    s.id = 'notifStyle';
    s.textContent = '@keyframes slideInRight{from{transform:translateX(120%);opacity:0}to{transform:translateX(0);opacity:1}}';
    document.head.appendChild(s);
  }
  document.body.appendChild(wrap);
  setTimeout(() => wrap.remove(), 7000);
}

// ── Fetch tokens for given UIDs ──────────────────────────────
// Push notifications are sent only by the Cloud Functions (functions/index.js):
// they react to orders, collections, attendance, outlets, visits, advances
// and approvals, look up the recipients' tokens and send through the Admin
// SDK. The app never holds an FCM key or other users' tokens.
