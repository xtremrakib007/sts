// ═══════════════ THE COMPANY'S SECURITY POLICY ═══════════════
// config/security (the owner sets it: ERP → 🔒 Security). Read by the Sales
// App, the ERP (/vendor/security.js) and the functions (functions/security.js,
// an exact copy; tests/security.test.js checks both).
//
//   config/security = {
//     idleMinutes: 30,          sign out after this long without use (0 = never);
//                               the ERP and the Sales App in a browser, not the Android app
//     adminOtp: true,           the owner and admins confirm each sign-in with an
//                               authenticator code (also forced on by the platform:
//                               config/subscription.adminOtp)
//     minPasswordLength: 10,    for new passwords (8–64; also set in Firebase Auth)
//     ipAllow: ['203.0.113.0/24', '198.51.100.7'],
//                               the ERP opens only from these addresses (empty = anywhere)
//     updatedBy, updatedByName, updatedAt
//   }
//
// No document → the defaults below (nothing changes for a company that has
// not set a policy).
(function (root) {
  'use strict';

  const DEFAULTS = { idleMinutes: 0, adminOtp: false, minPasswordLength: 8, ipAllow: [] };
  const IDLE_CHOICES = [0, 5, 10, 15, 30, 60, 120, 240, 480];
  const MAX_IPS = 50;

  // ───────── Addresses (IPv4 and IPv6, with an optional /prefix) ─────────
  /** An IPv4 or IPv6 address → a BigInt and its width (32 / 128), or null. */
  function ipNum(ip) {
    let s = String(ip || '').trim();
    if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(s)) s = s.slice(7); // IPv4 written as IPv6
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
    if (v4) {
      const p = v4.slice(1).map(Number);
      if (p.some((x) => x > 255)) return null;
      return { n: p.reduce((a, x) => (a << 8n) + BigInt(x), 0n), bits: 32 };
    }
    if (!/^[0-9a-f:]+$/i.test(s) || !s.includes(':') || (s.match(/::/g) || []).length > 1) return null;
    const [head, tail] = s.split('::');
    const h = head ? head.split(':') : [];
    const t = tail != null ? (tail ? tail.split(':') : []) : null;
    if (t === null && h.length !== 8) return null;
    const groups = t === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
    if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
    return { n: groups.reduce((a, g) => (a << 16n) + BigInt(parseInt(g, 16)), 0n), bits: 128 };
  }
  /** '203.0.113.0/24', '2001:db8::/32' or one address → { n, bits, prefix }, or null. */
  function cidr(rule) {
    const [addr, pre, extra] = String(rule || '').trim().split('/');
    if (extra != null) return null;
    const a = ipNum(addr);
    if (!a) return null;
    const prefix = pre == null || pre === '' ? a.bits : Number(pre);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > a.bits || (pre != null && !/^\d{1,3}$/.test(pre))) return null;
    return { ...a, prefix };
  }
  /** Is ip inside the rule? */
  function inRange(ip, rule) {
    const a = ipNum(ip), r = cidr(rule);
    if (!a || !r || a.bits !== r.bits) return false;
    const shift = BigInt(r.bits - r.prefix);
    return (a.n >> shift) === (r.n >> shift);
  }
  /** May this address open the ERP? An empty list allows everyone. */
  function ipAllowed(policy, ip) {
    const list = (policy && policy.ipAllow) || [];
    return !list.length || list.some((r) => inRange(ip, r));
  }

  // ───────── The policy ─────────
  /** The policy from config/security (missing or broken fields → the defaults). */
  function of(doc) {
    const d = doc && typeof doc === 'object' ? doc : {};
    const idle = Number(d.idleMinutes);
    const len = Number(d.minPasswordLength);
    return {
      idleMinutes: IDLE_CHOICES.includes(idle) ? idle : DEFAULTS.idleMinutes,
      adminOtp: d.adminOtp === true,
      minPasswordLength: Number.isInteger(len) && len >= 8 && len <= 64 ? len : DEFAULTS.minPasswordLength,
      ipAllow: Array.isArray(d.ipAllow) ? d.ipAllow.filter((r) => cidr(r)).slice(0, MAX_IPS).map(String) : [],
    };
  }

  /**
   * The owner's form, checked → the document to save, or throws a message.
   * v: { idleMinutes, adminOtp, minPasswordLength, ipAllow: 'one per line' | [] }
   */
  function check(v) {
    const idle = Number(v.idleMinutes);
    if (!IDLE_CHOICES.includes(idle)) throw new Error(`Sign out after: one of ${IDLE_CHOICES.join(', ')} minutes`);
    const len = Number(v.minPasswordLength);
    if (!(Number.isInteger(len) && len >= 8 && len <= 64)) throw new Error('Password length: 8 to 64');
    const lines = (Array.isArray(v.ipAllow) ? v.ipAllow : String(v.ipAllow || '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter(Boolean);
    const bad = lines.filter((x) => !cidr(x));
    if (bad.length) throw new Error(`Not an address or range: ${bad.slice(0, 3).join(', ')} (like 203.0.113.7 or 203.0.113.0/24)`);
    if (lines.length > MAX_IPS) throw new Error(`At most ${MAX_IPS} addresses`);
    return { idleMinutes: idle, adminOtp: v.adminOtp === true || v.adminOtp === 'true' || v.adminOtp === 'on', minPasswordLength: len, ipAllow: [...new Set(lines)] };
  }

  /**
   * Would this list lock the person saving it out of the ERP? (They must be inside it.)
   * Returns '' or the warning.
   */
  function lockoutWarning(list, ip) {
    if (!list || !list.length) return '';
    if (!ip) return 'Your own address could not be checked: make sure it is in the list, or you lose the ERP from here.';
    return list.some((r) => inRange(ip, r)) ? '' : `Your address now (${ip}) is not in the list: saving would lock you out of the ERP from here.`;
  }

  /** A new password, checked against the policy: '' or what is wrong. */
  function passwordProblem(policy, pw) {
    const min = of(policy).minPasswordLength;
    const s = String(pw || '');
    if (s.length < min) return `At least ${min} characters`;
    if (/^(.)\1+$/.test(s)) return 'Not one character repeated';
    if (/^(?:0123456789|1234567890|password|qwerty)/i.test(s)) return 'Too easy to guess';
    return '';
  }

  /** Are sign-in codes required: by the platform (the plan) or by the company's own policy? */
  const otpRequired = (subscription, policy) => !!((subscription && subscription.adminOtp === true) || of(policy).adminOtp);

  // ───────── Sign-in records ─────────
  /** a.b@example.com → a***@example.com (failed attempts keep no full address). */
  function maskEmail(email) {
    const e = String(email || '').trim().toLowerCase().slice(0, 200);
    const at = e.lastIndexOf('@');
    if (at < 1) return e ? e.slice(0, 1) + '***' : '';
    return e.slice(0, 1) + '***' + e.slice(at);
  }
  /** The browser / app in a few words from a user agent. */
  function device(ua) {
    const s = String(ua || '');
    const os = /Android/i.test(s) ? 'Android' : /iPhone|iPad/i.test(s) ? 'iOS' : /Windows/i.test(s) ? 'Windows' : /Mac OS X/i.test(s) ? 'Mac' : /Linux/i.test(s) ? 'Linux' : '';
    const br = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Chrome\//.test(s) ? 'Chrome' : /Firefox\//.test(s) ? 'Firefox' : /Safari\//.test(s) ? 'Safari' : /wv\)|; wv/.test(s) ? 'App' : '';
    return [br, os].filter(Boolean).join(' on ') || 'Unknown';
  }
  /**
   * Many failed sign-ins for one address or one email in the window: the
   * accounts to warn the owner about. fails: [{ at (ms), ip, email }].
   */
  function suspicious(fails, nowMs, { windowMs = 3600e3, max = 10 } = {}) {
    const recent = (fails || []).filter((f) => nowMs - f.at <= windowMs);
    const count = (key) => recent.reduce((m, f) => { const k = f[key]; if (k) m[k] = (m[k] || 0) + 1; return m; }, {});
    const pick = (m) => Object.entries(m).filter(([, n]) => n >= max).map(([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n);
    return { ips: pick(count('ip')), emails: pick(count('email')) };
  }

  // ───────── Idle sign-out (browsers) ─────────
  /**
   * Watches for use (keys, clicks, touches, scrolls) and calls onIdle after
   * `minutes` without any. A warning one minute before (onWarn). Returns stop().
   * win: the window (a stand-in in tests); now: () => ms.
   */
  function idleWatch({ minutes, onIdle, onWarn, win = (typeof window !== 'undefined' ? window : null), now = () => Date.now(), tickMs = 15000 }) {
    if (!win || !(minutes > 0)) return () => {};
    const limit = minutes * 60e3;
    let last = now(), warned = false, done = false;
    const seen = () => { last = now(); warned = false; };
    const EVENTS = ['keydown', 'pointerdown', 'touchstart', 'wheel', 'scroll'];
    EVENTS.forEach((e) => win.addEventListener(e, seen, { passive: true, capture: true }));
    // Another tab of the same app in use counts too.
    const KEY = 'stsb_last_use';
    const fromOther = (e) => { if (e && e.key === KEY && Number(e.newValue) > last) { last = Number(e.newValue); warned = false; } };
    win.addEventListener('storage', fromOther);
    let shareAt = 0;
    const share = () => { if (now() - shareAt > 5000) { shareAt = now(); try { win.localStorage && win.localStorage.setItem(KEY, String(last)); } catch (e) { /* private mode */ } } };
    const tick = () => {
      if (done) return;
      share();
      const quiet = now() - last;
      if (quiet >= limit) { done = true; stop(); onIdle && onIdle(); return; }
      if (!warned && quiet >= limit - 60e3 && onWarn) { warned = true; onWarn(); }
    };
    const timer = win.setInterval(tick, tickMs);
    function stop() {
      win.clearInterval(timer);
      EVENTS.forEach((e) => win.removeEventListener(e, seen, { capture: true }));
      win.removeEventListener('storage', fromOther);
    }
    return Object.assign(stop, { tick, seen });
  }

  const api = { DEFAULTS, IDLE_CHOICES, MAX_IPS, ipNum, cidr, inRange, ipAllowed, of, check, lockoutWarning, passwordProblem, otpRequired, maskEmail, device, suspicious, idleWatch };
  root.Security = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
