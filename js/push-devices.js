// ═══════════════ PUSH NOTIFICATIONS ON EVERY DEVICE (pure rules) ═══════════════
// One person can use the Android app, the web app (also on an iPhone, from
// the Home Screen) and the ERP portal. Each device keeps its own push token
// in fcmTokens/{uid}.devices, so a notification reaches all of them, not
// only the device that signed in last. `token` stays the newest one (older
// code reads it).
//
// The same file runs in the browser (js/), the ERP portal (/vendor/) and
// the server (functions/push-devices.js). Tested in tests/push-devices.test.js.
(function (root) {
  'use strict';

  const MAX_DEVICES = 8;
  const MAX_AGE_DAYS = 90;
  const APPS = ['apk', 'web', 'portal'];

  const ms = (v) => {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    const t = Date.parse(v); return isNaN(t) ? 0 : t;
  };

  /** This device's key for one app (kept in localStorage; the web app and the portal share it). */
  function deviceKey(app, store) {
    const k = 'stsb_pushDevice';
    let id = null;
    try { id = store && store.getItem(k); } catch (e) { /* private mode */ }
    if (!id || !/^[a-z0-9]{8,32}$/.test(id)) {
      id = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
      try { if (store) store.setItem(k, id); } catch (e) { /* private mode */ }
    }
    return `${APPS.includes(app) ? app : 'web'}_${id}`;
  }

  /**
   * The devices map with this device's token saved: drops other entries for
   * the same token, entries not seen for 90 days, and keeps the 8 newest.
   */
  function addDevice(devices, key, entry, nowMs) {
    const out = {};
    Object.entries(devices || {}).forEach(([k, d]) => {
      if (!d || !d.token || k === key || d.token === entry.token) return;
      if (nowMs - ms(d.at) > MAX_AGE_DAYS * 86400000) return;
      out[k] = d;
    });
    out[key] = { ...entry, at: new Date(nowMs).toISOString() };
    const keep = Object.entries(out).sort((a, b) => ms(b[1].at) - ms(a[1].at)).slice(0, MAX_DEVICES);
    return Object.fromEntries(keep);
  }

  /** Every token in an fcmTokens doc (the newest and each device's). */
  function tokensOf(doc) {
    const set = new Set();
    if (!doc) return [];
    if (doc.token) set.add(doc.token);
    Object.values(doc.devices || {}).forEach((d) => { if (d && d.token) set.add(d.token); });
    return [...set];
  }

  /**
   * Tokens the push service rejected: what to change in one fcmTokens doc.
   * @return {null|'delete'|{devices:object, token:string|null}}
   */
  function withoutBad(doc, bad) {
    if (!doc) return null;
    const isBad = (t) => bad.has(t);
    const devices = {};
    let changed = false;
    Object.entries(doc.devices || {}).forEach(([k, d]) => { if (d && isBad(d.token)) changed = true; else devices[k] = d; });
    const tokenBad = !!doc.token && isBad(doc.token);
    if (!changed && !tokenBad) return null;
    const left = Object.values(devices).sort((a, b) => ms(b.at) - ms(a.at));
    if (!left.length) return 'delete';
    return { devices, token: tokenBad ? left[0].token : doc.token };
  }

  /**
   * Can this browser get notifications, and what does the person need to do?
   *  'ok'           ask (a tap is needed on iPhone)
   *  'home_screen'  iPhone/iPad in Safari: add to the Home Screen first
   *  'old_ios'      iPhone older than iOS 16.4
   *  'unsupported'  no web push in this browser
   */
  function webSupport(env) {
    const ua = String(env.ua || '');
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && env.touch);
    if (ios) {
      const m = ua.match(/OS (\d+)_(\d+)/);
      const v = m ? Number(m[1]) + Number(m[2]) / 100 : 99;
      if (v < 16.04) return 'old_ios';
      if (!env.standalone) return 'home_screen';
    }
    if (!env.hasNotification || !env.hasServiceWorker || !env.hasPush) return 'unsupported';
    return 'ok';
  }

  const HELP = {
    home_screen: 'On iPhone, notifications work from the Home Screen app:\n1. In Safari tap Share (□↑)\n2. Tap "Add to Home Screen"\n3. Open the app from the Home Screen icon and turn notifications on there.',
    old_ios: 'This iPhone needs iOS 16.4 or newer for notifications. Update it in Settings → General → Software Update.',
    unsupported: 'This browser cannot show notifications. Use Chrome, Edge, Firefox or Safari.',
    denied: 'Notifications are blocked for this site. Allow them in the browser\'s site settings (the lock icon next to the address), then try again.',
  };

  const api = { MAX_DEVICES, MAX_AGE_DAYS, deviceKey, addDevice, tokensOf, withoutBad, webSupport, HELP };
  root.PushDevices = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
