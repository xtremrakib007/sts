// The official door pages (erp., sales., shop.<domain>): the company id → its own system.
// Only <id>-app.web.app / <id>-shop.web.app addresses are opened (no open redirect).
(function () {
  'use strict';
  const form = document.getElementById('doorForm');
  if (!form) return;
  const key = document.body.dataset.door;
  const box = document.getElementById('doorId'), err = document.getElementById('doorErr');
  const ID = /^[a-z][a-z0-9-]{2,19}$/;
  const target = (id) => key === 'shop' ? `https://${id}-shop.web.app/` : `https://${id}-app.web.app/${key === 'erp' ? 'portal/' : ''}`;
  try { const last = localStorage.getItem('rs_company'); if (last && ID.test(last)) box.value = last; } catch (e) { /* private mode */ }
  // Someone pasting their whole address: keep only the id.
  const clean = (v) => v.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/-(app|shop)\.web\.app.*$/, '').replace(/[/\s].*$/, '');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = clean(box.value);
    if (!ID.test(id)) { err.hidden = false; box.focus(); return; }
    err.hidden = true;
    try { localStorage.setItem('rs_company', id); } catch (x) { /* private mode */ }
    location.href = target(id);
  });
})();
