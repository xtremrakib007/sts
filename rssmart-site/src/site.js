// RS SMART SOLUTIONS website: menu, scroll effects, the live demo dashboard and the demo form.
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // The page's language (/ms/ is Bahasa Melayu): words this script writes itself.
  const MS = document.documentElement.lang === 'ms';
  // Other languages: window.RS_T, the page's own dictionary keyed by the English.
  const T = (en, ms) => (MS ? ms : ((window.RS_T || {})[en] || en));

  // Language menu: closes on a tap outside it or Escape.
  document.addEventListener('click', (e) => { for (const d of document.querySelectorAll('.lang-dd[open]')) if (!d.contains(e.target)) d.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; const d = document.querySelector('.lang-dd[open]'); if (d) { d.open = false; d.querySelector('summary').focus(); } });
  const EN = document.documentElement.lang === 'en';

  // Old one-page links (rssmart.org/#pricing) open the page that section moved to.
  const MOVED = { pricing: 'pricing/', faq: 'pricing/#faq', contact: 'contact/', signin: 'signin/', action: 'products/' };
  const home = /^\/(?:ms\/)?$/.test(location.pathname);
  const to = home && MOVED[location.hash.slice(1)];
  if (to) location.replace(location.pathname + to);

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
  if (feed && !calm && (EN || MS)) {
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
    setInterval(() => {
      if (document.hidden) return;
      const p = document.createElement('p');
      p.innerHTML = pick(events)();
      feed.prepend(p);
      while (feed.children.length > 3) feed.lastElementChild.remove();
    }, 2600);
  }

  // Headline word that changes
  const rot = $('.rot-w');
  if (rot && !calm && (EN || MS)) {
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

  // ── App videos: load when near the screen, play only while seen ──
  const vids = $$('video[data-src]');
  // MP4 (H.264) where the browser plays it, else the WebM copy (Chromium on Linux)
  const mp4 = document.createElement('video').canPlayType('video/mp4; codecs="avc1.4d401f"') !== '';
  const load = (v) => { if (!v.getAttribute('src')) v.src = mp4 ? v.dataset.src : v.dataset.src.replace(/\.mp4$/, '.webm'); };
  const playFrom = (box) => { if (calm) return; $$('video', box).forEach((v) => { load(v); try { v.currentTime = 0; } catch { /* not loaded yet */ } v.play().catch(() => {}); }); };
  if (!calm && 'IntersectionObserver' in window) {
    const vo = new IntersectionObserver((es) => es.forEach((e) => {
      const v = e.target;
      if (e.isIntersecting && !document.hidden) { load(v); v.play().catch(() => {}); } else v.pause();
    }), { rootMargin: '150px 0px' });
    vids.forEach((v) => vo.observe(v));
    document.addEventListener('visibilitychange', () => { if (document.hidden) vids.forEach((v) => v.pause()); });
  }

  // ── 3D: devices tilt toward the pointer and turn as the page scrolls ──
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const tilt3d = (zone, target, max = 10) => {
    if (!zone || !target || calm) return;
    let rx = 0, ry = 0, sx = 0, raf = 0;
    const apply = () => { raf = 0; target.style.setProperty('--rx', `${(rx + sx).toFixed(2)}deg`); target.style.setProperty('--ry', `${ry.toFixed(2)}deg`); target.style.setProperty('--gx', `${(ry * 3).toFixed(1)}`); };
    const ask = () => { if (!raf) raf = requestAnimationFrame(apply); };
    if (fine) {
      zone.addEventListener('pointermove', (e) => { const r = zone.getBoundingClientRect(); ry = ((e.clientX - r.left) / r.width - 0.5) * max * 1.6; rx = -((e.clientY - r.top) / r.height - 0.5) * max; ask(); });
      zone.addEventListener('pointerleave', () => { rx = 0; ry = 0; ask(); });
    }
    addEventListener('scroll', () => { const r = zone.getBoundingClientRect(); sx = Math.max(-1, Math.min(1, (r.top + r.height / 2 - innerHeight / 2) / innerHeight)) * -8; ask(); }, { passive: true });
  };
  tilt3d($('.hero'), $('.dev3d .d3'), 9);
  tilt3d($('.stage'), $('.stage'), 7);

  // ── A globe of dots behind the hero devices: the business, connected ──
  const globe = $('.globe');
  if (globe && globe.getContext) {
    const g = globe.getContext('2d');
    const N = 700, pts = [];
    for (let i = 0; i < N; i++) { const y = 1 - (i / (N - 1)) * 2; const r = Math.sqrt(1 - y * y); const th = i * 2.399963; pts.push([Math.cos(th) * r, y, Math.sin(th) * r]); }
    const arcs = Array.from({ length: 7 }, (_, i) => ({ a: (i * 97) % N, b: (i * 211 + 350) % N, t0: i * 900 }));
    let W = 0, H = 0, R = 0, seen = true;
    const size = () => { const d = Math.min(devicePixelRatio || 1, 2); W = globe.clientWidth; H = globe.clientHeight; globe.width = W * d; globe.height = H * d; g.setTransform(d, 0, 0, d, 0, 0); R = Math.min(W, H) * 0.42; };
    const proj = ([x, y, z], rot) => { const c = Math.cos(rot), s2 = Math.sin(rot); const X = x * c - z * s2, Z = x * s2 + z * c; const tl = 0.35, Y = y * Math.cos(tl) - Z * Math.sin(tl), Z2 = y * Math.sin(tl) + Z * Math.cos(tl); return [W * 0.56 + X * R, H * 0.5 + Y * R, Z2]; };
    const draw = (now) => {
      const rot = now / 9000;
      g.clearRect(0, 0, W, H);
      for (const p of pts) { const [x, y, z] = proj(p, rot); if (z < -0.15) continue; const k = (z + 0.15) / 1.15; g.fillStyle = `rgba(${z > 0.55 ? '190,242,100' : '125,211,252'},${0.12 + k * 0.55})`; g.beginPath(); g.arc(x, y, 0.6 + k * 1.3, 0, 6.283); g.fill(); }
      // orders travelling between places
      for (const a of arcs) {
        const k = ((now + a.t0) % 6300) / 6300; const pa = proj(pts[a.a], rot), pb = proj(pts[a.b], rot);
        if (pa[2] < 0 || pb[2] < 0) continue;
        const mx = (pa[0] + pb[0]) / 2, my = (pa[1] + pb[1]) / 2 - R * 0.35;
        g.strokeStyle = 'rgba(163,230,53,.35)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(pa[0], pa[1]); g.quadraticCurveTo(mx, my, pb[0], pb[1]); g.stroke();
        const u = Math.min(1, k * 1.4), x = (1 - u) * (1 - u) * pa[0] + 2 * (1 - u) * u * mx + u * u * pb[0], y = (1 - u) * (1 - u) * pa[1] + 2 * (1 - u) * u * my + u * u * pb[1];
        g.fillStyle = '#d9f99d'; g.shadowColor = '#a3e635'; g.shadowBlur = 12; g.beginPath(); g.arc(x, y, 2.6, 0, 6.283); g.fill(); g.shadowBlur = 0;
      }
    };
    size(); addEventListener('resize', size);
    if (calm) draw(0); else {
      new IntersectionObserver((es) => { seen = es[0].isIntersecting; }).observe(globe);
      const loopG = (now) => { if (seen && !document.hidden) draw(now); requestAnimationFrame(loopG); };
      requestAnimationFrame(loopG);
    }
  }

  // ── Photos: 3D tilt and a light that follows the pointer ──
  if (!calm && fine) {
    $$('.ph').forEach((ph) => {
      ph.classList.add('tilt3d');
      const sh = document.createElement('i'); sh.className = 'shine'; ph.appendChild(sh);
      ph.addEventListener('pointermove', (e) => {
        const r = ph.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
        ph.style.transform = `perspective(900px) rotateX(${(-y * 8).toFixed(2)}deg) rotateY(${(x * 10).toFixed(2)}deg) translateZ(10px)`;
        ph.style.setProperty('--mx', `${(x + 0.5) * 100}%`); ph.style.setProperty('--my', `${(y + 0.5) * 100}%`);
      });
      ph.addEventListener('pointerleave', () => { ph.style.transform = ''; });
    });
  }

  // See it in action: tabs that move on by themselves
  const tabs = $$('.tabs [role=tab]');
  const tabBar = $('.tabs');
  const DUR = 10000; // one loop of a product's video
  let current = 0;
  let timer = null;
  const show = (i, focus) => {
    current = (i + tabs.length) % tabs.length;
    tabs.forEach((t, j) => {
      const on = j === current;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const sc = document.getElementById(t.getAttribute('aria-controls'));
      sc.hidden = !on;
      if (!on) $$('video', sc).forEach((v) => v.pause());
      sc.classList.remove('active');
      if (on) {
        void sc.offsetWidth;
        sc.classList.add('active');
        playFrom(sc);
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

  // Currency switch (pricing and products pages): every [data-m] amount from
  // window.RS_MONEY; the choice is kept for the next page, and the sign-up links
  // start on the matching country.
  const M = window.RS_MONEY;
  const sw = document.getElementById('curSw');
  if (M && sw) {
    const COUNTRY = { MYR: 'MY', SGD: 'SG', INR: 'IN', BDT: 'BD', PKR: 'PK', NPR: 'NP' };
    const show = (cur) => {
      const m = M.all[cur]; if (!m) return;
      for (const el of document.querySelectorAll('[data-m]')) if (el.dataset.m in m) el.textContent = m[el.dataset.m];
      for (const a of document.querySelectorAll('a[href*="/signup/"]')) {
        const u = new URL(a.getAttribute('href'), location.href);
        if (COUNTRY[cur]) u.searchParams.set('c', COUNTRY[cur]); else u.searchParams.delete('c');
        a.setAttribute('href', u.pathname + u.search + u.hash);
      }
      sw.value = cur;
    };
    let saved = null; try { saved = localStorage.getItem('rs-cur'); } catch (e) { /* private mode */ }
    if (saved && M.all[saved] && saved !== M.cur) show(saved);
    sw.addEventListener('change', () => { show(sw.value); try { localStorage.setItem('rs-cur', sw.value); } catch (e) { /* private mode */ } });
  }
})();
