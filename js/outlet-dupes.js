// ═══════════════ OUTLETS: ONE ENTRY PER NAME ═══════════════
// The same shop must not be added twice. Names are compared ignoring case,
// spaces and punctuation ("RESTORAN AL-SAKIN" = "Restoran Al Sakin").
// Used by js/outlets.js (block a duplicate on save, admin duplicate list)
// and tests/outlet-dupes.test.js.
(function (root) {
  /** Name as compared: lower case letters and digits only ('&' = 'and'). */
  function outletKey(name) {
    return String(name || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
  }

  /**
   * An existing outlet with the same name, or null.
   * @param {Array} list outlets ({id, name, …})
   * @param {string} name name being saved
   * @param {string} [excludeId] the outlet being edited
   */
  function findDuplicate(list, name, excludeId) {
    const k = outletKey(name);
    if (!k) return null;
    return (list || []).find((o) => o && o.id !== excludeId && !o.deleted && outletKey(o.name) === k) || null;
  }

  /** Groups of two or more outlets sharing a name, biggest first. */
  function duplicateGroups(list) {
    const by = new Map();
    (list || []).forEach((o) => {
      if (!o || o.deleted) return;
      const k = outletKey(o.name);
      if (!k) return;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(o);
    });
    return [...by.values()].filter((g) => g.length > 1)
      .map((g) => g.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))))
      .sort((a, b) => b.length - a.length || String(a[0].name).localeCompare(String(b[0].name)));
  }

  const api = { outletKey, findDuplicate, duplicateGroups };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  Object.assign(root, { OutletDupes: api });
})(typeof window !== 'undefined' ? window : globalThis);
