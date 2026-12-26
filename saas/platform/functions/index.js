// ═══════════════ SaaS stage 6: the platform project's Cloud Functions ═══════════════
// Deployed only to the platform project (repository variable SAAS_CONSOLE_PROJECT)
// by .github/workflows/saas-platform.yml — never to a company's or Sairah's project.
//
//   /api/signup   the sign-up page posts here
//   /api/brand/<id>  GET: the sign-up's colour and logo (the set-up workflow makes the pictures from them)
//   /api/billplz  Billplz's callback (Malaysia)
//   /api/stripe   Stripe's webhook (every other country)
//   billingDaily  each morning: new Billplz bills for periods ending within 7 days
//   RsPOS added to a plan: RSPOS_API_URL (.env) and RSPOS_PLATFORM_SECRET (secret)
'use strict';
const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');
const { create } = require('./handlers.js');

admin.initializeApp();
const fs = admin.firestore();

const SECRETS = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'BILLPLZ_API_KEY', 'BILLPLZ_X_SIGNATURE', 'SAAS_GITHUB_TOKEN', 'RSPOS_PLATFORM_SECRET'];

/** Firestore in the small shape the handlers use. */
const db = {
  get: async (p) => { const d = await fs.doc(p).get(); return d.exists ? { id: d.id, ...d.data() } : null; },
  set: (p, v) => fs.doc(p).set(v),
  update: (p, v) => fs.doc(p).set(v, { merge: true }),
  del: (p) => fs.doc(p).delete(),
  find: async (col, field, value) => { const q = await fs.collection(col).where(field, '==', value).limit(1).get(); return q.empty ? null : { id: q.docs[0].id, ...q.docs[0].data() }; },
  all: async (col) => (await fs.collection(col).get()).docs.map((d) => ({ id: d.id, ...d.data() })),
};
const http = async (url, { method = 'GET', headers = {}, body } = {}) => {
  const r = await fetch(url, { method, headers, body });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
  return { status: r.status, json, text };
};
const prices = require('./prices.json');
const handlers = () => create({ db, http, prices, env: { ...process.env, GITHUB_TOKEN: process.env.SAAS_GITHUB_TOKEN }, today: () => new Date().toISOString().slice(0, 10) });

// Sites whose sign-up page may post here (the RsSmart website), besides this project's own page.
// More with SIGNUP_ORIGINS (.env): comma-separated, e.g. https://rssmart-site.example.workers.dev
const SIGNUP_ORIGINS = () => ['https://rssmart.org', 'https://www.rssmart.org', ...String(process.env.SIGNUP_ORIGINS || '').split(',').map((x) => x.trim()).filter((x) => /^https:\/\/[a-z0-9.-]+$/.test(x))];
/** The page to return to after paying, for a sign-up from one of those sites ('' otherwise). */
const backFor = (origin, lang) => (SIGNUP_ORIGINS().includes(origin) ? `${origin}${lang === 'ms' ? '/ms' : ''}/signup/` : '');

exports.api = functions.runWith({ secrets: SECRETS, timeoutSeconds: 60 }).https.onRequest(async (req, res) => {
  const h = handlers();
  const send = (r) => (r.json ? res.status(r.status).json(r.json) : res.status(r.status).send(r.text || ''));
  try {
    const route = req.path.replace(/^\/api/, '');
    const origin = req.get('origin') || '';
    if (route === '/signup' && SIGNUP_ORIGINS().includes(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
      res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
      if (req.method === 'OPTIONS') return res.status(204).send('');
    }
    const brandId = /^\/brand\/([a-z0-9-]{1,20})$/.exec(route);
    if (req.method === 'GET' && brandId) return send(await h.brand(brandId[1]));
    if (req.method !== 'POST') return res.status(405).send('POST only');
    if (route === '/signup') return send(await h.signup(req.body, req.ip, backFor(origin, (req.body || {}).lang)));
    if (route === '/billplz') return send(await h.billplzCallback(req.body || {}));
    if (route === '/stripe') return send(await h.stripeWebhook(req.rawBody ? req.rawBody.toString('utf8') : '', req.get('stripe-signature') || ''));
    return res.status(404).send('Not found');
  } catch (e) {
    console.error(e);
    // Form mistakes go back to the page; anything else is logged only.
    const userError = /^(Company id|Enter|Short name|Choose|Domain|Unknown plan|No price|Monthly or yearly|Malaysia pays|Staff|Logo|Choose where)/.test(e.message || '');
    return res.status(userError ? 400 : 500).json({ error: userError ? e.message : 'Something went wrong — please try again later' });
  }
});

exports.billingDaily = functions.runWith({ secrets: SECRETS, timeoutSeconds: 300 }).pubsub.schedule('15 9 * * *').timeZone('UTC').onRun(async () => {
  const done = await handlers().renewals();
  console.log(`Billplz bills sent: ${done.length ? done.join(', ') : 'none'}`);
});
