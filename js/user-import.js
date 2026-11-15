// ═══════════════ USERS BULK IMPORT ═══════════════
// Reads a CSV (Excel / Google Sheets: Save as CSV) of staff to create:
//   Name, Email, Phone, Role, Password, Zone
// Name and Email are required. Role: Sales Rep (default), Delivery Man,
// Driver, DIC (Distribution In-charge), Cashier, Regional Manager (RM).
// (Regional Manager is stored as sub_admin.) A blank Password gets a random one and the person is sent a
// password reset email to choose their own. Zone (owner only) matches a
// zone by name. Used by js/users.js and tests/user-import.test.js.
(function (root) {
  'use strict';
  const HEADERS = ['Name', 'Email', 'Phone', 'Role', 'Password', 'Zone'];

  /**
   * CSV text → rows of cells. Handles quotes, commas and line breaks inside
   * quotes, and files saved with ";" (Excel in some regions).
   */
  function parseCsv(text) {
    const s = String(text || '').replace(/^\uFEFF/, '');
    const head = s.split(/\r?\n/, 1)[0] || '';
    const sep = !head.includes(',') && head.includes(';') ? ';' : ',';
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) {
        if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') q = false;
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === sep) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && s[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  }

  const key = (h) => String(h || '').toLowerCase().replace(/[^a-z]/g, '');
  const FIELD = {
    name: 'name', fullname: 'name', staffname: 'name',
    email: 'email', emailaddress: 'email',
    phone: 'phone', mobile: 'phone', phoneno: 'phone', mobileno: 'phone',
    role: 'role', designation: 'role', position: 'role',
    password: 'password', pwd: 'password',
    zone: 'zone', zonename: 'zone',
  };
  /** 'Sales Rep', 'rep', 'delivery', 'Sub admin' … → role id, or '' */
  function roleOf(v) {
    const k = key(v);
    if (!k || ['salesrep', 'rep', 'sales', 'salesman', 'salesperson'].includes(k)) return 'sales_rep';
    if (['deliveryman', 'delivery', 'deliveryboy'].includes(k)) return 'delivery_man';
    if (['subadmin', 'supervisor', 'manager', 'regionalmanager', 'rm', 'zoneadmin'].includes(k)) return 'sub_admin';
    if (['driver', 'lorrydriver', 'truckdriver'].includes(k)) return 'driver';
    if (['dic', 'distributionincharge', 'distribution', 'distributionmanager'].includes(k)) return 'dic';
    if (['cashier', 'accounts', 'finance'].includes(k)) return 'cashier';
    return '';
  }
  const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}$/;

  /** A password nobody knows (the person sets their own by the reset email). */
  function randomPassword(rand = Math.random) {
    const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    let p = '';
    for (let i = 0; i < 14; i++) p += a[Math.floor(rand() * a.length)];
    return p;
  }

  /**
   * Rows → people to create, and what is wrong with the rest.
   * @param {string[][]} rows first row is the header
   * @param {object} ctx { existingEmails: string[], zones: {id,name}[], canPickZone, canMakeSubAdmin }
   * @return {{people: object[], errors: string[]}}
   */
  function plan(rows, ctx = {}) {
    const errors = [], people = [];
    if (!rows || rows.length < 2) return { people, errors: ['The file has no staff rows. Download the template to see the columns.'] };
    const fields = rows[0].map((h) => FIELD[key(h)] || null);
    if (!fields.includes('name') || !fields.includes('email')) return { people, errors: ['The file needs "Name" and "Email" columns.'] };
    const taken = new Set((ctx.existingEmails || []).map((e) => String(e).toLowerCase()));
    const zones = ctx.zones || [];
    rows.slice(1).forEach((r, i) => {
      const line = i + 2;
      const v = {};
      fields.forEach((f, j) => { if (f && v[f] == null) v[f] = String(r[j] ?? '').trim(); });
      const name = v.name || '', email = (v.email || '').toLowerCase();
      if (!name && !email) return;
      if (!name) { errors.push(`Row ${line}: name is missing`); return; }
      if (!EMAIL.test(email)) { errors.push(`Row ${line} (${name}): "${v.email || ''}" is not an email address`); return; }
      if (taken.has(email)) { errors.push(`Row ${line} (${name}): ${email} already has an account or is in the file twice`); return; }
      const role = roleOf(v.role);
      if (!role) { errors.push(`Row ${line} (${name}): role "${v.role}" — use Sales Rep, Delivery Man, Driver, DIC, Cashier or Regional Manager`); return; }
      if (role === 'sub_admin' && !ctx.canMakeSubAdmin) { errors.push(`Row ${line} (${name}): only an admin can add Regional Managers`); return; }
      if (v.password && v.password.length < 6) { errors.push(`Row ${line} (${name}): password must be at least 6 characters`); return; }
      let zoneId = null;
      if (v.zone && ctx.canPickZone) {
        const z = zones.find((x) => key(x.name) === key(v.zone) || x.id === v.zone);
        if (!z) { errors.push(`Row ${line} (${name}): zone "${v.zone}" not found`); return; }
        zoneId = z.id;
      }
      taken.add(email);
      people.push({ line, name, email, phone: v.phone || '', role, password: v.password || '', sendReset: !v.password, zoneId });
    });
    return { people, errors };
  }

  /** The template file people fill in. */
  function templateCsv() {
    return [HEADERS.join(','), 'Ali Bin Abu,ali@example.com,0123456789,Sales Rep,,', 'Raju,raju@example.com,0198765432,Delivery Man,,'].join('\r\n');
  }

  const api = { HEADERS, parseCsv, roleOf, plan, randomPassword, templateCsv };
  root.UserImport = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
