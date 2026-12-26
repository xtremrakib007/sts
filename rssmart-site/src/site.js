// RS SMART SOLUTIONS website: menu, scroll effects, the live demo dashboard and the demo form.
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Mobile menu
  const btn = $('.menu-btn');
  const menu = $('#menu');
  btn?.addEventListener('click', () => {
    const open = menu.classList.toggle('open');
    btn.setAttribute('aria-expanded', String(open));
  });
  $$('#menu a').forEach((a) => a.addEventListener('click', () => { menu.classList.remove('open'); btn?.setAttribute('aria-expanded', 'false'); }));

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
  const groups = ['.cards', '.flow', '.why', '.stats', '.example', '#faq .wrap', '.contact'];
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
    const items = ['Milo 1kg', 'Gardenia bread', 'Cooking oil 5L', 'Sugar 1kg', 'Mineral water 1.5L'];
    const pick = (a) => a[Math.floor(Math.random() * a.length)];
    const rm = (n) => 'RM ' + n.toLocaleString('en-MY');
    const events = [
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

  // Demo request: opens WhatsApp (when set) or email with the details filled in
  const form = $('#demo');
  const toast = $('.toast');
  const wa = form?.dataset.wa || '';
  if (!wa) $$('.wa-only').forEach((el) => el.remove());
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    const d = Object.fromEntries(new FormData(form));
    const text = `Demo request for RsSmart\nName: ${d.name}\nCompany: ${d.company}\nPhone: ${d.phone}\nInterested in: ${d.interest}${d.note ? `\nNote: ${d.note}` : ''}`;
    const url = wa
      ? `https://wa.me/${wa}?text=${encodeURIComponent(text)}`
      : `mailto:${form.dataset.email}?subject=${encodeURIComponent('Demo request: ' + d.company)}&body=${encodeURIComponent(text)}`;
    window.open(url, wa ? '_blank' : '_self');
    toast.textContent = 'Thank you! Send the message and we will reply within one working day.';
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 5000);
  });
})();
