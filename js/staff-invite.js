// ═══════════════ STAFF INVITES ═══════════════
// Sales App → Users → + Add User: the owner types the person's name, email and
// role and leaves the password blank. The account is made with a random
// password and the person gets Firebase's "set your password" email. Then a
// ready message (WhatsApp, share or copy) tells them how to start: set the
// password from the email, install the app, sign in with that email.
//  • An RsSmart company (<id>-app.web.app): the RsSmart Sales app, or RsSmart
//    ERP for office roles, from the Play Store. Their email finds the company by
//    itself (rssmart.org staff directory), so no company ID is needed.
//  • Any other company (STSB, own branding): its own app address.
// 📨 Invite on a user who has not signed in yet sends the email again.
(function (root) {
  'use strict';

  const STORE = 'https://play.google.com/store/apps/details?id=';
  const APPS = { sales: { id: 'org.rssmart.sales', name: 'RsSmart Sales' }, erp: { id: 'org.rssmart.erp', name: 'RsSmart ERP' } };
  // Roles that work in the office: they get RsSmart ERP (the Sales App's admin pages are in it too).
  const OFFICE = ['admin', 'super_admin', 'director', 'finance', 'head_of_accounts', 'accounts_assistant', 'hr_manager', 'purchase_manager', 'warehouse_manager', 'storeman', 'dic', 'support'];

  /** The RsSmart company id of an address ("satulink-app.web.app" → "satulink"), else ''. */
  function rsCompany(host) {
    const m = /^([a-z][a-z0-9-]{2,19})-app\.(web\.app|firebaseapp\.com)$/.exec(String(host || '').toLowerCase());
    return m ? m[1] : '';
  }

  /** Which RsSmart app a role uses. */
  const appFor = (role) => (OFFICE.includes(String(role || '')) ? 'erp' : 'sales');

  /** The Play Store page of an RsSmart app. */
  const storeLink = (app) => STORE + (APPS[app] || APPS.sales).id;

  /**
   * The message for a new staff member.
   * @param {{name?: string, email: string, roleLabel?: string, role?: string, company?: string, url: string, host?: string, emailed?: boolean}} p
   */
  function message(p) {
    const who = String(p.company || '').trim() || 'our company';
    const first = String(p.name || '').trim().split(/\s+/)[0] || '';
    const as = p.roleLabel ? ` as ${p.roleLabel}` : '';
    const lines = [`Hi${first ? ' ' + first : ''}! ${who} has added you to our sales system${as}.`, ''];
    let n = 1;
    if (p.emailed !== false) lines.push(`${n++}. Check your email (${p.email}) for the link to set your password. Look in spam too.`);
    if (rsCompany(p.host)) {
      const app = appFor(p.role);
      lines.push(`${n++}. Install ${APPS[app].name}: ${storeLink(app)}`);
      lines.push(`   No Play Store? Open ${p.url} in your phone's browser.`);
      lines.push(`${n++}. Sign in with ${p.email} and your password. No company ID is needed.`);
    } else {
      lines.push(`${n++}. Open ${p.url} on your phone and tap "Add to Home screen" so it opens like an app.`);
      lines.push(`${n++}. Sign in with ${p.email} and your password.`);
    }
    lines.push('', 'Ask me if you get stuck.');
    return lines.join('\n');
  }

  /** A WhatsApp link for the message: to the person's phone when there is one (digits, with the country code). */
  function whatsapp(text, phone, countryCode = '60') {
    let d = String(phone || '').replace(/\D/g, '');
    if (d.startsWith('0')) d = String(countryCode || '').replace(/\D/g, '') + d.slice(1);
    return `https://wa.me/${d.length >= 8 ? d : ''}?text=${encodeURIComponent(text)}`;
  }

  const api = { APPS, OFFICE, rsCompany, appFor, storeLink, message, whatsapp };
  root.StaffInvite = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
