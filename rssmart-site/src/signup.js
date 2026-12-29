// RsSmart website: the sign-up page (/signup/, /ms/signup/).
// Prices and package totals come from saas/prices.json with the same rules as
// the platform (saas/billing/billing.js, served at /signup/). With site.json
// signupApi set, the form goes to the platform's /api/signup and the visitor
// pays (Billplz in Malaysia, Stripe elsewhere); without it, the sign-up is
// saved on this site (/api/signup-request) and the team sets the company up.
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const MS = document.documentElement.lang === 'ms';
  // Words this script writes: English, Malay here; other languages from window.RS_T (the
  // page's own dictionary, keyed by the English). {name} is filled from vars.
  const T = (en, ms, vars) => String(MS ? ms : ((window.RS_T || {})[en] || en)).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? vars[k] : m));

  // Language menu: closes on a tap outside it or Escape.
  document.addEventListener('click', (e) => { for (const d of document.querySelectorAll('.lang-dd[open]')) if (!d.contains(e.target)) d.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; const d = document.querySelector('.lang-dd[open]'); if (d) { d.open = false; d.querySelector('summary').focus(); } });
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const main = $('#main');
  const API = (main.dataset.api || '').replace(/\/+$/, '');
  const LIVE = /^https:\/\//.test(API);
  const ICONS = { sales: '📱', erp: '🏢', pos: '🧾', shop: '🛒', whatsapp: '💬' };
  const NOTES_MS = {
    sales: 'Jualan lapangan: pesanan, outlet, laluan, kutipan, penghantaran, kehadiran — aplikasi Android dengan logo anda',
    erp: 'Stok, invois, pembelian, akaun, kelulusan, HR & gaji, laporan',
    shop: 'Kedai dalam talian anda di domain sendiri, dipautkan kepada stok dan pesanan',
    pos: 'Kaunter jualan untuk kedai anda (sehingga 5), dipautkan kepada stok',
    whatsapp: 'Kemas kini pesanan, peringatan bayaran, kempen dan peti masuk bersama di WhatsApp Business API rasmi',
  };
  // The platform answers in English: its messages in Malay.
  const ERR_MS = {
    'That company id is taken — choose another': 'Alamat itu sudah diambil — pilih yang lain',
    'Too many sign-ups today — please try again tomorrow or contact us': 'Terlalu banyak pendaftaran hari ini — cuba lagi esok atau hubungi kami',
    'Online sign-up is not open for this country yet — please contact us': 'Pendaftaran dalam talian belum dibuka untuk negara ini — sila hubungi kami',
    'Something went wrong — please try again later': 'Berlaku masalah — sila cuba lagi nanti',
    'Enter a valid email': 'Masukkan e-mel yang sah',
    "Enter the company's legal name": 'Masukkan nama berdaftar syarikat',
  };
  let PRICES = null;
  let LOGO = '';

  // Mobile menu (the home page's site.js does this there)
  const btn = $('.menu-btn'), menu = $('#menu');
  btn?.addEventListener('click', () => {
    const open = !menu.classList.contains('open');
    menu.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.innerHTML = open ? `<span aria-hidden="true">✕</span> <span>${T('Close', 'Tutup')}</span>` : `<span aria-hidden="true">☰</span> <span>${T('Menu', 'Menu')}</span>`;
  });

  const period = () => ($('input[name=period]:checked') || {}).value === 'year' ? 'year' : 'month';
  const per = () => (period() === 'year' ? T('year', 'tahun') : T('month', 'bulan'));
  const country = () => $('#country').value;
  const picked = () => $$('input[name=product]:checked').map((x) => x.value);
  const money = (cur, n) => {
    try { return new Intl.NumberFormat(MS ? 'ms-MY' : 'en-MY', { style: 'currency', currency: cur, minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(n); } catch (e) { return `${cur} ${n}`; }
  };
  const own = () => ($('input[name=branding]:checked') || {}).value === 'own';
  const quote = (list, branding = own()) => {
    try { return window.SaasBilling.quotePackage(PRICES, list.join('+'), country(), period(), { staff: Number($('#staff').value) || 0, branding }); } catch (e) { return null; }
  };

  function drawProducts() {
    const was = $$('input[name=product]').length ? picked() : start();
    $('#products').innerHTML = window.SaasBilling.PRODUCT_ORDER.filter((id) => (PRICES.products || {})[id]).map((id) => {
      const p = PRICES.products[id];
      const q = quote([id], false);
      return `<label class="su-prod${q ? '' : ' off'}"><input type="checkbox" name="product" value="${esc(id)}"${was.includes(id) ? ' checked' : ''}${q ? '' : ' disabled'}>
        <span class="su-ic" aria-hidden="true">${ICONS[id] || ''}</span>
        <span class="su-pn"><b>${esc(p.name)}</b><small>${esc(T(p.note, NOTES_MS[id] || p.note))}</small></span>
        <span class="su-pp">${q ? `<b>${esc(money(q.currency, q.list))}</b><small>/ ${esc(per())}</small>` : '—'}</span></label>`;
    }).join('');
    drawSum();
  }

  /** Products to start with: ?p=sales,erp from the home page's pricing, else Sales + ERP. */
  function start() {
    const p = new URLSearchParams(location.search).get('p');
    const ids = String(p || '').split(/[ ,+]/).filter((x) => PRICES.products[x]);
    return ids.length ? ids : ['sales', 'erp'];
  }

  function drawSum() {
    const list = picked();
    const go = $('#go');
    $$('.su-prod').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
    if (!list.length) {
      $('#sum').innerHTML = `<p class="su-empty">${T('Choose at least one product.', 'Pilih sekurang-kurangnya satu produk.')}</p>`;
      $('#staffHint').textContent = '';
      go.disabled = true;
      return;
    }
    const q = quote(list);
    if (!q) { $('#sum').innerHTML = `<p class="su-empty">${T('No price for this country yet — please contact us.', 'Belum ada harga untuk negara ini — sila hubungi kami.')}</p>`; go.disabled = true; return; }
    go.disabled = false;
    $('#staffHint').textContent = q.seat ? T('{n} included, then {price} each / {per}', '{n} termasuk, kemudian {price} seorang / {per}', { n: q.included, price: money(q.currency, q.seat), per: per() })
      : T('{n} included', '{n} termasuk', { n: q.included });
    if (!$('#staff').value) $('#staff').placeholder = String(q.included);
    const next = Object.keys(PRICES.bundles || {}).map(Number).filter((n) => n > list.length).sort((a, b) => a - b)[0];
    const row = (a, b, cls = '') => `<div class="su-row ${cls}"><span>${a}</span><span>${b}</span></div>`;
    $('#sum').innerHTML = q.lines.map((l) => row(`${ICONS[l.product] || ''} ${esc(l.name)}`, esc(money(q.currency, l.amount)))).join('')
      + (q.discountPct ? row(T('Bundle discount ({pct}%)', 'Diskaun pakej ({pct}%)', { pct: q.discountPct }), `− ${esc(money(q.currency, q.discount))}`, 'disc') : '')
      + (q.extraStaff ? row(T('{n} more staff', '{n} kakitangan tambahan', { n: q.extraStaff }), esc(money(q.currency, q.seats))) : '')
      + row(`<b>${T('Total', 'Jumlah')}</b>`, `<b>${esc(money(q.currency, q.amount))}</b> / ${esc(per())}`, 'total')
      + `<p class="small su-staffline">${esc(q.userLimit)} ${T('staff accounts', 'akaun kakitangan')} · ${T('free for {days} days first', 'percuma {days} hari dahulu', { days: PRICES.trialDays })}</p>`
      + (next ? `<p class="su-more">${T('Add {n} more for {pct}% off everything.', 'Tambah {n} lagi untuk diskaun {pct}% bagi semua.', { n: next - list.length, pct: PRICES.bundles[next] })}</p>` : '');
    // Own branding: a one-time fee on the first bill; the RsSmart apps cost nothing extra.
    const fee = window.SaasBilling.brandingFee(PRICES, q.currency);
    $('#brandFee').textContent = fee ? T('One-time {price}', 'Sekali sahaja {price}', { price: money(q.currency, fee.amount) }) : T('Ask us', 'Tanya kami');
    $('#ownBrand').hidden = !own();
    if (q.setup) {
      $('#sum').insertAdjacentHTML('beforeend', row(T('Own branding (one-time)', 'Jenama sendiri (sekali sahaja)'), esc(money(q.currency, q.setup.amount)), 'once')
        + `<p class="small su-staffline">${T('First bill: {first}, then {price} / {per}', 'Bil pertama: {first}, kemudian {price} / {per}', { first: money(q.currency, q.firstAmount), price: money(q.currency, q.amount), per: per() })}</p>`);
    }
    const pr = window.SaasBilling.provider(country());
    $('#payNote').textContent = LIVE
      ? (pr === 'billplz'
        ? T('No payment today. Your first bill comes after the {days}-day trial (FPX online banking or card).', 'Tiada bayaran hari ini. Bil pertama anda selepas percubaan {days} hari (perbankan dalam talian FPX atau kad).', { days: PRICES.trialDays })
        : (q.setup
          ? T('The one-time branding fee is charged now; the plan is first charged after the {days}-day trial.', 'Yuran jenama sekali sahaja dicaj sekarang; pelan dicaj pertama kali selepas percubaan {days} hari.', { days: PRICES.trialDays })
          : T('Your card is saved now and first charged after the {days}-day trial.', 'Kad anda disimpan sekarang dan dicaj pertama kali selepas percubaan {days} hari.', { days: PRICES.trialDays })))
      : T('No payment today. We set up your system and send you the sign-in details within one working day.', 'Tiada bayaran hari ini. Kami sediakan sistem anda dan hantar butiran log masuk dalam satu hari bekerja.');
  }

  function drawBrand() {
    const c = $('#color').value || '#2563eb';
    const short = ($('#short').value || 'ABC').toUpperCase().slice(0, 8);
    const name = $('input[name=name]').value || T('Your registered name', 'Nama berdaftar anda');
    const mark = LOGO ? `<img src="${esc(LOGO)}" alt="">` : `<b>${esc(short)}</b>`;
    $('#brand').innerHTML = `<div class="su-icon" style="background:${LOGO ? '#fff' : esc(c)}">${mark}</div>
      <div class="su-mock" style="--c:${esc(c)}"><i></i><b>${esc(name)}</b><span>${T('Invoice', 'Invois')} #1001</span></div>`;
  }

  function step() {
    const f = $('#su');
    const n = $$('fieldset', f).findIndex((fs) => fs.matches(':focus-within'));
    $$('.su-steps li').forEach((li, i) => li.classList.toggle('on', i <= Math.max(0, n)));
  }

  /** Coming back from paying (?done=<id>) or after a saved request. */
  function showDone(kind, id) {
    $('.su-grid').hidden = true;
    $('.su-head').hidden = true;
    const d = $('#done');
    d.hidden = false;
    if (kind === 'paid') {
      $('#doneTitle').textContent = T('Welcome to RsSmart!', 'Selamat datang ke RsSmart!');
      $('#doneText').innerHTML = T('We are setting up your system. It is usually ready within a day, and we email you when it is. It will be at {addr}; the first person to open it sets up the owner account.',
        'Kami sedang menyediakan sistem anda. Biasanya siap dalam sehari, dan kami akan e-mel anda. Alamatnya {addr}; orang pertama yang membukanya menyediakan akaun pemilik.', { addr: `<b>https://${esc(id)}-app.web.app</b>` });
    } else {
      $('#doneTitle').textContent = T('Thank you — we have your sign-up', 'Terima kasih — kami telah menerima pendaftaran anda');
      $('#doneText').textContent = T('We set up your system and send you the sign-in details within one working day, usually on WhatsApp. Your {days}-day free trial starts then.',
        'Kami akan menyediakan sistem anda dan menghantar butiran log masuk dalam satu hari bekerja, biasanya melalui WhatsApp. Percubaan percuma {days} hari anda bermula ketika itu.', { days: PRICES ? PRICES.trialDays : 14 });
    }
    d.focus();
    window.scrollTo({ top: 0 });
  }

  function fail(msg) {
    $('#err').textContent = MS ? ERR_MS[msg] || msg : msg;
    $('#err').scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  // Referred by a company already on RsSmart (?ref=<its code>, the ERP's "Refer a business"); kept for the visit.
  const REF = (() => {
    const ok = (v) => (/^[a-z][a-z0-9-]{2,30}$/.test(v || '') ? v : '');
    let r = ok(new URLSearchParams(location.search).get('ref'));
    try { if (r) sessionStorage.setItem('rs_ref', r); else r = ok(sessionStorage.getItem('rs_ref')); } catch (e) { /* private mode */ }
    return r;
  })();

  async function submit(e) {
    e.preventDefault();
    const f = e.target;
    $('#err').textContent = '';
    const bad = $$('input[required]', f).find((i) => !i.checkValidity());
    if (bad) { bad.focus(); fail(bad.id === 'agree' ? T('Please agree to the privacy policy.', 'Sila bersetuju dengan dasar privasi.') : T('Please fill in this field.', 'Sila isi ruangan ini.')); return; }
    const list = picked();
    const q = quote(list);
    if (!q) { fail(T('Choose at least one product.', 'Pilih sekurang-kurangnya satu produk.')); return; }
    const fd = Object.fromEntries(new FormData(f));
    const body = {
      name: fd.name, short: fd.short, id: fd.id, domain: fd.domain, email: fd.email, phone: fd.phone, contact: fd.contact,
      country: country(), period: period(), products: list, staff: fd.staff || '', branding: own(), ...(own() ? { color: fd.color } : {}), website: fd.website, lang: MS ? 'ms' : 'en',
      ...(REF ? { ref: REF } : {}),
    };
    const go = $('#go');
    go.disabled = true;
    go.textContent = T('Sending…', 'Menghantar…');
    try {
      if (LIVE) {
        const r = await fetch(`${API}/api/signup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, ...(LOGO && own() ? { logo: LOGO } : {}) }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !/^https:\/\//.test(j.payUrl || '')) throw new Error(j.error || 'Something went wrong — please try again later');
        location.href = j.payUrl;
        return;
      }
      const r = await fetch('/api/signup-request', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, total: `${money(q.currency, q.amount)} / ${period()}${q.setup ? ` + ${money(q.currency, q.setup.amount)} one-time branding` : ''}`, source: location.href }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || T('Something went wrong. Please try again.', 'Berlaku masalah. Sila cuba lagi.'));
      showDone('request', fd.id);
    } catch (err) {
      fail(err.message);
    } finally {
      go.disabled = false;
      go.textContent = T('Start my free trial', 'Mulakan percubaan percuma saya');
    }
  }

  // ── Wiring ──
  $('#cid').addEventListener('input', (e) => { e.target.value = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''); });
  $('input[name=name]').addEventListener('input', (e) => {
    drawBrand();
    // Suggest the address and short name from the company name until the visitor types their own.
    const words = e.target.value.replace(/\b(sdn|bhd|berhad|enterprise|trading|ltd|plt|pte)\b\.?/gi, '').trim();
    const cid = $('#cid');
    if (!cid.dataset.own) cid.value = words.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20);
    const sh = $('#short');
    if (!sh.dataset.own) sh.value = e.target.value.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  });
  $('#cid').addEventListener('change', (e) => { e.target.dataset.own = '1'; });
  $('#short').addEventListener('input', (e) => { e.target.dataset.own = '1'; e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); drawBrand(); });
  $('#color').addEventListener('input', drawBrand);
  $('#logo').addEventListener('change', () => {
    const file = $('#logo').files[0];
    LOGO = '';
    $('#err').textContent = '';
    if (!file) { drawBrand(); return; }
    if (file.type !== 'image/png' || file.size > 300 * 1024) { $('#logo').value = ''; fail(T('Logo: a PNG file up to 300 KB.', 'Logo: fail PNG sehingga 300 KB.')); drawBrand(); return; }
    const r = new FileReader();
    r.onload = () => { LOGO = String(r.result || ''); drawBrand(); };
    r.readAsDataURL(file);
  });
  // Without online payment the logo is sent later (it is too big for the request).
  if (!LIVE) $('#logoWrap').querySelector('small').textContent = T('(you can send it to us later)', '(anda boleh hantar kepada kami kemudian)');
  if (!LIVE) $('#logo').hidden = true;
  $('#su').addEventListener('change', (e) => { if (e.target.name === 'product' || e.target.name === 'branding' || e.target.name === 'period' || e.target.id === 'country') (e.target.name === 'product' || e.target.name === 'branding' ? drawSum : drawProducts)(); });
  $('#staff').addEventListener('input', drawSum);
  $('#su').addEventListener('focusin', step);
  $('#su').addEventListener('submit', submit);

  (async () => {
    const qs = new URLSearchParams(location.search);
    try { PRICES = await (await fetch('/signup/prices.json', { cache: 'no-cache' })).json(); } catch (e) { fail(T('Could not load the prices — please reload the page.', 'Harga tidak dapat dimuatkan — sila muat semula halaman.')); return; }
    const done = qs.get('done');
    if (done && /^[a-z][a-z0-9-]{2,19}$/.test(done)) { showDone('paid', done); return; }
    if (qs.get('cancelled')) fail(T('The payment was not finished. You can try again.', 'Pembayaran tidak selesai. Anda boleh cuba lagi.'));
    // ?c=BD (from the pricing page's currency switch): start on that country.
    const c = String(qs.get('c') || '').toUpperCase();
    if (/^[A-Z]{2}$/.test(c) && $(`#country option[value="${c}"]`)) $('#country').value = c;
    drawProducts();
    drawBrand();
  })();
})();
