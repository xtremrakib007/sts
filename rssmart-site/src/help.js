// Help centre search (/help/, /ms/help/): shows only the topics, and the steps
// in them, that have every word typed. Esc or an empty box shows everything.
(function () {
  'use strict';
  const box = document.getElementById('helpQ');
  if (!box) return;
  const ms = document.documentElement.lang === 'ms';
  box.placeholder = ms ? 'Cari bantuan… (cth. pencetak, kakitangan)' : 'Search the help… (e.g. printer, staff)';
  const none = document.getElementById('helpNone');
  none.textContent = ms ? 'Tiada yang sepadan. Tulis kepada kami dan kami akan membantu.' : 'Nothing matches. Write to us and we will help.';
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
})();
