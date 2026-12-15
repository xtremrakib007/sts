// ═══════════════ ADMIN SIGN-IN CODES (screen) ═══════════════
// The owner and admins confirm each new sign-in with a 6-digit code from an
// authenticator app (Google Authenticator, Microsoft Authenticator…). The
// server checks it (functions/index.js adminOtp, functions/otp.js) and marks
// the sign-in; firestore.rules give admin powers only then.
//
// Optional, per company: only when the platform turned them on
// (config/subscription.adminOtp; AdminOtp.isOn reads it). Off → no code.
//
//   await AdminOtp.isOn(readSubscription) → true / false / null (unknown)
//   await AdminOtp.gate({ user, role, projectId, signOut, issuer })
//     → true when the sign-in is confirmed (or the role needs no code),
//       false when the person signed out instead.
//   AdminOtp.reset(user, projectId, uid) — the owner removes an admin's
//     codes (lost phone); they set them up again at their next sign-in.
//   AdminOtp.resetSelf({ user, projectId, signOut }) — an admin removes
//     their own codes (new phone, key seen by someone else), then signs out;
//     the next sign-in shows a new QR code.
//
// One file for the Sales App (js/) and the ERP portal (/vendor/admin-otp.js).
(function (root) {
  'use strict';
  const ROLES = ['admin', 'super_admin'];
  const needs = (role) => ROLES.includes(String(role || '').trim().toLowerCase());
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const url = (projectId) => `https://us-central1-${projectId}.cloudfunctions.net/adminOtp`;

  async function call(user, projectId, action, extra) {
    const tok = await user.getIdToken();
    let res;
    try {
      res = await fetch(url(projectId), {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...(extra || {}) }),
      });
    } catch (e) { throw new Error('No connection. Check the internet and try again.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('Error ' + res.status));
    return data;
  }

  // Is this sign-in already confirmed? (the claim on the ID token)
  async function verifiedNow(user) {
    try {
      const r = await user.getIdTokenResult();
      return r.claims.otpAt != null && String(r.claims.otpAt) === String(r.claims.auth_time);
    } catch (e) { return false; }
  }

  const CSS = `#admOtp{position:fixed;inset:0;z-index:100000;background:rgba(5,10,20,.92);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
#admOtp .ao-card{background:#111827;color:#e5e7eb;border:1px solid #1f2937;border-radius:16px;max-width:380px;width:100%;padding:24px 20px;box-shadow:0 24px 60px rgba(0,0,0,.5);max-height:94vh;overflow:auto}
#admOtp h2{margin:0 0 6px;font-size:18px;text-align:center}
#admOtp p{margin:6px 0;font-size:13px;line-height:1.5;color:#9ca3af;text-align:center}
#admOtp .ao-ico{font-size:40px;text-align:center;margin-bottom:8px}
#admOtp input{width:100%;box-sizing:border-box;margin:14px 0 8px;padding:12px;border-radius:10px;border:1px solid #374151;background:#0b1220;color:#fff;font-size:24px;letter-spacing:8px;text-align:center}
#admOtp input.ao-rc{font-size:16px;letter-spacing:2px}
#admOtp button{width:100%;padding:12px;border:0;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;margin-top:8px}
#admOtp .ao-go{background:linear-gradient(135deg,#22c55e,#15803d);color:#fff}
#admOtp .ao-go:disabled{opacity:.6}
#admOtp .ao-ghost{background:transparent;color:#9ca3af;border:1px solid #374151}
#admOtp .ao-link{background:none;color:#60a5fa;font-weight:600;font-size:12px;padding:6px;margin:0}
#admOtp .ao-err{color:#f87171;font-size:12px;text-align:center;min-height:16px}
#admOtp .ao-qr{background:#fff;border-radius:10px;padding:10px;margin:12px auto;width:max-content}
#admOtp .ao-qr img,#admOtp .ao-qr svg{display:block;width:180px;height:180px}
#admOtp .ao-key{font-family:ui-monospace,Menlo,monospace;font-size:12px;word-break:break-all;background:#0b1220;border:1px dashed #374151;border-radius:8px;padding:8px;text-align:center;color:#e5e7eb}
#admOtp .ao-codes{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:12px 0;font-family:ui-monospace,Menlo,monospace;font-size:14px}
#admOtp .ao-codes span{background:#0b1220;border:1px solid #374151;border-radius:6px;padding:6px;text-align:center}
#admOtp ol{font-size:12px;color:#9ca3af;padding-left:18px;margin:8px 0;line-height:1.6}`;

  function qrHtml(text) {
    const q = root.qrcode;
    if (typeof q !== 'function') return '';
    try { const qr = q(0, 'M'); qr.addData(text); qr.make(); return qr.createSvgTag(4, 0); } catch (e) { return ''; }
  }

  function overlay() {
    let el = document.getElementById('admOtp');
    if (!el) {
      if (!document.getElementById('admOtpCss')) {
        const st = document.createElement('style'); st.id = 'admOtpCss'; st.textContent = CSS; document.head.appendChild(st);
      }
      el = document.createElement('div'); el.id = 'admOtp';
      document.body.appendChild(el);
    }
    return el;
  }
  const close = () => { const el = document.getElementById('admOtp'); if (el) el.remove(); };

  /**
   * Asks for the code until it is right, or the person signs out.
   * @return {Promise<boolean>}
   */
  async function gate(opts) {
    const { user, role, projectId, signOut } = opts || {};
    if (!user || !needs(role)) return true;
    if (await verifiedNow(user)) return true;
    // Hide any loading screen so the question can be seen.
    try { const l = document.getElementById('loader'); if (l) { l.classList.add('hidden'); l.style.display = 'none'; } } catch (e) {}
    if (root._hideSplash) try { root._hideSplash(); } catch (e) {}
    return new Promise((resolve) => {
      const done = async (ok) => {
        close();
        if (!ok) { try { await signOut(); } catch (e) {} }
        resolve(ok);
      };
      const finish = async () => {
        await user.getIdToken(true); // the new token carries the confirmation
        done(true);
      };
      const el = overlay();
      const out = `<button class="ao-ghost" data-ao="out">Sign out</button>`;
      const showErr = (m) => { const e = el.querySelector('.ao-err'); if (e) e.textContent = m || ''; };
      const busy = (b, label) => { const g = el.querySelector('.ao-go'); if (g) { g.disabled = b; if (label) g.textContent = label; } };

      function askCode(recovery) {
        el.innerHTML = `<div class="ao-card"><div class="ao-ico">🔐</div><h2>${recovery ? 'Use a recovery code' : 'Enter your sign-in code'}</h2>
          <p>${recovery ? 'Type one of the recovery codes you saved when you set up the app. Each works once.'
            : 'Open your authenticator app and type the 6-digit code for <strong>' + esc(opts.issuer || 'STSB') + '</strong>.'}</p>
          <input id="aoCode" ${recovery ? 'class="ao-rc" placeholder="XXXX-XXXX" maxlength="12" autocapitalize="characters"' : 'inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000"'}>
          <div class="ao-err"></div>
          <button class="ao-go" data-ao="go">Confirm</button>
          <button class="ao-link" data-ao="${recovery ? 'normal' : 'rec'}">${recovery ? 'Use the app code instead' : 'Lost your phone? Use a recovery code'}</button>
          ${out}</div>`;
        const inp = el.querySelector('#aoCode');
        setTimeout(() => inp.focus(), 50);
        const go = async () => {
          const code = inp.value.trim();
          if (!code) return;
          busy(true, 'Checking…'); showErr('');
          try {
            const r = await call(user, projectId, 'verify', { code });
            if (r.recoveryLeft != null) alert(`Recovery code used. ${r.recoveryLeft} left.\n\nSet up the app again on your new phone: ask the owner to reset your sign-in codes.`);
            await finish();
          } catch (e) { busy(false, 'Confirm'); showErr(e.message); inp.select(); }
        };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
        if (!recovery) inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, ''); if (inp.value.length === 6) go(); });
        el.querySelector('[data-ao="go"]').onclick = go;
        el.querySelector('[data-ao="rec"],[data-ao="normal"]').onclick = () => askCode(!recovery);
        el.querySelector('[data-ao="out"]').onclick = () => done(false);
      }

      async function setup() {
        el.innerHTML = `<div class="ao-card"><div class="ao-ico">🔐</div><h2>Protect your admin account</h2><p>⏳ Preparing…</p>${out}</div>`;
        el.querySelector('[data-ao="out"]').onclick = () => done(false);
        let s;
        try { s = await call(user, projectId, 'setup', { issuer: opts.issuer || 'STSB' }); } catch (e) {
          el.querySelector('p').innerHTML = `<span style="color:#f87171">${esc(e.message)}</span>`;
          const retry = document.createElement('button'); retry.className = 'ao-go'; retry.textContent = 'Try again'; retry.onclick = start;
          el.querySelector('.ao-card').insertBefore(retry, el.querySelector('[data-ao="out"]'));
          return;
        }
        el.innerHTML = `<div class="ao-card"><div class="ao-ico">🔐</div><h2>Protect your admin account</h2>
          <p>Admins confirm each sign-in with a code from an authenticator app on their phone.</p>
          <ol><li>Install <strong>Google Authenticator</strong> or <strong>Microsoft Authenticator</strong>.</li>
          <li>In the app tap <strong>+</strong> and scan this code${qrHtml(s.uri) ? '' : ' (or type the key)'}.</li>
          <li>Type the 6-digit code it shows.</li></ol>
          ${qrHtml(s.uri) ? `<div class="ao-qr">${qrHtml(s.uri)}</div>` : ''}
          <p style="font-size:11px">On this phone? Type this key in the app instead:</p>
          <div class="ao-key">${esc(s.secret.replace(/(.{4})/g, '$1 ').trim())}</div>
          <input id="aoCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000">
          <div class="ao-err"></div>
          <button class="ao-go" data-ao="go">Turn on</button>${out}</div>`;
        const inp = el.querySelector('#aoCode');
        const go = async () => {
          const code = inp.value.trim();
          if (code.length !== 6) { showErr('Type the 6-digit code from the app.'); return; }
          busy(true, 'Checking…'); showErr('');
          try {
            const r = await call(user, projectId, 'confirm', { code });
            showCodes(r.recoveryCodes || []);
          } catch (e) { busy(false, 'Turn on'); showErr(e.message); inp.select(); }
        };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
        inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, ''); });
        el.querySelector('[data-ao="go"]').onclick = go;
        el.querySelector('[data-ao="out"]').onclick = () => done(false);
      }

      function showCodes(codes) {
        el.innerHTML = `<div class="ao-card"><div class="ao-ico">✅</div><h2>Sign-in codes are on</h2>
          <p>Save these <strong>recovery codes</strong> somewhere safe (a photo or paper, not on this phone). If you lose your phone, each one lets you sign in once.</p>
          <div class="ao-codes">${codes.map((c) => `<span>${esc(c)}</span>`).join('')}</div>
          <button class="ao-ghost" data-ao="copy">📋 Copy codes</button>
          <button class="ao-go" data-ao="go">I saved them — continue</button></div>`;
        el.querySelector('[data-ao="copy"]').onclick = () => {
          const t = 'STSB recovery codes\n' + codes.join('\n');
          (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => alert('Copied'), () => prompt('Copy the codes:', codes.join(' ')));
        };
        el.querySelector('[data-ao="go"]').onclick = async () => { busy(true, '…'); await finish(); };
      }

      async function start() {
        el.innerHTML = `<div class="ao-card"><div class="ao-ico">🔐</div><h2>Checking your account…</h2><p>⏳</p>${out}</div>`;
        el.querySelector('[data-ao="out"]').onclick = () => done(false);
        let st;
        try { st = await call(user, projectId, 'status'); } catch (e) {
          el.querySelector('p').innerHTML = `<span style="color:#f87171">${esc(e.message)}</span>`;
          const retry = document.createElement('button'); retry.className = 'ao-go'; retry.textContent = 'Try again'; retry.onclick = start;
          el.querySelector('.ao-card').insertBefore(retry, el.querySelector('[data-ao="out"]'));
          return;
        }
        if (!st.required) { done(true); return; }
        if (st.verified) { await finish(); return; }
        if (st.enrolled) askCode(false); else setup();
      }
      start();
    });
  }

  async function reset(user, projectId, uid) {
    return call(user, projectId, 'reset', uid ? { uid } : {});
  }

  // The signed-in admin starts over with a new key. Only in a confirmed
  // sign-in (the server checks), so the old phone's code was needed to get here.
  async function resetSelf({ user, projectId, signOut, confirmFn, alertFn }) {
    const ask = confirmFn || ((m) => root.confirm(m));
    const tell = alertFn || ((m) => root.alert(m));
    if (!ask('Reset your sign-in codes?\n\nUse this when you change phone or someone else saw your QR code or key.\n\n' +
      'Your current authenticator entry and backup codes stop working. You will be signed out; sign in again and scan the new QR code.')) return false;
    await reset(user, projectId);
    tell('Sign-in codes reset.\n\nDelete the old STSB entry from your authenticator app. Sign in again to set up the new one.');
    if (signOut) await signOut();
    return true;
  }

  /**
   * Are sign-in codes turned on for this company? read: async () → the
   * config/subscription data (or null when there is none). null when it
   * could not be read: then the server decides (gate asks it).
   */
  async function isOn(read) {
    try { const s = await read(); return !!(s && s.adminOtp === true); } catch (e) { return null; }
  }

  root.AdminOtp = { gate, reset, resetSelf, needs, verifiedNow, isOn };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.AdminOtp;
})(typeof window !== 'undefined' ? window : globalThis);
