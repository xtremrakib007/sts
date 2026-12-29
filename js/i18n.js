// ═══════════════ LANGUAGES ═══════════════
// The app is written in English. In another language, every text the
// screens show (text, placeholders, titles, toasts, confirm boxes) is looked
// up in that language's list (js/i18n/<lang>.js) by its English wording and
// replaced as it appears. English needs nothing: nothing runs.
//
//   I18N.t('Save')                 → 'Simpan' in Bahasa Melayu
//   I18N.t('{n} orders', {n: 3})   → '3 pesanan'
//   I18N.set('ms')                 → choose a language (reloads the app)
//
// A list entry with {name} parts matches any text with those parts (numbers,
// names). Text that starts with an emoji or ends with ':' is matched without
// them. Anything inside translate="no" (names, amounts…) is left alone.
//
// A language shows in the picker once the company has had it checked by a
// native speaker (ERP → Settings → Languages); until then only admins see
// it, marked "not checked yet", so they can review it.
(function (root) {
  'use strict';

  const LANGS = {
    en: { name: 'English', native: 'English' },
    ms: { name: 'Malay', native: 'Bahasa Melayu' },
    bn: { name: 'Bengali', native: 'বাংলা', font: 'Noto Sans Bengali' },
    hi: { name: 'Hindi', native: 'हिन्दी', font: 'Noto Sans Devanagari' },
    ur: { name: 'Urdu', native: 'اردو', font: 'Noto Nastaliq Urdu', dir: 'rtl' },
    ne: { name: 'Nepali', native: 'नेपाली', font: 'Noto Sans Devanagari' },
    th: { name: 'Thai', native: 'ไทย', font: 'Noto Sans Thai' },
    ar: { name: 'Arabic', native: 'العربية', font: 'Noto Naskh Arabic', dir: 'rtl' },
  };
  const DICT = {};      // lang → { 'English text': 'translation' }
  const PATTERNS = {};  // lang → [{ re, names, to }]
  const DONE = {};      // lang → translations already on screen (never translated again)
  const KEY = 'stfm_lang';

  let lang = 'en';
  try { lang = (root.localStorage && root.localStorage.getItem(KEY)) || 'en'; } catch (e) { /* private mode */ }
  if (!LANGS[lang]) lang = 'en';

  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /** Add a language's list (called by js/i18n/<lang>.js). */
  function add(code, list) {
    const d = DICT[code] || (DICT[code] = {});
    const pats = PATTERNS[code] || (PATTERNS[code] = []);
    for (const [k, v] of Object.entries(list || {})) {
      const key = norm(k);
      if (/\{[a-z0-9_]+\}/i.test(key)) {
        const names = [];
        const re = new RegExp('^' + key.split(/(\{[a-z0-9_]+\})/i).map((part) => {
          const m = part.match(/^\{([a-z0-9_]+)\}$/i);
          // {n}, {count}: a number; anything else: any text
          if (m) { names.push(m[1]); return /^(n|count|num)$/i.test(m[1]) ? '([\\d.,]+)' : '(.+?)'; }
          return escRe(part);
        }).join('') + '$');
        const fixedText = key.replace(/\{[a-z0-9_]+\}/gi, '');
        pats.push({ re, names, to: v, key, fixed: fixedText.length, words: /\p{L}/u.test(fixedText) });
        // The most specific entry first ("Step {a} of {b} — Select outlet" before "{a} — {b}").
        pats.sort((x, y) => y.fixed - x.fixed);
      } else d[key] = v;
      if (!/\{/.test(v)) (DONE[code] || (DONE[code] = new Set())).add(norm(v));
    }
    // A list that arrives after the page started (the ERP loads them on demand).
    if (started && code === lang && root.document && root.document.body) apply(root.document.body);
  }

  const fill = (to, vars) => String(to).replace(/\{([a-z0-9_]+)\}/gi, (m, n) => (vars && vars[n] != null ? vars[n] : m));

  /** The translation of an exact English text, or null. */
  function lookup(text, code = lang) {
    const d = DICT[code];
    if (!d) return null;
    const key = norm(text);
    if (!key) return null;
    if (Object.prototype.hasOwnProperty.call(d, key)) return d[key];
    for (const p of PATTERNS[code] || []) {
      const m = key.match(p.re);
      if (m) {
        const vars = {};
        let changed = false;
        p.names.forEach((n, i) => { const tr = translateLoose(m[i + 1], code); if (tr != null) changed = true; vars[n] = tr != null ? tr : m[i + 1]; });
        // "{a} — {b}" has no words of its own: it counts only when a part was translated.
        if (!p.words && !changed) continue;
        return fill(p.to, vars);
      }
    }
    return null;
  }

  /**
   * Looser match for screen text: an emoji or symbol in front ("📦 Orders")
   * or after ("Name *", "Hi 👋") is kept and the words between translated.
   */
  function translateLoose(text, code = lang) {
    const exact = lookup(text, code);
    if (exact != null) return exact;
    // Anything that is not a letter or digit around the words (emoji, ':', '*', '→'…),
    // but not a closing bracket ("Amount (RM) *" keeps "(RM)").
    // Circled numbers (① ② …) count as symbols, not digits.
    const m = String(text).replace(/^\s*ℹ️?\s*/u, (x) => x.replace('ℹ', '\u0001')).match(/^((?:[^\p{L}\p{N}(]|[\u2460-\u2473])*)(.*?)([^\p{L}\p{N})\]]*)$/su);
    if (m) m[1] = m[1].replace('\u0001', 'ℹ');
    if (!m || !m[2] || (m[1] === '' && m[3] === '')) return null;
    let mid = lookup(m[2], code);
    if (mid != null) return m[1] + mid + m[3];
    // "📍 Finding your location…": the key may keep its own ending.
    mid = lookup(m[2] + m[3], code);
    return mid == null ? null : m[1] + mid;
  }

  /** Translate a text for code (JS strings: toasts, confirm boxes). */
  function t(text, vars) {
    if (lang === 'en' || text == null) return fill(text, vars);
    const tr = translateLoose(fill(text, vars));
    if (tr != null) return tr;
    // A {name} entry for the unfilled text: translate, then fill.
    const raw = lookup(text);
    return raw != null ? fill(raw, vars) : fill(text, vars);
  }

  // ───────── The screens ─────────
  const ATTRS = ['placeholder', 'title', 'aria-label', 'data-label'];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'svg', 'SVG', 'NOSCRIPT']);
  const missing = new Set();
  // Text already in the language (a translation, or one with its words translated).
  const isDone = (v) => { const D = DONE[lang]; if (!D) return false; const m = norm(v).match(/^[^\p{L}\p{N}(]*(.*?)[^\p{L}\p{N})\]]*$/su); return D.has(norm(v)) || (m && D.has(m[1])); };
  const skipEl = (el) => !el || el.closest('[translate="no"],.notranslate,[contenteditable="true"]');

  function doText(node) {
    const v = node.nodeValue;
    if (!v || !/\p{L}/u.test(v)) return;
    const el = node.parentElement;
    if (!el || SKIP.has(el.tagName) || skipEl(el)) return;
    if (DONE[lang] && DONE[lang].has(norm(v))) return;
    const tr = translateLoose(v);
    if (tr == null) { if (I18N.collect && !isDone(v)) missing.add(norm(v)); return; }
    const lead = v.match(/^\s*/)[0], trail = v.match(/\s*$/)[0];
    let nv = lead + tr + trail;
    // Right to left: "← Back" points the other way.
    if (LANGS[lang].dir === 'rtl') nv = nv.replace(/[←→]/g, (a) => (a === '←' ? '→' : '←'));
    if (nv !== v) node.nodeValue = nv;
  }
  function doEl(el) {
    if (SKIP.has(el.tagName) || skipEl(el)) return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (!v || !/\p{L}/u.test(v)) continue;
      if (isDone(v)) continue;
      const tr = translateLoose(v);
      if (tr != null && tr !== v) el.setAttribute(a, tr);
      else if (tr == null && I18N.collect) missing.add(norm(v));
    }
    if (el.tagName === 'INPUT' && /^(button|submit)$/i.test(el.type) && el.value) {
      const tr = translateLoose(el.value);
      if (tr != null) el.value = tr;
    }
  }
  /** Translate everything under a node. */
  function apply(rootNode) {
    if (!rootNode) return;
    if (rootNode.nodeType === 3) { doText(rootNode); return; }
    if (rootNode.nodeType !== 1 && rootNode.nodeType !== 9 && rootNode.nodeType !== 11) return;
    if (rootNode.nodeType === 1) { if (skipEl(rootNode)) return; doEl(rootNode); }
    const doc = rootNode.ownerDocument || rootNode;
    const w = doc.createTreeWalker(rootNode, 5 /* elements + text */);
    let n;
    while ((n = w.nextNode())) { if (n.nodeType === 3) doText(n); else doEl(n); }
  }

  let observer = null;
  let started = false;
  function start() {
    const doc = root.document;
    if (!doc || lang === 'en' || started) return;
    started = true;
    const info = LANGS[lang];
    doc.documentElement.lang = lang;
    if (info.dir) doc.documentElement.dir = info.dir;
    // Longer words must not wrap the small status badges in the top bar.
    const fit = doc.createElement('style');
    fit.textContent = '#attPill,.att-pill{white-space:nowrap}';
    doc.head.appendChild(fit);
    if (info.font && !doc.getElementById('i18nFont')) {
      const l = doc.createElement('link');
      l.id = 'i18nFont'; l.rel = 'stylesheet';
      l.href = 'https://fonts.googleapis.com/css2?family=' + info.font.replace(/ /g, '+') + ':wght@400;600;700&display=swap';
      doc.head.appendChild(l);
      const st = doc.createElement('style');
      // The app's own fonts first (Latin), then the language's script.
      st.textContent = `body,button,input,select,textarea{font-family:'DM Sans','${info.font}',system-ui,sans-serif}`;
      doc.head.appendChild(st);
    }
    apply(doc.body);
    observer = new root.MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'characterData') doText(m.target);
        else if (m.type === 'attributes') doEl(m.target);
        else m.addedNodes.forEach(apply);
      }
    });
    observer.observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    // Boxes the browser draws
    const wrap = (name) => { const f = root[name]; if (typeof f === 'function') root[name] = function (msg, ...rest) { return f.call(root, msg == null ? msg : t(String(msg)), ...rest); }; };
    wrap('alert'); wrap('confirm'); wrap('prompt');
  }

  /** Choose a language; the app reloads in it. */
  function set(code) {
    if (!LANGS[code]) return;
    try { root.localStorage.setItem(KEY, code); } catch (e) { /* ignore */ }
    if (code !== lang && root.location) root.location.reload();
  }

  /**
   * The languages a person may choose: English, those the company has had
   * checked, and (for admins, to review them) the rest that have a list.
   */
  function choices(checked, isAdmin, available) {
    // available: the languages that have a list (default: the lists loaded here; the ERP
    // loads only the chosen one, so it says which exist).
    const has = (c) => (available ? available.includes(c) : !!DICT[c]);
    return Object.entries(LANGS).filter(([c]) => c === 'en' || has(c)).map(([code, info]) => ({
      code, ...info, checked: code === 'en' || (checked || []).includes(code),
    })).filter((l) => l.checked || isAdmin);
  }

  // A new company's default language, from its country (saas/plan.js writes it
  // to config/subscription.language at sign-up; the company can change it in
  // Settings). Countries where business is done in English stay English.
  const COUNTRY_LANG = { BD: 'bn', NP: 'ne', TH: 'th', PK: 'ur' };
  const forCountry = (country) => COUNTRY_LANG[String(country || '').toUpperCase()] || 'en';

  /**
   * The language to open in: the person's own choice (kept on their account),
   * else the one picked on this device, else the company's default.
   * Only English and languages that have a list (available) count.
   */
  function startLang({ mine, device, company, available } = {}) {
    const ok = (c) => typeof c === 'string' && (c === 'en' || (available || []).includes(c));
    for (const c of [mine, device, company]) if (ok(c)) return c;
    return 'en';
  }

  const I18N = {
    LANGS, DICT, add, t, lookup, translate: translateLoose, apply, set, choices, forCountry, startLang,
    get lang() { return lang; },
    collect: false, missing,
    start,
    /** Keys of a language list that are missing compared with another (tests). */
    keys: (code) => [...Object.keys(DICT[code] || {}), ...(PATTERNS[code] || []).map((p) => p.key)],
  };
  root.I18N = I18N;
  if (typeof module === 'object' && module.exports) module.exports = I18N;
  // Start once the page is there (the browser apps).
  if (root.document) {
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', start);
    else root.setTimeout(start, 0);
  }
})(typeof window !== 'undefined' ? window : globalThis);
