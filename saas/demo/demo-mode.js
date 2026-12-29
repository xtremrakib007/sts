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
    + '#rsDemoPick button span{font-size:12px;color:#64748b}#rsDemoPick .rsx{margin-top:8px;font-size:11.5px;color:#64748b}'
    + '#rsDemoBar .rsf{background:#1e3a8a;color:#fff}'
    + '#rsTour{position:fixed;inset:0;z-index:2147483001;background:rgba(3,11,31,.6);display:flex;align-items:flex-end;justify-content:center;font-family:system-ui,sans-serif}'
    + '#rsTour .rst{background:#fff;width:100%;max-width:760px;max-height:88vh;overflow:auto;border-radius:20px 20px 0 0;padding:20px 18px 28px;color:#0b1530}'
    + '#rsTour h3{margin:0 0 2px;font-size:20px}#rsTour .rsl{margin:0 0 12px;color:#475569;font-size:13px}'
    + '#rsTour details{border:1px solid #e2e8f0;border-radius:14px;margin:8px 0;padding:10px 14px}#rsTour summary{font-weight:800;font-size:15px;cursor:pointer}'
    + '#rsTour ul{margin:8px 0 2px;padding-left:20px;font-size:13.5px;line-height:1.5;color:#334155}#rsTour .rsc{float:right;border:0;background:#f1f5f9;border-radius:999px;width:32px;height:32px;font-size:18px;cursor:pointer}'
    + '#rsTour .rsg{display:inline-block;margin-top:12px;background:#a3e635;color:#030b1f;border-radius:999px;padding:9px 16px;font-weight:800;text-decoration:none}';

  // Everything RsSmart does, to show a customer (the "✨ What's inside" button).
  var FEATURES = [
    ['📱 RsSmart Sales — field reps and drivers', ['Today\'s route on a map; check-in at each outlet with GPS and photo', 'Orders at each customer\'s own prices, promotions and free goods', 'Cash, cheque and bank collections with instant receipts on WhatsApp', 'Deliveries with signed invoices, returns and van stock', 'Stock and shelf checks, outlet feedback, new outlet sign-up with credit check', 'Targets and "my earnings this month"; end-of-day summary', 'Works offline and syncs when back online']],
    ['🏢 RsSmart ERP — office and management', ['Dashboard: sales, collections, dues and stock today', 'Invoices, credit notes, statements and e-invoice', 'Credit control, approvals and the audit trail', 'Stock by warehouse, van, batch and expiry; stock take and transfers', 'Purchasing: purchase orders, goods received and three-way match', 'Accounts: day close, bank matching, month-end close, budgets, tax report', 'HR: staff, attendance, leave, claims and payroll', 'Reports for every team, and who has access to what']],
    ['🧾 RsSmart POS — the shop counter', ['Fast checkout with barcode scanner and receipt printer', 'Cash, card, DuitNow QR, store credit and gift cards', 'Loyalty points, layby and returns', 'Open and close the day with cash drawer control', 'Sells from the same stock as the ERP']],
    ['🛒 RsSmart Shop — your own online shop', ['On your own domain, with your name and logo', 'Business customers see their own prices, credit and statements', 'Quick reorder, order by photo or voice note, favourites', 'Delivery slots, vouchers, offers and loyalty points', 'Orders land straight in the ERP']],
    ['💬 WhatsApp Automation', ['Order confirmations and delivery updates', 'Payment reminders and monthly statements', 'Reorder reminders and price-change notices', 'Weekly owner report and reps\' leaderboard']],
  ];
  function tour() {
    if (document.getElementById('rsTour')) return;
    var t = document.createElement('div');
    t.id = 'rsTour';
    t.setAttribute('role', 'dialog');
    t.setAttribute('aria-label', 'What is inside RsSmart');
    t.innerHTML = '<div class="rst"><button type="button" class="rsc" aria-label="Close">×</button><h3>✨ What\'s inside RsSmart</h3>'
      + '<p class="rsl">One system for sales, stock, the counter, the online shop and WhatsApp. Everything here works in this demo.</p>'
      + FEATURES.map(function (g, i) { return '<details' + (i < 2 ? ' open' : '') + '><summary>' + esc(g[0]) + '</summary><ul>' + g[1].map(function (f) { return '<li>' + esc(f) + '</li>'; }).join('') + '</ul></details>'; }).join('')
      + '<a class="rsg" href="' + esc(SITE) + '/#contact" target="_blank" rel="noopener">Get RsSmart for your business</a></div>';
    t.addEventListener('click', function (e) { if (e.target === t || e.target.closest('.rsc')) t.remove(); });
    document.body.appendChild(t);
  }
  window.rsDemoTour = tour;

  function bar() {
    if (document.getElementById('rsDemoBar') || sessionStorage.getItem('rsDemoBarHidden')) return;
    var b = document.createElement('div');
    b.id = 'rsDemoBar';
    b.setAttribute('role', 'note');
    b.innerHTML = '<span>🧪 <b>Demo company</b> — try anything; changes are wiped every night.</span>'
      + '<a href="#" class="rsf">✨ What\'s inside</a>'
      + '<a href="' + esc(SITE) + '/#contact" target="_blank" rel="noopener">Get RsSmart for your business</a>'
      + '<button type="button" aria-label="Hide">×</button>';
    b.querySelector('button').onclick = function () { b.remove(); sessionStorage.setItem('rsDemoBarHidden', '1'); };
    b.querySelector('.rsf').onclick = function (e) { e.preventDefault(); tour(); };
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
