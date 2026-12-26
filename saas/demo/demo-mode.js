// ═══════════════ RsSmart live demo: one-click sign-in and banner ═══════════════
// Put into the DEMO company's Sales App and ERP only (saas/rebrand.js, when
// its profile has "demo"). Never in a real company's copy.
//  • A slim banner: "Demo company — changes are wiped every night" + sign-up link.
//  • On the sign-in screen, a "Try it as…" chooser that fills in a demo
//    login and signs in. A link such as /?demo=rep or /portal/?demo=owner
//    signs in straight away (the website's "Try the live demo" buttons).
//  • window.RS_DEMO = true: the Sales App skips its new-device approval
//    (visitors' phones are all new), see js/auth.js.
(function () {
  'use strict';
  var CFG = window.RS_DEMO_CONFIG || {};
  var ACCOUNTS = CFG.accounts || [];
  var SITE = CFG.site || 'https://rssmart.org';
  window.RS_DEMO = true;

  var isErp = /\/portal(\/|$)/.test(location.pathname);
  var here = ACCOUNTS.filter(function (a) { return isErp ? a.app === 'erp' : a.app === 'sales' || a.key === 'owner'; });
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  var css = '#rsDemoBar{position:fixed;left:0;right:0;bottom:0;z-index:2147483000;display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;'
    + 'padding:7px 12px;background:#030b1f;color:#e2e8f0;font:600 12.5px/1.3 system-ui,sans-serif;box-shadow:0 -4px 16px rgba(0,0,0,.25)}'
    + '#rsDemoBar b{color:#a3e635}#rsDemoBar a{color:#030b1f;background:#a3e635;border-radius:999px;padding:4px 11px;text-decoration:none;font-weight:800}'
    + '#rsDemoBar button{background:none;border:0;color:#94a3b8;font-size:16px;cursor:pointer;padding:0 4px}'
    + '#rsDemoPick{margin:14px 0 4px;padding:14px;border-radius:14px;background:linear-gradient(135deg,#eef6ff,#f4fde7);border:1px solid #cfe0ff;font-family:system-ui,sans-serif;text-align:left}'
    + '#rsDemoPick h4{margin:0 0 4px;font-size:14px;color:#0b1530}#rsDemoPick p{margin:0 0 10px;font-size:12.5px;color:#475569}'
    + '#rsDemoPick .rsd{display:grid;gap:8px}#rsDemoPick button{display:block;width:100%;text-align:left;border:1px solid #c7d7f5;background:#fff;border-radius:11px;padding:9px 12px;cursor:pointer;font:inherit}'
    + '#rsDemoPick button:hover{border-color:#2563eb;box-shadow:0 2px 10px rgba(37,99,235,.15)}#rsDemoPick button b{display:block;font-size:14px;color:#1e3a8a}'
    + '#rsDemoPick button span{font-size:12px;color:#64748b}#rsDemoPick .rsx{margin-top:8px;font-size:11.5px;color:#64748b}';

  function bar() {
    if (document.getElementById('rsDemoBar') || sessionStorage.getItem('rsDemoBarHidden')) return;
    var b = document.createElement('div');
    b.id = 'rsDemoBar';
    b.setAttribute('role', 'note');
    b.innerHTML = '<span>🧪 <b>Demo company</b> — try anything; changes are wiped every night.</span>'
      + '<a href="' + esc(SITE) + '/#contact" target="_blank" rel="noopener">Get RsSmart for your business</a>'
      + '<button type="button" aria-label="Hide">×</button>';
    b.querySelector('button').onclick = function () { b.remove(); sessionStorage.setItem('rsDemoBarHidden', '1'); };
    document.body.appendChild(b);
  }

  function fields() {
    return isErp
      ? { email: document.getElementById('authEmail'), pwd: document.getElementById('authPwd'), go: function () { window.doLogin && window.doLogin(); }, anchor: document.getElementById('authBtn') }
      : { email: document.getElementById('lemail'), pwd: document.getElementById('lpwd'), go: function () { window.doLogin && window.doLogin(); }, anchor: document.getElementById('loginBtn') };
  }

  function signIn(acc) {
    var f = fields();
    if (!f.email || !f.pwd) return false;
    f.email.value = acc.email;
    f.pwd.value = CFG.password || '';
    var remember = document.getElementById('rememberMe');
    if (remember) remember.checked = false; // the next visitor on this computer starts fresh
    f.go();
    return true;
  }

  function picker() {
    var f = fields();
    if (!f.anchor || document.getElementById('rsDemoPick') || !here.length) return;
    var box = document.createElement('div');
    box.id = 'rsDemoPick';
    box.innerHTML = '<h4>Try the demo — no sign-up</h4><p>Pick who you want to be. You are signed in at once.</p><div class="rsd">'
      + here.map(function (a, i) { return '<button type="button" data-i="' + i + '"><b>' + esc(a.title) + '</b><span>' + esc(a.what) + '</span></button>'; }).join('')
      + '</div><div class="rsx">Or sign in with ' + esc(here[0].email) + ' · password ' + esc(CFG.password || '') + '</div>';
    box.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-i]');
      if (btn) signIn(here[Number(btn.getAttribute('data-i'))]);
    });
    f.anchor.parentNode.insertBefore(box, f.anchor.nextSibling);
  }

  function auto() {
    var want = new URLSearchParams(location.search).get('demo');
    if (!want) return;
    var acc = ACCOUNTS.filter(function (a) { return a.key === want; })[0];
    if (!acc) return;
    // Wrong app for this login (e.g. ?demo=rep on the ERP): go to the right one.
    if ((acc.app === 'erp') !== isErp && acc.key !== 'owner') { location.replace((acc.app === 'erp' ? '/portal/' : '/') + '?demo=' + acc.key); return; }
    history.replaceState(null, '', location.pathname + location.hash);
    var tries = 0;
    (function wait() {
      var f = fields();
      var ready = f.email && f.pwd && f.email.offsetParent !== null && typeof window.doLogin === 'function';
      if (ready) { signIn(acc); return; }
      if (++tries < 60) setTimeout(wait, 250);
    })();
  }

  function start() {
    var st = document.createElement('style');
    st.textContent = css;
    document.head.appendChild(st);
    bar();
    picker();
    auto();
    // The sign-in screen can be drawn again after a sign-out.
    var queued = false;
    new MutationObserver(function () {
      if (queued) return;
      queued = true;
      setTimeout(function () { queued = false; picker(); }, 400);
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
