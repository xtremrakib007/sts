// Help centre search (/help/, /ms/help/, /hi/help/ …): shows only the topics, and the steps
// in them, that have every word typed. Esc or an empty box shows everything.
(function () {
  'use strict';
  const box = document.getElementById('helpQ');
  if (!box) return;
  const ms = document.documentElement.lang === 'ms';
  // Other languages: their words from window.RS_T (build.js), else English.
  const T = (en, m) => (ms ? m : (window.RS_T && window.RS_T[en]) || en);
  box.placeholder = T('Search the help… (e.g. printer, staff)', 'Cari bantuan… (cth. pencetak, kakitangan)');
  const none = document.getElementById('helpNone');
  none.textContent = T('Nothing matches. Write to us and we will help.', 'Tiada yang sepadan. Tulis kepada kami dan kami akan membantu.');
  const sections = [...document.querySelectorAll('.help section')];
  const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  function run() {
    const words = norm(box.value).split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const s of sections) {
      const items = [...s.querySelectorAll('li, p')];
      const head = norm(s.querySelector('h2').textContent);
      const hit = (el) => words.every((w) => head.includes(w) || norm(el.textContent).includes(w));
      const any = !words.length || items.some(hit);
      s.hidden = !any;
      items.forEach((el) => { el.hidden = !!words.length && any && !words.every((w) => head.includes(w)) && !hit(el); });
      if (any) shown++;
    }
    none.hidden = shown > 0;
  }
  box.addEventListener('input', run);
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { box.value = ''; run(); } });
  // The language menu closes on a tap outside it, or Escape.
  const dd = document.querySelector('details.lang-dd');
  if (dd) {
    document.addEventListener('click', (e) => { if (dd.open && !dd.contains(e.target)) dd.open = false; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dd.open) { dd.open = false; dd.querySelector('summary').focus(); } });
  }
})();
