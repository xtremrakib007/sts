// ═══════════════ PRODUCT STORAGE: FROZEN / FRESH / OTHERS (pure rules) ═══════════════
// Each product has a storage type (products.storage: 'frozen' | 'fresh' |
// 'other'), set on the product in the ERP or the Sales App. The delivery top
// sheet lists the products to load in three groups, so frozen goods go in
// the freezer box, fresh goods in the chiller and the rest on the lorry.
// A product without a storage type is guessed from its name and category
// ("Frozen Chicken", category "Chilled") until someone sets it.
//
// One file for the Sales App (js/) and the ERP portal (/vendor/).
// Tested in tests/product-storage.test.js.
(function (root) {
  'use strict';

  const TYPES = ['frozen', 'fresh', 'other'];
  const LABEL = { frozen: '❄️ Frozen', fresh: '🥬 Fresh / chilled', other: '📦 Others' };
  const PRINT = { frozen: 'FROZEN', fresh: 'FRESH / CHILLED', other: 'OTHERS (DRY)' };

  const FROZEN = /\b(frozen|freeze|freezer|beku|ice ?cream|aiskrim)\b/i;
  // Only clear words: "milk" may be UHT (dry), so it is not guessed.
  const FRESH = /\b(fresh|chill|chilled|chiller|segar|sejuk)\b/i;

  /** A storage value as saved ('' when not set or unknown). */
  function normalize(v) {
    const s = String(v || '').trim().toLowerCase();
    if (s === 'frozen') return 'frozen';
    if (s === 'fresh' || s === 'chilled' || s === 'chill') return 'fresh';
    if (s === 'other' || s === 'others' || s === 'dry' || s === 'ambient') return 'other';
    return '';
  }

  /** The product's storage type: set on it, else guessed from its name and category. */
  function storageOf(p) {
    if (!p) return 'other';
    const set = normalize(p.storage);
    if (set) return set;
    const text = `${p.category || ''} ${p.name || ''}`;
    if (FROZEN.test(text)) return 'frozen';
    if (FRESH.test(text)) return 'fresh';
    return 'other';
  }

  /** Loading lines in the three groups, in order; empty groups left out. */
  function groupLoad(lines, typeOf) {
    const g = { frozen: [], fresh: [], other: [] };
    (lines || []).forEach((l) => { g[normalize(typeOf(l)) || 'other'].push(l); });
    return TYPES.filter((t) => g[t].length).map((t) => ({ type: t, label: LABEL[t], print: PRINT[t], lines: g[t] }));
  }

  /** <option>s for a product form. */
  function optionsHtml(cur) {
    const c = normalize(cur);
    return `<option value=""${c ? '' : ' selected'}>Not set (guess from the name)</option>` +
      TYPES.map((t) => `<option value="${t}"${c === t ? ' selected' : ''}>${LABEL[t]}</option>`).join('');
  }

  const api = { TYPES, LABEL, PRINT, normalize, storageOf, groupLoad, optionsHtml };
  root.ProductStorage = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
