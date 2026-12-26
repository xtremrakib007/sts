// RS SMART SOLUTIONS website: menu, scroll effects, the live demo dashboard and the demo form.
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // The page's language (/ms/ is Bahasa Melayu): words this script writes itself.
  const MS = document.documentElement.lang === 'ms';
  const T = (en, ms) => (MS ? ms : en);

  // Mobile menu
  const btn = $('.menu-btn');
  const menu = $('#menu');
  btn?.addEventListener('click', () => {
    setMenu(!menu.classList.contains('open'));
  });
  function setMenu(open) {
    menu.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.innerHTML = open ? `<span aria-hidden="true">✕</span> <span>${T('Close', 'Tutup')}</span>` : `<span aria-hidden="true">☰</span> <span>${T('Menu', 'Menu')}</span>`;
  }
  $$('#menu a').forEach((a) => a.addEventListener('click', () => setMenu(false)));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu?.classList.contains('open')) setMenu(false); });

  // Header shadow and reading progress
  const nav = $('.nav');
  const bar = $('.progress');
  const onScroll = () => {
    nav.classList.toggle('scrolled', scrollY > 10);
    const h = document.documentElement.scrollHeight - innerHeight;
    bar.style.setProperty('--p', h > 0 ? (scrollY / h).toFixed(4) : 0);
  };
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Reveal on scroll, staggered within each group
  const groups = ['.bento', '.cards', '.flow', '.why', '.stats', '.example', '#faq .wrap', '.contact'];
  groups.forEach((g) => $$(g).forEach((box) => [...box.children].forEach((el, i) => { el.classList.add('reveal'); el.style.setProperty('--d', `${Math.min(i, 6) * 0.08}s`); })));
  $$('.sec h2, .sec .sub, .sec > .wrap > .eyebrow, .table-wrap').forEach((el) => el.classList.add('reveal'));

  // Count numbers up when they come into view
  const countUp = (el) => {
    const to = Number(el.dataset.count);
    const suffix = el.dataset.suffix || '';
    if (!to || calm) return;
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 1400);
      el.textContent = Math.round(to * (1 - Math.pow(1 - k, 3))) + suffix;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  const io = new IntersectionObserver((entries) => entries.forEach((e) => {
    if (!e.isIntersecting) return;
    e.target.classList.add('in');
    if (e.target.dataset.count) countUp(e.target);
    io.unobserve(e.target);
  }), { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
  $$('.reveal, .flow, [data-count]').forEach((el) => io.observe(el));

  // Glow that follows the pointer on product cards
  $$('.card').forEach((c) => c.addEventListener('pointermove', (e) => {
    const r = c.getBoundingClientRect();
    c.style.setProperty('--mx', `${e.clientX - r.left}px`);
    c.style.setProperty('--my', `${e.clientY - r.top}px`);
  }));

  // The live dashboard in the hero (sample data, for show)
  const feed = $('#feed');
  if (feed && !calm) {
    const shops = ['Kedai Maju', 'Mini Mart Jaya', 'Restoran Selera', 'Cafe Ipoh Lama', 'Pasar Mini Aman', 'Kedai Runcit Ali', 'Warung Pak Din'];
    const reps = ['Aiman', 'Farah', 'Hafiz', 'Siti', 'Ravi', 'Mei Ling'];
    const items = MS ? ['Milo 1kg', 'Roti Gardenia', 'Minyak masak 5L', 'Gula 1kg', 'Air mineral 1.5L'] : ['Milo 1kg', 'Gardenia bread', 'Cooking oil 5L', 'Sugar 1kg', 'Mineral water 1.5L'];
    const pick = (a) => a[Math.floor(Math.random() * a.length)];
    const rm = (n) => 'RM ' + n.toLocaleString('en-MY');
    const events = MS ? [
      () => `<em class="g">●</em> Pesanan baharu dari <b>${pick(shops)}</b> melalui WhatsApp`,
      () => `<em class="b">●</em> Wakil ${pick(reps)} mengutip <b>${rm(200 + Math.round(Math.random() * 2400))}</b> di ${pick(shops)}`,
      () => `<em class="a">●</em> POS Ipoh: stok rendah bagi <b>${pick(items)}</b>`,
      () => `<em class="g">●</em> <b>${pick(shops)}</b> membuat pesanan di laman web`,
      () => `<em class="b">●</em> Invois ditandatangani dan dihantar kepada <b>${pick(shops)}</b>`,
    ] : [
      () => `<em class="g">●</em> New order from <b>${pick(shops)}</b> via WhatsApp`,
      () => `<em class="b">●</em> Rep ${pick(reps)} collected <b>${rm(200 + Math.round(Math.random() * 2400))}</b> at ${pick(shops)}`,
      () => `<em class="a">●</em> POS Ipoh: low stock on <b>${pick(items)}</b>`,
      () => `<em class="g">●</em> <b>${pick(shops)}</b> ordered on the website`,
      () => `<em class="b">●</em> Invoice signed and sent to <b>${pick(shops)}</b>`,
    ];
    const kSales = $('[data-live="sales"]');
    const kOrders = $('[data-live="orders"]');
    let sales = 48210;
    let orders = 126;
    const bars = $$('.chart span');
    const bump = (el) => { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); };
    setInterval(() => {
      if (document.hidden) return;
      const p = document.createElement('p');
      p.innerHTML = pick(events)();
      feed.prepend(p);
      while (feed.children.length > 3) feed.lastElementChild.remove();
      sales += 80 + Math.round(Math.random() * 900);
      orders += 1;
      kSales.textContent = rm(sales);
      kOrders.textContent = String(orders);
      bump(kSales); bump(kOrders);
      const last = bars[bars.length - 1];
      last.style.setProperty('--h', `${Math.min(96, parseFloat(getComputedStyle(last).getPropertyValue('--h')) + 2 + Math.random() * 4)}%`);
      if (parseFloat(last.style.getPropertyValue('--h')) > 94) bars.forEach((b, i) => b.style.setProperty('--h', `${35 + Math.random() * 45 + i * 3}%`));
    }, 2600);
  }

  // Headline word that changes
  const rot = $('.rot-w');
  if (rot && !calm) {
    const words = MS ? ['satu sistem', 'satu stok', 'satu aplikasi', 'satu bil'] : ['one system', 'one stock', 'one app', 'one bill'];
    let wi = 0;
    setInterval(() => {
      if (document.hidden) return;
      rot.classList.add('out');
      setTimeout(() => {
        wi = (wi + 1) % words.length;
        rot.textContent = words[wi];
        rot.classList.remove('out');
        rot.classList.add('in');
        setTimeout(() => rot.classList.remove('in'), 600);
      }, 430);
    }, 3200);
  }

  // See it in action: tabs that move on by themselves
  const tabs = $$('.tabs [role=tab]');
  const tabBar = $('.tabs');
  const DUR = 6500;
  let current = 0;
  let timer = null;
  let vanAnim = 0;
  const runVan = (scene) => {
    const path = $('#routePath', scene);
    const van = $('.van', scene);
    if (!path || !van) return;
    cancelAnimationFrame(vanAnim);
    const len = path.getTotalLength();
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 4500);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      const pt = path.getPointAtLength(e * len);
      van.style.left = `${(pt.x / 400) * 100}%`;
      van.style.top = `${(pt.y / 260) * 100}%`;
      if (k < 1) vanAnim = requestAnimationFrame(step);
    };
    vanAnim = requestAnimationFrame(step);
  };
  const cartCount = (scene) => {
    const b = $('.cart b', scene);
    if (!b) return;
    b.textContent = '0';
    [2200, 3600].forEach((ms, i) => setTimeout(() => { if (scene.classList.contains('active')) { b.textContent = String(i + 1); const c = b.parentElement; c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump'); } }, ms));
  };
  const show = (i, focus) => {
    current = (i + tabs.length) % tabs.length;
    tabs.forEach((t, j) => {
      const on = j === current;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const sc = document.getElementById(t.getAttribute('aria-controls'));
      sc.hidden = !on;
      sc.classList.remove('active');
      if (on) {
        void sc.offsetWidth;
        sc.classList.add('active');
        if (t.dataset.scene === 'sales') runVan(sc);
        if (t.dataset.scene === 'shop') cartCount(sc);
        // restart the tab's progress bar
        const bar = $('i', t); bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = '';
      }
    });
    if (focus) tabs[current].focus();
  };
  const loop = () => { clearInterval(timer); if (!calm) timer = setInterval(() => { if (!document.hidden && !paused) show(current + 1); }, DUR); };
  let paused = false;
  tabBar?.style.setProperty('--dur', `${DUR}ms`);
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => { show(i); loop(); });
    t.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); show(current + (e.key === 'ArrowRight' ? 1 : -1), true); loop(); }
    });
  });
  const stage = $('.stage');
  stage?.addEventListener('pointerenter', () => { paused = true; tabBar.classList.add('paused'); });
  stage?.addEventListener('pointerleave', () => { paused = false; tabBar.classList.remove('paused'); });
  if (tabs.length) {
    // start when the section is seen, so the first scene plays in view
    const so = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { show(0); loop(); so.disconnect(); } }, { threshold: 0.3 });
    so.observe($('#action'));
  }

  // 3D tilt on product cards
  if (!calm && matchMedia('(hover: hover)').matches) {
    $$('.card').forEach((c) => {
      c.classList.add('tilt');
      c.addEventListener('pointermove', (e) => {
        const r = c.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5;
        const y = (e.clientY - r.top) / r.height - 0.5;
        c.style.transform = `perspective(900px) rotateX(${(-y * 6).toFixed(2)}deg) rotateY(${(x * 8).toFixed(2)}deg) translateY(-4px)`;
      });
      c.addEventListener('pointerleave', () => { c.style.transform = ''; });
    });
  }

  // Hero photo slideshow with a slow zoom
  const slides = $$('.slides img');
  if (slides.length > 1 && !calm) {
    let si = 0;
    setInterval(() => {
      if (document.hidden) return;
      slides[si].classList.remove('on');
      si = (si + 1) % slides.length;
      const img = slides[si];
      img.classList.remove('on'); void img.offsetWidth; img.classList.add('on');
    }, 7000);
  }

  // Parallax on the photo grid
  const phs = $$('.ph img');
  if (phs.length && !calm) {
    let ticking = false;
    const par = () => {
      phs.forEach((img) => {
        const r = img.parentElement.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight) return;
        const k = (r.top + r.height / 2 - innerHeight / 2) / innerHeight;
        img.style.setProperty('--py', `${(-k * 40).toFixed(1)}px`);
      });
      ticking = false;
    };
    addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(par); } }, { passive: true });
    par();
  }

  // Demo request: sent to our API (saved, and we are told at once). If the API cannot be
  // reached, it falls back to WhatsApp or email with the details filled in.
  const form = $('#demo');
  const toast = $('.toast');
  const err = $('#formErr');
  let tsWidget = null;
  const tell = (msg) => { toast.textContent = msg; toast.classList.add('show'); setTimeout(() => toast.classList.remove('show'), 5000); };
  if (form) {
    fetch('/api/config').then((r) => r.json()).then((c) => {
      if (!c.turnstile) return;
      window.onTs = () => { tsWidget = window.turnstile.render('#ts', { sitekey: c.turnstile, size: 'flexible', appearance: 'interaction-only' }); };
      const sc = document.createElement('script');
      sc.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTs&render=explicit';
      sc.async = true; document.head.appendChild(sc);
    }).catch(() => {});
    const fallback = (d) => {
      const wa = form.dataset.wa;
      const text = MS
        ? `Permintaan demo RsSmart\nNama: ${d.name}\nSyarikat: ${d.company}\nTelefon: ${d.phone}\nMinat: ${d.interest}${d.note ? `\nNota: ${d.note}` : ''}`
        : `Demo request for RsSmart\nName: ${d.name}\nCompany: ${d.company}\nPhone: ${d.phone}\nInterested in: ${d.interest}${d.note ? `\nNote: ${d.note}` : ''}`;
      window.open(wa ? `https://wa.me/${wa}?text=${encodeURIComponent(text)}`
        : `mailto:${form.dataset.email}?subject=${encodeURIComponent(T('Demo request: ', 'Permintaan demo: ') + d.company)}&body=${encodeURIComponent(text)}`, wa ? '_blank' : '_self');
    };
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!form.reportValidity()) return;
      const d = Object.fromEntries(new FormData(form));
      d.source = location.href;
      d.lang = MS ? 'ms' : 'en';
      if (tsWidget !== null && window.turnstile) d.turnstile = window.turnstile.getResponse(tsWidget) || '';
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true; btn.textContent = T('Sending…', 'Menghantar…');
      try {
        const r = await fetch('/api/demo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.ok) {
          $('#doneName').textContent = d.name.split(' ')[0];
          form.hidden = true; const done = $('#demoDone'); done.hidden = false; done.focus();
        } else if (r.status >= 500 || r.status === 404) {
          fallback(d); tell(T('Send the message and we will reply within one working day.', 'Hantar mesej itu dan kami akan membalas dalam satu hari bekerja.'));
        } else {
          err.textContent = j.error || T('Please check the form and try again.', 'Sila semak borang dan cuba lagi.');
          if (tsWidget !== null && window.turnstile) window.turnstile.reset(tsWidget);
        }
      } catch {
        fallback(d); tell(T('Send the message and we will reply within one working day.', 'Hantar mesej itu dan kami akan membalas dalam satu hari bekerja.'));
      } finally {
        btn.disabled = false; btn.textContent = T('Request a demo', 'Minta demo');
      }
    });
  }
})();
