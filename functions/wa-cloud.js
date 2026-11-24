'use strict';
// ═══════════════ WHATSAPP CLOUD API — sending, statuses, consent, inbox ═══════════════
// The official Meta WhatsApp Cloud API as the sender of waOutbox (switch in
// ERP → Settings → WhatsApp: sender "cloud"; the unofficial sender pauses).
// Pure helpers used by functions/index.js (waOutboxCloud, waCloudRetry,
// waCloudWebhook, waCampaignRun) and tests/wa-cloud.test.js.

const SESSION_MS = 24 * 3600e3; // Meta's customer-service window

/** Can we send free text (the customer wrote within 24 h), or must it be a template? */
const sessionOpen = (contact, nowMs) => !!(contact && contact.lastInboundAt && nowMs - Date.parse(contact.lastInboundAt) < SESSION_MS);

// Template parameters may not contain new lines, tabs or more than 4 spaces in a row (Meta rule).
const templateText = (s) => String(s || '').replace(/[\t\r]+/g, ' ').replace(/\n+/g, ' · ').replace(/ {4,}/g, '   ').trim().slice(0, 1024);

/**
 * The Graph API body for one outbox message, or { error } when it cannot be sent.
 * @param {object} m waOutbox doc ({ to, text, event })
 * @param {{ contact?: object, now: number, cfg: object }} o cfg: stsb_config/whatsapp
 */
function cloudPayload(m, o) {
  const to = String(m.to || '').replace(/\D/g, '');
  if (!to) return { error: 'No phone number' };
  if (sessionOpen(o.contact, o.now)) return { body: { messaging_product: 'whatsapp', to, type: 'text', text: { body: String(m.text || '').slice(0, 4096), preview_url: true } } };
  const t = (o.cfg.cloudTemplates || {})[m.event] || o.cfg.cloudTemplate || null;
  if (!t || !t.name) return { error: 'The customer has not written in the last 24 hours: an approved message template is needed (ERP → Settings → WhatsApp → Cloud API template)' };
  return { body: { messaging_product: 'whatsapp', to, type: 'template', template: { name: t.name, language: { code: t.lang || 'en' },
    components: [{ type: 'body', parameters: [{ type: 'text', text: templateText(m.text) }] }] } } };
}

/** Is a failed send worth trying again (rate limits, Meta or network trouble)? */
function retryable(status, code) {
  if (status === 429 || status >= 500 || !status) return true;
  return [4, 80007, 130429, 131000, 131016, 131048, 131056, 133004].includes(Number(code));
}
const MAX_ATTEMPTS = 5;
/** When to try again: 2, 4, 8, 16 minutes … */
const nextAttemptAt = (attempts, nowMs) => new Date(nowMs + Math.min(60, 2 ** Math.max(1, attempts)) * 60000).toISOString();

/** Delivery statuses from the webhook: [{ id, status, at, error }] */
function cloudStatuses(body) {
  const out = [];
  for (const e of (body && body.entry) || []) for (const c of e.changes || []) for (const s of (c.value && c.value.statuses) || []) {
    out.push({ id: s.id, status: s.status, at: s.timestamp ? new Date(Number(s.timestamp) * 1000).toISOString() : new Date().toISOString(),
      error: s.errors && s.errors[0] ? `${s.errors[0].code}: ${s.errors[0].title || s.errors[0].message || ''}`.slice(0, 200) : '' });
  }
  return out;
}

/** Incoming messages from the webhook for the inbox: [{ id, from, name, type, text, mediaId, at }] */
function cloudInbound(body) {
  const out = [];
  for (const e of (body && body.entry) || []) for (const c of e.changes || []) {
    const v = c.value || {};
    const names = Object.fromEntries((v.contacts || []).map((x) => [x.wa_id, x.profile && x.profile.name]));
    for (const m of v.messages || []) {
      const media = m.image || m.document || m.audio || m.video || m.sticker || null;
      out.push({ id: m.id, from: m.from, name: names[m.from] || '', type: m.type,
        text: (m.text && m.text.body) || (media && media.caption) || (m.button && m.button.text) || (m.interactive && (m.interactive.button_reply || m.interactive.list_reply || {}).title) || (m.type === 'order' ? '🛒 Order from the catalogue' : ''),
        mediaId: media ? media.id : '', fileName: (m.document && m.document.filename) || '',
        at: m.timestamp ? new Date(Number(m.timestamp) * 1000).toISOString() : new Date().toISOString() });
    }
  }
  return out;
}

/** STOP / START keywords (English and Malay): 'promo_off' | 'all_off' | 'on' | '' */
function consentCommand(text) {
  const t = String(text || '').trim().toUpperCase().replace(/[^A-Z ]/g, '').replace(/\s+/g, ' ');
  if (['STOP ALL', 'BERHENTI SEMUA'].includes(t)) return 'all_off';
  if (['STOP', 'BERHENTI', 'UNSUBSCRIBE', 'STOP PROMO'].includes(t)) return 'promo_off';
  if (['START', 'MULA', 'SUBSCRIBE', 'YES PROMO'].includes(t)) return 'on';
  return '';
}

/** May this message go to this contact? Promotions need consent; "STOP ALL" stops everything. */
function allowed(event, contact, outlet) {
  const c = contact || {};
  if (c.allOptOut) return false;
  if (event === 'promo') return !c.promoOptOut && (c.optIn === true || (outlet && outlet.waPromoConsent === true));
  return true;
}

/**
 * Outlets a campaign goes to.
 * @param {{id:string, v:object}[]} outlets
 * @param {{zone?:string, category?:string, rep?:string, orderedWithinDays?:number}} seg
 * @param {Object<string, string>} lastOrderAt outletId → ISO
 */
function campaignAudience(outlets, seg, lastOrderAt, nowMs) {
  const s = seg || {};
  return outlets.filter(({ id, v }) => {
    if (v.status && !['active', 'approved'].includes(v.status)) return false;
    if (s.zone && (v.zoneId || v._zoneId) !== s.zone) return false;
    if (s.category && v.category !== s.category) return false;
    if (s.rep && (v.assignedRepId || v.repId) !== s.rep) return false;
    if (s.orderedWithinDays) {
      const at = Date.parse((lastOrderAt || {})[id] || '');
      if (!at || nowMs - at > s.orderedWithinDays * 864e5) return false;
    }
    return true;
  });
}

module.exports = { SESSION_MS, sessionOpen, templateText, cloudPayload, retryable, MAX_ATTEMPTS, nextAttemptAt, cloudStatuses, cloudInbound, consentCommand, allowed, campaignAudience };
