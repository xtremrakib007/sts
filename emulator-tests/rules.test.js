'use strict';
// Firestore security rules, run in the Firestore emulator (npm test here).
const { test, before, beforeEach, after, describe } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, getDocs, query, where, setLogLevel, writeBatch } = require('firebase/firestore');
const { ref, uploadBytes, getBytes, deleteObject } = require('firebase/storage');

setLogLevel('silent'); // denied writes are expected; keep the SDK quiet

const root = path.join(__dirname, '..');
let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-stfm',
    firestore: { rules: fs.readFileSync(path.join(root, 'firestore.deploy.rules'), 'utf8') /* the copy Firebase gets: scripts/compact-rules.js */ },
    storage: { rules: fs.readFileSync(path.join(root, 'storage.rules'), 'utf8'), host: '127.0.0.1', port: 9199 },
  });
});
after(() => env.cleanup());

const USERS = {
  owner: { role: 'admin', isOwner: true },
  sa: { role: 'super_admin' },
  admin: { role: 'admin', zoneId: 'z1' },
  sub: { role: 'sub_admin', zoneId: 'z1' },
  rep: { role: 'sales_rep', zoneId: 'z1' },
  rep2: { role: 'sales_rep', zoneId: 'z1' },
  repZ2: { role: 'sales_rep', zoneId: 'z2' },
  driver: { role: 'delivery_man', zoneId: 'z1' },
  lorry: { role: 'driver', zoneId: 'z1' },
  dic: { role: 'dic', zoneId: 'z1' },
  cashier: { role: 'cashier', zoneId: 'z1' },
  waSender: { role: 'wa_sender', status: 'active' },
  finance: { role: 'finance' },
  hrm: { role: 'hr_manager' },
  wm: { role: 'warehouse_manager' },
  supp: { role: 'support' },
  director: { role: 'director' },
  hoa: { role: 'head_of_accounts' },
  aa: { role: 'accounts_assistant' },
  aa2: { role: 'accounts_assistant' },
  hos: { role: 'head_of_sales' },
};
const order = (extra = {}) => ({ id: 'ORD-1', createdBy: 'rep', status: 'Pending', items: [{ pid: 'p', price: 20, qty: 1 }],
  subtotal: 20, total: 20, invoiceNo: '', erpStatus: '', ...extra });

beforeEach(async () => {
  await env.clearFirestore();
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [uid, u] of Object.entries(USERS)) await setDoc(doc(d, `users/${uid}`), { name: uid, ...u });
    await setDoc(doc(d, 'attendance/a1'), { userId: 'rep', date: '2026-11-08', checkInTime: '09:00', checkOutTime: '' });
    await setDoc(doc(d, 'zones/z1/attendance/a1'), { userId: 'rep', date: '2026-11-08', checkInTime: '09:00', checkOutTime: '' });
    await setDoc(doc(d, 'orders/o1'), order());
    await setDoc(doc(d, 'zones/z1/orders/o1'), order());
    await setDoc(doc(d, 'orders/held'), order({ priceHold: { status: 'pending' }, erpHeld: true }));
    await setDoc(doc(d, 'orders/nullhold'), order({ priceHold: null }));
    await setDoc(doc(d, 'orders/drv'), order({ status: 'Assigned', deliveryManId: 'driver' }));
    await setDoc(doc(d, 'stsb_orders/e1'), { repId: 'rep', total: 20 });
    await setDoc(doc(d, 'stsb_orders/e2'), { repId: 'rep2', total: 20 });
    await setDoc(doc(d, 'config/app'), { vapidKey: 'public' });
    await setDoc(doc(d, 'products/p1'), { name: 'Rice', price: 20, ctnPrice: 220, cost: 15, stockStatus: 'in_stock', updatedBy: 'owner' });
    await setDoc(doc(d, 'zones/z1/productOverrides/p1'), { price: 19, updatedBy: 'owner' });
    await setDoc(doc(d, 'productMinPrices/p1'), { minPrice: 17, updatedBy: 'owner' });
    await setDoc(doc(d, 'priceHistory/h1'), { productId: 'p1', changes: [] });
    await setDoc(doc(d, 'fcmTokens/rep'), { token: 't-rep' });
    await setDoc(doc(d, 'fcmTokens/rep2'), { token: 't-rep2' });
  });
});

// Signed-in sessions confirmed with an authenticator code (otpAt = auth_time,
// which the emulator sets to 0): admins have their powers. asNoOtp: a fresh
// sign-in before the code (functions/otp.js).
const as = (uid) => env.authenticatedContext(uid, { otpAt: 0 }).firestore();
const asNoOtp = (uid) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();
// Sign-in codes are optional, per company (config/subscription.adminOtp,
// written by the platform): tests about them turn them on first.
const otpOn = () => env.withSecurityRulesDisabled(async (ctx) => {
  await setDoc(doc(ctx.firestore(), 'config/subscription'), { modules: ['sales', 'erp', 'hr', 'shop'], status: 'active', adminOtp: true });
});

describe('attendance', () => {
  test('everyone checks in for themselves only', async () => {
    for (const uid of ['rep', 'driver', 'admin', 'sub', 'owner']) {
      await assertSucceeds(setDoc(doc(as(uid), `attendance/in-${uid}`), { userId: uid, date: '2026-11-08', checkInTime: '08:00' }));
    }
    await assertFails(setDoc(doc(as('rep'), 'attendance/fake'), { userId: 'rep2', date: '2026-11-08' }));
    await assertFails(setDoc(doc(anon(), 'attendance/anon'), { userId: 'x' }));
  });
  test('staff check out on their own record, check-out fields only', async () => {
    const out = { checkOutTime: '18:00', checkOutPhoto: 'p', checkOutTimestamp: '2026-11-08T10:00:00Z' };
    await assertSucceeds(updateDoc(doc(as('rep'), 'attendance/a1'), out));
    await assertSucceeds(updateDoc(doc(as('rep'), 'zones/z1/attendance/a1'), out));
    await assertFails(updateDoc(doc(as('rep'), 'attendance/a1'), { checkInTime: '07:00' }), 'cannot move the check-in');
    await assertFails(updateDoc(doc(as('rep'), 'attendance/a1'), { userId: 'rep2' }));
    await assertFails(updateDoc(doc(as('rep2'), 'attendance/a1'), out), 'not someone else\'s');
    await assertFails(updateDoc(doc(as('repZ2'), 'zones/z1/attendance/a1'), out), 'not another zone');
    await assertSucceeds(updateDoc(doc(as('admin'), 'attendance/a1'), { checkInTime: '08:55' }), 'admins correct records');
    await assertSucceeds(updateDoc(doc(as('rep'), 'attendance/a1'), { checkOutTime: '18:00', checkOutPhoto: 'https://x', checkOutPhotoPath: 'attendance/rep/a.jpg',
      checkOutTimestamp: 't', checkOutLat: 4.6, checkOutLng: 101.1, checkOutAccuracy: 12 }), 'with the photo link and location');
  });
  test('only admins delete attendance', async () => {
    await assertFails(deleteDoc(doc(as('rep'), 'attendance/a1')));
    await assertFails(deleteDoc(doc(as('sub'), 'attendance/a1')));
    await assertSucceeds(deleteDoc(doc(as('admin'), 'attendance/a1')));
  });
});

describe('orders', () => {
  test('a rep places orders as themselves', async () => {
    await assertSucceeds(setDoc(doc(as('rep'), 'orders/new'), order()));
    await assertFails(setDoc(doc(as('rep'), 'orders/new2'), order({ createdBy: 'rep2' })));
  });
  test('a rep edits lines of their own open order, and nothing else', async () => {
    await assertSucceeds(updateDoc(doc(as('rep'), 'orders/o1'), { items: [{ pid: 'p', price: 20, qty: 2 }], subtotal: 40, total: 40 }));
    await assertSucceeds(updateDoc(doc(as('rep'), 'zones/z1/orders/o1'), { notes: 'call first' }));
    await assertFails(updateDoc(doc(as('rep2'), 'orders/o1'), { notes: 'x' }), 'not someone else\'s order');
    await assertFails(updateDoc(doc(as('rep'), 'orders/o1'), { status: 'Confirmed' }), 'cannot approve');
    await assertFails(updateDoc(doc(as('rep'), 'orders/o1'), { erpHeld: false }));
    await assertFails(updateDoc(doc(as('rep'), 'orders/o1'), { discount: { status: 'approved', amount: 5 } }), 'cannot approve a discount');
    await assertFails(updateDoc(doc(as('rep'), 'orders/o1'), { creditHold: { status: 'approved' } }));
    await assertFails(updateDoc(doc(as('rep'), 'orders/o1'), { priceHold: { status: 'approved' } }));
  });
  test('a rep cannot edit an order the price check holds, but can cancel it', async () => {
    await assertFails(updateDoc(doc(as('rep'), 'orders/held'), { items: [{ pid: 'p', price: 1, qty: 1 }], subtotal: 1, total: 1 }));
    await assertFails(updateDoc(doc(as('rep'), 'orders/held'), { priceHold: { status: 'fixed' }, erpHeld: false }));
    await assertSucceeds(updateDoc(doc(as('rep'), 'orders/nullhold'), { notes: 'ok' }), 'priceHold: null is not a hold');
    await assertSucceeds(updateDoc(doc(as('rep'), 'orders/held'), { status: 'Cancelled', cancelledBy: 'rep', cancelledAt: 'now', cancelReason: 'wrong' }));
  });
  test('admins decide holds; locked orders stay locked for reps', async () => {
    await assertSucceeds(updateDoc(doc(as('admin'), 'orders/held'), { priceHold: { status: 'fixed' }, status: 'Confirmed', erpHeld: false }));
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'orders/o1'), { invoiceNo: 'INV-1' }));
    await assertFails(updateDoc(doc(as('rep'), 'orders/o1'), { notes: 'x' }), 'invoiced');
  });
  test('the delivery man only moves his own assigned order along', async () => {
    await assertSucceeds(updateDoc(doc(as('driver'), 'orders/drv'), { status: 'In Transit' }));
    await assertFails(updateDoc(doc(as('driver'), 'orders/o1'), { status: 'In Transit' }), 'not assigned to him');
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'orders/drv2'), order({ status: 'Assigned', deliveryManId: 'driver' })));
    await assertFails(updateDoc(doc(as('driver'), 'orders/drv2'), { status: 'Delivered' }), 'not before it is in transit');
    await assertSucceeds(updateDoc(doc(as('driver'), 'orders/drv'), { status: 'Delivered', deliveredAt: 'now' }));
  });
  test('the delivery man cannot change prices or totals on the way', async () => {
    await assertFails(updateDoc(doc(as('driver'), 'orders/drv'), { status: 'In Transit', total: 1 }));
    await assertFails(updateDoc(doc(as('driver'), 'orders/drv'), { status: 'In Transit', items: [] }));
    await assertFails(updateDoc(doc(as('driver'), 'zones/z1/orders/o1'), { status: 'In Transit' }));
  });
});

describe('prices', () => {
  test('a price change names the person saving it', async () => {
    await assertSucceeds(updateDoc(doc(as('admin'), 'products/p1'), { price: 21, updatedBy: 'admin' }));
    await assertFails(updateDoc(doc(as('sub'), 'products/p1'), { price: 22 }), 'left the previous editor\'s name');
    await assertFails(updateDoc(doc(as('admin'), 'products/p1'), { cost: 10, updatedBy: 'owner' }), 'someone else\'s name');
    await assertSucceeds(updateDoc(doc(as('admin'), 'products/p1'), { stockStatus: 'out_of_stock' }), 'not a price change');
    await assertSucceeds(setDoc(doc(as('admin'), 'products/p2'), { name: 'Oil', price: 5, updatedBy: 'admin' }));
    await assertFails(setDoc(doc(as('admin'), 'products/p3'), { name: 'Salt', price: 1 }), 'new product without a name');
    await assertFails(updateDoc(doc(as('rep'), 'products/p1'), { price: 1, updatedBy: 'rep' }), 'reps never change prices');
  });
  test('zone and minimum prices too', async () => {
    await assertSucceeds(setDoc(doc(as('admin'), 'zones/z1/productOverrides/p1'), { price: 18, updatedBy: 'admin' }, { merge: true }));
    await assertFails(setDoc(doc(as('sub'), 'zones/z1/productOverrides/p1'), { price: 17 }, { merge: true }), 'left the previous editor\'s name');
    await assertSucceeds(setDoc(doc(as('admin'), 'zones/z1/productOverrides/p1'), { stockStatus: 'out_of_stock' }, { merge: true }));
    await assertSucceeds(deleteDoc(doc(as('admin'), 'zones/z1/productOverrides/p1')));
    await assertSucceeds(setDoc(doc(as('sub'), 'productMinPrices/p1'), { minPrice: 16, updatedBy: 'sub' }, { merge: true }));
    await assertFails(setDoc(doc(as('admin'), 'productMinPrices/p1'), { minPrice: 15 }, { merge: true }), 'left the previous editor\'s name');
    await assertFails(getDoc(doc(as('rep'), 'productMinPrices/p1')), 'reps never see minimum prices');
  });
  test('history: admins read it, nobody writes it from an app', async () => {
    await assertSucceeds(getDoc(doc(as('admin'), 'priceHistory/h1')));
    await assertFails(getDoc(doc(as('rep'), 'priceHistory/h1')));
    await assertFails(setDoc(doc(as('owner'), 'priceHistory/fake'), { productId: 'p1' }));
    await assertFails(updateDoc(doc(as('owner'), 'priceHistory/h1'), { by: 'someone' }));
    await assertFails(setDoc(doc(as('owner'), 'discountLog/fake'), { orderId: 'x' }));
  });
});

describe('routes', () => {
  test('a rep makes their own route with visit days and changes only name, notes and days', async () => {
    await assertSucceeds(setDoc(doc(as('rep'), 'routes/r1'), { name: 'North', days: [1, 3], repId: 'rep', createdBy: 'rep' }));
    await assertSucceeds(updateDoc(doc(as('rep'), 'routes/r1'), { days: [1, 3, 5], description: 'x', updatedAt: 'now' }));
    await assertFails(updateDoc(doc(as('rep'), 'routes/r1'), { repId: 'rep2' }), 'assignment stays with admins');
    await assertFails(updateDoc(doc(as('rep2'), 'routes/r1'), { days: [2] }), 'not someone else\'s route');
    await assertSucceeds(updateDoc(doc(as('admin'), 'routes/r1'), { repId: 'rep2', days: [2] }));
  });
});

describe('ERP and notifications', () => {
  test('reps cannot write ERP orders; they read only their own', async () => {
    await assertFails(setDoc(doc(as('rep'), 'stsb_orders/x'), { repId: 'rep', total: 1 }));
    await assertFails(updateDoc(doc(as('rep'), 'stsb_orders/e1'), { total: 1 }));
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_orders/e1')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_orders/e2')));
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_orders/x'), { repId: 'rep', total: 1 }), 'ERP admin');
  });
  test('nobody queues pushes from the app', async () => {
    for (const uid of ['rep', 'admin', 'owner']) await assertFails(addDoc(collection(as(uid), 'pushQueue'), { tokens: ['t'], title: 'x' }));
  });
  test('push tokens: own only (admins see who has a device)', async () => {
    await assertSucceeds(getDoc(doc(as('rep'), 'fcmTokens/rep')));
    await assertFails(getDoc(doc(as('rep'), 'fcmTokens/rep2')));
    await assertFails(setDoc(doc(as('rep'), 'fcmTokens/rep2'), { token: 'mine' }));
    await assertSucceeds(getDoc(doc(as('admin'), 'fcmTokens/rep2')));
  });
  test('app config: staff read it, only the owner changes it', async () => {
    await assertSucceeds(getDoc(doc(as('rep'), 'config/app')));
    await assertFails(getDoc(doc(anon(), 'config/app')));
    await assertFails(updateDoc(doc(as('admin'), 'config/app'), { vapidKey: 'x' }));
    await assertSucceeds(updateDoc(doc(as('owner'), 'config/app'), { vapidKey: 'x' }));
  });
  test('the plan (config/subscription): staff read it, nobody in the company can change it', async () => {
    await env.withSecurityRulesDisabled(async (c) => setDoc(doc(c.firestore(), 'config/subscription'), { status: 'due', userLimit: 5 }));
    await assertSucceeds(getDoc(doc(as('rep'), 'config/subscription')));
    await assertFails(setDoc(doc(as('owner'), 'config/subscription'), { status: 'active', userLimit: 999 }));
    await assertFails(updateDoc(doc(as('owner'), 'config/subscription'), { status: 'active' }));
    await assertFails(updateDoc(doc(as('admin'), 'config/subscription'), { status: 'active' }));
  });
});

describe('WhatsApp orders', () => {
  const cart = (extra = {}) => ({ kind: 'order', from: '60123456789', jid: '60123456789@s.whatsapp.net', name: 'Ah Seng', waId: '99', at: '2026-11-21T10:00:00Z', status: 'new',
    note: '', lines: [{ retailerId: 'RICE-5', waProductId: '7', name: 'Beras', qty: 2 }], ...extra });
  test('only the sender adds carts and messages, in the expected shape; nobody changes them', async () => {
    await assertSucceeds(setDoc(doc(as('waSender'), 'waInbox/order_99'), cart()));
    await assertSucceeds(setDoc(doc(as('waSender'), 'waInbox/text_abc'), { kind: 'text', from: '', jid: '1234@lid', name: '', waId: 'abc', at: 'x', status: 'new' }), 'a message, even from a privacy id');
    await assertFails(setDoc(doc(as('rep'), 'waInbox/order_1'), cart()), 'a salesman cannot fake a cart');
    await assertFails(setDoc(doc(as('owner'), 'waInbox/order_2'), cart()), 'nor an admin');
    await assertFails(setDoc(doc(as('waSender'), 'waInbox/order_3'), cart({ status: 'ordered' })), 'only new ones');
    await assertFails(setDoc(doc(as('waSender'), 'waInbox/order_4'), cart({ total: 1 })), 'no extra fields (a price)');
    await assertFails(setDoc(doc(as('waSender'), 'waInbox/hack_5'), cart()), 'id shape');
    await assertFails(updateDoc(doc(as('waSender'), 'waInbox/order_99'), { status: 'ordered' }));
    await assertSucceeds(getDoc(doc(as('owner'), 'waInbox/order_99')));
    await assertFails(getDoc(doc(as('rep'), 'waInbox/order_99')));
  });
  test('the catalogue: written by the server; the sender records only its sync fields', async () => {
    await env.withSecurityRulesDisabled(async (c) => setDoc(doc(c.firestore(), 'waCatalog/RICE-5'), { retailerId: 'RICE-5', price: 22, available: true, webDirty: true }));
    await assertSucceeds(getDoc(doc(as('waSender'), 'waCatalog/RICE-5')));
    await assertSucceeds(updateDoc(doc(as('waSender'), 'waCatalog/RICE-5'), { webProductId: '7', webDirty: false, webSyncedAt: 'now', webError: '' }));
    await assertFails(updateDoc(doc(as('waSender'), 'waCatalog/RICE-5'), { price: 1, webDirty: false }), 'never the price');
    await assertFails(setDoc(doc(as('owner'), 'waCatalog/NEW'), { price: 1 }), 'server only');
    await assertFails(getDoc(doc(as('rep'), 'waCatalog/RICE-5')));
  });
  test('Cloud API keys: ERP admins save them, nobody reads them back', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_wa_keys/cloud'), { token: 't', appSecret: 's', verifyToken: 'v', updatedAt: 'now', updatedBy: 'owner' }));
    await assertFails(getDoc(doc(as('owner'), 'stsb_wa_keys/cloud')));
    await assertFails(getDoc(doc(as('waSender'), 'stsb_wa_keys/cloud')));
    await assertFails(setDoc(doc(as('rep'), 'stsb_wa_keys/cloud'), { token: 'mine' }));
    await assertFails(setDoc(doc(as('owner'), 'stsb_wa_keys/other'), { token: 't' }));
  });
  test('payment reminder records: written by the server, read by admins only', async () => {
    await env.withSecurityRulesDisabled(async (c) => setDoc(doc(c.firestore(), 'payReminders/OUT1'), { lastDay: '2026-12-17', oldest: '2026-11-07', count: 1 }));
    await assertSucceeds(getDoc(doc(as('owner'), 'payReminders/OUT1')));
    await assertFails(getDoc(doc(as('rep'), 'payReminders/OUT1')));
    await assertFails(setDoc(doc(as('owner'), 'payReminders/OUT1'), { count: 0 }), 'nobody resets the count by hand');
    await assertFails(setDoc(doc(as('rep'), 'payReminders/OUT2'), { count: 0 }));
  });
});

describe('HR & payroll', () => {
  const leave = (extra = {}) => ({ uid: 'rep', staffName: 'rep', zoneId: 'z1', type: 'annual', from: '2026-12-01', to: '2026-12-02', half: '', days: 2, reason: 'trip', status: 'pending', createdAt: 'now', ...extra });
  const claim = (extra = {}) => ({ uid: 'rep', staffName: 'rep', zoneId: 'z1', kind: 'claim', date: '2026-11-10', description: 'fuel', status: 'pending', createdAt: 'now', claimType: 'Fuel', amount: 40, receiptUrl: '', ...extra });
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_hr_employees/rep'), { name: 'rep', ic: '900101-10-1111', bank: { account: '123' } });
      await setDoc(doc(d, 'stsb_hr_leave/l1'), leave());
      await setDoc(doc(d, 'stsb_hr_leave/lz2'), leave({ uid: 'repZ2', zoneId: 'z2' }));
      await setDoc(doc(d, 'stsb_hr_claims/c1'), claim());
      await setDoc(doc(d, 'stsb_hr_payslips/2026-10_rep'), { uid: 'rep', month: '2026-10', status: 'approved', net: 1500 });
      await setDoc(doc(d, 'stsb_hr_payslips/2026-11_rep'), { uid: 'rep', month: '2026-11', status: 'draft', net: 1600 });
      await setDoc(doc(d, 'stsb_hr_payroll/2026-10'), { status: 'approved' });
      await setDoc(doc(d, 'stsb_config/hr'), { leavePolicy: {} });
      await setDoc(doc(d, 'stsb_config/company'), { name: 'Co' });
    });
  });
  test('staff read their own record, approved payslips and HR settings only', async () => {
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_hr_employees/rep')));
    await assertFails(getDoc(doc(as('rep2'), 'stsb_hr_employees/rep')));
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_hr_payslips/2026-10_rep')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_hr_payslips/2026-11_rep')), 'draft not shown');
    await assertFails(getDoc(doc(as('rep2'), 'stsb_hr_payslips/2026-10_rep')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_hr_payroll/2026-10')));
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_config/hr')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_config/company')));
    await assertFails(setDoc(doc(as('rep'), 'stsb_hr_employees/rep'), { name: 'rep', bank: { account: '999' } }));
  });
  test('staff request leave and claims for themselves, pending only', async () => {
    await assertSucceeds(addDoc(collection(as('rep'), 'stsb_hr_leave'), leave()));
    await assertFails(addDoc(collection(as('rep'), 'stsb_hr_leave'), leave({ status: 'approved' })), 'no self-approval');
    await assertFails(addDoc(collection(as('rep'), 'stsb_hr_leave'), leave({ uid: 'rep2' })), 'not for someone else');
    await assertFails(addDoc(collection(as('rep'), 'stsb_hr_leave'), leave({ zoneId: 'z2' })), 'own zone');
    await assertFails(addDoc(collection(as('rep'), 'stsb_hr_leave'), leave({ type: 'holiday' })));
    await assertSucceeds(addDoc(collection(as('rep'), 'stsb_hr_claims'), claim()));
    await assertSucceeds(addDoc(collection(as('rep'), 'stsb_hr_claims'), { uid: 'rep', staffName: 'rep', zoneId: 'z1', kind: 'overtime', date: '2026-11-10', description: '', status: 'pending', createdAt: 'now', dayType: 'rest', hours: 4 }));
    await assertFails(addDoc(collection(as('rep'), 'stsb_hr_claims'), claim({ amount: 0 })));
    await assertFails(addDoc(collection(as('rep'), 'stsb_hr_claims'), claim({ payrollMonth: '2026-11' })), 'no extra fields');
  });
  test('cancel own waiting request; team admins approve others in their zone', async () => {
    await assertFails(updateDoc(doc(as('rep'), 'stsb_hr_leave/l1'), { status: 'approved' }));
    await assertSucceeds(updateDoc(doc(as('sub'), 'stsb_hr_leave/l1'), { status: 'approved', note: '', decidedAt: 'now', decidedBy: 'sub', decidedByName: 'sub' }));
    await assertFails(updateDoc(doc(as('sub'), 'stsb_hr_leave/lz2'), { status: 'approved', note: '', decidedAt: 'now', decidedBy: 'sub', decidedByName: 'sub' }), 'other zone');
    await assertFails(getDoc(doc(as('sub'), 'stsb_hr_leave/lz2')));
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_hr_leave/lz2'), { status: 'approved' }));
    await assertFails(updateDoc(doc(as('sub'), 'stsb_hr_claims/c1'), { status: 'approved', amount: 4000 }), 'no changing the amount');
    await assertSucceeds(updateDoc(doc(as('rep'), 'stsb_hr_claims/c1'), { status: 'cancelled', cancelledAt: 'now' }));
  });
  test('approved payslips are locked', async () => {
    await assertFails(updateDoc(doc(as('owner'), 'stsb_hr_payslips/2026-10_rep'), { net: 9999 }));
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_hr_payslips/2026-10_rep'), { status: 'paid', paidAt: 'now' }));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_hr_payslips/2026-10_rep')));
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_hr_payslips/2026-11_rep'), { net: 1700 }));
    await assertFails(setDoc(doc(as('admin'), 'stsb_hr_payslips/2026-12_rep'), { uid: 'rep' }), 'zone admin is not the ERP');
  });
});

describe('new roles: Regional Manager, DIC, Cashier, Driver', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_orders/p1'), { status: 'processing', deliveryStatus: 'pending', customer: 'Kedai', total: 50, driverId: 'lorry' });
      await setDoc(doc(d, 'stsb_orders/p2'), { status: 'pending', deliveryStatus: 'pending', customer: 'Kedai 2', total: 70 });
      await setDoc(doc(d, 'stsb_collections/c1'), { status: 'pending_erp', amount: 50, orderId: 'p1' });
      await setDoc(doc(d, 'stsb_invoices/i1'), { status: 'unpaid', total: 50 });
      await setDoc(doc(d, 'stsb_hr_payslips/2026-11_lorry'), { uid: 'lorry', month: '2026-11', status: 'approved', payMethod: 'cash', net: 1500 });
      await setDoc(doc(d, 'stsb_hr_payslips/2026-11_rep'), { uid: 'rep', month: '2026-11', status: 'approved', payMethod: 'bank', net: 1800 });
    });
  });
  test('a Regional Manager (sub_admin) adds DIC, Cashier and Driver staff in their zone, not admins', async () => {
    for (const role of ['dic', 'cashier', 'driver']) {
      await assertSucceeds(setDoc(doc(as('sub'), `users/new_${role}`), { name: role, role, zoneId: 'z1' }));
    }
    await assertFails(setDoc(doc(as('sub'), 'users/new_rm'), { name: 'x', role: 'sub_admin', zoneId: 'z1' }));
    await assertFails(setDoc(doc(as('sub'), 'users/new_z2'), { name: 'x', role: 'driver', zoneId: 'z2' }));
  });
  test('DIC: assigns delivery man and driver on accepted orders only, no prices', async () => {
    await assertSucceeds(getDoc(doc(as('dic'), 'stsb_orders/p1')));
    await assertSucceeds(updateDoc(doc(as('dic'), 'stsb_orders/p1'), { deliveryManId: 'driver', deliveryManName: 'D', driverId: 'lorry', driverName: 'L', deliveryDate: '2026-11-20', deliveryStatus: 'assigned', assignedAt: 'now', assignedBy: 'dic' }));
    await assertSucceeds(updateDoc(doc(as('dic'), 'stsb_orders/p1'), { status: 'dispatched', deliveryStatus: 'in_transit', dispatchedAt: 'now', dispatchedBy: 'dic' }));
    await assertFails(updateDoc(doc(as('dic'), 'stsb_orders/p1'), { total: 1 }), 'no price changes');
    await assertFails(updateDoc(doc(as('dic'), 'stsb_orders/p1'), { status: 'cancelled', deliveryStatus: 'cancelled' }), 'no cancelling');
    await assertFails(updateDoc(doc(as('dic'), 'stsb_orders/p2'), { status: 'processing' }), 'no accepting');
    await assertSucceeds(getDoc(doc(as('dic'), 'users/driver')));
    await assertSucceeds(getDoc(doc(as('dic'), 'users/lorry')));
    await assertFails(getDoc(doc(as('dic'), 'users/rep')));
    await assertFails(getDoc(doc(as('dic'), 'stsb_invoices/i1')));
  });
  test('Cashier: accepts collections, marks invoices paid, hands over cash salaries', async () => {
    await assertSucceeds(updateDoc(doc(as('cashier'), 'stsb_collections/c1'), { status: 'accepted', acceptedAt: 'now', acceptedBy: 'cashier' }));
    await assertSucceeds(updateDoc(doc(as('cashier'), 'stsb_orders/p1'), { collectionStatus: 'collection_accepted', updatedAt: 'now' }));
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_orders/p1'), { total: 1 }));
    await assertSucceeds(updateDoc(doc(as('cashier'), 'stsb_invoices/i1'), { status: 'paid', paidAt: 'now', updatedAt: 'now' }));
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_invoices/i1'), { total: 0 }));
    await assertFails(deleteDoc(doc(as('cashier'), 'stsb_invoices/i1')));
    // Records a payment on an invoice: a collection, created waiting, then accepted
    const pay = { invoiceId: 'i1', amount: 20, method: 'cash', source: 'erp', status: 'pending_erp', submittedBy: 'cashier' };
    await assertFails(setDoc(doc(as('cashier'), 'stsb_collections/p9'), { ...pay, submittedBy: 'admin' }), 'in their own name');
    await assertFails(setDoc(doc(as('cashier'), 'stsb_collections/p9'), { ...pay, status: 'accepted' }), 'not accepted straight away');
    await assertSucceeds(setDoc(doc(as('cashier'), 'stsb_collections/p9'), pay));
    await assertSucceeds(updateDoc(doc(as('cashier'), 'stsb_collections/p9'), { status: 'accepted', acceptedAt: 'now', acceptedBy: 'cashier' }));
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_collections/p9'), { allocations: [] }), 'the server applies it');
    // Asks for a cancellation; cannot approve it or cancel directly
    const cr = (o = {}) => ({ cancelRequest: { status: 'pending', reason: 'Wrong customer', by: 'cashier', byName: 'C', at: 'now', ...o }, updatedAt: 'now' });
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_invoices/i1'), cr({ by: 'admin' })), 'in their own name');
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_invoices/i1'), cr({ status: 'approved' })));
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_invoices/i1'), { ...cr(), status: 'void' }), 'cannot cancel directly');
    await assertSucceeds(updateDoc(doc(as('cashier'), 'stsb_invoices/i1'), cr()));
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_invoices/i1'), cr({ reason: 'again' })), 'one request at a time');
    await assertSucceeds(getDoc(doc(as('cashier'), 'stsb_hr_payslips/2026-11_lorry')));
    await assertFails(getDoc(doc(as('cashier'), 'stsb_hr_payslips/2026-11_rep')), 'bank-paid salaries are not the cashier\'s');
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_hr_payslips/2026-11_lorry'), { net: 9 }));
    await assertSucceeds(updateDoc(doc(as('cashier'), 'stsb_hr_payslips/2026-11_lorry'), { cashPaidAt: 'now', cashPaidBy: 'cashier', cashPaidByName: 'C' }));
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_hr_payslips/2026-11_lorry'), { cashPaidAt: 'again', cashPaidBy: 'cashier', cashPaidByName: 'C' }), 'once');
    await assertFails(getDoc(doc(as('cashier'), 'stsb_hr_employees/rep')));
  });
  test('Driver: sees only their own trips', async () => {
    await assertSucceeds(getDoc(doc(as('lorry'), 'stsb_orders/p1')));
    await assertFails(getDoc(doc(as('lorry'), 'stsb_orders/p2')));
    await assertFails(updateDoc(doc(as('lorry'), 'stsb_orders/p1'), { status: 'delivered' }));
  });
});

describe('storage', () => {
  const st = (uid) => env.authenticatedContext(uid, { otpAt: 0 }).storage();
  const jpg = (n = 2000) => new Uint8Array(n);
  const meta = { contentType: 'image/jpeg' };
  beforeEach(async () => {
    await env.withSecurityRulesDisabled((ctx) => uploadBytes(ref(ctx.storage(), 'attendance/rep/old_in.jpg'), jpg(), meta));
  });
  test('staff upload their own selfie once, as a small image', async () => {
    await assertSucceeds(uploadBytes(ref(st('rep'), 'attendance/rep/2026-11-08_in_1.jpg'), jpg(), meta));
    await assertSucceeds(uploadBytes(ref(st('admin'), 'attendance/admin/2026-11-08_in_1.jpg'), jpg(), meta));
    await assertFails(uploadBytes(ref(st('rep'), 'attendance/rep2/fake.jpg'), jpg(), meta), 'not for someone else');
    await assertFails(uploadBytes(ref(st('rep'), 'attendance/rep/old_in.jpg'), jpg(), meta), 'no replacing a photo');
    await assertFails(uploadBytes(ref(st('rep'), 'attendance/rep/big.jpg'), jpg(1100 * 1024), meta), 'under 1 MB');
    await assertFails(uploadBytes(ref(st('rep'), 'attendance/rep/x.txt'), jpg(), { contentType: 'text/plain' }), 'images only');
  });
  test('selfies: the person and admins see them; only admins delete', async () => {
    await assertSucceeds(getBytes(ref(st('rep'), 'attendance/rep/old_in.jpg')));
    await assertSucceeds(getBytes(ref(st('sub'), 'attendance/rep/old_in.jpg')));
    await assertFails(getBytes(ref(st('rep2'), 'attendance/rep/old_in.jpg')));
    await assertFails(deleteObject(ref(st('rep'), 'attendance/rep/old_in.jpg')));
    await assertFails(deleteObject(ref(st('sub'), 'attendance/rep/old_in.jpg')));
    await assertSucceeds(deleteObject(ref(st('admin'), 'attendance/rep/old_in.jpg')));
  });
  test('claim receipts: own uploads; the person and admins see them', async () => {
    await assertSucceeds(uploadBytes(ref(st('rep'), 'claims/rep/1.jpg'), jpg(), meta));
    await assertFails(uploadBytes(ref(st('rep'), 'claims/rep2/1.jpg'), jpg(), meta));
    await assertSucceeds(getBytes(ref(st('sub'), 'claims/rep/1.jpg')));
    await assertFails(getBytes(ref(st('rep2'), 'claims/rep/1.jpg')));
  });
  test('profile photos: own uploads, any staff member sees them; other paths closed', async () => {
    await assertSucceeds(uploadBytes(ref(st('rep'), 'users/rep/avatar_1'), jpg(), meta));
    await assertFails(uploadBytes(ref(st('rep'), 'users/rep2/avatar_1'), jpg(), meta));
    await assertSucceeds(getBytes(ref(st('driver'), 'users/rep/avatar_1')));
    await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), 'users/rep/avatar_1')));
    await assertFails(uploadBytes(ref(st('admin'), 'random/file.jpg'), jpg(), meta));
  });
});

describe('online shop chats and sign-ups', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'shopChats/c1'), { name: 'Ah Seng', staffUnread: true, lastText: 'Hi' });
      await setDoc(doc(d, 'shopChats/c1/messages/m1'), { from: 'customer', text: 'Hi', at: 'x', viaShop: true });
      await setDoc(doc(d, 'shopSignups/m601'), { company: 'Kedai Baru', status: 'pending', phone: '601' });
    });
  });
  const reply = (over = {}) => ({ from: 'staff', text: 'Yes, in stock.', by: 'Owner', byUid: 'owner', at: '2026-11-22T00:00:00Z', ...over });
  test('admins and Regional Managers read and answer chats too (Sales App)', async () => {
    for (const who of ['admin', 'sub']) {
      await assertSucceeds(getDoc(doc(as(who), 'shopChats/c1')));
      await assertSucceeds(getDoc(doc(as(who), 'shopChats/c1/messages/m1')));
      await assertSucceeds(addDoc(collection(as(who), 'shopChats/c1/messages'), reply({ by: who, byUid: who })));
      await assertSucceeds(updateDoc(doc(as(who), 'shopChats/c1'), { staffUnread: false }));
    }
    await assertFails(getDoc(doc(as('driver'), 'shopChats/c1')));
  });
  test('a reply may carry a checked file or product card instead of text', async () => {
    const url = 'https://firebasestorage.googleapis.com/v0/b/demo-stfm.appspot.com/o/shopChatFiles%2Fc1%2Fx?alt=media&token=t';
    const file = { url, name: 'price list.pdf', type: 'application/pdf', size: 3000, kind: 'doc' };
    const card = { type: 'product', id: 'MILO-1KG', name: 'Milo 1kg', imageUrl: 'https://x/y.png' };
    await assertSucceeds(addDoc(collection(as('admin'), 'shopChats/c1/messages'), reply({ by: 'admin', byUid: 'admin', text: '', file })));
    await assertSucceeds(addDoc(collection(as('admin'), 'shopChats/c1/messages'), reply({ by: 'admin', byUid: 'admin', card })));
    await assertSucceeds(addDoc(collection(as('admin'), 'shopChats/c1/messages'), reply({ by: 'admin', byUid: 'admin', text: '', card: { type: 'promotions' } })));
    const bad = (over) => addDoc(collection(as('admin'), 'shopChats/c1/messages'), reply({ by: 'admin', byUid: 'admin', text: '', ...over }));
    await assertFails(bad({}), 'nothing at all');
    await assertFails(bad({ file: { ...file, url: 'https://evil.example/a.pdf' } }), 'a link elsewhere');
    await assertFails(bad({ file: { ...file, type: 'text/html' } }), 'a web page');
    await assertFails(bad({ file: { ...file, size: 21 * 1024 * 1024 } }), 'too big');
    await assertFails(bad({ card: { ...card, id: '../x' } }), 'a bad product id');
    await assertFails(bad({ card: { ...card, price: 1 } }), 'extra card fields');
  });
  test('the owner reads chats, replies as staff and marks them read; salesmen cannot', async () => {
    await assertSucceeds(getDoc(doc(as('owner'), 'shopChats/c1')));
    await assertSucceeds(addDoc(collection(as('owner'), 'shopChats/c1/messages'), reply()));
    await assertFails(addDoc(collection(as('owner'), 'shopChats/c1/messages'), reply({ from: 'customer' })), 'not as the customer');
    await assertFails(addDoc(collection(as('owner'), 'shopChats/c1/messages'), reply({ byUid: 'admin' })), 'as themselves');
    await assertFails(addDoc(collection(as('owner'), 'shopChats/c1/messages'), reply({ viaShop: true })), 'never as a fetched copy');
    await assertSucceeds(updateDoc(doc(as('owner'), 'shopChats/c1'), { staffUnread: false }));
    await assertFails(updateDoc(doc(as('owner'), 'shopChats/c1'), { lastText: 'changed' }));
    await assertFails(getDoc(doc(as('rep'), 'shopChats/c1')));
    await assertFails(addDoc(collection(as('rep'), 'shopChats/c1/messages'), reply({ byUid: 'rep' })));
  });
  test('admins approve a sign-up with its new outlet or turn it down; once', async () => {
    await assertFails(getDoc(doc(as('rep'), 'shopSignups/m601')));
    await assertSucceeds(getDoc(doc(as('admin'), 'shopSignups/m601')));
    const by = { decidedBy: 'admin', decidedByName: 'A', decidedAt: 'x' };
    await assertFails(updateDoc(doc(as('admin'), 'shopSignups/m601'), { status: 'approved', ...by }), 'approval needs the outlet');
    await assertFails(updateDoc(doc(as('admin'), 'shopSignups/m601'), { status: 'approved', outletId: 'o1', ...by, decidedBy: 'owner' }));
    await assertFails(updateDoc(doc(as('rep'), 'shopSignups/m601'), { status: 'rejected', decidedBy: 'rep' }));
    await assertSucceeds(updateDoc(doc(as('admin'), 'shopSignups/m601'), { status: 'approved', outletId: 'o1', ...by }));
    await assertFails(updateDoc(doc(as('admin'), 'shopSignups/m601'), { status: 'rejected', reason: 'x', ...by }), 'decided already');
  });
});

describe('audit trail', () => {
  test('only the owner reads it; nobody writes or deletes it', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'audit_trail/e1'), { kind: 'invoice', action: 'update', by: 'admin' });
    });
    await assertSucceeds(getDoc(doc(as('owner'), 'audit_trail/e1')));
    for (const u of ['admin', 'sub', 'rep', 'cashier']) await assertFails(getDoc(doc(as(u), 'audit_trail/e1')), u);
    await assertFails(setDoc(doc(as('owner'), 'audit_trail/e2'), { kind: 'x' }), 'not even the owner writes it');
    await assertFails(updateDoc(doc(as('owner'), 'audit_trail/e1'), { action: 'nothing' }));
    await assertFails(deleteDoc(doc(as('owner'), 'audit_trail/e1')));
  });
});

describe('favourites and delivery proof signature', () => {
  test('each person keeps only their own favourites', async () => {
    await assertSucceeds(setDoc(doc(as('rep'), 'userPrefs/rep'), { favProducts: ['p1', 'p2'], updatedAt: 'now' }));
    await assertSucceeds(getDoc(doc(as('rep'), 'userPrefs/rep')));
    await assertFails(getDoc(doc(as('rep2'), 'userPrefs/rep')));
    await assertFails(setDoc(doc(as('rep2'), 'userPrefs/rep'), { favProducts: [], updatedAt: 'now' }));
    await assertFails(setDoc(doc(as('rep'), 'userPrefs/rep'), { favProducts: [], role: 'admin' }), 'nothing else in it');
  });
  test('a delivery proof may carry a small signature image', async () => {
    const proof = (o = {}) => ({ orderId: 'O1', outcome: 'full', receiverName: 'Ah Seng', photo: '', deliveredBy: 'driver', at: 'now', ...o });
    await assertSucceeds(setDoc(doc(as('driver'), 'deliveryProofs/o1'), proof({ signature: 'data:image/jpeg;base64,' + 'A'.repeat(5000) })));
    await assertFails(setDoc(doc(as('driver'), 'deliveryProofs/o2'), proof({ signature: 'data:image/jpeg;base64,' + 'A'.repeat(120000) })), 'too big');
    await assertFails(setDoc(doc(as('driver'), 'deliveryProofs/o3'), proof({ deliveredBy: 'rep' })), 'in their own name');
  });
});

describe('supplier bills, payments and returns', () => {
  test('ERP admins only; payments and returns can never be changed', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_purchase_invoices/b1'), { billNo: 'NS-1', total: 100, balance: 100, status: 'unpaid' }));
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_purchase_invoices/b1'), { balance: 40, status: 'partial' }));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_purchase_invoices/b1')), 'bills are kept');
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_supplier_payments/p1'), { amount: 60 }));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_supplier_payments/p1'), { amount: 6 }));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_supplier_payments/p1')));
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_supplier_returns/r1'), { amount: 10 }));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_supplier_returns/r1'), { amount: 1 }));
    for (const u of ['admin', 'cashier', 'rep', 'dic']) await assertFails(getDoc(doc(as(u), 'stsb_purchase_invoices/b1')), u);
    await assertFails(setDoc(doc(as('cashier'), 'stsb_supplier_payments/p2'), { amount: 1 }));
  });
});

describe('accounting', () => {
  test('only the server writes the journal; manual entries are requests in your own name', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'stsb_journal/e1'), { date: '2026-11-24', lines: [] }); });
    await assertSucceeds(getDoc(doc(as('owner'), 'stsb_journal/e1')));
    await assertFails(setDoc(doc(as('owner'), 'stsb_journal/e2'), { date: '2026-11-24', lines: [] }), 'not even the owner');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_journal/e1'), { lines: [{ account: 1010, debit: 1, credit: 0 }] }));
    for (const u of ['admin', 'cashier', 'rep']) await assertFails(getDoc(doc(as(u), 'stsb_journal/e1')), u);
    const req = { date: '2026-11-24', ref: '', memo: 'Capital', lines: [{ account: 1010, debit: 5, credit: 0 }, { account: 3000, debit: 0, credit: 5 }], total: 5, createdBy: 'owner', createdByName: 'O', createdAt: 'now' };
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_journal_requests/r1'), req));
    await assertFails(setDoc(doc(as('owner'), 'stsb_journal_requests/r2'), { ...req, createdBy: 'admin' }), 'own name');
    await assertFails(setDoc(doc(as('owner'), 'stsb_journal_requests/r3'), { ...req, status: 'posted' }), 'no status from a browser');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_journal_requests/r1'), { memo: 'x' }));
  });
  test('expenses are cancelled, not deleted; a closed day stays closed', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_expenses/x1'), { amount: 10, account: 6200, status: 'posted' }));
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_expenses/x1'), { status: 'void' }));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_expenses/x1')));
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_day_closes/2026-11-24'), { bookCash: 10, countedCash: 10 }));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_day_closes/2026-11-24'), { countedCash: 99 }));
    await assertFails(setDoc(doc(as('cashier'), 'stsb_expenses/x2'), { amount: 1 }));
  });
  test('daily close: finance asks for a refresh, the server writes the report, the day is closed once', async () => {
    const ref = (who, d = '2026-12-17') => doc(as(who), `stsb_daily_close/${d}`);
    await assertSucceeds(setDoc(ref('finance'), { date: '2026-12-17', refreshAt: 't1', refreshBy: 'finance' }, { merge: true }));
    await assertFails(setDoc(ref('cashier', '2026-12-18'), { date: '2026-12-18', refreshAt: 't1', refreshBy: 'cashier' }), 'not finance');
    await assertFails(setDoc(ref('finance', 'x'), { date: 'x', refreshAt: 't1', refreshBy: 'finance' }), 'a date only');
    await assertFails(setDoc(ref('finance', '2026-12-19'), { date: '2026-12-19', refreshAt: 't', refreshBy: 'finance', report: { total: 1 } }), 'nobody writes the report');
    await assertFails(updateDoc(ref('finance'), { closedAt: 'now', closedBy: 'finance', closedByName: 'F' }), 'no report yet: nothing to close');
    await env.withSecurityRulesDisabled(async (c) => setDoc(doc(c.firestore(), 'stsb_daily_close/2026-12-17'), { report: { total: 1 }, computedAt: 't2' }, { merge: true }));
    await assertFails(updateDoc(ref('finance'), { report: { total: 999 } }), 'the figures are the server\'s');
    await assertSucceeds(setDoc(ref('owner'), { date: '2026-12-17', refreshAt: 't3', refreshBy: 'owner' }, { merge: true }));
    await assertFails(updateDoc(ref('finance'), { closedAt: 'now', closedBy: 'owner', closedByName: 'F' }), 'closed by themselves only');
    await assertSucceeds(updateDoc(ref('finance'), { closedAt: 'now', closedBy: 'finance', closedByName: 'F', note: 'ok' }));
    await assertSucceeds(getDoc(ref('finance')));
    await assertFails(getDoc(ref('rep')));
    await assertFails(updateDoc(ref('owner'), { refreshAt: 't4', refreshBy: 'owner' }), 'a closed day stays closed');
    await assertFails(updateDoc(ref('owner'), { closedAt: '' }), 'not even reopened');
    await assertFails(deleteDoc(ref('owner')));
  });
});

describe('WhatsApp inbox, consent, requests, campaigns', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'waConversations/601'), { phone: '601', unread: 2, status: 'open', lastAt: 'x' });
      await setDoc(doc(d, 'waConversations/601/messages/m1'), { dir: 'in', text: 'Hi' });
      await setDoc(doc(d, 'stsb_users/support1'), { role: 'support', name: 'Siti', status: 'active' });
      await setDoc(doc(d, 'stsb_wa_campaigns/c1'), { name: 'Raya', status: 'draft', createdBy: 'owner' });
    });
  });
  test('agents read and handle conversations; messages are the server\'s; others see nothing', async () => {
    for (const u of ['owner', 'support1']) {
      await assertSucceeds(getDoc(doc(as(u), 'waConversations/601')));
      await assertSucceeds(getDoc(doc(as(u), 'waConversations/601/messages/m1')));
    }
    await assertSucceeds(updateDoc(doc(as('support1'), 'waConversations/601'), { unread: 0, assignedTo: 'support1', assignedToName: 'Siti' }));
    await assertSucceeds(updateDoc(doc(as('owner'), 'waConversations/601'), { status: 'closed' }));
    await assertFails(updateDoc(doc(as('owner'), 'waConversations/601'), { lastText: 'fake' }));
    await assertFails(setDoc(doc(as('owner'), 'waConversations/601/messages/m2'), { dir: 'out', text: 'x' }), 'only the server writes messages');
    for (const u of ['rep', 'cashier', 'admin']) await assertFails(getDoc(doc(as(u), 'waConversations/601')), u);
    await assertSucceeds(addDoc(collection(as('support1'), 'waConversations/601/notes'), { text: 'Asked about Milo', by: 'support1', byName: 'Siti', at: 'now' }));
    await assertFails(addDoc(collection(as('support1'), 'waConversations/601/notes'), { text: 'x', by: 'owner', byName: 'O', at: 'now' }), 'own name');
  });
  test('replies and invoice sharing are requests in your own name; cashier may share invoices only', async () => {
    const req = (o = {}) => ({ kind: 'reply', phone: '601', text: 'Yes', by: 'support1', byName: 'Siti', at: 'now', ...o });
    await assertSucceeds(setDoc(doc(as('support1'), 'stsb_wa_requests/r1'), req()));
    await assertFails(setDoc(doc(as('support1'), 'stsb_wa_requests/r2'), req({ by: 'owner' })));
    await assertFails(setDoc(doc(as('support1'), 'stsb_wa_requests/r3'), req({ kind: 'broadcast' })));
    await assertFails(setDoc(doc(as('cashier'), 'stsb_wa_requests/r4'), req({ by: 'cashier' })), 'cashier cannot chat');
    await assertSucceeds(setDoc(doc(as('cashier'), 'stsb_wa_requests/r5'), { kind: 'invoice', invoiceId: 'i1', phone: '', by: 'cashier', byName: 'C', at: 'now' }));
  });
  test('consent is recorded by an admin in their name; campaigns need approval, sending is the server\'s', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'waContacts/602'), { optIn: true, promoOptOut: false, allOptOut: false, consentBy: 'owner', consentAt: 'now', consentNote: 'form' }));
    await assertFails(setDoc(doc(as('owner'), 'waContacts/603'), { optIn: true, consentBy: 'someone' }));
    await assertFails(setDoc(doc(as('support1'), 'waContacts/604'), { optIn: true, consentBy: 'support1' }), 'admins only');
    await assertFails(setDoc(doc(as('owner'), 'stsb_wa_campaigns/c2'), { name: 'x', status: 'approved', createdBy: 'owner' }), 'starts as a draft');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_wa_campaigns/c1'), { status: 'approved', approvedBy: 'support1' }), 'approved in your own name');
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_wa_campaigns/c1'), { status: 'approved', approvedBy: 'owner', approvedByName: 'O', approvedAt: 'now' }));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_wa_campaigns/c1'), { status: 'sending' }), 'sending is the server\'s');
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_wa_campaigns/c1'), { status: 'cancelled' }));
  });
});

describe('PRD roles: Finance, HR Manager, Warehouse Manager, Support', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_invoices/f1'), { invoiceNo: 'INV-1', total: 50, status: 'issued' });
      await setDoc(doc(d, 'stsb_hr_employees/e1'), { name: 'Ali', basic: 2000 });
      await setDoc(doc(d, 'stsb_stock_requests/s1'), { type: 'damage', status: 'pending_approval', requestedBy: 'owner', qty: 5 });
      await setDoc(doc(d, 'stsb_stock_requests/s2'), { type: 'damage', status: 'pending_approval', requestedBy: 'wm', qty: 5 });
      await setDoc(doc(d, 'stsb_hq_orders/po1'), { status: 'ordered', items: [] });
      await setDoc(doc(d, 'stsb_journal/j1'), { date: '2026-11-24', lines: [] });
      await setDoc(doc(d, 'shopChats/c9'), { name: 'Cust' });
    });
  });
  test('Finance: money pages, not HR; cancellation only as a request', async () => {
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_invoices/f1')));
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_journal/j1')));
    await assertFails(setDoc(doc(as('finance'), 'stsb_collections/fp0'), { invoiceId: 'f1', amount: 10, status: 'accepted', submittedBy: 'finance' }), 'recorded waiting, then accepted');
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_collections/fp1'), { invoiceId: 'f1', amount: 10, status: 'pending_erp', submittedBy: 'finance' }));
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_collections/fp1'), { status: 'accepted', acceptedAt: 'now', acceptedBy: 'finance' }));
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_expenses/x1'), { amount: 5, account: 6200, status: 'posted' }));
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_invoices/f1'), { cancelRequest: { status: 'pending', reason: 'x', by: 'finance' }, updatedAt: 'now' }));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_invoices/f1'), { status: 'void' }), 'approving stays with ERP admins');
    await assertFails(getDoc(doc(as('finance'), 'stsb_hr_employees/e1')));
    await assertFails(getDoc(doc(as('finance'), 'audit_trail/a')), 'audit is the owner\'s');
  });
  test('HR Manager: HR records, not money', async () => {
    await assertSucceeds(getDoc(doc(as('hrm'), 'stsb_hr_employees/e1')));
    await assertSucceeds(updateDoc(doc(as('hrm'), 'stsb_hr_employees/e1'), { basic: 2100 }));
    await assertSucceeds(setDoc(doc(as('hrm'), 'stsb_hr_payroll/2026-11'), { status: 'draft' }));
    await assertFails(getDoc(doc(as('hrm'), 'stsb_invoices/f1')));
    await assertFails(getDoc(doc(as('hrm'), 'stsb_journal/j1')));
  });
  test('Warehouse Manager: approves others\' stock changes, receives goods; no money', async () => {
    await assertSucceeds(getDoc(doc(as('wm'), 'stsb_stock_requests/s1')));
    await assertSucceeds(updateDoc(doc(as('wm'), 'stsb_stock_requests/s1'), { status: 'approved', approvedBy: 'wm', approvedByName: 'W', decidedAt: 'now' }));
    await assertFails(updateDoc(doc(as('wm'), 'stsb_stock_requests/s2'), { status: 'approved', approvedBy: 'wm', approvedByName: 'W', decidedAt: 'now' }), 'not their own');
    await assertSucceeds(updateDoc(doc(as('wm'), 'stsb_hq_orders/po1'), { status: 'received', receivedAt: 'now', receivedBy: 'wm', grns: [], items: [] }));
    await assertFails(updateDoc(doc(as('wm'), 'stsb_hq_orders/po1'), { supplier: 'Other' }));
    await assertFails(getDoc(doc(as('wm'), 'stsb_invoices/f1')));
  });
  test('Support: customer chats, nothing else', async () => {
    await assertSucceeds(getDoc(doc(as('supp'), 'shopChats/c9')));
    await assertFails(getDoc(doc(as('supp'), 'stsb_invoices/f1')));
    await assertFails(getDoc(doc(as('supp'), 'stsb_hr_employees/e1')));
  });
});

describe('employee documents (storage)', () => {
  const st = (uid) => env.authenticatedContext(uid, { otpAt: 0 }).storage();
  const pdf = { contentType: 'application/pdf' };
  test('HR Manager and the owner upload, open and delete; nobody else', async () => {
    await assertSucceeds(uploadBytes(ref(st('hrm'), 'hr_docs/e1/contract.pdf'), new Uint8Array(3000), pdf));
    await assertSucceeds(uploadBytes(ref(st('owner'), 'hr_docs/e1/ic.pdf'), new Uint8Array(3000), pdf));
    await assertSucceeds(getBytes(ref(st('hrm'), 'hr_docs/e1/contract.pdf')));
    for (const u of ['admin', 'rep', 'finance', 'cashier']) await assertFails(getBytes(ref(st(u), 'hr_docs/e1/contract.pdf')), u);
    await assertFails(uploadBytes(ref(st('hrm'), 'hr_docs/e1/x.exe'), new Uint8Array(10), { contentType: 'application/octet-stream' }), 'PDF or photo only');
    await assertFails(uploadBytes(ref(st('hrm'), 'hr_docs/e1/contract.pdf'), new Uint8Array(10), pdf), 'no replacing');
    await assertSucceeds(deleteObject(ref(st('hrm'), 'hr_docs/e1/contract.pdf')));
  });
});

describe('chat files (storage)', () => {
  const st = (uid) => env.authenticatedContext(uid, { otpAt: 0 }).storage();
  const proxied = !!(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy);
  const skip = proxied && 'HTTPS_PROXY is set; emulator cross-service rules cannot run behind a proxy';
  test('shop chat files: admins, RMs, the owner and Support send and open them; nobody else', { skip }, async () => {
    const pdf = { contentType: 'application/pdf' };
    for (const who of ['admin', 'sub', 'owner', 'supp']) {
      await assertSucceeds(uploadBytes(ref(st(who), `shopChatFiles/c1/file${who}abcdefghijkl`), new Uint8Array(100), pdf), who);
      await assertSucceeds(getBytes(ref(st(who), `shopChatFiles/c1/file${who}abcdefghijkl`)), who);
    }
    for (const who of ['rep', 'driver', 'finance']) {
      await assertFails(uploadBytes(ref(st(who), 'shopChatFiles/c1/abcdefghijklmnop99'), new Uint8Array(100), pdf), who);
      await assertFails(getBytes(ref(st(who), 'shopChatFiles/c1/fileadminabcdefghijkl')), who);
    }
    await assertFails(uploadBytes(ref(st('admin'), 'shopChatFiles/c1/fileadminabcdefghijkl'), new Uint8Array(10), pdf), 'no replacing');
    await assertFails(uploadBytes(ref(st('admin'), 'shopChatFiles/c1/abcdefghijklmnop77'), new Uint8Array(10), { contentType: 'text/html' }), 'no web pages');
    await assertFails(uploadBytes(ref(st('admin'), 'shopChatFiles/c1/../x'), new Uint8Array(10), pdf), 'a plain id');
  });
  test('staff chat files: only the chat\'s members, and only encrypted bytes', { skip }, async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'staffChats/rep_rep2'), { type: 'dm', members: ['rep', 'rep2'], kv: 1 }));
    const enc = { contentType: 'application/octet-stream' };
    const path = 'staffChatFiles/rep_rep2/abcdefghijklmnop1234';
    await assertSucceeds(uploadBytes(ref(st('rep'), path), new Uint8Array(100), enc));
    await assertSucceeds(getBytes(ref(st('rep2'), path)));
    await assertFails(getBytes(ref(st('admin'), path)), 'not even an admin');
    await assertFails(uploadBytes(ref(st('admin'), 'staffChatFiles/rep_rep2/abcdefghijklmnop5678'), new Uint8Array(10), enc), 'not a member');
    await assertFails(uploadBytes(ref(st('rep'), 'staffChatFiles/rep_rep2/abcdefghijklmnop5678'), new Uint8Array(10), { contentType: 'image/jpeg' }), 'ciphertext only');
    await assertFails(uploadBytes(ref(st('rep'), path), new Uint8Array(10), enc), 'no replacing');
    await assertFails(uploadBytes(ref(st('rep'), 'staffChatFiles/nochat/abcdefghijklmnop5678'), new Uint8Array(10), enc), 'no such chat');
    // A group: its members (read from the chat), nobody else
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'staffChats/grp1'), { type: 'group', members: ['rep', 'driver'], kv: 1 }));
    await assertSucceeds(uploadBytes(ref(st('driver'), 'staffChatFiles/grp1/abcdefghijklmnopG001'), new Uint8Array(10), enc));
    await assertSucceeds(getBytes(ref(st('rep'), 'staffChatFiles/grp1/abcdefghijklmnopG001')));
    await assertFails(getBytes(ref(st('rep2'), 'staffChatFiles/grp1/abcdefghijklmnopG001')), 'not in the group');
    await assertFails(uploadBytes(ref(st('rep2'), 'staffChatFiles/grp1/abcdefghijklmnopG002'), new Uint8Array(10), enc), 'not in the group');
    await assertFails(uploadBytes(ref(st('rep2'), 'staffChatFiles/a_b/abcdefghijklmnopG003'), new Uint8Array(10), enc), 'not one of the two');
  });
});

describe('WhatsApp files (storage)', () => {
  const st = (uid) => env.authenticatedContext(uid, { otpAt: 0 }).storage();
  test('the sender program uploads; the owner and Support open; nobody changes them', async () => {
    const jpg = { contentType: 'image/jpeg' };
    await assertSucceeds(uploadBytes(ref(st('waSender'), 'wa_media/60123456789/ABC123.jpg'), new Uint8Array(2000), jpg));
    await assertFails(uploadBytes(ref(st('waSender'), 'wa_media/60123456789/ABC123.jpg'), new Uint8Array(10), jpg), 'no replacing');
    await assertFails(uploadBytes(ref(st('rep'), 'wa_media/60123456789/X.jpg'), new Uint8Array(10), jpg), 'only the sender program uploads');
    await assertSucceeds(getBytes(ref(st('owner'), 'wa_media/60123456789/ABC123.jpg')));
    await assertSucceeds(getBytes(ref(st('supp'), 'wa_media/60123456789/ABC123.jpg')));
    for (const u of ['rep', 'admin', 'finance']) await assertFails(getBytes(ref(st(u), 'wa_media/60123456789/ABC123.jpg')), u);
    await assertFails(deleteObject(ref(st('owner'), 'wa_media/60123456789/ABC123.jpg')));
  });
  test('the sender program records the file on the incoming message (and only a wa_media path)', async () => {
    const base = { kind: 'text', from: '60123456789', jid: '60123456789@s.whatsapp.net', name: 'A', waId: 'ABC', at: 'now', status: 'new', note: '' };
    await assertSucceeds(setDoc(doc(as('waSender'), 'waInbox/text_ABC'), { ...base, mediaPath: 'wa_media/60123456789/ABC.jpg', mime: 'image/jpeg', fileName: '', mediaType: 'image' }));
    await assertFails(setDoc(doc(as('waSender'), 'waInbox/text_DEF'), { ...base, waId: 'DEF', mediaPath: 'hr_docs/e1/contract.pdf' }), 'not another folder');
  });
});

describe('customer price lists', () => {
  const list = (by, extra = {}) => ({ name: 'Gold', active: true, outletIds: ['o1'], items: { p: { price: 18 } }, rules: [{ category: '', pct: 5 }],
    notes: '', createdBy: by, createdAt: 'now', updatedBy: by, updatedAt: 'now', ...extra });
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'stsb_price_lists/l1'), list('owner')); });
  });
  test('the owner and Finance create and change them, stamped with their own id', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_price_lists/l2'), list('owner')));
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_price_lists/l3'), list('finance')));
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_price_lists/l1'), { outletIds: ['o1', 'o2'], updatedBy: 'finance', updatedAt: 'later' }));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_price_lists/l1'), { outletIds: [], updatedBy: 'owner' }), 'someone else\'s stamp');
    await assertFails(setDoc(doc(as('owner'), 'stsb_price_lists/l4'), list('owner', { hack: 1 })), 'unknown field');
    await assertFails(setDoc(doc(as('owner'), 'stsb_price_lists/l4'), list('owner', { name: '' })), 'no name');
    await assertSucceeds(deleteDoc(doc(as('finance'), 'stsb_price_lists/l1')));
  });
  test('admins, reps and other roles cannot change them; order takers read them', async () => {
    for (const u of ['admin', 'sub', 'rep', 'cashier', 'wm', 'hrm', 'supp']) {
      await assertFails(setDoc(doc(as(u), 'stsb_price_lists/x'), list(u)), u);
      await assertFails(updateDoc(doc(as(u), 'stsb_price_lists/l1'), { name: 'Mine', updatedBy: u }), u);
      await assertFails(deleteDoc(doc(as(u), 'stsb_price_lists/l1')), u);
    }
    for (const u of ['rep', 'admin', 'sub', 'finance', 'owner', 'wm', 'cashier']) await assertSucceeds(getDoc(doc(as(u), 'stsb_price_lists/l1')), u);
    await assertSucceeds(getDocs(query(collection(as('rep'), 'stsb_price_lists'), where('outletIds', 'array-contains', 'o1'))));
    await assertFails(getDoc(doc(as('hrm'), 'stsb_price_lists/l1')));
  });
  test('Finance sees products, outlets and minimum prices for the lists, but cannot change them', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'productMinPrices/p'), { minPrice: 5 });
      await setDoc(doc(d, 'products/p'), { name: 'P', price: 10 });
      await setDoc(doc(d, 'outlets/o1'), { name: 'Kedai' });
    });
    for (const p of ['productMinPrices/p', 'products/p', 'outlets/o1']) await assertSucceeds(getDoc(doc(as('finance'), p)), p);
    await assertFails(setDoc(doc(as('finance'), 'productMinPrices/p'), { minPrice: 1, updatedBy: 'finance' }));
    await assertFails(updateDoc(doc(as('finance'), 'products/p'), { price: 1, updatedBy: 'finance' }));
    await assertFails(getDoc(doc(as('hrm'), 'productMinPrices/p')));
  });
});

describe('warehouses', () => {
  const wh = (by, extra = {}) => ({ name: 'KL store', code: 'KL', address: '', active: true, zoneIds: ['z1'], notes: '', createdAt: 'now', updatedAt: 'now', updatedBy: by, ...extra });
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'stsb_warehouses/kl'), wh('owner'));
      await setDoc(doc(ctx.firestore(), 'stsb_inventory/i1'), { name: 'Rice', qty: 10, byWarehouse: { kl: 4 } });
    });
  });
  test('the owner and the Warehouse Manager set them up; switched off, never deleted', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_warehouses/pg'), wh('owner')));
    await assertSucceeds(updateDoc(doc(as('wm'), 'stsb_warehouses/kl'), { active: false, updatedBy: 'wm' }));
    await assertFails(updateDoc(doc(as('wm'), 'stsb_warehouses/kl'), { active: false, updatedBy: 'owner' }));
    await assertFails(setDoc(doc(as('owner'), 'stsb_warehouses/x'), wh('owner', { stock: 5 })));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_warehouses/kl')));
    for (const u of ['admin', 'rep', 'finance', 'hrm', 'cashier']) await assertFails(setDoc(doc(as(u), 'stsb_warehouses/y'), wh(u)), u);
    for (const u of ['owner', 'wm', 'finance', 'cashier']) await assertSucceeds(getDoc(doc(as(u), 'stsb_warehouses/kl')), u);
    await assertFails(getDoc(doc(as('rep'), 'stsb_warehouses/kl')));
  });
  test('stock per warehouse is changed only by the server', async () => {
    await assertFails(updateDoc(doc(as('owner'), 'stsb_inventory/i1'), { byWarehouse: { kl: 10 } }));
    await assertFails(setDoc(doc(as('owner'), 'stsb_inventory/i2'), { name: 'New', qty: 0, byWarehouse: { kl: 5 } }));
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_inventory/i1'), { minStock: 3 }));
  });
});

describe('error log (failed loads with a reference)', () => {
  const { serverTimestamp } = require('firebase/firestore');
  const entry = (u, extra = {}) => ({ kind: 'load', ref: 'E-7K2QX9', app: 'erp', code: 'permission-denied', message: 'permission: no', stack: '',
    page: 'invoices', platform: 'erp', userAgent: 'x', userId: u, userName: u, userRole: 'r', appVersion: '', timestamp: serverTimestamp(), ts_client: 1, ...extra });
  test('everyone signed in records their own; owners and ERP admins read', async () => {
    for (const u of ['rep', 'finance', 'owner', 'wm']) await assertSucceeds(addDoc(collection(as(u), 'error_log'), entry(u)), u);
    await assertFails(addDoc(collection(as('rep'), 'error_log'), entry('owner')), 'not in someone else\'s name');
    await assertFails(addDoc(collection(as('rep'), 'error_log'), entry('rep', { kind: 'hack' })));
    await assertFails(addDoc(collection(as('rep'), 'error_log'), entry('rep', { ref: 'E-'.padEnd(20, 'X') })));
    await assertFails(addDoc(collection(as('rep'), 'error_log'), entry('rep', { extra: 1 })));
    await assertSucceeds(getDocs(collection(as('owner'), 'error_log')));
    await assertFails(getDocs(collection(as('rep'), 'error_log')));
    await assertFails(getDocs(collection(as('finance'), 'error_log')));
  });
});

describe('location sharing mode (js/tracking.js _saveLocMode)', () => {
  test('staff write their own location and sharing mode only', async () => {
    const at = '2026-12-14T08:00:00Z';
    await assertSucceeds(updateDoc(doc(as('rep'), 'users/rep'), { lastLat: 3.1, lastLng: 101.6, lastLocationAt: at, lastAccuracy: 8, lastSeen: at }));
    await assertSucceeds(updateDoc(doc(as('rep'), 'users/rep'), { locMode: 'background', locModeAt: at, locModeNote: '' }));
    await assertFails(updateDoc(doc(as('rep'), 'users/rep2'), { locMode: 'background', locModeAt: at, locModeNote: '' }), 'not someone else');
    await assertFails(updateDoc(doc(as('rep'), 'users/rep'), { locMode: 'background', role: 'admin' }), 'nothing else with it');
  });
});

describe('admin sign-in codes (functions/otp.js)', () => {
  test('admins and the owner have no admin powers until the sign-in is confirmed', async () => {
    await otpOn();
    for (const u of ['admin', 'owner']) {
      await assertSucceeds(getDoc(doc(as(u), 'orders/o1')), u + ' confirmed');
      await assertFails(getDoc(doc(asNoOtp(u), 'orders/o1')), u + ' not confirmed');
      await assertFails(setDoc(doc(asNoOtp(u), 'products/p2'), { name: 'X', price: 1, updatedBy: u }), u + ' cannot change products');
    }
    // an older confirmation (another sign-in) does not count
    const old = env.authenticatedContext('admin', { otpAt: 5, auth_time: 9 }).firestore();
    await assertFails(getDoc(doc(old, 'orders/o1')));
    // they can still read their own profile (the app needs the role to ask for the code)
    await assertSucceeds(getDoc(doc(asNoOtp('admin'), 'users/admin')));
    // other staff need no code
    await assertSucceeds(getDoc(doc(asNoOtp('sub'), 'orders/o1')), 'regional managers');
    await assertSucceeds(getDoc(doc(asNoOtp('rep'), 'users/rep')));
  });
  test('off unless the company has them: then no code is needed', async () => {
    for (const u of ['admin', 'owner']) {
      await assertSucceeds(getDoc(doc(asNoOtp(u), 'orders/o1')), u + ' without a code');
      await assertSucceeds(setDoc(doc(asNoOtp(u), 'products/p2'), { name: 'X', price: 1, updatedBy: u }), u + ' changes products');
    }
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'config/subscription'), { status: 'active', adminOtp: false }); });
    await assertSucceeds(getDoc(doc(asNoOtp('admin'), 'orders/o1')), 'turned off');
    // everyone reads whether it is on (before the code is asked); only the platform changes it
    await assertSucceeds(getDoc(doc(asNoOtp('admin'), 'config/subscription')));
    await assertSucceeds(getDoc(doc(as('rep'), 'config/subscription')));
    await assertFails(setDoc(doc(as('owner'), 'config/subscription'), { status: 'active', adminOtp: false }), 'the company cannot change it');
    await otpOn();
    await assertFails(getDoc(doc(asNoOtp('admin'), 'orders/o1')), 'turned on');
  });
  test('nobody reads or writes the secrets in the app', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'otpSecrets/owner'), { secret: 'ABC', enabled: true }); });
    await assertFails(getDoc(doc(as('owner'), 'otpSecrets/owner')));
    await assertFails(setDoc(doc(as('owner'), 'otpSecrets/owner'), { secret: 'X' }));
    await assertFails(setDoc(doc(as('admin'), 'otpSecrets/admin'), { secret: 'X' }));
  });
});

describe('promotions and free goods (js/promotions.js)', () => {
  const promo = (extra = {}) => ({ name: 'Oil 12+1', type: 'free_goods', buyPid: 'oil', buyQty: 12, getPid: 'oil', getQty: 1,
    repeat: true, maxFree: 0, pct: 0, startDate: '2026-12-01', endDate: '', outletIds: [], active: true, notes: '',
    createdBy: 'admin', createdByName: 'A', createdAt: 'x', updatedBy: 'admin', updatedByName: 'A', updatedAt: 'x', ...extra });
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'promotions/p1'), promo()); });
  });
  test('every staff member reads them; customers and strangers do not', async () => {
    for (const u of ['admin', 'sub', 'rep', 'driver', 'cashier']) await assertSucceeds(getDoc(doc(as(u), 'promotions/p1')), u);
    await assertFails(getDoc(doc(anon(), 'promotions/p1')));
  });
  test('only admins set them up, stamped and well formed', async () => {
    await assertSucceeds(setDoc(doc(as('admin'), 'promotions/n1'), promo()));
    await assertSucceeds(setDoc(doc(as('owner'), 'promotions/n2'), promo({ updatedBy: 'owner', type: 'discount', pct: 10 })));
    await assertFails(setDoc(doc(as('sub'), 'promotions/n3'), promo({ updatedBy: 'sub' })), 'not regional managers');
    await assertFails(setDoc(doc(as('rep'), 'promotions/n4'), promo({ updatedBy: 'rep' })), 'not reps');
    await assertFails(setDoc(doc(as('admin'), 'promotions/n5'), promo({ updatedBy: 'someone' })), 'stamped by the writer');
    await assertFails(setDoc(doc(as('admin'), 'promotions/n6'), promo({ pct: 95 })), 'at most 90% off');
    await assertFails(setDoc(doc(as('admin'), 'promotions/n7'), promo({ buyQty: 0 })), 'buy at least 1');
    await assertFails(setDoc(doc(as('admin'), 'promotions/n8'), promo({ type: 'cash' })), 'known types only');
    await assertFails(setDoc(doc(as('admin'), 'promotions/n9'), promo({ extra: 1 })), 'known fields only');
    await assertSucceeds(updateDoc(doc(as('admin'), 'promotions/p1'), { active: false, updatedBy: 'admin', updatedAt: 'y' }));
    await assertFails(updateDoc(doc(as('rep'), 'promotions/p1'), { active: false, updatedBy: 'rep' }));
    await assertFails(deleteDoc(doc(as('sub'), 'promotions/p1')));
    await assertSucceeds(deleteDoc(doc(as('admin'), 'promotions/p1')));
  });
});

describe('outlet check-in / check-out (js/outlet-visits.js)', () => {
  const open = (extra = {}) => ({ outletId: 'o1', outletName: 'Kedai', date: '2026-12-14', checkInAt: '2026-12-14T01:00:00Z',
    status: 'open', createdBy: 'rep', zoneId: 'z1', gps: { lat: 3.1, lng: 101.6, acc: 10 }, outletDistM: 20, ...extra });
  const out = { status: 'closed', checkOutAt: '2026-12-14T01:20:00Z', durationMin: 20, outGps: { lat: 3.1, lng: 101.6, acc: 9 },
    outGpsError: '', outDistM: 22, closeNote: '' };
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'outletVisits/v1'), open());
      await setDoc(doc(d, 'zones/z1/outletVisits/v1'), open());
      await setDoc(doc(d, 'outletVisits/done'), open({ status: 'closed', checkOutAt: 'x' }));
    });
  });
  test('a rep checks in for themselves only, as open', async () => {
    await assertSucceeds(setDoc(doc(as('rep'), 'zones/z1/outletVisits/n1'), open()));
    await assertSucceeds(setDoc(doc(as('rep'), 'outletVisits/n1'), open()));
    await assertFails(setDoc(doc(as('rep'), 'zones/z1/outletVisits/n2'), open({ createdBy: 'rep2' })), 'not for someone else');
    await assertFails(setDoc(doc(as('rep'), 'zones/z1/outletVisits/n3'), open({ status: 'closed' })), 'starts open');
    await assertFails(setDoc(doc(as('repZ2'), 'zones/z1/outletVisits/n4'), open({ createdBy: 'repZ2' })), 'not in another zone');
    await assertFails(setDoc(doc(as('driver'), 'outletVisits/n5'), open({ createdBy: 'driver' })), 'sales reps and managers only');
  });
  test('the rep adds the check-out once, and nothing else', async () => {
    await assertFails(updateDoc(doc(as('rep'), 'outletVisits/v1'), { ...out, checkInAt: '2026-12-14T00:00:00Z' }), 'cannot move the check-in');
    await assertFails(updateDoc(doc(as('rep'), 'outletVisits/v1'), { ...out, outletDistM: 0 }), 'cannot change the check-in distance');
    await assertFails(updateDoc(doc(as('rep'), 'outletVisits/v1'), { status: 'open', closeNote: 'x' }), 'must close it');
    await assertFails(updateDoc(doc(as('rep2'), 'outletVisits/v1'), out), 'not someone else\'s');
    await assertSucceeds(updateDoc(doc(as('rep'), 'outletVisits/v1'), out));
    await assertSucceeds(updateDoc(doc(as('rep'), 'zones/z1/outletVisits/v1'), out));
    await assertFails(updateDoc(doc(as('rep'), 'outletVisits/done'), out), 'only once');
    await assertSucceeds(updateDoc(doc(as('admin'), 'outletVisits/done'), { closeNote: 'checked' }), 'admins correct records');
  });
  test('reads: own visits for reps, all for admins', async () => {
    await assertSucceeds(getDoc(doc(as('rep'), 'zones/z1/outletVisits/v1')));
    await assertFails(getDoc(doc(as('rep2'), 'zones/z1/outletVisits/v1')));
    await assertSucceeds(getDocs(query(collection(as('rep'), 'zones/z1/outletVisits'), where('createdBy', '==', 'rep'))));
    await assertSucceeds(getDocs(collection(as('sub'), 'zones/z1/outletVisits')));
    await assertSucceeds(getDocs(collection(as('owner'), 'outletVisits')));
    await assertFails(deleteDoc(doc(as('rep'), 'outletVisits/v1')));
  });
});

describe('returns from the field (js/field-returns.js)', () => {
  const req = (u, extra = {}) => ({ orderDocId: 'o1', orderNo: 'ORD-1', outletId: 'out1', outletName: 'Kedai A', zoneId: 'z1',
    lines: [{ line: 0, qty: 2, condition: 'damaged', name: 'Oil' }], reason: 'Expired', note: '', photo: 'data:image/jpeg;base64,AAA',
    gps: { lat: 3.1, lng: 101.6 }, requestedBy: u, requestedByName: u, status: 'submitted', createdAt: '2026-12-15T01:00:00Z', ...extra });
  test('staff send their own request; nobody changes it afterwards', async () => {
    await assertSucceeds(setDoc(doc(as('rep'), 'field_returns/f1'), req('rep')));
    await assertFails(setDoc(doc(as('rep'), 'field_returns/f2'), req('admin')), 'not in someone else\'s name');
    await assertFails(setDoc(doc(as('rep'), 'field_returns/f3'), req('rep', { status: 'posted' })), 'only as submitted');
    await assertFails(setDoc(doc(as('rep'), 'field_returns/f4'), req('rep', { amount: 100 })), 'no amount from the phone');
    await assertFails(setDoc(doc(as('rep'), 'field_returns/f5'), req('rep', { erpReturnId: 'x' })));
    await assertFails(setDoc(doc(as('rep'), 'field_returns/f6'), req('rep', { lines: [] })), 'at least one line');
    await assertFails(setDoc(doc(as('rep'), 'field_returns/f7'), req('rep', { reason: '' })));
    await assertFails(setDoc(doc(as('rep'), 'field_returns/f8'), req('rep', { photo: 'x'.repeat(400001) })), 'photo size');
    await assertFails(updateDoc(doc(as('rep'), 'field_returns/f1'), { status: 'posted' }));
    await assertFails(updateDoc(doc(as('admin'), 'field_returns/f1'), { status: 'posted' }), 'the server only');
    await assertFails(deleteDoc(doc(as('rep'), 'field_returns/f1')));
  });
  test('the rep reads their own; admins and the ERP read all', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'field_returns/g1'), req('rep')); });
    await assertSucceeds(getDoc(doc(as('rep'), 'field_returns/g1')));
    await assertSucceeds(getDocs(query(collection(as('rep'), 'field_returns'), where('requestedBy', '==', 'rep'))));
    await assertFails(getDocs(collection(as('rep'), 'field_returns')), 'not everyone\'s');
    for (const u of ['admin', 'owner', 'sub']) await assertSucceeds(getDocs(collection(as(u), 'field_returns')), u);
    await otpOn();
    await assertFails(getDocs(collection(asNoOtp('admin'), 'field_returns')), 'admin without the sign-in code');
  });
});

describe('van stock (js/van-stock.js)', () => {
  const seed = async (extra) => env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'stsb_users/wm'), { role: 'warehouse_manager', status: 'active' });
    await setDoc(doc(d, 'van_stock/v1'), { vanId: 'v1', name: 'Van 1', assignedTo: 'rep', items: { i1: { name: 'Oil', qty: 5 } } });
    await setDoc(doc(d, 'van_stock/v2'), { vanId: 'v2', name: 'Van 2', assignedTo: 'driver', items: {} });
    await setDoc(doc(d, 'van_loads/l1'), { vanId: 'v1', assignedTo: 'rep', lines: [], receivedAt: null });
    if (extra) await extra(d);
  });
  const count = (u, extra = {}) => ({ vanId: 'v1', counted: { i1: 4 }, note: '', status: 'submitted', countedBy: u, countedByName: u, createdAt: 'x', ...extra });
  test('the rep sees only their own van and confirms its loads', async () => {
    await seed();
    await assertSucceeds(getDoc(doc(as('rep'), 'van_stock/v1')));
    await assertFails(getDoc(doc(as('rep'), 'van_stock/v2')), 'not someone else\'s van');
    await assertSucceeds(getDocs(query(collection(as('rep'), 'van_stock'), where('assignedTo', '==', 'rep'))));
    await assertFails(setDoc(doc(as('rep'), 'van_stock/v1'), { assignedTo: 'rep', items: { i1: { qty: 99 } } }), 'only the server');
    await assertFails(setDoc(doc(as('owner'), 'van_stock/v1'), { items: {} }), 'not even the owner');
    await assertFails(updateDoc(doc(as('rep2'), 'van_loads/l1'), { receivedAt: 'now', receivedBy: 'rep2' }));
    await assertFails(updateDoc(doc(as('rep'), 'van_loads/l1'), { receivedAt: 'now', receivedBy: 'rep', lines: [{ qty: 1 }] }), 'only the receipt');
    await assertSucceeds(updateDoc(doc(as('rep'), 'van_loads/l1'), { receivedAt: 'now', receivedBy: 'rep' }));
    await assertFails(updateDoc(doc(as('rep'), 'van_loads/l1'), { receivedAt: 'again', receivedBy: 'rep' }), 'once');
  });
  test('evening count: by the van\'s driver only; the warehouse receives it', async () => {
    await seed(async (d) => { await setDoc(doc(d, 'van_counts/c2'), { ...count('rep'), status: 'pending_receipt' }); });
    await assertSucceeds(setDoc(doc(as('rep'), 'van_counts/c1'), count('rep')));
    await assertFails(setDoc(doc(as('rep2'), 'van_counts/c3'), count('rep2')), 'not their van');
    await assertFails(setDoc(doc(as('rep'), 'van_counts/c4'), count('rep', { status: 'received' })));
    await assertFails(setDoc(doc(as('rep'), 'van_counts/c5'), count('rep', { lines: [] })), 'no server fields');
    await assertFails(updateDoc(doc(as('rep'), 'van_counts/c2'), { status: 'received', decidedBy: 'rep' }), 'the rep cannot receive it');
    const dec = (u, status) => ({ status, decidedBy: u, decidedByName: u, decidedAt: 'x', decisionNote: '' });
    await assertFails(updateDoc(doc(as('wm'), 'van_counts/c2'), { ...dec('wm', 'done') }), 'only received or rejected');
    await assertSucceeds(updateDoc(doc(as('wm'), 'van_counts/c2'), dec('wm', 'received')));
    await assertFails(updateDoc(doc(as('owner'), 'van_counts/c2'), dec('owner', 'rejected')), 'decided already');
    await assertSucceeds(getDocs(collection(as('owner'), 'van_counts')));
    await assertFails(getDocs(collection(as('rep2'), 'van_counts')));
  });
  test('vans are set up and loaded in the ERP', async () => {
    await seed();
    const van = { name: 'Van 1', code: '', address: '', active: true, zoneIds: [], type: 'van', assignedTo: 'rep', assignedName: 'rep', vehicleNo: 'WXY 1', updatedBy: 'wm', updatedAt: 'x', createdAt: 'x' };
    await assertSucceeds(setDoc(doc(as('wm'), 'stsb_warehouses/v1'), van));
    await assertFails(setDoc(doc(as('wm'), 'stsb_warehouses/v9'), { ...van, type: 'boat' }));
    await assertFails(setDoc(doc(as('rep'), 'stsb_warehouses/v9'), { ...van, updatedBy: 'rep' }));
    const load = (u, extra = {}) => ({ vanId: 'v1', fromWarehouseId: 'main', lines: [{ invId: 'i1', name: 'Oil', qty: 5 }], note: '', status: 'requested', requestedBy: u, requestedByName: u, createdAt: 'x', ...extra });
    await assertSucceeds(setDoc(doc(as('wm'), 'stsb_van_loads/l1'), load('wm')));
    await assertFails(setDoc(doc(as('wm'), 'stsb_van_loads/l2'), load('wm', { status: 'posted' })));
    await assertFails(setDoc(doc(as('rep'), 'stsb_van_loads/l3'), load('rep')), 'not from the app');
    await assertFails(updateDoc(doc(as('wm'), 'stsb_van_loads/l1'), { status: 'posted' }));
  });
});

describe('shelf & competitor check (js/shelf-check.js)', () => {
  const seed = async (extra) => env.withSecurityRulesDisabled(async (ctx) => { if (extra) await extra(ctx.firestore()); });
  const check = (u, extra = {}) => ({ outletId: 'o1', outletName: 'Kedai A', outletVisitId: 'v1', zoneId: 'z1', area: '', date: '2026-12-15', at: '2026-12-15T10:00:00Z',
    closed: false, items: [{ pid: 'p1', status: 'oos' }], competitors: [], note: '', photos: [{ id: 'ph1', kind: 'shelf' }], gps: null,
    createdBy: u, createdByName: u, createdAt: 'x', ...extra });
  const photo = (u, extra = {}) => ({ checkId: 'c1', outletId: 'o1', kind: 'shelf', photo: 'data:image/jpeg;base64,AAAA', createdBy: u, createdAt: 'x', ...extra });
  test('the rep saves their own check and photos; nobody changes them', async () => {
    await seed();
    await assertSucceeds(setDoc(doc(as('rep'), 'shelfCheckPhotos/ph1'), photo('rep')));
    await assertSucceeds(setDoc(doc(as('rep'), 'shelfChecks/c1'), check('rep')));
    await assertSucceeds(setDoc(doc(as('sub'), 'shelfChecks/c2'), check('sub')));
    await assertFails(setDoc(doc(as('rep'), 'shelfChecks/c3'), check('rep2')), 'not for someone else');
    await assertFails(setDoc(doc(as('driver'), 'shelfChecks/c4'), check('driver')), 'reps and managers only');
    await assertFails(setDoc(doc(as('rep'), 'shelfChecks/c5'), check('rep', { photos: [] })), 'a photo is required');
    await assertFails(setDoc(doc(as('rep'), 'shelfChecks/c6'), check('rep', { approved: true })), 'no other fields');
    await assertFails(setDoc(doc(as('rep'), 'shelfCheckPhotos/ph2'), photo('rep', { kind: 'selfie' })));
    await assertFails(setDoc(doc(as('rep'), 'shelfCheckPhotos/ph3'), photo('rep', { photo: 'x'.repeat(400001) })), 'too large');
    await assertFails(updateDoc(doc(as('rep'), 'shelfChecks/c1'), { note: 'changed' }));
    await assertFails(updateDoc(doc(as('owner'), 'shelfChecks/c1'), { note: 'changed' }));
    await assertFails(deleteDoc(doc(as('owner'), 'shelfCheckPhotos/ph1')));
  });
  test('the rep reads their own; admins and regional managers read all', async () => {
    await seed(async (d) => {
      await setDoc(doc(d, 'shelfChecks/c1'), check('rep'));
      await setDoc(doc(d, 'shelfCheckPhotos/ph1'), photo('rep'));
    });
    await assertSucceeds(getDoc(doc(as('rep'), 'shelfChecks/c1')));
    await assertSucceeds(getDocs(query(collection(as('rep'), 'shelfChecks'), where('createdBy', '==', 'rep'))));
    await assertFails(getDoc(doc(as('rep2'), 'shelfChecks/c1')));
    await assertFails(getDocs(collection(as('rep2'), 'shelfChecks')));
    await assertFails(getDoc(doc(as('rep2'), 'shelfCheckPhotos/ph1')));
    await assertSucceeds(getDocs(collection(as('owner'), 'shelfChecks')));
    await assertSucceeds(getDocs(collection(as('sub'), 'shelfChecks')));
    await assertSucceeds(getDocs(query(collection(as('admin'), 'shelfCheckPhotos'), where('checkId', '==', 'c1'))));
    await otpOn();
    await assertFails(getDocs(collection(asNoOtp('admin'), 'shelfChecks')), 'admins need the sign-in code');
  });
});

describe('push notifications on every device (js/push-devices.js)', () => {
  test('anyone signed in reads the Web Push key; only the owner sets it', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'config/webPush'), { vapidKey: 'BKey' });
      await setDoc(doc(d, 'config/app'), { other: 1 });
      await setDoc(doc(d, 'stsb_users/wm'), { role: 'warehouse_manager', status: 'active' });
    });
    await assertSucceeds(getDoc(doc(as('wm'), 'config/webPush')), 'ERP staff turn notifications on');
    await assertSucceeds(getDoc(doc(as('rep'), 'config/webPush')));
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'config/webPush')));
    await assertFails(getDoc(doc(as('wm'), 'config/app')), 'the other settings stay closed');
    await assertSucceeds(setDoc(doc(as('owner'), 'config/webPush'), { vapidKey: 'BNew', updatedAt: 'x' }));
    await assertFails(setDoc(doc(as('admin'), 'config/webPush'), { vapidKey: 'BBad' }));
    await assertFails(setDoc(doc(as('wm'), 'config/webPush'), { vapidKey: 'BBad' }));
  });
  test('each person keeps their own devices', async () => {
    const devices = { web_a: { token: 't1', app: 'web', at: 'x' }, portal_a: { token: 't2', app: 'portal', at: 'x' } };
    await assertSucceeds(setDoc(doc(as('wm'), 'fcmTokens/wm'), { token: 't2', devices, uid: 'wm', name: 'wm', updatedAt: 'x' }));
    await assertSucceeds(setDoc(doc(as('rep'), 'fcmTokens/rep'), { token: 't3', devices: {}, uid: 'rep' }));
    await assertFails(setDoc(doc(as('rep'), 'fcmTokens/rep2'), { token: 'steal', devices: {} }), 'not someone else\'s');
    await assertFails(getDoc(doc(as('rep2'), 'fcmTokens/rep')));
  });
});

describe('temperature check at loading (js/cold-chain.js)', () => {
  const rec = (u, extra = {}) => ({ date: '2026-12-16', at: '2026-12-16T07:00:00Z', by: u, byName: u, zoneId: 'z1', frozenTemp: -18, chilledTemp: 3,
    vehicleNo: 'WXY 1', note: '', need: { frozen: true, fresh: true }, photo: 'data:image/jpeg;base64,AAAA', gps: null, ...extra });
  const seedStore = (extra) => env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'stsb_users/store1'), { role: 'storeman', status: 'active' });
    await setDoc(doc(d, 'stsb_users/wm'), { role: 'warehouse_manager', status: 'active' });
    if (extra) await setDoc(doc(d, 'config/featureAccess'), extra);
  });
  test('by default the store team records it (for a driver); not reps or drivers', async () => {
    await seedStore();
    await assertSucceeds(setDoc(doc(as('store1'), 'coldChecks/c1'), rec('store1', { forDriver: 'driver', forDriverName: 'Driver' })));
    await assertSucceeds(setDoc(doc(as('wm'), 'coldChecks/c2'), rec('wm', { chilledTemp: null })));
    await assertFails(setDoc(doc(as('rep'), 'coldChecks/c3'), rec('rep')), 'not sales reps');
    await assertFails(setDoc(doc(as('driver'), 'coldChecks/c4'), rec('driver')), 'not drivers unless the admin adds them');
    await assertFails(setDoc(doc(as('store1'), 'coldChecks/c5'), rec('wm')), 'not as someone else');
    await assertFails(setDoc(doc(as('store1'), 'coldChecks/c6'), rec('store1', { status: 'ok' })), 'no status from the app');
    await assertFails(setDoc(doc(as('store1'), 'coldChecks/c7'), rec('store1', { frozenTemp: '<b>-18</b>' })), 'numbers only');
    await assertFails(setDoc(doc(as('store1'), 'coldChecks/c8'), rec('store1', { photo: '' })), 'a photo is required');
    await assertFails(updateDoc(doc(as('store1'), 'coldChecks/c1'), { frozenTemp: -25 }));
    await assertFails(updateDoc(doc(as('owner'), 'coldChecks/c1'), { status: 'ok' }));
  });
  test('the admin chooses who: roles, people added, people left out', async () => {
    await seedStore({ coldChain: { roles: ['driver'], users: ['rep'], blocked: ['lorry'] } });
    await assertSucceeds(setDoc(doc(as('rep'), 'coldChecks/c1'), rec('rep')), 'added by name');
    await assertFails(setDoc(doc(as('lorry'), 'coldChecks/c2'), rec('lorry')), 'left out although a driver');
    await assertFails(setDoc(doc(as('store1'), 'coldChecks/c3'), rec('store1')), 'storeman role not ticked');
    await assertFails(setDoc(doc(as('rep2'), 'coldChecks/c4'), rec('rep2')));
  });
  test('only admins set who can use it; everyone reads it', async () => {
    await seedStore();
    const v = { coldChain: { roles: ['storeman'], users: [], blocked: [] }, updatedBy: 'admin', updatedAt: 'now' };
    await assertSucceeds(setDoc(doc(as('admin'), 'config/featureAccess'), v));
    await assertFails(setDoc(doc(as('sub'), 'config/featureAccess'), v), 'not regional managers');
    await assertFails(setDoc(doc(as('rep'), 'config/featureAccess'), v));
    await assertFails(setDoc(doc(as('admin'), 'config/featureAccess'), { ...v, other: 1 }));
    await otpOn();
    await assertFails(setDoc(doc(asNoOtp('admin'), 'config/featureAccess'), v), 'admin without the sign-in code');
    await assertSucceeds(getDoc(doc(as('store1'), 'config/featureAccess')));
    await assertSucceeds(getDoc(doc(as('rep'), 'config/featureAccess')));
  });
  test('who reads them', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'coldChecks/c1'), rec('driver'));
      await setDoc(doc(d, 'stsb_users/wm'), { role: 'warehouse_manager', status: 'active' });
    });
    await assertSucceeds(getDoc(doc(as('driver'), 'coldChecks/c1')));
    await assertFails(getDoc(doc(as('rep'), 'coldChecks/c1')));
    await assertSucceeds(getDocs(collection(as('owner'), 'coldChecks')));
    await assertSucceeds(getDocs(collection(as('wm'), 'coldChecks')));
  });
});

describe('batches and expiry (js/batches.js)', () => {
  const lot = (u, extra = {}) => ({ invId: 'i1', name: 'Fish balls', batchNo: 'B123', expiryDate: '2027-03-01', qty: 50, receivedAt: '2026-12-16T07:00:00Z',
    hqOrderId: '', ref: 'Added by hand', supplier: '', by: u, ...extra });
  const seed = () => env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'stsb_users/wm'), { role: 'warehouse_manager', status: 'active' });
    await setDoc(doc(d, 'stsb_users/store1'), { role: 'storeman', status: 'active' });
    await setDoc(doc(d, 'stsb_orders/o1'), { orderId: 'ORD-1', status: 'pending', items: [{ name: 'Fish balls', qty: 5 }] });
  });
  test('the warehouse manager records lots; nobody else, and they are not changed', async () => {
    await seed();
    await assertSucceeds(setDoc(doc(as('wm'), 'stsb_batches/b1'), lot('wm')));
    await assertSucceeds(setDoc(doc(as('wm'), 'stsb_batches/b2'), lot('wm', { batchNo: '' })), 'expiry date only');
    await assertFails(setDoc(doc(as('wm'), 'stsb_batches/b3'), lot('wm', { batchNo: '', expiryDate: '' })), 'batch no. or expiry date');
    await assertFails(setDoc(doc(as('wm'), 'stsb_batches/b4'), lot('wm', { qty: 0 })));
    await assertFails(setDoc(doc(as('wm'), 'stsb_batches/b5'), lot('store1')), 'as themselves');
    await assertFails(setDoc(doc(as('store1'), 'stsb_batches/b6'), lot('store1')), 'storeman only reads');
    await assertFails(setDoc(doc(as('rep'), 'stsb_batches/b7'), lot('rep')));
    await assertFails(updateDoc(doc(as('wm'), 'stsb_batches/b1'), { qty: 999 }));
    await assertSucceeds(getDocs(collection(as('store1'), 'stsb_batches')));
    await assertFails(getDocs(collection(as('rep'), 'stsb_batches')));
  });
  test('the storeman saves the batches taken when packing', async () => {
    await seed();
    const picks = [{ i: 0, invId: 'i1', picks: [{ batchNo: 'B123', expiryDate: '2027-03-01', qty: 5 }] }];
    await assertSucceeds(updateDoc(doc(as('store1'), 'stsb_orders/o1'), { pickStatus: 'packed', packedAt: 'now', pickBatches: picks, batchNos: ['b123'] }));
    await assertSucceeds(getDocs(query(collection(as('store1'), 'stsb_orders'), where('batchNos', 'array-contains', 'b123'))));
    await assertFails(updateDoc(doc(as('store1'), 'stsb_orders/o1'), { pickBatches: picks, total: 1 }), 'nothing else');
  });
});

describe('free samples and display gifts (js/free-goods.js)', () => {
  const rec = (u, extra = {}) => ({ outletId: 'o1', outletName: 'Kedai A', type: 'sample', lines: [{ pid: 'p1', name: 'Nuggets', qty: 2, unitPrice: 5 }],
    value: 10, note: '', photo: '', gps: null, date: '2026-12-16', month: '2026-12', at: 'x', overBudget: false, by: u, byName: u, zoneId: 'z1', status: 'submitted', ...extra });
  test('reps record their own, waiting for the office', async () => {
    await assertSucceeds(setDoc(doc(as('rep'), 'freeGoods/f1'), rec('rep')));
    await assertFails(setDoc(doc(as('rep'), 'freeGoods/f2'), rec('rep2')), 'not for someone else');
    await env.withSecurityRulesDisabled(async (ctx) => setDoc(doc(ctx.firestore(), 'config/featureAccess'), { freeGoods: { roles: ['sales_rep'], users: ['driver'], blocked: ['rep2'] } }));
    await assertFails(setDoc(doc(as('rep2'), 'freeGoods/fx'), rec('rep2')), 'left out by the admin');
    await assertSucceeds(setDoc(doc(as('driver'), 'freeGoods/fy'), rec('driver')), 'added by the admin');
    await env.withSecurityRulesDisabled(async (ctx) => deleteDoc(doc(ctx.firestore(), 'config/featureAccess')));
    await assertFails(setDoc(doc(as('rep'), 'freeGoods/f3'), rec('rep', { status: 'approved' })), 'not approved by themselves');
    await assertFails(setDoc(doc(as('driver'), 'freeGoods/f4'), rec('driver')), 'drivers do not');
    await assertFails(setDoc(doc(as('rep'), 'freeGoods/f5'), rec('rep', { type: 'cash' })));
    await assertFails(setDoc(doc(as('rep'), 'freeGoods/f6'), rec('rep', { lines: [] })));
    await assertFails(setDoc(doc(as('rep'), 'freeGoods/f7'), rec('rep', { extra: 1 })));
    await assertSucceeds(getDoc(doc(as('rep'), 'freeGoods/f1')));
    await assertFails(getDoc(doc(as('rep2'), 'freeGoods/f1')));
  });
  test('the decision: once, by someone else', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'freeGoods/f1'), rec('rep'));
      await setDoc(doc(ctx.firestore(), 'freeGoods/f2'), rec('sub'));
    });
    const ok = (u, extra = {}) => ({ status: 'approved', decidedBy: u, decidedByName: u, decidedAt: 'now', decisionNote: '', stockPosted: false, ...extra });
    await assertFails(updateDoc(doc(as('rep'), 'freeGoods/f1'), ok('rep')), 'not the rep');
    await assertFails(updateDoc(doc(as('sub'), 'freeGoods/f2'), ok('sub')), 'not their own');
    await assertFails(updateDoc(doc(as('admin'), 'freeGoods/f1'), ok('admin', { value: 0 })), 'only the decision');
    await assertSucceeds(updateDoc(doc(as('admin'), 'freeGoods/f1'), ok('admin')));
    await assertFails(updateDoc(doc(as('owner'), 'freeGoods/f1'), ok('owner', { status: 'rejected' })), 'once');
    await assertSucceeds(getDocs(query(collection(as('owner'), 'freeGoods'), where('month', '==', '2026-12'))));
  });
});

describe('outlet feedback (js/outlet-feedback.js)', () => {
  const fb = (u, extra = {}) => ({ outletId: 'o1', outletName: 'Kedai A', area: '', outletVisitId: '', rating: 2, kind: 'complaint', good: [], bad: ['delivery'],
    text: 'late', product: '', date: '2026-12-16', at: 'x', by: u, byName: u, zoneId: 'z1', ...extra });
  test('reps record their own; the server marks follow-up', async () => {
    await assertSucceeds(setDoc(doc(as('rep'), 'outletFeedback/f1'), fb('rep')));
    await assertFails(setDoc(doc(as('rep'), 'outletFeedback/f2'), fb('rep2')), 'not for someone else');
    await assertFails(setDoc(doc(as('rep'), 'outletFeedback/f3'), fb('rep', { followUp: false })), 'not their own follow-up flag');
    await assertFails(setDoc(doc(as('rep'), 'outletFeedback/f4'), fb('rep', { rating: 6 })));
    await assertFails(setDoc(doc(as('rep'), 'outletFeedback/f5'), fb('rep', { rating: 4.5 })));
    await assertFails(setDoc(doc(as('rep'), 'outletFeedback/f6'), fb('rep', { kind: 'other' })));
    await assertFails(setDoc(doc(as('driver'), 'outletFeedback/f7'), fb('driver')));
    await assertFails(getDoc(doc(as('rep2'), 'outletFeedback/f1')));
    await assertSucceeds(getDoc(doc(as('rep'), 'outletFeedback/f1')));
  });
  test('admins resolve follow-ups only', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'outletFeedback/f1'), { ...fb('rep'), followUp: true, status: 'open' });
      await setDoc(doc(ctx.firestore(), 'outletFeedback/f2'), { ...fb('rep', { rating: 5, kind: 'praise' }), followUp: false, status: 'noted' });
    });
    const res = (u, extra = {}) => ({ status: 'resolved', resolvedBy: u, resolvedByName: u, resolvedAt: 'now', resolution: 'called', ...extra });
    await assertFails(updateDoc(doc(as('rep'), 'outletFeedback/f1'), res('rep')), 'not the rep');
    await assertFails(updateDoc(doc(as('admin'), 'outletFeedback/f1'), res('admin', { rating: 5 })), 'only the resolution');
    await assertFails(updateDoc(doc(as('admin'), 'outletFeedback/f2'), res('admin')), 'nothing to follow up');
    await assertSucceeds(updateDoc(doc(as('sub'), 'outletFeedback/f1'), res('sub')));
    await assertSucceeds(getDocs(query(collection(as('owner'), 'outletFeedback'), where('status', '==', 'resolved'))));
  });
});

describe('freezers at outlets (js/freezers.js)', () => {
  const fz = (extra = {}) => ({ serialNo: 'SN1', model: 'Chest', capacityL: 300, value: 1500, status: 'at_outlet', outletId: 'o1', outletName: 'Kedai A',
    condition: 'good', note: '', ...extra });
  const chk = (u, extra = {}) => ({ freezerId: 'fz1', serialNo: 'SN1', outletId: 'o1', outletName: 'Kedai A', outletVisitId: '', present: true, working: true,
    ourStockOnly: false, clean: true, temp: -18, note: '', photo: 'data:image/jpeg;base64,xx', lat: null, lng: null, date: '2026-12-16', at: 'x', by: u, byName: u,
    zoneId: 'z1', ...extra });
  test('admins register freezers; reps only read them', async () => {
    await assertSucceeds(setDoc(doc(as('admin'), 'freezers/fz1'), fz()));
    await assertFails(setDoc(doc(as('admin'), 'freezers/fz2'), fz({ outletId: '' })), 'at an outlet needs the outlet');
    await assertFails(setDoc(doc(as('admin'), 'freezers/fz3'), fz({ status: 'gone' })));
    await assertFails(setDoc(doc(as('rep'), 'freezers/fz4'), fz()), 'reps do not register');
    await assertFails(setDoc(doc(as('sub'), 'freezers/fz5'), fz()), 'regional managers do not register');
    await assertSucceeds(getDocs(query(collection(as('rep'), 'freezers'), where('outletId', '==', 'o1'))));
    await assertFails(getDoc(doc(as('driver'), 'freezers/fz1')));
    await assertFails(deleteDoc(doc(as('admin'), 'freezers/fz1')));
  });
  test('reps check a freezer at its outlet, once', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'freezers/fz1'), fz()); });
    await assertSucceeds(setDoc(doc(as('rep'), 'freezerChecks/c1'), chk('rep')));
    await assertFails(setDoc(doc(as('rep'), 'freezerChecks/c2'), chk('rep2')), 'not for someone else');
    await assertFails(setDoc(doc(as('rep'), 'freezerChecks/c3'), chk('rep', { outletId: 'o2' })), 'the freezer is not at that outlet');
    await assertFails(setDoc(doc(as('rep'), 'freezerChecks/c4'), chk('rep', { freezerId: 'nope' })));
    await assertFails(setDoc(doc(as('rep'), 'freezerChecks/c5'), chk('rep', { photo: '' })), 'a photo when it is there');
    await assertSucceeds(setDoc(doc(as('rep'), 'freezerChecks/c6'), chk('rep', { present: false, photo: '', note: 'sold' })));
    await assertFails(setDoc(doc(as('rep'), 'freezerChecks/c7'), chk('rep', { problems: [] })), 'the server works out problems');
    await assertFails(setDoc(doc(as('driver'), 'freezerChecks/c8'), chk('driver')));
    await assertFails(updateDoc(doc(as('rep'), 'freezerChecks/c1'), { working: false }));
    await assertFails(getDoc(doc(as('rep2'), 'freezerChecks/c1')));
    await assertSucceeds(getDoc(doc(as('sub'), 'freezerChecks/c1')));
  });
});

describe('driver cash handover (js/cash-handover.js)', () => {
  const ho = (u, extra = {}) => ({ date: '2026-12-16', lines: [{ id: 'c1', outletId: 'o1', amount: 100, orderId: 'ORD-1' }], collected: 100,
    expenses: [{ kind: 'fuel', amount: 20, note: '' }], expensesTotal: 20, expected: 80, declared: 80, note: '', status: 'submitted', at: 'x',
    by: u, byName: u, zoneId: 'z1', ...extra });
  const count = (u, extra = {}) => ({ status: 'short', received: 70, diff: -10, cashierNote: 'short', confirmedBy: u, confirmedByName: u, confirmedAt: 'y', ...extra });
  test('delivery staff hand over their own cash', async () => {
    await assertSucceeds(setDoc(doc(as('driver'), 'cashHandovers/h1'), ho('driver')));
    await assertFails(setDoc(doc(as('driver'), 'cashHandovers/h2'), ho('rep')), 'not for someone else');
    await assertFails(setDoc(doc(as('driver'), 'cashHandovers/h3'), ho('driver', { status: 'ok' })), 'not already confirmed');
    await assertFails(setDoc(doc(as('driver'), 'cashHandovers/h4'), ho('driver', { received: 80 })), 'not the cashier\'s fields');
    await assertFails(setDoc(doc(as('driver'), 'cashHandovers/h5'), ho('driver', { declared: -1 })));
    await assertSucceeds(setDoc(doc(as('rep'), 'cashHandovers/h6'), ho('rep')), 'sales reps hand over their cash too');
    await assertFails(setDoc(doc(as('cashier'), 'cashHandovers/h6b'), ho('cashier')), 'not the cashier');
    // With the notes counted and the day's figures.
    await assertSucceeds(setDoc(doc(as('driver'), 'cashHandovers/h7'), ho('driver', { denoms: [{ v: 50, c: 1 }, { v: 10, c: 3 }], counted: 80,
      report: { deliveries: { done: 3 }, pay: { cash: { n: 1, amount: 80 } }, cheques: [] } })));
    await assertFails(setDoc(doc(as('driver'), 'cashHandovers/h8'), ho('driver', { denoms: 'lots' })), 'the count is a list');
    await assertFails(setDoc(doc(as('driver'), 'cashHandovers/h9'), ho('driver', { report: 'x' })), 'the day is a map');
    await assertSucceeds(getDoc(doc(as('driver'), 'cashHandovers/h1')));
    await assertFails(getDoc(doc(as('rep'), 'cashHandovers/h1')));
    await assertSucceeds(getDocs(query(collection(as('cashier'), 'cashHandovers'), where('status', '==', 'submitted'))));
    await assertSucceeds(getDocs(query(collection(as('dic'), 'cashHandovers'), where('status', '==', 'submitted'))), 'the DIC sees them');
  });
  test('the DIC can count a handover too, but not their own', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'cashHandovers/hd1'), ho('rep'));
    });
    await assertSucceeds(updateDoc(doc(as('dic'), 'cashHandovers/hd1'), count('dic', { status: 'ok', received: 80, diff: 0, cashierNote: '' })));
  });
  test('the cashier counts it once; an admin resolves a shortage', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'cashHandovers/h1'), ho('driver'));
    });
    await assertFails(updateDoc(doc(as('driver'), 'cashHandovers/h1'), count('driver')), 'not the driver');
    await assertFails(updateDoc(doc(as('rep'), 'cashHandovers/h1'), count('rep')));
    await assertFails(updateDoc(doc(as('cashier'), 'cashHandovers/h1'), count('admin')), 'in their own name');
    await assertFails(updateDoc(doc(as('cashier'), 'cashHandovers/h1'), count('cashier', { declared: 70 })), 'not the driver\'s figures');
    await assertFails(updateDoc(doc(as('cashier'), 'cashHandovers/h1'), count('cashier', { receivedDenoms: 'x' })), 'the cashier\'s count is a list');
    await assertSucceeds(updateDoc(doc(as('cashier'), 'cashHandovers/h1'), count('cashier', { receivedDenoms: [{ v: 50, c: 1 }], chequesReceived: true })));
    await assertFails(updateDoc(doc(as('cashier'), 'cashHandovers/h1'), count('cashier', { status: 'ok', received: 80, diff: 0 })), 'only once');
    const res = (u, extra = {}) => ({ status: 'resolved', resolution: 'salary', resolutionNote: 'Dec payroll', resolvedBy: u, resolvedByName: u, resolvedAt: 'z', ...extra });
    await assertFails(updateDoc(doc(as('cashier'), 'cashHandovers/h1'), res('cashier')), 'the cashier does not resolve');
    await assertFails(updateDoc(doc(as('admin'), 'cashHandovers/h1'), res('admin', { resolution: 'forgot' })));
    await assertSucceeds(updateDoc(doc(as('admin'), 'cashHandovers/h1'), res('admin')));
    await assertFails(deleteDoc(doc(as('admin'), 'cashHandovers/h1')));
  });
});

describe('payment slip photos (js/collect.js)', () => {
  const jpg = 'data:image/jpeg;base64,' + 'A'.repeat(300);
  const slip = (u, id, extra = {}) => ({ photo: jpg, colId: id, outletId: 'o1', zoneId: 'z1', by: u, byName: u, at: 'x', ...extra });
  test('the person who took the payment keeps the photo once; they and the office see it', async () => {
    await assertSucceeds(setDoc(doc(as('rep'), 'collectionSlips/COL-1'), slip('rep', 'COL-1')));
    await assertSucceeds(setDoc(doc(as('driver'), 'collectionSlips/COL-2'), slip('driver', 'COL-2')));
    await assertFails(setDoc(doc(as('rep'), 'collectionSlips/COL-3'), slip('driver', 'COL-3')), 'in their own name');
    await assertFails(setDoc(doc(as('rep'), 'collectionSlips/COL-4'), slip('rep', 'COL-X')), 'the id is the payment');
    await assertFails(setDoc(doc(as('rep'), 'collectionSlips/COL-5'), slip('rep', 'COL-5', { photo: 'data:text/html,' + 'A'.repeat(200) })), 'an image');
    await assertFails(setDoc(doc(as('rep'), 'collectionSlips/COL-6'), slip('rep', 'COL-6', { photo: 'data:image/jpeg;base64,' + 'A'.repeat(450001) })), 'not too large');
    await assertFails(setDoc(doc(as('rep'), 'collectionSlips/COL-7'), slip('rep', 'COL-7', { amount: 5 })), 'only the photo fields');
    await assertFails(setDoc(doc(as('lorry'), 'collectionSlips/COL-8'), slip('lorry', 'COL-8')), 'field staff and the office only');
    await assertFails(setDoc(doc(as('rep'), 'collectionSlips/COL-1'), slip('rep', 'COL-1')), 'kept once');
    await assertFails(deleteDoc(doc(as('admin'), 'collectionSlips/COL-1')));
    for (const u of ['rep', 'cashier', 'dic', 'admin', 'finance']) await assertSucceeds(getDoc(doc(as(u), 'collectionSlips/COL-1')), u);
    await assertFails(getDoc(doc(as('driver'), 'collectionSlips/COL-1')), 'someone else\'s');
    await assertFails(getDoc(doc(as('repZ2'), 'collectionSlips/COL-1')));
  });
});

describe('signed invoice copies (js/receipts.js)', () => {
  const jpg = 'data:image/jpeg;base64,' + 'A'.repeat(300);
  const meta = (u, extra = {}) => ({ orderId: 'ORD-9', orderDocId: 'd9', outletId: 'o1', outletName: 'Kedai A', total: 300, due: 300, missing: false,
    reason: '', by: u, byName: u, at: 'x', source: 'delivery', zoneId: 'z1', ...extra });
  const file = (u, extra = {}) => ({ photo: jpg, by: u, at: 'x', ...extra });
  const put = async (who, id, m, f) => {
    const db = as(who), b = writeBatch(db);
    b.set(doc(db, `signedInvoices/${id}`), m);
    if (f) b.set(doc(db, `signedInvoices/${id}/files/photo`), f);
    return b.commit();
  };
  test('the driver keeps the signed copy with its photo, once', async () => {
    await assertSucceeds(put('driver', 'd9', meta('driver'), file('driver')));
    await assertFails(put('driver', 'd8', { ...meta('driver'), orderDocId: 'd8' }), 'a photo with it, unless missing');
    await assertFails(put('driver', 'd7', { ...meta('driver'), orderDocId: 'd7', missing: true, reason: '' }), 'missing needs a reason');
    await assertSucceeds(put('driver', 'd6', { ...meta('driver'), orderDocId: 'd6', missing: true, reason: 'Customer has no chop with them' }));
    await assertFails(put('driver', 'd5', { ...meta('rep'), orderDocId: 'd5' }, file('driver')), 'in their own name');
    await assertFails(put('driver', 'd4', { ...meta('driver'), orderDocId: 'other' }, file('driver')), 'the id is the order');
    await assertFails(put('driver', 'd3', { ...meta('driver'), orderDocId: 'd3', photo: jpg }, file('driver')), 'the photo is not in the details');
    await assertFails(put('driver', 'd2', { ...meta('driver'), orderDocId: 'd2' }, file('driver', { photo: 'x' })), 'a real photo');
    await assertFails(put('driver', 'd1', { ...meta('driver'), orderDocId: 'd1' }, file('driver', { photo: 'data:image/jpeg;base64,' + 'A'.repeat(450001) })), 'not too large');
    await assertFails(put('rep', 'r1', { ...meta('rep'), orderDocId: 'r1' }, file('rep')), 'reps do not make them');
    await assertFails(updateDoc(doc(as('driver'), 'signedInvoices/d9'), { reason: 'x' }), 'never changed');
    await assertFails(setDoc(doc(as('driver'), 'signedInvoices/d9/files/photo'), file('driver')), 'the photo is kept once');
    await assertFails(deleteDoc(doc(as('admin'), 'signedInvoices/d9')));
  });
  test('who sees them: the office, the driver, the zone\'s reps', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'signedInvoices/s1'), meta('driver', { orderDocId: 's1' }));
      await setDoc(doc(ctx.firestore(), 'signedInvoices/s1/files/photo'), file('driver'));
    });
    for (const u of ['driver', 'rep', 'cashier', 'dic', 'admin', 'finance']) await assertSucceeds(getDoc(doc(as(u), 'signedInvoices/s1/files/photo')), u);
    await assertSucceeds(getDocs(query(collection(as('finance'), 'signedInvoices'), where('outletId', '==', 'o1'))));
    await assertFails(getDoc(doc(as('repZ2'), 'signedInvoices/s1')), 'another zone');
    await assertFails(getDoc(doc(as('repZ2'), 'signedInvoices/s1/files/photo')), 'another zone');
    await assertFails(getDoc(doc(as('lorry'), 'signedInvoices/s1')));
  });
  test('the order\'s rep and managers open them in the Sales App (also an ERP upload)', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      // An office upload from the ERP: no zone, the rep from the ERP order.
      await setDoc(doc(ctx.firestore(), 'signedInvoices/e1'), meta('finance', { orderDocId: 'e1', source: 'office', zoneId: null, repId: 'repZ2' }));
      await setDoc(doc(ctx.firestore(), 'signedInvoices/e1/files/photo'), file('finance'));
    });
    await assertSucceeds(getDoc(doc(as('repZ2'), 'signedInvoices/e1/files/photo')), 'the order\'s rep, any zone');
    await assertSucceeds(getDocs(query(collection(as('repZ2'), 'signedInvoices'), where('outletId', '==', 'o1'), where('repId', '==', 'repZ2'))), 'their own list');
    await assertFails(getDocs(query(collection(as('repZ2'), 'signedInvoices'), where('outletId', '==', 'o1'))), 'not everyone\'s');
    await assertFails(getDoc(doc(as('rep'), 'signedInvoices/e1')), 'another rep, no zone');
    for (const u of ['sub', 'hos', 'admin']) await assertSucceeds(getDoc(doc(as(u), 'signedInvoices/e1/files/photo')), u);
    await assertSucceeds(put('driver', 'r7', { ...meta('driver'), orderDocId: 'r7', repId: 'rep' }, file('driver')), 'the driver names the rep');
    await assertFails(put('driver', 'r6', { ...meta('driver'), orderDocId: 'r6', repId: 5 }, file('driver')), 'a text');
  });
  test('the office adds the photo the driver could not get', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'signedInvoices/m1'), meta('driver', { orderDocId: 'm1', missing: true, reason: 'Will sign at next visit' }));
    });
    const add = (u, extra = {}) => {
      const db = as(u), b = writeBatch(db);
      b.set(doc(db, 'signedInvoices/m1/files/photo'), file(u));
      b.update(doc(db, 'signedInvoices/m1'), { missing: false, addedBy: u, addedByName: u, addedAt: 'y', ...extra });
      return b.commit();
    };
    await assertFails(add('driver'), 'not the driver');
    await assertFails(add('finance', { reason: '' }), 'only the photo fields');
    await assertSucceeds(add('finance'));
    await assertSucceeds(put('cashier', 'o9', { ...meta('cashier'), orderDocId: 'o9', source: 'office' }, file('cashier')), 'a paper copy that came back');
  });
});

describe('stock take (js/stock-take.js)', () => {
  const seed = () => env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'stsb_users/store1'), { role: 'storeman', status: 'active' });
    await setDoc(doc(d, 'stsb_users/wm'), { role: 'warehouse_manager', status: 'active' });
  });
  const sheet = (u, extra = {}) => ({ no: 'ST-20261216-AB12', warehouseId: 'main', warehouseName: 'Main', scopeLabel: 'All items', blind: true,
    status: 'counting', lines: [{ invId: 'i1', name: 'A', book: null, counted: null }, { invId: 'i2', name: 'B', book: null, counted: null }],
    books: { i1: 30, i2: 0 }, costs: { i1: 10, i2: 4 }, createdBy: u, createdByName: u, createdAt: 'x', updatedAt: 'x', ...extra });
  const counted = [{ invId: 'i1', name: 'A', book: null, counted: 27 }, { invId: 'i2', name: 'B', book: null, counted: 5 }];
  test('the store team starts and counts; the book figures stay as they were', async () => {
    await seed();
    await assertSucceeds(setDoc(doc(as('store1'), 'stsb_stock_takes/t1'), sheet('store1')));
    await assertFails(setDoc(doc(as('store1'), 'stsb_stock_takes/t2'), sheet('wm')), 'in their own name');
    await assertFails(setDoc(doc(as('store1'), 'stsb_stock_takes/t3'), sheet('store1', { status: 'posted' })));
    await assertFails(setDoc(doc(as('rep'), 'stsb_stock_takes/t4'), sheet('rep')), 'not reps');
    await assertSucceeds(updateDoc(doc(as('store1'), 'stsb_stock_takes/t1'), { lines: counted, updatedAt: 'y', updatedBy: 'store1', updatedByName: 's' }));
    await assertFails(updateDoc(doc(as('store1'), 'stsb_stock_takes/t1'), { books: { i1: 27, i2: 5 } }), 'not the book figures');
    await assertFails(updateDoc(doc(as('store1'), 'stsb_stock_takes/t1'), { lines: counted.slice(0, 1) }), 'not dropping lines');
    await assertFails(updateDoc(doc(as('store1'), 'stsb_stock_takes/t1'), { status: 'posted', postedBy: 'store1' }), 'a storeman never posts');
    await assertSucceeds(updateDoc(doc(as('store1'), 'stsb_stock_takes/t1'), { status: 'submitted', submittedBy: 'store1', submittedByName: 's', submittedAt: 'z' }));
    await assertFails(updateDoc(doc(as('store1'), 'stsb_stock_takes/t1'), { lines: counted }), 'no changes after submitting');
    await assertSucceeds(getDoc(doc(as('store1'), 'stsb_stock_takes/t1')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_stock_takes/t1')));
  });
  test('the warehouse manager reviews: recount, post or cancel', async () => {
    await seed();
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'stsb_stock_takes/t1'), sheet('store1', { status: 'submitted', lines: counted }));
    });
    await assertFails(updateDoc(doc(as('wm'), 'stsb_stock_takes/t1'), { status: 'posted', postedBy: 'store1' }), 'in their own name');
    await assertFails(updateDoc(doc(as('wm'), 'stsb_stock_takes/t1'), { status: 'posted', postedBy: 'wm', books: {} }), 'not the book figures');
    await assertSucceeds(updateDoc(doc(as('wm'), 'stsb_stock_takes/t1'), { status: 'counting', lines: counted, updatedAt: 'y', updatedBy: 'wm', updatedByName: 'w' }));
    await assertSucceeds(updateDoc(doc(as('store1'), 'stsb_stock_takes/t1'), { status: 'submitted', submittedBy: 'store1' }));
    await assertSucceeds(updateDoc(doc(as('wm'), 'stsb_stock_takes/t1'), { status: 'posted', postedBy: 'wm', postedByName: 'w', postedAt: 'p',
      postedInvIds: ['i1', 'i2'], requestCount: 2, postError: '', result: { differences: 2 } }));
    await assertFails(updateDoc(doc(as('wm'), 'stsb_stock_takes/t1'), { status: 'cancelled' }), 'posted is final');
    await assertFails(deleteDoc(doc(as('wm'), 'stsb_stock_takes/t1')));
    // the adjustments themselves go through stock requests
    await assertSucceeds(setDoc(doc(as('wm'), 'stsb_stock_requests/r1'), { type: 'adjust_out', invId: 'i1', qty: 3, warehouseId: 'main',
      reason: 'Stock take ST-20261216-AB12: counted 27, book 30', stockTakeId: 't1', status: 'requested', requestedBy: 'wm' }));
  });
});

describe('route requests (js/orders.js, js/route-access.js)', () => {
  const rq = (u, extra = {}) => ({ repId: u, repName: u, zoneId: 'z1', date: '2026-12-17', routeId: 'west', routeName: 'West',
    outletIds: [], outletNames: [], reason: 'Covering for Bob', status: 'pending', at: 'x', ...extra });
  const decide = (u, extra = {}) => ({ status: 'approved', decidedBy: u, decidedByName: u, decidedAt: 'y', ...extra });
  test('a rep asks for themselves only, pending', async () => {
    await assertSucceeds(setDoc(doc(as('rep'), 'routeRequests/r1'), rq('rep')));
    await assertSucceeds(setDoc(doc(as('rep'), 'routeRequests/r2'), rq('rep', { routeId: '', outletIds: ['o1', 'o2'], outletNames: ['A', 'B'] })));
    await assertFails(setDoc(doc(as('rep'), 'routeRequests/r3'), rq('rep2')), 'not for someone else');
    await assertFails(setDoc(doc(as('rep'), 'routeRequests/r4'), rq('rep', { status: 'approved' })), 'not already approved');
    await assertFails(setDoc(doc(as('rep'), 'routeRequests/r5'), rq('rep', { routeId: '', outletIds: [] })), 'a route or outlets');
    await assertFails(setDoc(doc(as('rep'), 'routeRequests/r6'), rq('rep', { reason: '' })), 'a reason');
    await assertFails(setDoc(doc(as('rep'), 'routeRequests/r7'), rq('rep', { decidedBy: 'rep' })), 'not the admin\'s fields');
    await assertFails(setDoc(doc(as('rep'), 'routeRequests/r8'), rq('rep', { outletIds: Array(31).fill('o') })));
    await assertFails(setDoc(doc(as('driver'), 'routeRequests/r9'), rq('driver')), 'sales reps only');
    await assertSucceeds(getDoc(doc(as('rep'), 'routeRequests/r1')));
    await assertFails(getDoc(doc(as('rep2'), 'routeRequests/r1')));
    await assertSucceeds(getDocs(query(collection(as('rep'), 'routeRequests'), where('repId', '==', 'rep'), where('date', '==', '2026-12-17'))));
  });
  test('admins and managers approve or decline, once', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'routeRequests/r1'), rq('rep')); });
    await assertFails(updateDoc(doc(as('rep'), 'routeRequests/r1'), decide('rep')), 'not the rep');
    await assertFails(updateDoc(doc(as('sub'), 'routeRequests/r1'), decide('admin')), 'in their own name');
    await assertFails(updateDoc(doc(as('sub'), 'routeRequests/r1'), decide('sub', { routeId: 'east' })), 'not what was asked');
    await assertSucceeds(getDocs(query(collection(as('sub'), 'routeRequests'), where('status', '==', 'pending'))));
    await assertSucceeds(updateDoc(doc(as('sub'), 'routeRequests/r1'), decide('sub')));
    await assertFails(updateDoc(doc(as('admin'), 'routeRequests/r1'), decide('admin', { status: 'rejected', note: 'no' })), 'only once');
  });
});

describe('collections audit: no double posting, no silent edits, voids with reason and approval', () => {
  const pay = (extra = {}) => ({ id: 'COL-1', outletId: 'out1', amount: 50, mode: 'Cash', date: '2026-12-17', createdBy: 'rep', zoneId: 'z1', ...extra });
  const vr = (by, extra = {}) => ({ status: 'pending', reason: 'Entered twice', by, byName: by, at: '2026-12-17T10:00:00Z', ...extra });
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'collections/k1'), pay());
      await setDoc(doc(d, 'zones/z1/collections/k1'), pay());
      await setDoc(doc(d, 'stsb_collections/w1'), { status: 'pending_erp', amount: 50, outletId: 'out1', submittedBy: 'rep' });
      await setDoc(doc(d, 'stsb_collections/d1'), { status: 'pending_erp', amount: 50, outletId: 'out1', submittedBy: 'rep', dupOf: ['w1'], dupWhy: ['same amount, method and day'] });
      await setDoc(doc(d, 'stsb_collections/a1'), { status: 'accepted', amount: 80, outletId: 'out1', submittedBy: 'rep', acceptedBy: 'cashier' });
    });
  });
  test('Sales App: recorded once, money never edited, never deleted; the ERP decision is the server\'s', async () => {
    await assertFails(setDoc(doc(as('rep'), 'collections/k2'), pay({ erpStatus: 'accepted' })), 'cannot arrive accepted');
    await assertSucceeds(setDoc(doc(as('rep'), 'collections/k2'), pay()));
    await assertFails(updateDoc(doc(as('owner'), 'collections/k1'), { amount: 5 }), 'no one edits the amount');
    await assertFails(updateDoc(doc(as('admin'), 'zones/z1/collections/k1'), { date: '2026-12-01' }), 'or the date');
    await assertFails(updateDoc(doc(as('owner'), 'collections/k1'), { erpStatus: 'void' }), 'the ERP decision is the server\'s');
    await assertSucceeds(updateDoc(doc(as('owner'), 'collections/k1'), { notes: 'called the shop' }), 'notes are fine');
    await assertFails(deleteDoc(doc(as('owner'), 'collections/k1')), 'never deleted');
    await assertFails(deleteDoc(doc(as('admin'), 'zones/z1/collections/k1')));
  });
  test('Sales App: the person who recorded it, or an admin, asks to void it with a reason', async () => {
    await assertFails(updateDoc(doc(as('rep'), 'collections/k1'), { voidRequest: vr('rep', { reason: '' }) }), 'a reason');
    await assertFails(updateDoc(doc(as('rep'), 'collections/k1'), { voidRequest: vr('admin') }), 'in their own name');
    await assertFails(updateDoc(doc(as('rep2'), 'collections/k1'), { voidRequest: vr('rep2') }), 'not someone else\'s payment');
    await assertSucceeds(updateDoc(doc(as('rep'), 'collections/k1'), { voidRequest: vr('rep') }));
    await assertSucceeds(updateDoc(doc(as('rep'), 'zones/z1/collections/k1'), { voidRequest: vr('rep') }));
    await assertFails(updateDoc(doc(as('admin'), 'collections/k1'), { voidRequest: vr('admin') }), 'one request at a time');
  });
  test('ERP: recorded waiting; rejected only with a reason; a possible duplicate is accepted only when cleared', async () => {
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_collections/w1'), { status: 'rejected', rejectedAt: 'now', rejectedBy: 'cashier' }), 'a reason');
    await assertSucceeds(updateDoc(doc(as('cashier'), 'stsb_collections/w1'), { status: 'rejected', rejectedAt: 'now', rejectedBy: 'cashier', rejectReason: 'Not received' }));
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_collections/d1'), { status: 'accepted', acceptedAt: 'now', acceptedBy: 'cashier' }), 'flagged as a duplicate');
    await assertSucceeds(updateDoc(doc(as('cashier'), 'stsb_collections/d1'), { status: 'accepted', acceptedAt: 'now', acceptedBy: 'cashier', dupClearedBy: 'cashier', dupClearedAt: 'now' }));
    await assertFails(setDoc(doc(as('finance'), 'stsb_collections/n1'), { status: 'pending_erp', amount: 1, submittedBy: 'finance', dupCheckedAt: 'x' }), 'the server checks for duplicates');
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_collections/w1')), 'nothing is deleted');
  });
  test('ERP: accepted money is locked; Finance asks to void, an ERP admin decides', async () => {
    await assertFails(updateDoc(doc(as('owner'), 'stsb_collections/a1'), { amount: 8 }), 'no edits after acceptance, not even the owner');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_collections/a1'), { status: 'void' }), 'not straight to void');
    await assertFails(updateDoc(doc(as('cashier'), 'stsb_collections/a1'), { voidRequest: vr('cashier'), updatedAt: 'now' }), 'cashiers do not ask');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_collections/a1'), { voidRequest: vr('finance'), updatedAt: 'now' }));
    const decided = (status) => ({ ...vr('finance'), status, decidedBy: 'owner', decidedByName: 'owner', decidedAt: 'now' });
    await assertFails(updateDoc(doc(as('finance'), 'stsb_collections/a1'), { status: 'void', voidRequest: { ...decided('approved'), decidedBy: 'finance' }, voidReason: 'Entered twice', voidedAt: 'now', voidedBy: 'finance' }), 'Finance cannot approve');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_collections/a1'), { status: 'void', voidRequest: decided('approved'), voidReason: 'other reason', voidedAt: 'now', voidedBy: 'owner' }), 'the reason asked for');
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_collections/a1'), { status: 'void', voidRequest: decided('approved'), voidReason: 'Entered twice', voidedAt: 'now', voidedBy: 'owner' }));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_collections/a1'), { status: 'accepted' }), 'a void stays void');
  });
});

describe('bad-debt write-offs: a reason, asked by Finance, approved by an ERP admin, never deleted', () => {
  const ask = (by, extra = {}) => ({ outletId: 'out1', customer: 'Kedai A', amount: 120, reason: 'Shop closed, owner gone', status: 'pending',
    requestedBy: by, requestedByName: by, requestedAt: '2026-12-17T10:00:00Z', atRole: by === 'finance' ? 'head_of_accounts' : 'finance', steps: [], ...extra });
  const decide = (status, by, extra = {}) => ({ status, decidedBy: by, decidedByName: by, decidedAt: 'now', ...extra });
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_writeoffs/p1'), ask('finance'));
      await setDoc(doc(d, 'stsb_writeoffs/p2'), ask('sa'));
      await setDoc(doc(d, 'stsb_writeoffs/p3'), ask('owner'));
      await setDoc(doc(d, 'stsb_writeoffs/ok'), { ...ask('finance'), ...decide('approved', 'owner'), appliedAt: 't' });
      await setDoc(doc(d, 'outlets/out1'), { name: 'Kedai A', createdBy: 'rep', zoneId: 'z1' });
      await setDoc(doc(d, 'zones/z1/outlets/out1'), { name: 'Kedai A', createdBy: 'rep', zoneId: 'z1' });
    });
  });
  test('asking: Finance or an ERP admin, in their own name, with an amount and a reason', async () => {
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_writeoffs/n1'), ask('finance')));
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_writeoffs/n2'), ask('owner', { invoiceId: 'inv1', invoiceNo: 'INV-1', outletId: '' })));
    await assertFails(setDoc(doc(as('cashier'), 'stsb_writeoffs/n3'), ask('cashier')), 'not cashiers');
    await assertFails(setDoc(doc(as('admin'), 'stsb_writeoffs/n3'), ask('admin')), 'not Sales App admins');
    await assertFails(setDoc(doc(as('finance'), 'stsb_writeoffs/n3'), ask('owner')), 'in their own name');
    await assertFails(setDoc(doc(as('finance'), 'stsb_writeoffs/n3'), ask('finance', { reason: '' })), 'a reason');
    await assertFails(setDoc(doc(as('finance'), 'stsb_writeoffs/n3'), ask('finance', { amount: 0 })), 'an amount');
    await assertFails(setDoc(doc(as('finance'), 'stsb_writeoffs/n3'), ask('finance', { outletId: '' })), 'a customer or an invoice');
    await assertFails(setDoc(doc(as('finance'), 'stsb_writeoffs/n3'), ask('finance', { status: 'approved' })), 'not approved already');
    await assertFails(setDoc(doc(as('finance'), 'stsb_writeoffs/n3'), ask('finance', { appliedAt: 'x' })), 'the server applies it');
    await assertFails(setDoc(doc(as('finance'), 'stsb_writeoffs/n3'), ask('finance', { atRole: 'director' })), 'starts right above them');
    await assertFails(getDoc(doc(as('rep'), 'stsb_writeoffs/p1')), 'not for the field');
  });
  test('deciding: an ERP admin, not the person who asked (except the owner); turning down needs a note', async () => {
    await assertFails(updateDoc(doc(as('finance'), 'stsb_writeoffs/p1'), decide('approved', 'finance')), 'Finance cannot approve');
    await assertFails(updateDoc(doc(as('sa'), 'stsb_writeoffs/p2'), decide('approved', 'sa')), 'not their own request');
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_writeoffs/p3'), decide('approved', 'owner')), 'the owner has nobody above them');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_writeoffs/p1'), decide('approved', 'finance')), 'in their own name');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_writeoffs/p1'), decide('approved', 'owner', { amount: 1000 })), 'the amount stays');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_writeoffs/p1'), decide('approved', 'owner', { appliedAt: 'x' })), 'the server applies it');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_writeoffs/p2'), decide('rejected', 'owner')), 'turning down needs a note');
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_writeoffs/p2'), decide('rejected', 'owner', { decisionNote: 'Try a payment plan first' })));
    await assertSucceeds(updateDoc(doc(as('sa'), 'stsb_writeoffs/p1'), decide('approved', 'sa')));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_writeoffs/p1')), 'never deleted');
  });
  test('reversing an approved write-off: an ERP admin, with a reason', async () => {
    const rev = (by, extra = {}) => ({ status: 'reversed', reversedBy: by, reversedByName: by, reversedAt: 'now', ...extra });
    await assertFails(updateDoc(doc(as('finance'), 'stsb_writeoffs/ok'), rev('finance', { reverseReason: 'Paid after all' })), 'not Finance');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_writeoffs/ok'), rev('owner')), 'a reason');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_writeoffs/ok'), { status: 'pending' }), 'not back to waiting');
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_writeoffs/ok'), rev('owner', { reverseReason: 'Paid after all' })));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_writeoffs/ok'), { status: 'approved' }), 'a reversal stays');
  });
  test('the outlet\'s written-off total is the server\'s', async () => {
    await assertFails(updateDoc(doc(as('rep'), 'outlets/out1'), { writtenOff: 500 }), 'a rep cannot clear a debt');
    await assertFails(updateDoc(doc(as('owner'), 'outlets/out1'), { writtenOff: 500 }), 'nor an admin');
    await assertFails(updateDoc(doc(as('admin'), 'zones/z1/outlets/out1'), { writtenOff: 500 }), 'nor in the zone copy');
    await assertFails(setDoc(doc(as('rep'), 'outlets/out9'), { name: 'New', createdBy: 'rep', zoneId: 'z1', writtenOff: 50 }), 'nor on a new outlet');
    await assertSucceeds(updateDoc(doc(as('rep'), 'outlets/out1'), { phone: '0123' }), 'other outlet edits are fine');
    await assertSucceeds(updateDoc(doc(as('admin'), 'zones/z1/outlets/out1'), { phone: '0123' }));
    await assertSucceeds(deleteDoc(doc(as('admin'), 'zones/z1/outlets/out1')), 'zone admins still delete zone outlets');
  });
});

describe('SST report: Finance asks, the server works it out', () => {
  const ask = (by) => ({ period: '2026-01_2026-02', refreshAt: '2026-12-17T10:00:00Z', refreshBy: by });
  test('Finance can ask and read; nobody writes the report or deletes it', async () => {
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_tax_reports/2026-01_2026-02'), ask('finance')));
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_tax_reports/2026-01_2026-02')));
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_tax_reports/2026-01_2026-02'), { refreshAt: 'later', refreshBy: 'owner' }));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_tax_reports/2026-01_2026-02'), { refreshAt: 'x', refreshBy: 'finance', report: { totals: { tax: 0 } } }), 'the report is the server\'s');
    await assertFails(setDoc(doc(as('finance'), 'stsb_tax_reports/2026-03_2026-04'), ask('owner')), 'in their own name');
    await assertFails(setDoc(doc(as('finance'), 'stsb_tax_reports/bad'), ask('finance')), 'a period id');
    await assertFails(setDoc(doc(as('cashier'), 'stsb_tax_reports/2026-05_2026-06'), ask('cashier')), 'not cashiers');
    await assertFails(getDoc(doc(as('rep'), 'stsb_tax_reports/2026-01_2026-02')), 'not the field');
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_tax_reports/2026-01_2026-02')), 'never deleted');
  });
});

describe('POS books: written by the server, read by Finance', () => {
  test('Finance reads the day; nobody writes it, not the field', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'stsb_pos_books/2026-12-17'), { date: '2026-12-17', lines: [] }); });
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_pos_books/2026-12-17')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_pos_books/2026-12-17')), 'not the field');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_pos_books/2026-12-17'), { lines: [{ account: 1000, debit: 1, credit: 0 }] }), 'the journal is the server\'s');
    await assertFails(setDoc(doc(as('finance'), 'stsb_pos_books/2026-12-18'), { date: '2026-12-18', lines: [] }));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_pos_books/2026-12-17')));
  });
});

describe('fixed assets: Finance records, the server depreciates, never deleted', () => {
  const asset = (by, extra = {}) => ({ name: 'Van WXX 1', category: 'vehicle', cost: 60000, residual: 6000, purchaseDate: '2026-01-15', lifeMonths: 60, fundedBy: 'bank',
    status: 'active', createdBy: by, createdByName: by, createdAt: 'now', ...extra });
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_assets/new'), asset('finance'));
      await setDoc(doc(d, 'stsb_assets/old'), asset('finance', { lastDepMonth: '2026-11', accumulated: 9900, bookValue: 50100 }));
      await setDoc(doc(d, 'stsb_asset_depreciation/old_2026-11'), { assetId: 'old', month: '2026-11', amount: 900 });
    });
  });
  test('adding and editing', async () => {
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_assets/a1'), asset('finance')));
    await assertFails(setDoc(doc(as('finance'), 'stsb_assets/a2'), asset('owner')), 'in their own name');
    await assertFails(setDoc(doc(as('finance'), 'stsb_assets/a2'), asset('finance', { accumulated: 100 })), 'depreciation is the server\'s');
    await assertFails(setDoc(doc(as('finance'), 'stsb_assets/a2'), asset('finance', { lifeMonths: 0 })), 'a life');
    await assertFails(setDoc(doc(as('cashier'), 'stsb_assets/a2'), asset('cashier')), 'not cashiers');
    await assertFails(getDoc(doc(as('rep'), 'stsb_assets/new')), 'not the field');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_assets/new'), { cost: 55000, updatedBy: 'finance', updatedAt: 'now' }), 'before any depreciation');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_assets/old'), { cost: 55000, updatedBy: 'finance', updatedAt: 'now' }), 'the cost is fixed once posted');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_assets/old'), { location: 'Ipoh', updatedBy: 'finance', updatedAt: 'now' }));
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_assets/old'), { heldBy: 'rep', heldByName: 'Rep', updatedBy: 'finance', updatedAt: 'now' }), 'who holds it');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_assets/old'), { accumulated: 0, updatedBy: 'finance', updatedAt: 'now' }));
  });
  test('disposing, voiding, never deleting; depreciation is server-only', async () => {
    const dis = (extra = {}) => ({ status: 'disposed', disposedOn: '2026-12-01', disposalProceeds: 40000, disposalMethod: 'bank', disposalReason: 'Sold', disposedBy: 'finance', disposedByName: 'f', disposedAt: 'now', ...extra });
    await assertFails(updateDoc(doc(as('finance'), 'stsb_assets/old'), dis({ disposalReason: '' })), 'a reason');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_assets/old'), dis()));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_assets/old'), { status: 'active' }), 'a disposal stays');
    const voided = { status: 'void', voidReason: 'Entered twice', voidedBy: 'finance', voidedAt: 'now' };
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_assets/new'), voided));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_assets/new')), 'never deleted');
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_asset_depreciation/old_2026-11')));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_asset_depreciation/old_2026-11'), { amount: 0 }), 'server only');
  });
  test('Finance reads HQ orders for supplier prices', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'stsb_hq_orders/h1'), { supplier: 'A', status: 'received' }));
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_hq_orders/h1')));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_hq_orders/h1'), { status: 'cancelled' }), 'read only');
  });
});

describe('roles and the Approval Rules: chain of command (stsb_config/approvals)', () => {
  const rules = (cfg) => env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'stsb_config/approvals'), cfg));
  const pend = (by, atRole, extra = {}) => ({ status: 'pending', requestedBy: by, requestedByName: by, requestedAt: 'now', atRole, steps: [], ...extra });
  const bill = (total, extra = {}) => ({ billNo: 'B1', supplierId: 's1', supplierName: 'S', total, status: 'unpaid', paidAmount: 0, returnedAmount: 0, balance: total, createdBy: 'x', createdAt: 'now', ...extra });
  const decide = (by, ok, note = '') => ({ 'approval.status': ok ? 'approved' : 'rejected', 'approval.decidedBy': by, 'approval.decidedByName': by, 'approval.decidedAt': 'now', 'approval.note': note });
  const step = (role, by) => ({ role, by, name: by, at: 'now' });
  const passUp = (to, steps) => ({ 'approval.atRole': to, 'approval.steps': steps });

  test('no limits set: Finance posts at once; an Accounts Assistant\'s entries wait for Finance (not skipped to the Head of Accounts)', async () => {
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_purchase_invoices/f1'), bill(90000)));
    await assertSucceeds(setDoc(doc(as('hoa'), 'stsb_purchase_invoices/h1'), bill(90000)));
    await assertFails(setDoc(doc(as('aa'), 'stsb_purchase_invoices/a1'), bill(10)), 'an assistant never posts at once');
    await assertFails(setDoc(doc(as('aa'), 'stsb_purchase_invoices/a1'), bill(10, { approval: pend('hoa', 'finance') })), 'asked in their own name');
    await assertFails(setDoc(doc(as('aa'), 'stsb_purchase_invoices/a1'), bill(10, { approval: pend('aa', 'head_of_accounts') })), 'starts right above them');
    await assertSucceeds(setDoc(doc(as('aa'), 'stsb_purchase_invoices/a1'), bill(10, { approval: pend('aa', 'finance') })));
    await assertFails(updateDoc(doc(as('aa'), 'stsb_purchase_invoices/a1'), decide('aa', true)), 'not their own');
    await assertFails(updateDoc(doc(as('aa2'), 'stsb_purchase_invoices/a1'), decide('aa2', true)), 'an assistant does not approve');
    await assertFails(updateDoc(doc(as('hoa'), 'stsb_purchase_invoices/a1'), decide('hoa', true)), 'it waits for Finance, not the Head of Accounts');
    await assertFails(updateDoc(doc(as('director'), 'stsb_purchase_invoices/a1'), decide('director', true)), 'not their step');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/a1'), decide('hoa', true)), 'decided in their own name');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/a1'), decide('finance', true)));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/a1'), decide('finance', false, 'no')), 'decided once');
    await assertFails(updateDoc(doc(as('aa'), 'stsb_purchase_invoices/a1'), { total: 99 }), 'an assistant does not change an approved bill');
  });

  test('limits: RM 30,000 from an Accounts Assistant climbs Finance → Head of Accounts → Director, one step at a time', async () => {
    await rules({ supplier_bill: { limits: { finance: 5000, head_of_accounts: 20000, director: -1 } } });
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_purchase_invoices/s'), bill(500)), 'within Finance\'s limit');
    await assertFails(setDoc(doc(as('finance'), 'stsb_purchase_invoices/b'), bill(9000)), 'over Finance\'s limit');
    await assertFails(setDoc(doc(as('finance'), 'stsb_purchase_invoices/b'), bill(9000, { approval: pend('finance', 'director') })), 'no skipping the Head of Accounts');
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_purchase_invoices/b'), bill(9000, { approval: pend('finance', 'head_of_accounts') })));
    await assertSucceeds(updateDoc(doc(as('hoa'), 'stsb_purchase_invoices/b'), decide('hoa', true)), 'within the Head of Accounts\' limit: final');
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_purchase_invoices/o'), bill(50000)), 'the owner has no limit');

    await assertSucceeds(setDoc(doc(as('aa'), 'stsb_purchase_invoices/big'), bill(30000, { approval: pend('aa', 'finance') })));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/big'), decide('finance', true)), 'over Finance\'s limit: cannot be final');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/big'), passUp('director', [step('finance', 'finance')])), 'passes to the next role only');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/big'), passUp('head_of_accounts', [step('finance', 'hoa')])), 'the step in their own name');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/big'), passUp('head_of_accounts', [step('finance', 'finance')])));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/big'), passUp('director', [step('finance', 'finance'), step('head_of_accounts', 'finance')])), 'no longer Finance\'s step');
    await assertFails(updateDoc(doc(as('director'), 'stsb_purchase_invoices/big'), decide('director', true)), 'not the Director\'s step yet');
    await assertFails(updateDoc(doc(as('hoa'), 'stsb_purchase_invoices/big'), passUp('director', [step('head_of_accounts', 'hoa')])), 'earlier steps are kept');
    await assertSucceeds(updateDoc(doc(as('hoa'), 'stsb_purchase_invoices/big'), passUp('director', [step('finance', 'finance'), step('head_of_accounts', 'hoa')])));
    await assertFails(updateDoc(doc(as('director'), 'stsb_purchase_invoices/big'), decide('director', false)), 'turning down needs a note');
    await assertSucceeds(updateDoc(doc(as('director'), 'stsb_purchase_invoices/big'), decide('director', true)));

    await assertSucceeds(setDoc(doc(as('aa'), 'stsb_purchase_invoices/no'), bill(30000, { approval: pend('aa', 'finance') })));
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/no'), { ...decide('finance', false, 'Wrong price'), status: 'void' }), 'a no at any step ends it');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/s'), { total: 9000, balance: 9000 }), 'raised over the limit');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/s'), { total: 800, balance: 800 }));
  });

  test('the owner and ERP super admins decide at any step; asked before the chain: any approver, once', async () => {
    await rules({ supplier_bill: { limits: { finance: 0, head_of_accounts: 0, director: 0 } } });
    await assertSucceeds(setDoc(doc(as('aa'), 'stsb_purchase_invoices/x1'), bill(100, { approval: pend('aa', 'finance') })));
    await assertSucceeds(updateDoc(doc(as('sa'), 'stsb_purchase_invoices/x1'), decide('sa', true)));
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'stsb_purchase_invoices/old'),
      bill(100, { approval: { status: 'pending', requestedBy: 'aa', requestedByName: 'aa', requestedAt: 'now' } })));
    await assertFails(updateDoc(doc(as('aa2'), 'stsb_purchase_invoices/old'), decide('aa2', true)));
    await assertSucceeds(updateDoc(doc(as('hoa'), 'stsb_purchase_invoices/old'), decide('hoa', true)), 'waiting from before the chain: still valid');
  });

  test('payments to suppliers, expenses and journals follow the same chain', async () => {
    await rules({ supplier_payment: { limits: { finance: 0, head_of_accounts: 0, director: -1 } }, expense: { limits: { finance: 100, head_of_accounts: -1 } },
      journal: { limits: { finance: 0, head_of_accounts: -1 } } });
    const pay = (extra = {}) => ({ supplierId: 's1', supplierName: 'S', amount: 300, method: 'transfer', allocations: [], unapplied: 0, createdBy: 'finance', ...extra });
    await assertFails(setDoc(doc(as('finance'), 'stsb_supplier_payments/p1'), pay()), 'over Finance\'s limit');
    await assertFails(setDoc(doc(as('finance'), 'stsb_supplier_payments/p1'), pay({ approval: pend('finance', 'head_of_accounts'), allocations: [{ billId: 'b', amount: 300 }] })), 'spread only once approved');
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_supplier_payments/p1'), pay({ approval: pend('finance', 'head_of_accounts') })));
    await assertFails(updateDoc(doc(as('hoa'), 'stsb_supplier_payments/p1'), decide('hoa', true)), 'the Head of Accounts\' limit is 0');
    await assertSucceeds(updateDoc(doc(as('hoa'), 'stsb_supplier_payments/p1'), passUp('director', [step('head_of_accounts', 'hoa')])));
    await assertFails(updateDoc(doc(as('director'), 'stsb_supplier_payments/p1'), { ...decide('director', true), unapplied: 300 }), 'only the decision');
    await assertSucceeds(updateDoc(doc(as('director'), 'stsb_supplier_payments/p1'), decide('director', true)));
    const exp = (amount, extra = {}) => ({ date: '2026-12-18', amount, account: 6900, status: 'posted', createdBy: 'x', ...extra });
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_expenses/e1'), exp(50)));
    await assertFails(setDoc(doc(as('finance'), 'stsb_expenses/e2'), exp(500)));
    await assertSucceeds(setDoc(doc(as('hoa'), 'stsb_expenses/e2'), exp(500)), 'within their own limit');
    await assertSucceeds(setDoc(doc(as('aa'), 'stsb_expenses/e3'), exp(50, { approval: pend('aa', 'finance') })));
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_expenses/e3'), { ...decide('finance', false, 'No receipt'), status: 'void' }));
    const jr = (total, extra = {}) => ({ date: '2026-12-18', ref: '', memo: 'x', lines: [{ account: 1010, debit: total, credit: 0 }, { account: 1000, debit: 0, credit: total }], total, createdBy: 'finance', createdByName: 'f', createdAt: 'now', ...extra });
    const { total, ...noTotal } = jr(10);
    await assertFails(setDoc(doc(as('owner'), 'stsb_journal_requests/j0'), { ...noTotal, createdBy: 'owner' }), 'the total is needed');
    await assertFails(setDoc(doc(as('finance'), 'stsb_journal_requests/j1'), jr(10)), 'over Finance\'s limit');
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_journal_requests/j1'), jr(10, { approval: pend('finance', 'head_of_accounts') })));
    await assertSucceeds(updateDoc(doc(as('hoa'), 'stsb_journal_requests/j1'), decide('hoa', true)));
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'stsb_journal_requests/j2'), jr(10, { approval: pend('finance', 'head_of_accounts'), status: 'refused' })));
    await assertFails(updateDoc(doc(as('hoa'), 'stsb_journal_requests/j2'), decide('hoa', true)), 'refused by the server');
  });

  test('the Director sees the books and decides at their step; write-offs climb to the owner by default', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_journal/j1'), { date: '2026-12-18', lines: [] });
      await setDoc(doc(d, 'stsb_invoices/i1'), { total: 10 });
      await setDoc(doc(d, 'stsb_config/whatsapp'), { token: 'secret' });
      await setDoc(doc(d, 'stsb_writeoffs/w1'), { status: 'pending', amount: 50, requestedBy: 'finance', customer: 'A', reason: 'Closed', atRole: 'head_of_accounts', steps: [] });
    });
    for (const p of ['stsb_journal/j1', 'stsb_invoices/i1', 'stsb_orders/e1', 'stsb_config/approvals', 'stsb_writeoffs/w1']) await assertSucceeds(getDoc(doc(as('director'), p)), p);
    await assertFails(getDoc(doc(as('director'), 'stsb_config/whatsapp')), 'not the settings with keys');
    await assertFails(setDoc(doc(as('director'), 'stsb_purchase_invoices/x'), bill(10)), 'enters nothing');
    await assertFails(updateDoc(doc(as('director'), 'stsb_invoices/i1'), { total: 1 }));
    const wo = (by) => ({ status: 'approved', decidedBy: by, decidedByName: by, decidedAt: 'now' });
    await assertFails(updateDoc(doc(as('director'), 'stsb_writeoffs/w1'), wo('director')), 'waits for the Head of Accounts');
    await assertFails(updateDoc(doc(as('hoa'), 'stsb_writeoffs/w1'), wo('hoa')), 'no limit set: the Head of Accounts passes it up');
    await assertSucceeds(updateDoc(doc(as('hoa'), 'stsb_writeoffs/w1'), { atRole: 'director', steps: [step('head_of_accounts', 'hoa')] }));
    await assertFails(updateDoc(doc(as('director'), 'stsb_writeoffs/w1'), wo('director')), 'the Director passes it up too');
    await assertSucceeds(updateDoc(doc(as('director'), 'stsb_writeoffs/w1'), { atRole: 'super_admin', steps: [step('head_of_accounts', 'hoa'), step('director', 'director')] }));
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_writeoffs/w1'), wo('owner')));
    await assertFails(updateDoc(doc(as('director'), 'stsb_writeoffs/w1'), { status: 'reversed', reversedBy: 'director', reversedByName: 'd', reversedAt: 'now', reverseReason: 'Paid' }), 'reversing stays with ERP admins');
    const ask = (by, atRole) => ({ outletId: 'o1', customer: 'A', amount: 20, reason: 'Shop closed', status: 'pending', requestedBy: by, requestedByName: by, requestedAt: 'now', atRole, steps: [] });
    await assertFails(setDoc(doc(as('aa'), 'stsb_writeoffs/w2'), ask('aa', 'head_of_accounts')), 'an assistant\'s starts with Finance');
    await assertSucceeds(setDoc(doc(as('aa'), 'stsb_writeoffs/w2'), ask('aa', 'finance')));
  });

  test('Head of Sales: discounts at their step of the sales chain; not the books', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_orders/d1'), { repId: 'rep', total: 900, discount: 80, discountStatus: 'pending', status: 'pending_discount', discountAtRole: 'head_of_sales', discountSteps: [] });
      await setDoc(doc(d, 'stsb_orders/d2'), { repId: 'rep', total: 900, discount: 800, discountStatus: 'pending', status: 'pending_discount', discountAtRole: 'head_of_sales', discountSteps: [] });
      await setDoc(doc(d, 'stsb_journal/j1'), { date: '2026-12-18', lines: [] });
    });
    await assertSucceeds(getDoc(doc(as('hos'), 'stsb_orders/e1')));
    await assertFails(getDoc(doc(as('hos'), 'stsb_journal/j1')), 'not the books');
    const ok = { discountStatus: 'approved', status: 'processing', discountReviewedBy: 'hos', discountReviewedByName: 'Siti', discountReviewedAt: 'now', discountComment: '' };
    await rules({ discount: { limits: { sub_admin: 50, head_of_sales: 100, director: -1 } } });
    await assertFails(updateDoc(doc(as('director'), 'stsb_orders/d1'), { ...ok, discountReviewedBy: 'director' }), 'waits for the Head of Sales');
    await assertFails(updateDoc(doc(as('hos'), 'stsb_orders/d1'), { ...ok, total: 1 }), 'only the decision');
    await assertFails(updateDoc(doc(as('hos'), 'stsb_orders/d1'), { ...ok, status: 'delivered' }), 'approved goes to processing');
    await assertSucceeds(updateDoc(doc(as('hos'), 'stsb_orders/d1'), ok));
    await assertFails(updateDoc(doc(as('hos'), 'stsb_orders/d2'), ok), 'over their limit');
    await assertSucceeds(updateDoc(doc(as('hos'), 'stsb_orders/d2'), { discountAtRole: 'director', discountSteps: [step('head_of_sales', 'hos')] }));
    await assertSucceeds(updateDoc(doc(as('director'), 'stsb_orders/d2'), { ...ok, discountReviewedBy: 'director' }));
  });

  test('Sales App: a discount passed up to the Head of Sales, then the Director', async () => {
    await rules({ discount: { limits: { sub_admin: 50, head_of_sales: 100, director: -1 } } });
    const disc = (amount, atRole, steps = []) => ({ createdBy: 'rep', status: 'Pending', erpHeld: true, subtotal: 1000, total: 1000, zoneId: 'z1',
      discount: { amount, type: 'amount', status: 'pending', atRole, steps } });
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'orders/sd1'), disc(500, 'head_of_sales', [step('sub_admin', 'sub')])));
    await assertSucceeds(getDoc(doc(as('hos'), 'orders/sd1')));
    const decided = (by, status, total) => ({ discount: { amount: 500, type: 'amount', status, atRole: 'head_of_sales', steps: [step('sub_admin', 'sub')], decidedBy: by }, status: 'Confirmed', total, erpHeld: false });
    await assertFails(updateDoc(doc(as('director'), 'orders/sd1'), decided('director', 'approved', 500)), 'not the Director\'s step yet');
    await assertFails(updateDoc(doc(as('hos'), 'orders/sd1'), decided('hos', 'approved', 500)), 'over the Head of Sales\' limit');
    await assertFails(updateDoc(doc(as('hos'), 'orders/sd1'), { discount: { amount: 500, type: 'amount', status: 'pending', atRole: 'super_admin', steps: [step('sub_admin', 'sub'), step('head_of_sales', 'hos')] } }), 'no skipping the Director');
    await assertSucceeds(updateDoc(doc(as('hos'), 'orders/sd1'), { discount: { amount: 500, type: 'amount', status: 'pending', atRole: 'director', steps: [step('sub_admin', 'sub'), step('head_of_sales', 'hos')] } }));
    await assertFails(updateDoc(doc(as('director'), 'orders/sd1'), { discount: { amount: 1, type: 'amount', status: 'approved', atRole: 'director', steps: [], decidedBy: 'director' } }), 'the amount stays');
    await assertSucceeds(updateDoc(doc(as('director'), 'orders/sd1'), { discount: { amount: 500, type: 'amount', status: 'approved', atRole: 'director', steps: [step('sub_admin', 'sub'), step('head_of_sales', 'hos')], decidedBy: 'director' }, status: 'Confirmed', total: 500, erpHeld: false }));
  });

  test('stock approvals climb the warehouse chain; an Accounts Assistant does not close a day; only the owner gives ERP roles', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'stsb_stock_requests/r1'), { status: 'pending_approval', estimatedValue: 5000, requestedBy: 'store', invId: 'i', type: 'damage', atRole: 'warehouse_manager', steps: [] }));
    const st = (by) => ({ status: 'approved', approvedBy: by, approvedByName: by, decidedAt: 'now', decisionNote: '' });
    await rules({ stock: { limits: { warehouse_manager: 1000, director: -1 } } });
    await assertFails(updateDoc(doc(as('director'), 'stsb_stock_requests/r1'), st('director')), 'the Warehouse Manager\'s step first');
    await assertFails(updateDoc(doc(as('wm'), 'stsb_stock_requests/r1'), st('wm')), 'over 1000');
    await assertSucceeds(updateDoc(doc(as('wm'), 'stsb_stock_requests/r1'), { atRole: 'director', steps: [step('warehouse_manager', 'wm')] }));
    await assertSucceeds(updateDoc(doc(as('director'), 'stsb_stock_requests/r1'), st('director')));
    const close = (by) => ({ date: '2026-12-18', bookCash: 10, countedCash: 10, difference: 0, by });
    await assertFails(setDoc(doc(as('aa'), 'stsb_day_closes/2026-12-18'), close('aa')));
    await assertSucceeds(setDoc(doc(as('hoa'), 'stsb_day_closes/2026-12-18'), close('hoa')));
    await assertFails(updateDoc(doc(as('admin'), 'users/rep2'), { role: 'director' }), 'a zone admin does not make a Director');
    await assertFails(updateDoc(doc(as('admin'), 'users/rep2'), { role: 'accounts_assistant' }));
    await assertSucceeds(updateDoc(doc(as('owner'), 'users/rep2'), { role: 'head_of_sales', jobTitle: 'Sales Director' }));
  });
});

describe('Director Dashboard: what the Director reads', () => {
  test('batches (expiry) and the Monday summary switch: read, never written', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'stsb_batches/b1'), { invId: 'i1', name: 'Milk', batchNo: 'M1', expiryDate: '2026-12-25', qty: 5 });
      await setDoc(doc(ctx.firestore(), 'stsb_config/directorDigest'), { weekly: true });
    });
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_batches/b1')));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_config/directorDigest')));
    await assertFails(setDoc(doc(as('director'), 'stsb_config/directorDigest'), { weekly: false }), 'the owner or a super admin changes it');
    await assertFails(getDoc(doc(as('hos'), 'stsb_config/directorDigest')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_batches/b1')));
  });
});

describe('Month-end close: closed months are locked', () => {
  // State and its log entry, written together as the ERP does (functions/period-close.js).
  const pc = (uid, action, month, prev, to, extra = {}, logId = 'L' + Math.random().toString(36).slice(2, 8)) => {
    const db = as(uid), b = writeBatch(db);
    const by = { by: uid, byName: uid, byRole: USERS[uid].role, at: '2026-12-20T02:00:00.000Z' };
    b.set(doc(db, `stsb_period_close_log/${logId}`), { action, month, from: prev, to, ...by, ...(extra.reason ? { reason: extra.reason } : {}), ...(extra.log || {}) });
    b.set(doc(db, 'stsb_period_close/state'), { through: to, prev, action, month, ...by, logId, ...(extra.reason ? { reason: extra.reason } : {}), ...(extra.state || {}) });
    return b.commit();
  };
  const closeNov = () => env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'stsb_period_close/state'), { through: '2026-11', prev: '', action: 'close', month: '2026-11', by: 'hoa', logId: 'L0' }));

  test('closing: the Head of Accounts (chain of command: Finance prepares), a month that has ended, with its log entry', async () => {
    await assertFails(pc('aa', 'close', '2026-10', '', '2026-10'), 'an Accounts Assistant does not close');
    await assertFails(pc('finance', 'close', '2026-10', '', '2026-10'), 'Finance does not close');
    await assertFails(pc('director', 'close', '2026-10', '', '2026-10'), 'a Director reopens, not closes');
    await assertFails(pc('rep', 'close', '2026-10', '', '2026-10'));
    await assertFails(pc('hoa', 'close', '2099-01', '', '2099-01'), 'a month that has not ended');
    await assertFails(pc('hoa', 'close', '2026-10', '', '2026-10', { log: { to: '2026-09' } }), 'the log must match');
    await assertSucceeds(pc('hoa', 'close', '2026-10', '', '2026-10'));
    await assertFails(pc('hoa', 'close', '2026-09', '2026-10', '2026-09'), 'closing goes forward only');
    await assertFails(pc('hoa', 'close', '2026-11', '', '2026-11'), 'prev must be what was closed');
    await assertSucceeds(pc('hoa', 'close', '2026-11', '2026-10', '2026-11'));
    // A state change without its log entry
    await assertFails(setDoc(doc(as('owner'), 'stsb_period_close/state'), { through: '2026-11', prev: '2026-11', action: 'close', month: '2026-11', by: 'owner', logId: 'nope', at: 't' }));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_period_close/state')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_period_close/state')));
  });

  test('reopening: the Director or the Head of Accounts, with a reason; the history is never changed', async () => {
    await closeNov();
    await assertFails(pc('finance', 'reopen', '2026-11', '2026-11', '2026-10', { reason: 'Supplier bill arrived late' }), 'Finance does not reopen');
    await assertFails(pc('director', 'reopen', '2026-11', '2026-11', '2026-10', { reason: 'late' }), 'a reason is needed');
    await assertFails(pc('director', 'reopen', '2026-11', '2026-11', '2026-11', { reason: 'Supplier bill arrived late' }), 'must move back');
    await assertSucceeds(pc('director', 'reopen', '2026-11', '2026-11', '2026-10', { reason: 'Supplier bill arrived late' }, 'R1'));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_period_close_log/R1'), { reason: 'x' }));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_period_close_log/R1')));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_period_close/state')));
    await assertSucceeds(getDoc(doc(as('hoa'), 'stsb_period_close_log/R1')));
  });

  test('no new bills, payments, expenses or journal entries dated in a closed month', async () => {
    await closeNov();
    const o = as('owner');
    await assertFails(setDoc(doc(o, 'stsb_expenses/x1'), { amount: 10, account: 6200, status: 'posted', date: '2026-11-20' }));
    await assertSucceeds(setDoc(doc(o, 'stsb_expenses/x2'), { amount: 10, account: 6200, status: 'posted', date: '2026-12-02' }));
    await assertFails(setDoc(doc(o, 'stsb_purchase_invoices/b1'), { billNo: 'NS-1', total: 100, balance: 100, status: 'unpaid', date: '2026-11-30' }));
    await assertSucceeds(setDoc(doc(o, 'stsb_purchase_invoices/b2'), { billNo: 'NS-2', total: 100, balance: 100, status: 'unpaid', date: '2026-12-01' }));
    await assertFails(setDoc(doc(o, 'stsb_supplier_payments/p1'), { amount: 50, date: '2026-10-05', allocations: [], unapplied: 50 }));
    await assertFails(setDoc(doc(o, 'stsb_supplier_returns/r1'), { amount: 5, date: '2026-11-02' }));
    await assertFails(setDoc(doc(as('finance'), 'stsb_journal_requests/j1'), { date: '2026-11-15', memo: 'x', lines: [], total: 0, createdBy: 'finance', createdAt: 't' }));
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_journal_requests/j2'), { date: '2026-12-15', memo: 'x', lines: [], total: 0, createdBy: 'finance', createdAt: 't' }));
  });

  test('a bill or expense in a closed month: money, date and account fixed; paying and cancelling still work', async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      await setDoc(doc(c.firestore(), 'stsb_expenses/old'), { amount: 10, account: 6200, status: 'posted', date: '2026-11-20' });
      await setDoc(doc(c.firestore(), 'stsb_purchase_invoices/old'), { billNo: 'NS-9', total: 100, balance: 100, status: 'unpaid', date: '2026-11-20', supplierId: 's1' });
    });
    await closeNov();
    const o = as('owner');
    await assertFails(updateDoc(doc(o, 'stsb_expenses/old'), { amount: 99 }));
    await assertFails(updateDoc(doc(o, 'stsb_expenses/old'), { account: 6300 }));
    await assertFails(updateDoc(doc(o, 'stsb_expenses/old'), { date: '2026-12-01' }), 'moving it out of the closed month is a change too');
    await assertSucceeds(updateDoc(doc(o, 'stsb_expenses/old'), { status: 'void', voidReason: 'duplicate', voidedBy: 'owner', voidedAt: 't' }));
    await assertFails(updateDoc(doc(o, 'stsb_purchase_invoices/old'), { total: 60 }));
    await assertSucceeds(updateDoc(doc(o, 'stsb_purchase_invoices/old'), { balance: 40, paidAmount: 60, status: 'partial' }));
  });
});

describe('Budget vs Actual: who sets budgets', () => {
  const bud = (uid, extra = {}) => ({ year: '2026', lines: { 6100: [3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000] }, alertAt: 90, whatsapp: false,
    updatedBy: uid, updatedByName: uid, updatedAt: '2026-12-20T02:00:00.000Z', ...extra });
  test('the Head of Accounts or the owner set them; Finance, the Director and the Accounts Assistant read them', async () => {
    await assertFails(setDoc(doc(as('finance'), 'stsb_budgets/2026'), bud('finance')), 'Finance reads only');
    await assertSucceeds(setDoc(doc(as('hoa'), 'stsb_budgets/2026'), bud('hoa')));
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_budgets/2027'), bud('owner', { year: '2027' })));
    await assertFails(setDoc(doc(as('aa'), 'stsb_budgets/2026'), bud('aa')), 'an Accounts Assistant reads only');
    await assertFails(setDoc(doc(as('director'), 'stsb_budgets/2026'), bud('director')), 'the Director reads only');
    await assertFails(setDoc(doc(as('rep'), 'stsb_budgets/2026'), bud('rep')));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_budgets/2026')));
    await assertSucceeds(getDoc(doc(as('aa'), 'stsb_budgets/2026')));
    await assertFails(getDoc(doc(as('hos'), 'stsb_budgets/2026')));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_budgets/2026')));
  });
  test('the doc is checked: its year, the alert level, who saved it, nothing extra', async () => {
    await assertFails(setDoc(doc(as('finance'), 'stsb_budgets/2026'), bud('finance', { year: '2025' })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_budgets/2026'), bud('finance', { alertAt: 20 })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_budgets/2026'), bud('hoa')), 'saved in someone else\'s name');
    await assertFails(setDoc(doc(as('finance'), 'stsb_budgets/2026'), bud('finance', { approvedBy: 'x' })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_budgets/notayear'), bud('finance', { year: 'notayear' })));
  });
  test('alerts sent: read by finance and the Director, written by the server only', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'stsb_budget_alerts/2026-12_6100_over'), { month: '2026-12', account: 6100, kind: 'over' }));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_budget_alerts/2026-12_6100_over')));
    await assertFails(setDoc(doc(as('owner'), 'stsb_budget_alerts/2026-12_6200_over'), { month: '2026-12' }));
    await assertFails(getDoc(doc(as('rep'), 'stsb_budget_alerts/2026-12_6100_over')));
  });
});

describe('Who has access', () => {
  const sw = (uid, extra = {}) => ({ on: false, reason: 'Not used for 30+ days', by: uid, byName: uid, requestedAt: '2026-12-20T02:00:00.000Z', ...extra });
  test('the Director and the owner read the list; either may ask for a fresh one; nobody writes the list', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'stsb_access_review/latest'), { staff: [] }));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_access_review/latest')));
    await assertSucceeds(getDoc(doc(as('owner'), 'stsb_access_review/latest')));
    await assertFails(getDoc(doc(as('finance'), 'stsb_access_review/latest')));
    await assertFails(getDoc(doc(as('admin'), 'stsb_access_review/latest')), 'a zone admin is not the owner');
    await assertFails(getDoc(doc(as('rep'), 'stsb_access_review/latest')));
    await assertSucceeds(setDoc(doc(as('director'), 'stsb_access_review/request'), { requestedAt: '2026-12-20T02:00:00.000Z', by: 'director' }));
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_access_review/request'), { requestedAt: '2026-12-20T02:01:00.000Z', by: 'owner' }));
    await assertFails(setDoc(doc(as('director'), 'stsb_access_review/request'), { requestedAt: 'x', by: 'owner' }), 'in someone else\'s name');
    await assertFails(setDoc(doc(as('hoa'), 'stsb_access_review/request'), { requestedAt: 'x', by: 'hoa' }));
    await assertFails(setDoc(doc(as('director'), 'stsb_access_review/latest'), { staff: [] }), 'only the server writes the list');
    await assertFails(setDoc(doc(as('owner'), 'stsb_access_review/request'), { requestedAt: 'x', by: 'owner', staff: [] }), 'nothing extra');
  });
  test('only the owner switches an account off or on, never their own', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_access_switch/rep'), sw('owner')));
    await assertSucceeds(setDoc(doc(as('sa'), 'stsb_access_switch/rep'), sw('sa', { on: true, requestedAt: '2026-12-20T03:00:00.000Z' })));
    await assertFails(setDoc(doc(as('owner'), 'stsb_access_switch/owner'), sw('owner')), 'not yourself');
    await assertFails(setDoc(doc(as('director'), 'stsb_access_switch/rep'), sw('director')), 'the Director only looks');
    await assertFails(setDoc(doc(as('admin'), 'stsb_access_switch/rep'), sw('admin')), 'a zone admin is not the owner');
    await assertFails(setDoc(doc(as('owner'), 'stsb_access_switch/rep2'), sw('sa')), 'in someone else\'s name');
    await assertFails(setDoc(doc(as('owner'), 'stsb_access_switch/rep2'), sw('owner', { on: 'no' })));
    await assertFails(setDoc(doc(as('owner'), 'stsb_access_switch/rep2'), sw('owner', { doneAt: 'x' })), 'the server writes the result');
    await assertFails(setDoc(doc(as('owner'), 'stsb_access_switch/rep2'), sw('owner', { reason: 'x'.repeat(201) })));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_access_switch/rep')));
    await assertFails(getDoc(doc(as('director'), 'stsb_access_switch/rep')));
  });
  test('the Director reads changes to staff access in the audit trail, and nothing else there', async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      await setDoc(doc(c.firestore(), 'audit_trail/e1'), { kind: 'user', docId: 'rep', changes: { role: { from: 'sales_rep', to: 'finance' } } });
      await setDoc(doc(c.firestore(), 'audit_trail/e2'), { kind: 'invoice', docId: 'i1' });
    });
    await assertSucceeds(getDoc(doc(as('director'), 'audit_trail/e1')));
    await assertFails(getDoc(doc(as('director'), 'audit_trail/e2')));
    await assertSucceeds(getDocs(query(collection(as('director'), 'audit_trail'), where('kind', 'in', ['user', 'erp_user']))));
    await assertFails(getDocs(collection(as('director'), 'audit_trail')), 'not the whole trail');
    await assertSucceeds(getDoc(doc(as('owner'), 'audit_trail/e2')));
    await assertFails(getDoc(doc(as('hoa'), 'audit_trail/e1')));
    await assertFails(setDoc(doc(as('owner'), 'audit_trail/e3'), { kind: 'user' }));
  });
  test('whoever changes a staff profile stamps their own uid, never someone else\'s', async () => {
    await assertSucceeds(updateDoc(doc(as('owner'), 'users/rep'), { role: 'finance', updatedBy: 'owner' }));
    await assertFails(updateDoc(doc(as('owner'), 'users/rep'), { role: 'cashier', updatedBy: 'sa' }), 'blaming someone else');
    await assertSucceeds(updateDoc(doc(as('admin'), 'users/rep2'), { status: 'disabled', updatedBy: 'admin' }));
    await assertFails(updateDoc(doc(as('admin'), 'users/rep2'), { status: 'active', updatedBy: 'owner' }));
    await assertSucceeds(updateDoc(doc(as('owner'), 'users/driver'), { jobTitle: 'Senior driver' }), 'no stamp: still allowed (older app versions)');
    await assertSucceeds(updateDoc(doc(as('rep'), 'users/rep'), { lastSeen: '2026-12-20T02:00:00.000Z' }), 'their own sign-in ping');
    await assertFails(updateDoc(doc(as('rep'), 'users/rep'), { updatedBy: 'rep' }), 'staff do not stamp their own profile');
  });
});

describe('Bank statement import', () => {
  const stmt = (uid, extra = {}) => ({ fileName: 'dec.xlsx', from: '2026-12-01', to: '2026-12-31', lineCount: 2, moneyIn: 100, moneyOut: 2, closingBalance: 1098,
    importedBy: uid, importedByName: uid, importedAt: '2026-12-20T02:00:00.000Z', ...extra });
  const line = (extra = {}) => ({ statementId: 's1', date: '2026-12-03', desc: 'SERVICE CHARGE', ref: '', amount: -2, balance: 1098, status: 'open', ...extra });
  const seed = () => env.withSecurityRulesDisabled(async (c) => {
    await setDoc(doc(c.firestore(), 'stsb_bank_statements/s1'), stmt('finance'));
    await setDoc(doc(c.firestore(), 'stsb_bank_lines/L1'), line());
  });
  test('Finance imports a statement and its lines; the Director reads; nobody changes or deletes a statement', async () => {
    await seed();
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_bank_statements/s2'), stmt('finance')));
    await assertFails(setDoc(doc(as('aa'), 'stsb_bank_statements/s3'), stmt('aa')), 'not an Accounts Assistant');
    await assertFails(setDoc(doc(as('director'), 'stsb_bank_statements/s4'), stmt('director')));
    await assertFails(setDoc(doc(as('finance'), 'stsb_bank_statements/s5'), stmt('hoa')), 'in someone else\'s name');
    await assertFails(setDoc(doc(as('finance'), 'stsb_bank_statements/s6'), stmt('finance', { lineCount: 9000 })));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_bank_statements/s1'), { closingBalance: 5 }));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_bank_statements/s1')));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_bank_statements/s1')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_bank_statements/s1')));
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_bank_lines/L2'), line({ amount: 100 })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_bank_lines/L3'), line({ statementId: 'nope' })), 'no such statement');
    await assertFails(setDoc(doc(as('finance'), 'stsb_bank_lines/L4'), line({ status: 'matched' })), 'starts open');
    await assertFails(setDoc(doc(as('finance'), 'stsb_bank_lines/L5'), line({ date: '03/12/2026' })));
    await assertFails(setDoc(doc(as('director'), 'stsb_bank_lines/L6'), line()));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_bank_lines/L1')));
  });
  test('matching, posting and setting aside: never the bank\'s date or amount, always in your own name', async () => {
    await seed();
    const by = (uid, x) => ({ matchedBy: uid, matchedByName: uid, matchedAt: '2026-12-20T03:00:00.000Z', ...x });
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_bank_lines/L1'), by('finance', { status: 'matched', entryIds: ['e1'], how: 'auto' })));
    await assertSucceeds(updateDoc(doc(as('hoa'), 'stsb_bank_lines/L1'), by('hoa', { status: 'open', entryIds: [], how: '' })), 'unticked: waits again');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_bank_lines/L1'), by('finance', { status: 'matched', entryIds: [] })), 'matched to nothing');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_bank_lines/L1'), by('hoa', { status: 'matched', entryIds: ['e1'] })), 'in someone else\'s name');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_bank_lines/L1'), by('finance', { status: 'matched', entryIds: ['e1'], amount: -20 })), 'the amount stays');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_bank_lines/L1'), by('finance', { status: 'gone' })));
    await assertFails(updateDoc(doc(as('aa'), 'stsb_bank_lines/L1'), by('aa', { status: 'posted', journalRequestId: 'j1' })), 'bank work is not an Accounts Assistant\'s');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_bank_lines/L1'), by('finance', { status: 'posted', journalRequestId: 'j1' })));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_bank_lines/L1'), by('finance', { status: 'ignored', note: '' })), 'a reason to set aside');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_bank_lines/L1'), by('finance', { status: 'ignored', note: 'reversed next day' })));
    await assertFails(updateDoc(doc(as('director'), 'stsb_bank_lines/L1'), by('director', { status: 'open' })), 'the Director only looks');
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_bank_lines/L1')));
  });
});

describe('Must-sell list (config/mustSell)', () => {
  const v = (u, extra = {}) => ({ items: [{ pid: 'cola', name: 'Cola', types: [], minQty: 12 }], updatedBy: u, updatedByName: u, updatedAt: 'now', ...extra });
  test('admins set it; reps and drivers read it', async () => {
    await assertSucceeds(setDoc(doc(as('admin'), 'config/mustSell'), v('admin')));
    await assertFails(setDoc(doc(as('rep'), 'config/mustSell'), v('rep')), 'not reps');
    await assertFails(setDoc(doc(as('sub'), 'config/mustSell'), v('sub')), 'not regional managers');
    await assertFails(setDoc(doc(as('admin'), 'config/mustSell'), v('someone')), 'stamped with who saved it');
    await assertFails(setDoc(doc(as('admin'), 'config/mustSell'), v('admin', { other: 1 })), 'its own fields only');
    await assertFails(setDoc(doc(as('admin'), 'config/mustSell'), v('admin', { items: Array.from({ length: 41 }, (_, i) => ({ pid: 'p' + i })) })), 'at most 40');
    await assertSucceeds(getDoc(doc(as('rep'), 'config/mustSell')));
    await assertSucceeds(getDoc(doc(as('driver'), 'config/mustSell')));
  });
});

describe('Access conflicts allowed by the Director', () => {
  const v = (u, by, extra = {}) => ({ uid: u, rule: 'staff_payroll', reason: 'Only one HR person', until: '2027-03-31', by, byName: by, at: 'now', ...extra });
  test('the Director allows (never their own); finance cannot', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_users/director'), { role: 'director', status: 'active' });
      await setDoc(doc(d, 'stsb_users/finance'), { role: 'finance', status: 'active' });
    });
    await assertSucceeds(setDoc(doc(as('director'), 'stsb_access_conflicts/hr1__staff_payroll'), v('hr1', 'director')));
    await assertFails(setDoc(doc(as('director'), 'stsb_access_conflicts/director__staff_payroll'), v('director', 'director')), 'not their own');
    await assertFails(setDoc(doc(as('director'), 'stsb_access_conflicts/hr1__journal'), v('hr1', 'director')), 'id matches uid and rule');
    await assertFails(setDoc(doc(as('director'), 'stsb_access_conflicts/hr2__staff_payroll'), v('hr2', 'director', { reason: 'ok' })), 'a real reason');
    await assertFails(setDoc(doc(as('director'), 'stsb_access_conflicts/hr3__staff_payroll'), v('hr3', 'someone')), 'stamped with who');
    await assertFails(setDoc(doc(as('finance'), 'stsb_access_conflicts/hr4__staff_payroll'), v('hr4', 'finance')), 'not finance');
    await assertFails(setDoc(doc(as('rep'), 'stsb_access_conflicts/hr5__staff_payroll'), v('hr5', 'rep')));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_access_conflicts/hr1__staff_payroll')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_access_conflicts/hr1__staff_payroll')));
    await assertSucceeds(deleteDoc(doc(as('director'), 'stsb_access_conflicts/hr1__staff_payroll')));
  });
});

describe('Cash forecast plan and weekly snapshots', () => {
  const plan = (by, extra = {}) => ({ minBalance: 20000, payDay: 7, newSales: true, newPurchases: true,
    items: [{ id: 'a', label: 'Loan', dir: 'out', amount: 3000, date: '2027-01-05', repeat: 'monthly' }], updatedBy: by, updatedByName: by, updatedAt: 'now', ...extra });
  const snap = (by, extra = {}) => ({ weekStart: '2026-12-14', at: 'now', by, opening: 10000, weeks: [{ from: '2026-12-16', to: '2026-12-20', in: 1, out: 2, close: 3 }], ...extra });
  test('the Head of Accounts sets the plan; Finance and the Director read it; others cannot', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_users/finance'), { role: 'finance', status: 'active' });
      await setDoc(doc(d, 'stsb_users/director'), { role: 'director', status: 'active' });
      await setDoc(doc(d, 'stsb_users/asst'), { role: 'accounts_assistant', status: 'active' });
    });
    await assertSucceeds(setDoc(doc(as('hoa'), 'stsb_cash_plan/main'), plan('hoa')));
    await assertFails(setDoc(doc(as('finance'), 'stsb_cash_plan/main'), plan('finance')), 'Finance reads only');
    await assertFails(setDoc(doc(as('hoa'), 'stsb_cash_plan/other'), plan('hoa')), 'only main');
    await assertFails(setDoc(doc(as('hoa'), 'stsb_cash_plan/main'), plan('hoa', { payDay: 40 })), 'a real pay day');
    await assertFails(setDoc(doc(as('hoa'), 'stsb_cash_plan/main'), plan('hoa', { minBalance: -5 })));
    await assertFails(setDoc(doc(as('hoa'), 'stsb_cash_plan/main'), plan('someone')), 'stamped with who');
    await assertFails(setDoc(doc(as('hoa'), 'stsb_cash_plan/main'), plan('hoa', { extra: 1 })));
    await assertFails(setDoc(doc(as('director'), 'stsb_cash_plan/main'), plan('director')), 'the Director only reads');
    await assertFails(setDoc(doc(as('asst'), 'stsb_cash_plan/main'), plan('asst')), 'an Accounts Assistant only reads');
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_cash_plan/main')));
    await assertSucceeds(getDoc(doc(as('asst'), 'stsb_cash_plan/main')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_cash_plan/main')));
    await assertFails(deleteDoc(doc(as('finance'), 'stsb_cash_plan/main')));
  });
  test('a week is kept once and never changed', async () => {
    await assertSucceeds(setDoc(doc(as('director'), 'stsb_cash_snaps/2026-12-14'), snap('director')));
    await assertFails(setDoc(doc(as('finance'), 'stsb_cash_snaps/2026-12-14'), snap('finance')), 'no overwrite');
    await assertFails(setDoc(doc(as('finance'), 'stsb_cash_snaps/2026-12-07'), snap('finance')), 'weekStart matches the id');
    await assertFails(setDoc(doc(as('rep'), 'stsb_cash_snaps/2026-12-21'), snap('rep', { weekStart: '2026-12-21' })));
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_cash_snaps/2026-12-14')));
    await assertFails(deleteDoc(doc(as('director'), 'stsb_cash_snaps/2026-12-14')));
  });
});

describe('Supplier payment runs', () => {
  const run = (by, extra = {}) => ({ no: 'PR-261221-0900', payDate: '2026-12-21', method: 'transfer', note: '',
    lines: [{ billId: 'b1', billNo: 'B1', supplierId: 's1', supplierName: 'Dairy', due: '2026-12-01', amount: 500 }], total: 500, count: 1, suppliers: 1,
    status: 'submitted', approval: { status: 'pending', requestedBy: by, requestedByName: by, requestedAt: 'now', atRole: 'head_of_accounts', steps: [] }, createdBy: by, createdByName: by, createdAt: 'now', ...extra });
  test('Finance submits; the approver decides; Finance can cancel while it waits', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_users/finance'), { role: 'finance', status: 'active' });
      await setDoc(doc(d, 'stsb_users/hoa'), { role: 'head_of_accounts', status: 'active' });
      await setDoc(doc(d, 'stsb_users/director'), { role: 'director', status: 'active' });
    });
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_pay_runs/r1'), run('finance')));
    await assertFails(setDoc(doc(as('finance'), 'stsb_pay_runs/r2'), run('finance', { status: 'paid' })), 'only submitted');
    await assertFails(setDoc(doc(as('finance'), 'stsb_pay_runs/r3'), run('finance', { lines: [] , count: 0 })), 'at least one bill');
    await assertFails(setDoc(doc(as('finance'), 'stsb_pay_runs/r4'), run('finance', { createdBy: 'someone' })), 'in their own name');
    await assertFails(setDoc(doc(as('finance'), 'stsb_pay_runs/r5'), run('finance', { method: 'crypto' })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_pay_runs/r6'), run('finance', { postedAt: 'x' })), 'server fields');
    await assertFails(setDoc(doc(as('rep'), 'stsb_pay_runs/r7'), run('rep')));
    await assertFails(setDoc(doc(as('aa'), 'stsb_pay_runs/r8'), run('aa', { approval: { status: 'pending', requestedBy: 'aa', requestedByName: 'aa', requestedAt: 'now', atRole: 'finance', steps: [] } })), 'payment runs are not an Accounts Assistant\'s');
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_pay_runs/r1')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_pay_runs/r1')));
    // Nobody approves their own; the Head of Accounts may
    const decide = (who, status) => updateDoc(doc(as(who), 'stsb_pay_runs/r1'), { 'approval.status': status, 'approval.decidedBy': who, 'approval.decidedByName': who, 'approval.decidedAt': 'now', 'approval.note': status === 'rejected' ? 'no' : '' });
    await assertFails(decide('finance', 'approved'), 'not their own');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_pay_runs/r1'), { total: 1 }), 'no other changes');
    await assertSucceeds(decide('hoa', 'approved'));
    await assertFails(deleteDoc(doc(as('finance'), 'stsb_pay_runs/r1')));
    // A run that waits can be cancelled; a decided one cannot
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_pay_runs/c1'), run('finance')));
    const cancel = (id) => updateDoc(doc(as('finance'), `stsb_pay_runs/${id}`), { status: 'cancelled', cancelledBy: 'finance', cancelledByName: 'f', cancelledAt: 'now' });
    await assertSucceeds(cancel('c1'));
    await assertFails(cancel('r1'), 'already approved');
  });
});

describe('Late payer alert', () => {
  test('reps and sales heads read pay habits; nobody writes them; settings only by an ERP admin', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_users/finance'), { role: 'finance', status: 'active' });
      await setDoc(doc(d, 'stsb_users/hos'), { role: 'head_of_sales', status: 'active' });
      await setDoc(doc(d, 'stsb_users/owner'), { role: 'admin', isOwner: true, status: 'active' });
      await setDoc(doc(d, 'stsb_pay_habits/out1'), { outletId: 'out1', level: 'slipping', usual: 5, recent: 27, hold: true });
      await setDoc(doc(d, 'stsb_config/latePayers'), { on: true, extraDays: 14 });
    });
    for (const who of ['rep', 'admin', 'hos', 'finance']) await assertSucceeds(getDoc(doc(as(who), 'stsb_pay_habits/out1')), who);
    await assertFails(getDoc(doc(as('driver'), 'stsb_pay_habits/out1')));
    for (const who of ['rep', 'owner', 'finance']) await assertFails(setDoc(doc(as(who), 'stsb_pay_habits/out1'), { level: 'ok', hold: false }), who);
    for (const who of ['finance', 'hos']) await assertSucceeds(getDoc(doc(as(who), 'stsb_config/latePayers')), who);
    await assertFails(getDoc(doc(as('rep'), 'stsb_config/latePayers')));
    await assertFails(setDoc(doc(as('finance'), 'stsb_config/latePayers'), { on: false }));
  });
});

describe('Promise to pay', () => {
  const ptp = (by, extra = {}) => ({ outletId: 'out1', outletName: 'Kedai', amount: 500, dueDate: '2026-12-24', note: '', madeOn: '2026-12-20', status: 'open', paid: 0,
    repId: by, repName: by, createdBy: by, createdByName: by, createdAt: 'now', from: 'sales_app', ...extra });
  test('reps record their own; only the server marks kept or broken; cancel while open', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_users/finance'), { role: 'finance', status: 'active' });
      await setDoc(doc(d, 'stsb_users/hos'), { role: 'head_of_sales', status: 'active' });
      await setDoc(doc(d, 'stsb_promise_holds/out1'), { outletId: 'out1', broken: 2, hold: true });
    });
    await assertSucceeds(setDoc(doc(as('rep'), 'stsb_promises/p1'), ptp('rep')));
    await assertFails(setDoc(doc(as('rep'), 'stsb_promises/p2'), ptp('rep', { repId: 'rep2' })), 'in their own name');
    await assertFails(setDoc(doc(as('rep'), 'stsb_promises/p3'), ptp('rep', { status: 'kept' })), 'starts open');
    await assertFails(setDoc(doc(as('rep'), 'stsb_promises/p4'), ptp('rep', { paid: 500 })));
    await assertFails(setDoc(doc(as('rep'), 'stsb_promises/p5'), ptp('rep', { amount: 0 })));
    await assertFails(setDoc(doc(as('rep'), 'stsb_promises/p6'), ptp('rep', { dueDate: '2026-12-01' })), 'not before the day it is made');
    await assertFails(setDoc(doc(as('rep'), 'stsb_promises/p7'), ptp('rep', { keptOn: 'x' })), 'server fields');
    await assertFails(setDoc(doc(as('driver'), 'stsb_promises/p8'), ptp('driver')));
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_promises/f1'), ptp('finance', { repId: 'rep', from: 'erp' })), 'Finance names the rep');
    await assertSucceeds(setDoc(doc(as('admin'), 'stsb_promises/a1'), ptp('admin', { repId: 'rep2' })));
    // Reading
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_promises/p1')));
    await assertFails(getDoc(doc(as('rep2'), 'stsb_promises/p1')), 'another rep');
    for (const who of ['admin', 'finance', 'hos']) await assertSucceeds(getDoc(doc(as(who), 'stsb_promises/p1')), who);
    // Changing
    await assertFails(updateDoc(doc(as('rep'), 'stsb_promises/p1'), { status: 'kept' }), 'only the server');
    await assertFails(updateDoc(doc(as('rep'), 'stsb_promises/p1'), { amount: 100 }));
    await assertFails(updateDoc(doc(as('rep2'), 'stsb_promises/p1'), { status: 'cancelled', cancelledBy: 'rep2', cancelledByName: 'r', cancelledAt: 'now' }), 'not theirs');
    await assertSucceeds(updateDoc(doc(as('rep'), 'stsb_promises/p1'), { status: 'cancelled', cancelledBy: 'rep', cancelledByName: 'r', cancelledAt: 'now' }));
    await assertFails(updateDoc(doc(as('rep'), 'stsb_promises/p1'), { status: 'open' }), 'cancelled stays cancelled');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_promises/a1'), { status: 'cancelled', cancelledBy: 'finance', cancelledByName: 'f', cancelledAt: 'now' }));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_promises/f1')));
    // Holds: read by the Sales App, written by nobody
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_promise_holds/out1')));
    await assertFails(setDoc(doc(as('finance'), 'stsb_promise_holds/out1'), { hold: false }));
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_config/promises')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_config/promises')));
  });
});

describe('Credit review', () => {
  const from = { paymentType: 'credit', creditLimit: 5000, creditTerm: '30', creditCustomDays: 0 };
  const chg = (by, extra = {}) => ({ outletId: 'out1', outletName: 'Kedai', zoneId: 'z1', repId: 'rep', action: 'raise', suggested: true, from,
    to: { ...from, creditLimit: 6500 }, increase: 1500, reasons: [], note: '', status: 'submitted', createdBy: by, createdByName: by, createdAt: 'now', ...extra });
  const pending = (by, atRole) => ({ approval: { status: 'pending', requestedBy: by, requestedByName: by, requestedAt: 'now', atRole, steps: [] } });
  test('Finance asks; a raise follows the Approval Rules against the real limit; only the server changes the outlet', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_users/finance'), { role: 'finance', status: 'active' });
      await setDoc(doc(d, 'stsb_users/aa'), { role: 'accounts_assistant', status: 'active' });
      await setDoc(doc(d, 'stsb_users/director'), { role: 'director', status: 'active' });
      await setDoc(doc(d, 'stsb_users/hos'), { role: 'head_of_sales', status: 'active' });
      await setDoc(doc(d, 'outlets/out1'), { name: 'Kedai', paymentType: 'credit', creditLimit: 5000, creditTerm: '30', zoneId: 'z1' });
      await setDoc(doc(d, 'stsb_config/approvals'), { credit_limit: { limits: { finance: 1000, head_of_accounts: 0, director: -1 } } });
    });
    await assertFails(setDoc(doc(as('finance'), 'stsb_credit_changes/c1'), chg('finance')), 'a 1,500 raise is over Finance\'s limit');
    await assertFails(setDoc(doc(as('finance'), 'stsb_credit_changes/c1'), chg('finance', pending('finance', 'director'))), 'it starts with the Head of Accounts');
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_credit_changes/c1'), chg('finance', pending('finance', 'head_of_accounts'))));
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_credit_changes/c2'), chg('finance', { to: { ...from, creditLimit: 5800 }, increase: 800 })), 'small raise: no approval');
    await assertFails(setDoc(doc(as('finance'), 'stsb_credit_changes/c3'), chg('finance', { from: { ...from, creditLimit: 6000 }, increase: 500 })), 'from must be the real limit');
    await assertFails(setDoc(doc(as('finance'), 'stsb_credit_changes/c4'), chg('finance', { increase: 0 })), 'the increase can\'t be understated');
    await assertFails(setDoc(doc(as('aa'), 'stsb_credit_changes/c5'), chg('aa', { to: { ...from, creditLimit: 5500 }, increase: 500 })), 'an Accounts Assistant always asks');
    await assertSucceeds(setDoc(doc(as('aa'), 'stsb_credit_changes/c5'), chg('aa', { to: { ...from, creditLimit: 5500 }, increase: 500, ...pending('aa', 'finance') })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_credit_changes/c6'), chg('finance', { status: 'applied', to: { ...from, creditLimit: 4000 }, increase: 0 })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_credit_changes/c7'), chg('finance', { appliedAt: 'x', to: { ...from, creditLimit: 4000 }, increase: 0 })));
    await assertFails(setDoc(doc(as('rep'), 'stsb_credit_changes/c8'), chg('rep', { to: { ...from, creditLimit: 4000 }, increase: 0 })));
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_credit_changes/c9'), chg('finance', { action: 'cash', to: { paymentType: 'cash', creditLimit: 0, creditTerm: '', creditCustomDays: 0 }, increase: 0 })));
    for (const who of ['director', 'hos', 'finance']) await assertSucceeds(getDoc(doc(as(who), 'stsb_credit_changes/c1')), who);
    await assertFails(getDoc(doc(as('rep'), 'stsb_credit_changes/c1')));
    const decide = (who, status) => updateDoc(doc(as(who), 'stsb_credit_changes/c1'), { 'approval.status': status, 'approval.decidedBy': who, 'approval.decidedByName': who, 'approval.decidedAt': 'now', 'approval.note': status === 'rejected' ? 'no' : '' });
    await assertFails(decide('finance', 'approved'), 'not their own');
    await assertFails(decide('director', 'approved'), 'the Head of Accounts\' step first');
    await assertFails(decide('hoa', 'approved'), 'over the Head of Accounts\' limit');
    await assertSucceeds(updateDoc(doc(as('hoa'), 'stsb_credit_changes/c1'), { 'approval.atRole': 'director', 'approval.steps': [{ role: 'head_of_accounts', by: 'hoa', name: 'hoa', at: 'now' }] }));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_credit_changes/c1'), { increase: 0 }));
    await assertSucceeds(decide('director', 'approved'));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_credit_changes/c2')));
    const cancel = (id) => updateDoc(doc(as('aa'), `stsb_credit_changes/${id}`), { status: 'cancelled', cancelledBy: 'aa', cancelledByName: 'a', cancelledAt: 'now' });
    await assertSucceeds(cancel('c5'));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_credit_changes/c2'), { status: 'cancelled', cancelledBy: 'finance', cancelledByName: 'f', cancelledAt: 'now' }), 'nothing to cancel without a pending approval');
    // The summary: Finance can ask for a recount; only the server writes it
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_credit_review/request'), { at: 'now', by: 'finance' }));
    await assertFails(setDoc(doc(as('finance'), 'stsb_credit_review/latest'), { given: 1 }));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_credit_review/request')));
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_config/creditReview')));
  });
});

describe('Outlets going quiet', () => {
  const why = (by, extra = {}) => ({ outletId: 'out1', outletName: 'Kedai', reason: 'price', note: '', quietDays: 18, createdBy: by, createdByName: by, createdAt: 'now', ...extra });
  test('reps see their own quiet outlets and say why; only the server writes the records', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_users/hos'), { role: 'head_of_sales', status: 'active' });
      await setDoc(doc(d, 'stsb_users/director'), { role: 'director', status: 'active' });
      await setDoc(doc(d, 'stsb_users/finance'), { role: 'finance', status: 'active' });
      await setDoc(doc(d, 'stsb_quiet_outlets/out1'), { outletId: 'out1', repId: 'rep', level: 'quiet', since: 18 });
      await setDoc(doc(d, 'stsb_quiet_wins/w1'), { outletId: 'out2', repId: 'rep', wonOn: '2026-12-20' });
    });
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_quiet_outlets/out1')));
    await assertFails(getDoc(doc(as('rep2'), 'stsb_quiet_outlets/out1')), 'another rep');
    for (const who of ['admin', 'hos', 'director']) await assertSucceeds(getDoc(doc(as(who), 'stsb_quiet_outlets/out1')), who);
    await assertFails(getDoc(doc(as('finance'), 'stsb_quiet_outlets/out1')));
    await assertFails(setDoc(doc(as('owner'), 'stsb_quiet_outlets/out1'), { level: 'active' }));
    await assertSucceeds(setDoc(doc(as('rep'), 'stsb_quiet_reasons/r1'), why('rep')));
    await assertFails(setDoc(doc(as('rep'), 'stsb_quiet_reasons/r2'), why('rep2')), 'in their own name');
    await assertFails(setDoc(doc(as('rep'), 'stsb_quiet_reasons/r3'), why('rep', { reason: 'bored' })), 'a listed reason');
    await assertFails(setDoc(doc(as('rep'), 'stsb_quiet_reasons/r4'), why('rep', { extra: 1 })));
    await assertFails(setDoc(doc(as('driver'), 'stsb_quiet_reasons/r5'), why('driver')));
    await assertSucceeds(setDoc(doc(as('hos'), 'stsb_quiet_reasons/r6'), why('hos')));
    await assertFails(updateDoc(doc(as('rep'), 'stsb_quiet_reasons/r1'), { reason: 'stock' }));
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_quiet_reasons/r1')));
    await assertFails(getDoc(doc(as('rep2'), 'stsb_quiet_reasons/r1')));
    await assertSucceeds(getDoc(doc(as('hos'), 'stsb_quiet_wins/w1')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_quiet_wins/w1')));
    await assertSucceeds(getDoc(doc(as('hos'), 'stsb_config/quietOutlets')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_config/quietOutlets')));
  });
});


describe('HR chain of command: line manager → HR Manager → Director → Owner', () => {
  const rules = (cfg) => env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'stsb_config/approvals'), cfg));
  const leave = (extra = {}) => ({ uid: 'rep', staffName: 'rep', zoneId: 'z1', type: 'annual', from: '2026-12-01', to: '2026-12-05', half: '', days: 5, reason: 'trip', status: 'pending', createdAt: 'now', ...extra });
  const adv = (extra = {}) => ({ uid: 'rep', staffName: 'rep', staffRole: 'sales_rep', zoneId: 'z1', type: 'salary', amount: 800, instalments: 2, reason: 'rent', status: 'pending', requestedAt: 'now', ...extra });
  const fin = (by, status, extra = {}) => ({ status, note: status === 'rejected' ? 'no' : '', decidedAt: 'now', decidedBy: by, decidedByName: by, ...extra });
  const step = (role, by) => ({ role, by, name: by, at: 'now' });
  const seed = (path, d) => env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), path), d));

  test('a rep\'s leave starts with their Regional Manager; no skipping, no other zone', async () => {
    await assertFails(addDoc(collection(as('rep'), 'stsb_hr_leave'), leave({ atRole: 'hr_manager', steps: [] })), 'starts with the line manager');
    await assertSucceeds(setDoc(doc(as('rep'), 'stsb_hr_leave/l1'), leave({ atRole: 'sub_admin', steps: [] })));
    await assertFails(updateDoc(doc(as('hrm'), 'stsb_hr_leave/l1'), fin('hrm', 'approved')), 'not the HR Manager\'s step yet');
    await assertFails(updateDoc(doc(as('hrm'), 'stsb_hr_leave/l1'), { status: 'approved' }), 'HR does not decide around the chain');
    await assertFails(updateDoc(doc(as('director'), 'stsb_hr_leave/l1'), fin('director', 'approved')));
    await seed('stsb_hr_leave/z2', leave({ uid: 'repZ2', zoneId: 'z2', atRole: 'sub_admin', steps: [] }));
    await assertFails(updateDoc(doc(as('sub'), 'stsb_hr_leave/z2'), fin('sub', 'approved')), 'another zone\'s Regional Manager');
    await assertSucceeds(updateDoc(doc(as('sub'), 'stsb_hr_leave/l1'), fin('sub', 'approved')), 'no limits set: the Regional Manager finalises');
  });

  test('limits: 5 days over the line manager\'s 2 climb to the HR Manager, the step kept', async () => {
    await rules({ leave: { limits: { manager: 2, hr_manager: 10, director: -1 } } });
    await seed('stsb_hr_leave/l2', leave({ atRole: 'sub_admin', steps: [] }));
    await assertFails(updateDoc(doc(as('sub'), 'stsb_hr_leave/l2'), fin('sub', 'approved')), 'over the line manager\'s limit');
    await assertFails(updateDoc(doc(as('sub'), 'stsb_hr_leave/l2'), { atRole: 'director', steps: [step('sub_admin', 'sub')] }), 'one step only');
    await assertSucceeds(updateDoc(doc(as('sub'), 'stsb_hr_leave/l2'), { atRole: 'hr_manager', steps: [step('sub_admin', 'sub')] }));
    await assertSucceeds(updateDoc(doc(as('hrm'), 'stsb_hr_leave/l2'), fin('hrm', 'approved', { days: 5 })));
    await seed('stsb_hr_leave/l3', leave({ atRole: 'sub_admin', steps: [] }));
    await assertSucceeds(updateDoc(doc(as('sub'), 'stsb_hr_leave/l3'), fin('sub', 'rejected')), 'a no at any step ends it');
  });

  test('a Regional Manager\'s own leave goes to the Head of Sales; nobody decides their own', async () => {
    await assertFails(setDoc(doc(as('sub'), 'stsb_hr_leave/s1'), leave({ uid: 'sub', staffName: 'sub', atRole: 'sub_admin', steps: [] })));
    await assertSucceeds(setDoc(doc(as('sub'), 'stsb_hr_leave/s1'), leave({ uid: 'sub', staffName: 'sub', atRole: 'head_of_sales', steps: [] })));
    await assertFails(updateDoc(doc(as('sub'), 'stsb_hr_leave/s1'), fin('sub', 'approved')));
    await assertSucceeds(getDoc(doc(as('hos'), 'stsb_hr_leave/s1')), 'waiting at the Head of Sales');
    await assertFails(getDoc(doc(as('wm'), 'stsb_hr_leave/s1')));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_hr_leave/s1')), 'the Director sees HR requests');
    await assertSucceeds(updateDoc(doc(as('hos'), 'stsb_hr_leave/s1'), fin('hos', 'approved')));
  });

  test('advances: the line manager checks and passes up by default; the HR Manager approves with the plan', async () => {
    await assertFails(addDoc(collection(as('rep'), 'stsb_staff_advances'), adv({ atRole: 'hr_manager', steps: [] })), 'starts with the line manager');
    await assertSucceeds(setDoc(doc(as('rep'), 'stsb_staff_advances/a1'), adv({ atRole: 'sub_admin', steps: [] })));
    await assertSucceeds(getDocs(query(collection(as('sub'), 'stsb_staff_advances'), where('status', '==', 'pending'), where('zoneId', '==', 'z1'), where('atRole', '==', 'sub_admin'))));
    await assertFails(updateDoc(doc(as('sub'), 'stsb_staff_advances/a1'), fin('sub', 'approved')), 'the line manager\'s limit is 0');
    await assertSucceeds(updateDoc(doc(as('sub'), 'stsb_staff_advances/a1'), { atRole: 'hr_manager', steps: [step('sub_admin', 'sub')] }));
    await assertFails(updateDoc(doc(as('hrm'), 'stsb_staff_advances/a1'), fin('hrm', 'approved', { approvedAmount: 900 })), 'never more than asked');
    await assertSucceeds(updateDoc(doc(as('hrm'), 'stsb_staff_advances/a1'), fin('hrm', 'approved', { approvedAmount: 800, startMonth: '2027-01', schedule: [], repayments: [], repaid: 0, balance: 800 })));
    await assertSucceeds(updateDoc(doc(as('hrm'), 'stsb_staff_advances/a1'), { status: 'active', paidOutBy: 'hrm' }), 'HR pays out once approved');
  });

  test('the Director decides above the HR Manager\'s limit; requests from before the chain keep the old rules', async () => {
    await rules({ claim: { limits: { manager: 50, hr_manager: 100, director: -1 } } });
    await seed('stsb_hr_claims/c9', { uid: 'rep', staffName: 'rep', zoneId: 'z1', kind: 'claim', date: '2026-11-10', description: 'hotel', status: 'pending', createdAt: 'now', claimType: 'Hotel', amount: 400, receiptUrl: '', atRole: 'hr_manager', steps: [step('sub_admin', 'sub')] });
    await assertFails(updateDoc(doc(as('hrm'), 'stsb_hr_claims/c9'), fin('hrm', 'approved')));
    await assertSucceeds(updateDoc(doc(as('hrm'), 'stsb_hr_claims/c9'), { atRole: 'director', steps: [step('sub_admin', 'sub'), step('hr_manager', 'hrm')] }));
    await assertSucceeds(updateDoc(doc(as('director'), 'stsb_hr_claims/c9'), fin('director', 'approved')));
    await seed('stsb_hr_claims/old', { uid: 'rep', staffName: 'rep', zoneId: 'z1', kind: 'claim', date: '2026-11-10', description: 'fuel', status: 'pending', createdAt: 'now', claimType: 'Fuel', amount: 400, receiptUrl: '' });
    await assertSucceeds(updateDoc(doc(as('sub'), 'stsb_hr_claims/old'), fin('sub', 'approved')), 'no step: as before');
  });
});

describe('acting approvers: a stand-in decides at an absent person\'s step', () => {
  const H = 3600e3;
  const act = (uid, role, actingUid, extra = {}) => ({ uid, name: uid, role, zoneId: role === 'sub_admin' ? 'z1' : '', actingUid, actingName: actingUid,
    startMs: Date.now() - H, endMs: Date.now() + 24 * H, from: '2026-12-20', to: '2026-12-21', reason: 'leave', setBy: uid, setByName: uid, setAt: 'now', ...extra });
  const seed = (path, d) => env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), path), d));
  const bill = (extra = {}) => ({ billNo: 'B1', supplierId: 's1', supplierName: 'S', total: 900, status: 'unpaid', paidAmount: 0, returnedAmount: 0, balance: 900, createdBy: 'x', createdAt: 'now',
    approval: { status: 'pending', requestedBy: 'aa', requestedByName: 'aa', requestedAt: 'now', atRole: 'head_of_accounts', steps: [{ role: 'finance', by: 'f2', name: 'f2', at: 'now' }] }, ...extra });
  const decide = (by) => ({ 'approval.status': 'approved', 'approval.decidedBy': by, 'approval.decidedByName': `${by} for hoa`, 'approval.decidedAt': 'now', 'approval.note': '' });

  test('setting one: for your own role (the HR Manager for anyone), the id names the stand-in and role, dates that are not over', async () => {
    await assertSucceeds(setDoc(doc(as('hoa'), 'stsb_acting/finance_head_of_accounts'), act('hoa', 'head_of_accounts', 'finance')));
    await assertFails(setDoc(doc(as('hoa'), 'stsb_acting/aa_head_of_accounts'), act('hoa', 'head_of_accounts', 'finance')), 'the id names the stand-in');
    await assertFails(setDoc(doc(as('finance'), 'stsb_acting/aa_head_of_accounts'), act('hoa', 'head_of_accounts', 'aa', { setBy: 'finance' })), 'not for someone else');
    await assertFails(setDoc(doc(as('hoa'), 'stsb_acting/aa_director'), act('hoa', 'director', 'aa')), 'only their own role');
    await assertFails(setDoc(doc(as('hoa'), 'stsb_acting/hoa_head_of_accounts'), act('hoa', 'head_of_accounts', 'hoa')), 'someone else stands in');
    await assertFails(setDoc(doc(as('hoa'), 'stsb_acting/aa_head_of_accounts'), act('hoa', 'head_of_accounts', 'aa', { endMs: Date.now() - H, startMs: Date.now() - 2 * H })), 'dates over');
    await assertFails(setDoc(doc(as('hoa'), 'stsb_acting/aa_head_of_accounts'), act('hoa', 'head_of_accounts', 'aa', { endMs: Date.now() + 90 * 24 * H })), 'at most 62 days');
    await assertSucceeds(setDoc(doc(as('hrm'), 'stsb_acting/aa2_director'), act('director', 'director', 'aa2', { setBy: 'hrm' })), 'HR sets it for anyone');
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_acting/finance_head_of_accounts')), 'the stand-in reads it');
    await assertFails(getDoc(doc(as('rep'), 'stsb_acting/finance_head_of_accounts')));
    await assertFails(deleteDoc(doc(as('finance'), 'stsb_acting/finance_head_of_accounts')), 'the stand-in does not remove it');
    await assertSucceeds(deleteDoc(doc(as('hoa'), 'stsb_acting/finance_head_of_accounts')));
  });

  test('finance: the stand-in decides at the Head of Accounts\' step, only in the window, never their own', async () => {
    await seed('stsb_purchase_invoices/b1', bill());
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/b1'), decide('finance')), 'no stand-in yet');
    await seed('stsb_acting/finance_head_of_accounts', act('hoa', 'head_of_accounts', 'finance', { startMs: Date.now() - 48 * H, endMs: Date.now() - H }));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/b1'), decide('finance')), 'the window is over');
    await seed('stsb_acting/finance_head_of_accounts', act('hoa', 'head_of_accounts', 'finance'));
    await seed('stsb_purchase_invoices/own', bill({ approval: { status: 'pending', requestedBy: 'finance', requestedByName: 'finance', requestedAt: 'now', atRole: 'head_of_accounts', steps: [] } }));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/own'), decide('finance')), 'never their own request');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/b1'), decide('finance')));
  });

  test('HR and discounts: a Regional Manager\'s stand-in, for that zone only', async () => {
    await seed('stsb_acting/wm_sub_admin', act('sub', 'sub_admin', 'wm'));
    const lv = (zone) => ({ uid: 'rep', staffName: 'rep', zoneId: zone, type: 'annual', from: '2026-12-01', to: '2026-12-02', half: '', days: 2, reason: 'trip', status: 'pending', createdAt: 'now', atRole: 'sub_admin', steps: [] });
    await seed('stsb_hr_leave/z1', lv('z1'));
    await seed('stsb_hr_leave/z2', lv('z2'));
    const fin = { status: 'approved', note: '', decidedAt: 'now', decidedBy: 'wm', decidedByName: 'wm for sub' };
    await assertSucceeds(getDocs(query(collection(as('wm'), 'stsb_hr_leave'), where('status', '==', 'pending'), where('zoneId', '==', 'z1'), where('atRole', '==', 'sub_admin'))));
    await assertFails(updateDoc(doc(as('wm'), 'stsb_hr_leave/z2'), fin), 'another zone');
    await assertSucceeds(updateDoc(doc(as('wm'), 'stsb_hr_leave/z1'), fin));

    await seed('stsb_acting/finance_head_of_sales', act('hos', 'head_of_sales', 'finance'));
    await seed('orders/d1', { id: 'ORD-9', createdBy: 'rep', status: 'Pending', zoneId: 'z1', subtotal: 1000, total: 1000,
      discount: { type: 'multi', amount: 300, status: 'pending', requestedBy: 'rep', atRole: 'head_of_sales', steps: [{ role: 'sub_admin', by: 'sub', name: 'sub', at: 'now' }] } });
    await assertSucceeds(getDoc(doc(as('finance'), 'orders/d1')), 'the stand-in reads it');
    await assertSucceeds(updateDoc(doc(as('finance'), 'orders/d1'), { status: 'Confirmed', total: 700, erpHeld: false, approvedBy: 'finance', approvedAt: 'now', approvedByName: 'finance for hos',
      discount: { type: 'multi', amount: 300, status: 'approved', requestedBy: 'rep', atRole: 'head_of_sales', steps: [{ role: 'sub_admin', by: 'sub', name: 'sub', at: 'now' }], decidedBy: 'finance', decidedByName: 'finance for hos', decidedAt: 'now' } }));
  });
});

describe('Purchase orders and the three-way match', () => {
  const items = [{ product: 'Milo', qty: 10, unitCost: 20 }];
  const po = (extra = {}) => ({ ref: 'ORD-1', supplier: 'ABC', items, total: 200, createdBy: 'wm', ...extra });
  const pend = (by, atRole) => ({ status: 'pending', requestedBy: by, requestedByName: by, requestedAt: 'now', atRole, steps: [] });
  const seed = () => env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [u, role] of [['finance', 'finance'], ['hoa', 'head_of_accounts'], ['director', 'director'], ['wm', 'warehouse_manager'], ['aa', 'accounts_assistant']]) {
      await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
    }
    await setDoc(doc(d, 'stsb_config/approvals'), { purchase_order: { limits: { finance: 1000, head_of_accounts: 5000, director: -1 } } });
  });
  test('placing an order follows the Approval Rules; a decided approval stays', async () => {
    await seed();
    await assertSucceeds(setDoc(doc(as('wm'), 'stsb_hq_orders/d1'), po({ status: 'draft' })), 'a draft');
    await assertFails(setDoc(doc(as('wm'), 'stsb_hq_orders/p0'), po({ status: 'ordered' })), 'the Warehouse Manager cannot place it alone');
    await assertFails(setDoc(doc(as('wm'), 'stsb_hq_orders/p0'), po({ status: 'pending_approval', approval: pend('wm', 'head_of_accounts') })), 'it starts with Finance');
    await assertFails(setDoc(doc(as('wm'), 'stsb_hq_orders/p0'), po({ status: 'pending_approval', total: 'x', approval: pend('wm', 'finance') })), 'a number total');
    await assertSucceeds(setDoc(doc(as('wm'), 'stsb_hq_orders/p1'), po({ status: 'pending_approval', approval: pend('wm', 'finance') })));
    await assertSucceeds(updateDoc(doc(as('wm'), 'stsb_hq_orders/d1'), { status: 'pending_approval', approval: pend('wm', 'finance') }), 'a draft sent for approval');
    await assertFails(updateDoc(doc(as('wm'), 'stsb_hq_orders/p1'), { status: 'ordered' }), 'not placed before it is approved');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_hq_orders/p1'), { status: 'ordered' }), 'not even by the ERP admin: the decision does it');
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_hq_orders/p2'), po({ status: 'ordered', createdBy: 'owner' })), 'the owner places it at once');
    const decide = (who, status, st) => updateDoc(doc(as(who), 'stsb_hq_orders/p1'), { status: st, 'approval.status': status, 'approval.decidedBy': who, 'approval.decidedByName': who, 'approval.decidedAt': 'now', 'approval.note': '' });
    await assertFails(decide('hoa', 'approved', 'ordered'), 'waits for Finance');
    await assertFails(decide('finance', 'approved', 'received'), 'approved means ordered');
    await assertSucceeds(decide('finance', 'approved', 'ordered'));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_hq_orders/p1'), { total: 900 }), 'the total cannot go up after approval');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_hq_orders/p1'), { approval: null }), 'the approval stays');
    await assertSucceeds(updateDoc(doc(as('wm'), 'stsb_hq_orders/p1'), { status: 'partially_received', receivedAt: 'now', receivedBy: 'wm', grns: [{ at: 'now', lines: [], billId: '' }], items }), 'goods received');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_hq_orders/p1'), { grns: [{ at: 'now', lines: [], billId: 'b1' }] }), 'Finance links the bill');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_hq_orders/p1'), { grns: [] }), 'not dropping notes');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_hq_orders/p1'), { status: 'closed' }));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_hq_orders/p1')), 'placed orders are kept');
    // Over Finance's limit: passed up, then turned down = cancelled for good.
    await assertSucceeds(setDoc(doc(as('wm'), 'stsb_hq_orders/p3'), po({ status: 'pending_approval', total: 3000, items: [{ product: 'Milo', qty: 150, unitCost: 20 }], approval: pend('wm', 'finance') })));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_hq_orders/p3'), { status: 'ordered', 'approval.status': 'approved', 'approval.decidedBy': 'finance', 'approval.decidedByName': 'f', 'approval.decidedAt': 'now', 'approval.note': '' }), 'over Finance\'s limit');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_hq_orders/p3'), { 'approval.atRole': 'head_of_accounts', 'approval.steps': [{ role: 'finance', by: 'finance', name: 'f', at: 'now' }] }));
    await assertSucceeds(updateDoc(doc(as('hoa'), 'stsb_hq_orders/p3'), { status: 'cancelled', 'approval.status': 'rejected', 'approval.decidedBy': 'hoa', 'approval.decidedByName': 'h', 'approval.decidedAt': 'now', 'approval.note': 'too much' }));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_hq_orders/p3'), { status: 'ordered' }), 'cancelled stays cancelled');
    await assertSucceeds(deleteDoc(doc(as('wm'), 'stsb_hq_orders/p3')), 'a cancelled order can be removed');
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_config/threeWayMatch')));
    await assertSucceeds(setDoc(doc(as('hoa'), 'stsb_config/threeWayMatch'), { pricePct: 3, amount: 5, requirePo: false }));
    await assertFails(setDoc(doc(as('finance'), 'stsb_config/threeWayMatch'), { pricePct: 50 }));
  });
  test('a held bill: only the server checks it; the Head of Accounts or a Director approves the difference', async () => {
    await seed();
    const bill = (extra = {}) => ({ billNo: 'B-1', supplierId: 's1', supplierName: 'ABC', total: 240, balance: 240, status: 'unpaid', date: '2026-12-01', hqOrderId: 'p1', createdBy: 'finance', ...extra });
    await assertFails(setDoc(doc(as('finance'), 'stsb_purchase_invoices/b0'), bill({ matchHold: false })), 'cannot say it is not held');
    await assertFails(setDoc(doc(as('finance'), 'stsb_purchase_invoices/b0'), bill({ match: { status: 'matched' } })), 'cannot write the check');
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_purchase_invoices/b1'), bill({ matchHold: true })));
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'stsb_purchase_invoices/b1'), { match: { status: 'mismatch', billed: 240, expected: 220, issues: ['x'] } }));
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/b1'), { matchHold: false }), 'Finance cannot release it');
    await assertFails(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/b1'), { notes: 'x', match: { status: 'matched' } }), 'nor change the check');
    await assertSucceeds(updateDoc(doc(as('finance'), 'stsb_purchase_invoices/b1'), { notes: 'asked for a credit note' }), 'other edits are fine');
    const release = (who) => updateDoc(doc(as(who), 'stsb_purchase_invoices/b1'), { matchHold: false, 'match.released': { by: who, byName: who, at: 'now', note: 'agreed' }, updatedAt: 'now' });
    await assertFails(release('finance'));
    await assertFails(updateDoc(doc(as('hoa'), 'stsb_purchase_invoices/b1'), { matchHold: false, 'match.released': { by: 'director', note: 'x' } }), 'in their own name');
    await assertFails(updateDoc(doc(as('hoa'), 'stsb_purchase_invoices/b1'), { matchHold: false, 'match.status': 'matched', 'match.released': { by: 'hoa', note: 'x' } }), 'only the release');
    await assertSucceeds(release('hoa'));
    await assertSucceeds(setDoc(doc(as('hoa'), 'stsb_purchase_invoices/b2'), bill({ billNo: 'B-2', matchHold: true, createdBy: 'hoa' })));
    await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'stsb_purchase_invoices/b2'), { match: { status: 'mismatch' } }));
    await assertFails(updateDoc(doc(as('hoa'), 'stsb_purchase_invoices/b2'), { matchHold: false, 'match.released': { by: 'hoa', byName: 'hoa', at: 'now', note: 'x' } }), 'not on a bill they entered');
    await assertSucceeds(updateDoc(doc(as('director'), 'stsb_purchase_invoices/b2'), { matchHold: false, 'match.released': { by: 'director', byName: 'd', at: 'now', note: 'x' } }), 'a Director can');
  });
});

describe('Security policy (config/security) and sign-in records', () => {
  const pol = (uid, extra = {}) => ({ idleMinutes: 30, adminOtp: false, minPasswordLength: 10, ipAllow: ['203.0.113.0/24'],
    updatedBy: uid, updatedByName: uid, updatedAt: '2026-12-20T02:00:00.000Z', ...extra });
  test('the owner sets the policy; staff read it; nothing odd gets in', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'config/security'), pol('owner')));
    await assertSucceeds(getDoc(doc(as('rep'), 'config/security')), 'the apps read the idle time and password length');
    await assertFails(setDoc(doc(as('rep'), 'config/security'), pol('rep')));
    await assertFails(setDoc(doc(as('admin'), 'config/security'), pol('admin')), 'a zone admin is not the owner');
    await assertFails(setDoc(doc(as('owner'), 'config/security'), pol('sa')), 'in someone else\'s name');
    await assertFails(setDoc(doc(as('owner'), 'config/security'), pol('owner', { idleMinutes: 7 })), 'only the listed idle times');
    await assertFails(setDoc(doc(as('owner'), 'config/security'), pol('owner', { minPasswordLength: 6 })), 'at least 8');
    await assertFails(setDoc(doc(as('owner'), 'config/security'), pol('owner', { adminOtp: 'yes' })));
    await assertFails(setDoc(doc(as('owner'), 'config/security'), pol('owner', { ipAllow: Array(51).fill('1.1.1.1') })), 'at most 50 addresses');
    await assertFails(setDoc(doc(as('owner'), 'config/security'), pol('owner', { modules: ['pos'] })), 'not the plan');
    await assertFails(setDoc(doc(as('owner'), 'config/subscription'), { status: 'active' }), 'the plan stays the platform\'s');
  });
  test('two-step sign-in turned on by the company\'s own policy', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'config/subscription'), { status: 'active', adminOtp: false }));
    await assertSucceeds(getDoc(doc(asNoOtp('admin'), 'orders/o1')), 'off');
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'config/security'), pol('owner', { adminOtp: true })));
    await assertFails(getDoc(doc(asNoOtp('admin'), 'orders/o1')), 'on: a code is needed');
    await assertSucceeds(getDoc(doc(as('admin'), 'orders/o1')), 'with the code');
  });
  test('admins read sign-ins and failed attempts; nobody writes them in the app', async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      await setDoc(doc(c.firestore(), 'signins/rep_1_sales'), { uid: 'rep', app: 'sales' });
      await setDoc(doc(c.firestore(), 'signinFails/f1'), { email: 'r***@x.com', app: 'erp' });
      await setDoc(doc(c.firestore(), 'securityStatus/auth'), { ok: true });
    });
    for (const p of ['signins/rep_1_sales', 'signinFails/f1', 'securityStatus/auth']) {
      await assertSucceeds(getDoc(doc(as('owner'), p)), p);
      await assertSucceeds(getDoc(doc(as('admin'), p)), p);
      await assertFails(getDoc(doc(as('rep'), p)), p);
      await assertFails(setDoc(doc(as('owner'), p), { ok: 1 }), 'the server writes ' + p);
    }
    await assertFails(addDoc(collection(anon(), 'signinFails'), { email: 'x' }), 'failed attempts go through the server, rate-limited');
  });
});

describe('Foreign-currency bills and payments (js/fx.js)', () => {
  const rate = (uid, extra = {}) => ({ currency: 'USD', date: '2026-12-20', rate: 4.45, by: uid, byName: uid, at: '2026-12-20T02:00:00.000Z', ...extra });
  test('Finance keeps the exchange rates, one per currency and day', async () => {
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_fx_rates/USD_2026-12-20'), rate('finance')));
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_fx_rates/USD_2026-12-20'), rate('owner', { rate: 4.46 })), 'corrected');
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_fx_rates/USD_2026-12-20')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_fx_rates/USD_2026-12-20')));
    await assertFails(setDoc(doc(as('rep'), 'stsb_fx_rates/USD_2026-12-21'), rate('rep', { date: '2026-12-21' })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_fx_rates/USD_2026-12-21'), rate('finance')), 'the id is the currency and the day');
    await assertFails(setDoc(doc(as('finance'), 'stsb_fx_rates/USD_2026-12-20'), rate('owner')), 'in their own name');
    await assertFails(setDoc(doc(as('finance'), 'stsb_fx_rates/USD_2026-12-20'), rate('finance', { rate: 0 })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_fx_rates/usd_2026-12-20'), rate('finance', { currency: 'usd' })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_fx_rates/USD_2026-12-20'), rate('finance', { note: 'x' })), 'nothing extra');
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_fx_rates/USD_2026-12-20')));
  });
  test('a foreign bill is worth its amount × its rate, and keeps them', async () => {
    const b = (extra = {}) => ({ billNo: 'US-1', supplierId: 's', total: 4450, balance: 4450, status: 'unpaid', currency: 'USD', fxTotal: 1000, fxRate: 4.45, ...extra });
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_purchase_invoices/fx1'), b()));
    await assertFails(setDoc(doc(as('owner'), 'stsb_purchase_invoices/fx2'), b({ total: 4000 })), 'not what the rate gives');
    await assertFails(setDoc(doc(as('owner'), 'stsb_purchase_invoices/fx2'), b({ fxRate: 0, total: 0 })));
    await assertFails(setDoc(doc(as('owner'), 'stsb_purchase_invoices/fx2'), b({ currency: 'dollars' })));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_purchase_invoices/fx1'), { fxRate: 4 }), 'the rate stays');
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_purchase_invoices/fx1'), { balance: 2225, status: 'partial' }), 'paid in part');
  });
  test('a foreign payment: bank amount at the day\'s rate, the difference is the gain or loss', async () => {
    const p = (extra = {}) => ({ supplierId: 's', billId: 'fx1', amount: 4450, unapplied: 0, allocations: [], method: 'transfer', date: '2026-12-20',
      currency: 'USD', fxAmount: 1000, fxRate: 4.4, cashAmount: 4400, fxGainLoss: 50, ...extra });
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_supplier_payments/fp1'), p()));
    await assertFails(setDoc(doc(as('owner'), 'stsb_supplier_payments/fp2'), p({ cashAmount: 4000 })), 'not the day\'s rate');
    await assertFails(setDoc(doc(as('owner'), 'stsb_supplier_payments/fp2'), p({ fxGainLoss: 500 })), 'the gain is what it is');
    await assertFails(setDoc(doc(as('owner'), 'stsb_supplier_payments/fp2'), p({ billId: '' })), 'one bill at a time');
    await assertFails(setDoc(doc(as('owner'), 'stsb_supplier_payments/fp2'), { supplierId: 's', amount: 100, cashAmount: 50 }), 'no bank amount without the currency');
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_supplier_payments/fp3'), { supplierId: 's', amount: 100 }), 'in our own currency, as before');
  });
});

describe('Group: link keys stay on the server', () => {
  test('nobody reads or writes the keys; the Director and the owner see the companies', async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      await setDoc(doc(c.firestore(), 'stsb_group_link/state'), { keyHash: 'x' });
      await setDoc(doc(c.firestore(), 'stsb_group_keys/acme-sg'), { key: 'k' });
      await setDoc(doc(c.firestore(), 'stsb_group_members/acme-sg'), { name: 'Acme SG', currency: 'SGD' });
      await setDoc(doc(c.firestore(), 'stsb_config/groupParties'), { outlets: ['o1'], suppliers: [] });
    });
    for (const u of ['owner', 'director', 'finance', 'rep']) {
      await assertFails(getDoc(doc(as(u), 'stsb_group_link/state')), u);
      await assertFails(getDoc(doc(as(u), 'stsb_group_keys/acme-sg')), u);
      await assertFails(setDoc(doc(as(u), 'stsb_group_keys/evil'), { key: 'k' }), u);
    }
    await assertSucceeds(getDoc(doc(as('owner'), 'stsb_group_members/acme-sg')));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_group_members/acme-sg')));
    await assertFails(getDoc(doc(as('finance'), 'stsb_group_members/acme-sg')));
    await assertFails(setDoc(doc(as('owner'), 'stsb_group_members/evil'), { name: 'x' }), 'only the server adds, after checking the code');
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_config/groupParties')));
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_config/groupParties'), { outlets: [], suppliers: ['s1'] }));
    await assertFails(setDoc(doc(as('director'), 'stsb_config/groupParties'), { outlets: [], suppliers: [] }), 'the Director only reads');
  });
});

describe('Sales invoices and customer payments in another currency (js/fx.js)', () => {
  const inv = (extra = {}) => ({ invoiceNo: 'INV-FX1', outletId: 'out1', total: 4450, status: 'issued', currency: 'USD', fxRate: 4.45, fxTotal: 1000, ...extra });
  test('an invoice is worth its amount in the customer\'s currency × the rate, and keeps them', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_invoices/INV-FX1'), inv()));
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_invoices/INV-FX2'), inv({ total: 100, fxRate: 3.3, fxTotal: 30.3 })), 'rounded to the cent in their currency');
    await assertFails(setDoc(doc(as('owner'), 'stsb_invoices/INV-FX3'), inv({ fxTotal: 900 })), 'not what the rate gives');
    await assertFails(setDoc(doc(as('owner'), 'stsb_invoices/INV-FX3'), inv({ fxRate: 0 })));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_invoices/INV-FX1'), { fxRate: 4 }), 'the rate stays');
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_invoices/INV-FX1'), { notes: 'x' }));
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_invoices/INV-H1'), { invoiceNo: 'INV-H1', total: 10, status: 'issued' }), 'in our own currency, as before');
  });
  test('money received in that currency: the day\'s rate, the gain or loss is the difference', async () => {
    const c = (extra = {}) => ({ invoiceId: 'INV-FX1', outletId: 'out1', amount: 4450, method: 'transfer', date: '2026-12-20', status: 'pending_erp', submittedBy: 'finance',
      currency: 'USD', fxAmount: 1000, fxRate: 4.5, cashAmount: 4500, fxGainLoss: 50, ...extra });
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_collections/fx1'), c()));
    await assertFails(setDoc(doc(as('finance'), 'stsb_collections/fx2'), c({ cashAmount: 4000, fxGainLoss: -450 })), 'not the day\'s rate');
    await assertFails(setDoc(doc(as('finance'), 'stsb_collections/fx2'), c({ fxGainLoss: 0 })));
    await assertFails(setDoc(doc(as('finance'), 'stsb_collections/fx2'), c({ invoiceId: '' })), 'for one invoice');
    await assertFails(setDoc(doc(as('finance'), 'stsb_collections/fx2'), { amount: 10, cashAmount: 9, status: 'pending_erp', submittedBy: 'finance' }));
  });
  test('who sees and sets the customers\' currencies', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_config/customerCurrencies'), { map: { out1: 'USD' } }));
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_config/customerCurrencies')));
    await assertSucceeds(getDoc(doc(as('director'), 'stsb_config/customerCurrencies')));
    await assertFails(setDoc(doc(as('finance'), 'stsb_config/customerCurrencies'), { map: {} }), 'the owner sets them');
    await assertFails(getDoc(doc(as('rep'), 'stsb_config/customerCurrencies')));
  });
});

describe('Languages: each person\'s choice and the customers\' print languages', () => {
  test('a person keeps their own language, and only theirs', async () => {
    await assertSucceeds(setDoc(doc(as('finance'), 'stsb_user_prefs/finance'), { lang: 'bn', updatedAt: '2026-12-21T00:00:00Z' }));
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_user_prefs/finance')));
    await assertFails(getDoc(doc(as('director'), 'stsb_user_prefs/finance')));
    await assertFails(setDoc(doc(as('director'), 'stsb_user_prefs/finance'), { lang: 'ms' }), 'not someone else\'s');
    await assertFails(setDoc(doc(as('finance'), 'stsb_user_prefs/finance'), { lang: 'bn', role: 'owner' }), 'nothing else in it');
    await assertFails(setDoc(doc(as('finance'), 'stsb_user_prefs/finance'), { lang: '<script>' }));
  });
  test('who sees and sets the customers\' languages', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'stsb_config/customerLanguages'), { map: { out1: 'bn' } }));
    await assertSucceeds(getDoc(doc(as('finance'), 'stsb_config/customerLanguages')));
    await assertFails(setDoc(doc(as('finance'), 'stsb_config/customerLanguages'), { map: {} }), 'the owner sets them');
    await assertFails(getDoc(doc(as('rep'), 'stsb_config/customerLanguages')));
  });
});

describe('Purchase Manager: suppliers and purchase orders', () => {
  const items = [{ product: 'Milo', qty: 10, unitCost: 20 }];
  const po = (extra = {}) => ({ ref: 'ORD-9', supplier: 'ABC', items, total: 200, createdBy: 'pm', ...extra });
  const pend = (by, atRole) => ({ status: 'pending', requestedBy: by, requestedByName: by, requestedAt: 'now', atRole, steps: [] });
  const seed = (pmLimit) => env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [u, role] of [['finance', 'finance'], ['pm', 'purchase_manager'], ['pm2', 'purchase_manager']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
    await setDoc(doc(d, 'stsb_config/approvals'), { purchase_order: { limits: { finance: 1000, head_of_accounts: 5000, director: -1, ...(pmLimit == null ? {} : { purchase_manager: pmLimit }) } } });
    await setDoc(doc(d, 'stsb_suppliers/s1'), { name: 'ABC' });
  });
  test('with no limit set, every order waits for Finance', async () => {
    await seed(null);
    await assertFails(setDoc(doc(as('pm'), 'stsb_hq_orders/a1'), po({ status: 'ordered' })));
    await assertSucceeds(setDoc(doc(as('pm'), 'stsb_hq_orders/a2'), po({ status: 'pending_approval', approval: pend('pm', 'finance') })));
    await assertFails(updateDoc(doc(as('pm2'), 'stsb_hq_orders/a2'), { status: 'ordered', 'approval.status': 'approved', 'approval.decidedBy': 'pm2', 'approval.decidedByName': 'p', 'approval.decidedAt': 'now', 'approval.note': '' }), 'a Purchase Manager does not decide others\' orders');
    await assertSucceeds(updateDoc(doc(as('pm'), 'stsb_hq_orders/a2'), { status: 'cancelled', cancelledBy: 'pm', cancelledAt: 'now' }), 'cancels one still waiting');
    await assertSucceeds(getDoc(doc(as('pm'), 'stsb_hq_orders/a2')));
  });
  test('places their own orders up to their limit; above it they wait', async () => {
    await seed(500);
    await assertSucceeds(setDoc(doc(as('pm'), 'stsb_hq_orders/b1'), po({ status: 'ordered' })), 'within 500');
    await assertFails(setDoc(doc(as('pm'), 'stsb_hq_orders/b2'), po({ status: 'ordered', total: 800 })), 'above it');
    await assertSucceeds(setDoc(doc(as('pm'), 'stsb_hq_orders/b3'), po({ status: 'pending_approval', total: 800, approval: pend('pm', 'finance') })));
    await assertFails(updateDoc(doc(as('pm'), 'stsb_hq_orders/b1'), { status: 'received', receivedAt: 'now', receivedBy: 'pm', items }), 'the warehouse receives the goods');
  });
  test('keeps suppliers up to date but cannot delete them', async () => {
    await seed(0);
    await assertSucceeds(getDoc(doc(as('pm'), 'stsb_suppliers/s1')));
    await assertSucceeds(setDoc(doc(as('pm'), 'stsb_suppliers/s2'), { name: 'New Supplier' }));
    await assertSucceeds(updateDoc(doc(as('pm'), 'stsb_suppliers/s1'), { phone: '0123' }));
    await assertFails(deleteDoc(doc(as('pm'), 'stsb_suppliers/s1')));
    await assertFails(getDoc(doc(as('pm'), 'stsb_purchase_invoices/x')), 'supplier bills stay with Finance');
  });
});

describe('My jobs: each department reads its own list', () => {
  const seed = () => env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [u, role, status] of [['wm', 'warehouse_manager'], ['sm', 'storeman'], ['fin', 'cashier'], ['dir', 'director'], ['hr', 'hr_manager'], ['sup', 'support'], ['old', 'storeman', 'inactive']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: status || 'active' });
    for (const k of ['warehouse', 'finance', 'hr', 'management', '_all']) await setDoc(doc(d, `stsb_jobs/${k}`), { jobs: [] });
  });
  test('own department only; the Director every list; nobody writes', async () => {
    await seed();
    await assertSucceeds(getDoc(doc(as('wm'), 'stsb_jobs/warehouse')));
    await assertSucceeds(getDoc(doc(as('sm'), 'stsb_jobs/warehouse')));
    await assertFails(getDoc(doc(as('sm'), 'stsb_jobs/finance')), 'not another department');
    await assertFails(getDoc(doc(as('sm'), 'stsb_jobs/_all')), 'the counts of all are for the Director and admins');
    await assertSucceeds(getDoc(doc(as('fin'), 'stsb_jobs/finance')));
    await assertSucceeds(getDoc(doc(as('hr'), 'stsb_jobs/hr')));
    await assertFails(getDoc(doc(as('sup'), 'stsb_jobs/hr')));
    await assertFails(getDoc(doc(as('old'), 'stsb_jobs/warehouse')), 'not when inactive');
    for (const k of ['warehouse', 'finance', 'management', '_all']) await assertSucceeds(getDoc(doc(as('dir'), `stsb_jobs/${k}`)), k);
    await assertFails(setDoc(doc(as('dir'), 'stsb_jobs/warehouse'), { jobs: [] }), 'only the server writes');
    await assertFails(setDoc(doc(as('wm'), 'stsb_jobs/warehouse'), { jobs: [] }));
  });
});

describe('Scorecards: the same readers as the job lists; the Director sets targets', () => {
  const seed = () => env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [u, role] of [['wm', 'warehouse_manager'], ['fin', 'head_of_accounts'], ['dir', 'director'], ['rep', 'sales_rep']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
    for (const k of ['warehouse', 'finance', 'sales']) await setDoc(doc(d, `stsb_scorecards/${k}/months/2026-12`), { measures: [] });
  });
  test('reads and target changes', async () => {
    await seed();
    await assertSucceeds(getDoc(doc(as('wm'), 'stsb_scorecards/warehouse/months/2026-12')));
    await assertFails(getDoc(doc(as('wm'), 'stsb_scorecards/finance/months/2026-12')));
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_scorecards/sales/months/2026-12')));
    await assertSucceeds(getDoc(doc(as('dir'), 'stsb_scorecards/finance/months/2026-12')));
    await assertFails(setDoc(doc(as('dir'), 'stsb_scorecards/finance/months/2026-12'), { measures: [] }), 'only the server writes');
    await assertSucceeds(setDoc(doc(as('dir'), 'stsb_config/scorecard'), { targets: { finance: { dso: 30 } }, updatedBy: 'dir', updatedAt: 'now' }, { merge: true }));
    await assertSucceeds(getDoc(doc(as('dir'), 'stsb_config/scorecard')));
    await assertFails(setDoc(doc(as('dir'), 'stsb_config/scorecard'), { weeklyPush: false, updatedBy: 'dir', updatedAt: 'now' }, { merge: true }), 'the push switch is for admins');
    await assertFails(setDoc(doc(as('fin'), 'stsb_config/scorecard'), { targets: {}, updatedBy: 'fin', updatedAt: 'now' }, { merge: true }), 'not a head of department');
    await assertFails(getDoc(doc(as('fin'), 'stsb_config/scorecard')));
  });
});

describe('Stop supply: Finance stops and releases with a reason; reps cannot clear it', () => {
  const seed = () => env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [u, role] of [['fin', 'finance'], ['hoa', 'head_of_accounts'], ['asst', 'accounts_assistant'], ['hos', 'head_of_sales']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
    await setDoc(doc(d, 'users/rep'), { role: 'sales_rep', status: 'active', name: 'Rep' });
    await setDoc(doc(d, 'outlets/o1'), { name: 'Kedai', createdBy: 'rep', supplyStopped: true, supplyStopReason: 'Bounced' });
  });
  const stop = (by, extra = {}) => ({ outletId: 'o1', outletName: 'Kedai', status: 'stopped', reason: 'Cheque bounced', auto: false, stoppedBy: by, stoppedByName: 'x', stoppedAt: 'now', releaseReason: '', releasedBy: '', releasedByName: '', releasedAt: '', ...extra });
  test('stop, release, log and the outlet fields', async () => {
    await seed();
    await assertFails(setDoc(doc(as('asst'), 'stsb_supply_stops/o1'), stop('asst')), 'an Accounts Assistant does not stop supply');
    await assertFails(setDoc(doc(as('fin'), 'stsb_supply_stops/o1'), stop('fin', { reason: 'x' })), 'a reason is needed');
    await assertFails(setDoc(doc(as('fin'), 'stsb_supply_stops/o1'), stop('hoa')), 'in their own name');
    await assertFails(setDoc(doc(as('fin'), 'stsb_supply_stops/o1'), stop('fin', { auto: true })), 'only the server stops by itself');
    await assertSucceeds(setDoc(doc(as('fin'), 'stsb_supply_stops/o1'), stop('fin')));
    await assertFails(setDoc(doc(as('hoa'), 'stsb_supply_stops/o1'), stop('fin', { status: 'released', releaseReason: '', releasedBy: 'hoa' })), 'a release needs a reason');
    await assertSucceeds(setDoc(doc(as('hoa'), 'stsb_supply_stops/o1'), stop('fin', { status: 'released', releaseReason: 'Paid in full', releasedBy: 'hoa' })));
    await assertFails(deleteDoc(doc(as('hoa'), 'stsb_supply_stops/o1')));
    await assertSucceeds(getDoc(doc(as('hos'), 'stsb_supply_stops/o1')), 'the Head of Sales sees it');
    await assertSucceeds(addDoc(collection(as('fin'), 'stsb_supply_stop_log'), { outletId: 'o1', action: 'stopped', reason: 'Cheque bounced', by: 'fin', at: 'now' }));
    await assertFails(addDoc(collection(as('fin'), 'stsb_supply_stop_log'), { outletId: 'o1', action: 'stopped', reason: 'Cheque bounced', by: 'hoa', at: 'now' }));
    await assertFails(updateDoc(doc(as('rep'), 'outlets/o1'), { supplyStopped: false }), 'a rep cannot clear the stop');
    await assertSucceeds(updateDoc(doc(as('rep'), 'outlets/o1'), { phone: '0123' }), 'other fields as before');
  });
});

describe('Rep targets: the Head of Sales reads and sets targets from the ERP', () => {
  test('root and zone copies', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['hos', 'head_of_sales'], ['dir', 'director'], ['wm', 'warehouse_manager']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
      await setDoc(doc(d, 'targets/r1-2026-12'), { userId: 'r1', month: '2026-12', amount: 1000 });
    });
    const t = { userId: 'r1', month: '2026-12', amount: 2000, lines: { Drinks: 500 } };
    await assertSucceeds(getDoc(doc(as('hos'), 'targets/r1-2026-12')));
    await assertSucceeds(setDoc(doc(as('hos'), 'targets/r1-2026-12'), t));
    await assertSucceeds(setDoc(doc(as('hos'), 'zones/z1/targets/r1-2026-12'), t));
    await assertSucceeds(getDoc(doc(as('dir'), 'targets/r1-2026-12')), 'the Director sees them');
    await assertFails(setDoc(doc(as('dir'), 'targets/r1-2026-12'), t), 'but does not set them');
    await assertFails(getDoc(doc(as('wm'), 'targets/r1-2026-12')));
  });
});

describe('Payments core: merchant settings, the locked QR mark, the payment audit', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const cfg = (by, extra = {}) => ({ status: 'approved', provider: 'bank_qr', merchantId: '', methods: ['qr'], qrName: 'DuitNow QR', qrImage: PNG, qrAccount: 'Kedai Sdn Bhd',
    settlementBank: 'Maybank', settlementLast4: '4321', note: '', updatedBy: by, updatedByName: by, updatedAt: 'now', ...extra });
  test('who keeps the settings, who reads them, nobody writes the audit', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['dir', 'director'], ['hoa', 'head_of_accounts'], ['fin', 'finance'], ['wm9', 'warehouse_manager']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
      await setDoc(doc(d, 'users/rep'), { role: 'sales_rep', status: 'active', name: 'Rep' });
      await setDoc(doc(d, 'stsb_payment_audit/e1'), { kind: 'payment', action: 'entered' });
    });
    await assertSucceeds(setDoc(doc(as('dir'), 'stsb_config/merchant'), cfg('dir')));
    await assertSucceeds(setDoc(doc(as('hoa'), 'stsb_config/merchant'), cfg('hoa')));
    await assertFails(setDoc(doc(as('fin'), 'stsb_config/merchant'), cfg('fin')), 'Finance reads, does not change');
    await assertFails(setDoc(doc(as('dir'), 'stsb_config/merchant'), cfg('hoa')), 'in their own name');
    await assertFails(setDoc(doc(as('dir'), 'stsb_config/merchant'), cfg('dir', { apiKey: 'sk_live_x' })), 'no keys');
    await assertFails(setDoc(doc(as('dir'), 'stsb_config/merchant'), cfg('dir', { qrImage: 'x'.repeat(400001) })), 'picture size');
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_config/merchant')), 'delivery staff see the QR');
    await assertSucceeds(getDoc(doc(as('fin'), 'stsb_config/merchant')));
    await assertFails(getDoc(doc(as('wm9'), 'stsb_config/merchant')));

    await assertSucceeds(getDoc(doc(as('fin'), 'stsb_payment_audit/e1')));
    await assertFails(getDoc(doc(as('wm9'), 'stsb_payment_audit/e1')));
    await assertFails(setDoc(doc(as('dir'), 'stsb_payment_audit/e2'), { kind: 'payment' }), 'only the server writes');
    await assertFails(updateDoc(doc(as('dir'), 'stsb_payment_audit/e1'), { action: 'x' }));
    await assertFails(deleteDoc(doc(as('dir'), 'stsb_payment_audit/e1')));
  });
  test('a QR payment cannot lose its mark', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'users/rep'), { role: 'sales_rep', status: 'active', name: 'Rep' });
      await setDoc(doc(d, 'collections/q1'), { id: 'Q-1', outletId: 'out1', amount: 50, mode: 'DuitNow QR', date: '2026-12-21', createdBy: 'rep', awaitConfirm: true, payChannel: 'qr' });
    });
    await assertFails(updateDoc(doc(as('rep'), 'collections/q1'), { awaitConfirm: false }));
    await assertFails(updateDoc(doc(as('rep'), 'collections/q1'), { payChannel: 'cash' }));
    await assertSucceeds(setDoc(doc(as('rep'), 'collections/q2'), { id: 'Q-2', outletId: 'out1', amount: 20, mode: 'DuitNow QR', date: '2026-12-21', createdBy: 'rep', awaitConfirm: true, payChannel: 'qr' }));
  });
});

describe('Delivery feedback: only the server writes; the right department resolves with a note', () => {
  const fb = (extra = {}) => ({ orderId: 'o1', outletId: 'out1', rating: 2, problem: 'missing', text: 'No milk', photo: '', at: '2026-12-21T10:00:00Z',
    status: 'open', dept: 'warehouse', dueAt: '2026-12-23T10:00:00Z', ...extra });
  const done = (by, extra = {}) => ({ status: 'resolved', resolution: 'Sent the milk', resolvedBy: by, resolvedByName: by, resolvedAt: 'now', ...extra });
  test('read, resolve, nothing else', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['wm7', 'warehouse_manager'], ['fin7', 'finance'], ['dir7', 'director'], ['pm7', 'purchase_manager']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
      await setDoc(doc(d, 'stsb_delivery_feedback/o1'), fb());
      await setDoc(doc(d, 'stsb_delivery_feedback/o2'), fb({ orderId: 'o2', dept: 'finance', problem: 'wrong_price' }));
      await setDoc(doc(d, 'stsb_delivery_feedback/o3'), fb({ orderId: 'o3', status: 'none', dept: null }));
    });
    await assertSucceeds(getDoc(doc(as('wm7'), 'stsb_delivery_feedback/o1')));
    await assertSucceeds(getDoc(doc(as('fin7'), 'stsb_delivery_feedback/o1')));
    await assertFails(getDoc(doc(as('pm7'), 'stsb_delivery_feedback/o1')));
    await assertFails(setDoc(doc(as('dir7'), 'stsb_delivery_feedback/o9'), fb()), 'only the server creates');
    await assertFails(deleteDoc(doc(as('dir7'), 'stsb_delivery_feedback/o1')));
    await assertFails(updateDoc(doc(as('fin7'), 'stsb_delivery_feedback/o1'), done('fin7')), 'not Finance\'s case');
    await assertFails(updateDoc(doc(as('wm7'), 'stsb_delivery_feedback/o1'), done('wm7', { resolution: 'ok' })), 'a real note');
    await assertFails(updateDoc(doc(as('wm7'), 'stsb_delivery_feedback/o1'), done('fin7')), 'in their own name');
    await assertFails(updateDoc(doc(as('wm7'), 'stsb_delivery_feedback/o1'), done('wm7', { rating: 5 })), 'the rating stays');
    await assertSucceeds(updateDoc(doc(as('wm7'), 'stsb_delivery_feedback/o1'), done('wm7')));
    await assertFails(updateDoc(doc(as('wm7'), 'stsb_delivery_feedback/o1'), done('wm7', { resolution: 'Again' })), 'once');
    await assertSucceeds(updateDoc(doc(as('fin7'), 'stsb_delivery_feedback/o2'), done('fin7')));
    await assertFails(updateDoc(doc(as('dir7'), 'stsb_delivery_feedback/o3'), done('dir7')), 'not a case');
  });
});

describe('Urgent delivery: the DIC quotes and books; only the server records the answer', () => {
  const quote = (by, extra = {}) => ({ urgentState: 'quoted', urgentCharge: 80, urgentTransporter: 'Lori A', urgentVehicle: '', urgentCost: null, urgentNote: '',
    urgentQuotedAt: 'now', urgentQuotedBy: by, urgentQuotedByName: by, updatedAt: 'now', ...extra });
  test('quote, answer, transport', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['dic8', 'dic'], ['wm8', 'warehouse_manager']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
      await setDoc(doc(d, 'users/rep8'), { role: 'sales_rep', status: 'active', name: 'Rep' });
      await setDoc(doc(d, 'stsb_orders/u1'), { status: 'processing', urgent: true, urgentReason: 'Opening', total: 100 });
      await setDoc(doc(d, 'stsb_orders/u2'), { status: 'processing', total: 100 });
    });
    await assertFails(updateDoc(doc(as('wm8'), 'stsb_orders/u1'), quote('wm8')), 'only the DIC');
    await assertFails(updateDoc(doc(as('dic8'), 'stsb_orders/u2'), quote('dic8')), 'only an urgent order');
    await assertFails(updateDoc(doc(as('dic8'), 'stsb_orders/u1'), quote('dic8', { urgentCharge: 0 })), 'a charge');
    await assertFails(updateDoc(doc(as('dic8'), 'stsb_orders/u1'), quote('wm8')), 'in their own name');
    await assertFails(updateDoc(doc(as('dic8'), 'stsb_orders/u1'), quote('dic8', { total: 180 })), 'nothing else');
    await assertSucceeds(updateDoc(doc(as('dic8'), 'stsb_orders/u1'), quote('dic8')));
    await assertFails(updateDoc(doc(as('dic8'), 'stsb_orders/u1'), { urgentState: 'accepted', updatedAt: 'now' }), 'never agreed by staff');
    await assertFails(updateDoc(doc(as('dic8'), 'stsb_orders/u1'), { urgentState: 'sent', urgentCost: 60, urgentSentBy: 'dic8', updatedAt: 'now' }), 'not before the customer agreed');
    await env.withSecurityRulesDisabled(async (ctx) => { await updateDoc(doc(ctx.firestore(), 'stsb_orders/u1'), { urgentState: 'accepted' }); });
    await assertFails(updateDoc(doc(as('dic8'), 'stsb_orders/u1'), { urgentState: 'sent', urgentCost: 60, urgentSentBy: 'dic8', urgentCharge: 120, updatedAt: 'now' }), 'the charge stays');
    await assertSucceeds(updateDoc(doc(as('dic8'), 'stsb_orders/u1'), { urgentState: 'sent', urgentCost: 60, urgentSentBy: 'dic8', urgentSentAt: 'now', urgentTransporter: 'Lori A', updatedAt: 'now' }));
    await assertFails(updateDoc(doc(as('dic8'), 'stsb_orders/u1'), { urgentState: 'withdrawn', urgentWithdrawnReason: 'x', updatedAt: 'now' }), 'already sent');
    await assertFails(setDoc(doc(as('rep8'), 'orders/n1'), { id: 'ORD-N1', createdBy: 'rep8', outletId: 'o', urgent: true, urgentReason: 'x', urgentState: 'accepted', urgentCharge: 500 }), 'no quote from the app');
    await assertSucceeds(setDoc(doc(as('rep8'), 'orders/n2'), { id: 'ORD-N2', createdBy: 'rep8', outletId: 'o', urgent: true, urgentReason: 'Opening' }));
  });
});

describe('Route profit: only the server writes the figures; the Director and the Head of Accounts set minimums', () => {
  const cfg = (by, extra = {}) => ({ accounts: [6300], minOn: true, minOrders: { North: 420 }, updatedBy: by, updatedByName: by, updatedAt: 'now', ...extra });
  test('read, write and settings', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['dir9', 'director'], ['hoa9', 'head_of_accounts'], ['fin9', 'finance'], ['dic9', 'dic'], ['wm10', 'warehouse_manager']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
      await setDoc(doc(d, 'users/rep9'), { role: 'sales_rep', status: 'active', name: 'Rep' });
      await setDoc(doc(d, 'stsb_route_profit/2026-12'), { month: '2026-12', routes: [] });
    });
    for (const u of ['dir9', 'fin9', 'dic9']) await assertSucceeds(getDoc(doc(as(u), 'stsb_route_profit/2026-12')));
    await assertFails(getDoc(doc(as('wm10'), 'stsb_route_profit/2026-12')), 'not the warehouse');
    await assertFails(getDoc(doc(as('rep9'), 'stsb_route_profit/2026-12')), 'not reps');
    await assertFails(setDoc(doc(as('dir9'), 'stsb_route_profit/2026-12'), { month: '2026-12' }), 'only the server');
    await assertFails(setDoc(doc(as('fin9'), 'stsb_config/routeProfit'), cfg('fin9')), 'not Finance');
    await assertFails(setDoc(doc(as('dir9'), 'stsb_config/routeProfit'), cfg('hoa9')), 'in their own name');
    await assertFails(setDoc(doc(as('dir9'), 'stsb_config/routeProfit'), cfg('dir9', { extra: 1 })), 'only these fields');
    await assertSucceeds(setDoc(doc(as('hoa9'), 'stsb_config/routeProfit'), cfg('hoa9')));
    await assertSucceeds(setDoc(doc(as('dir9'), 'stsb_config/routeProfit'), cfg('dir9', { minOn: false })));
    await assertSucceeds(getDoc(doc(as('rep9'), 'stsb_config/routeProfit')), 'reps read the minimums');
    await assertFails(setDoc(doc(as('rep9'), 'stsb_config/routeProfit'), cfg('rep9')));
  });
});

describe('Staff roles: the Director, HR and admins ask; only the server changes the role', () => {
  const ask = (by, uid, extra = {}) => ({ uid, role: 'finance', zoneId: '', reason: 'Moved to Finance', by, byName: by, requestedAt: 'now', ...extra });
  test('who may ask, and the request stays as the log', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['dirR', 'director'], ['hrR', 'hr_manager'], ['finR', 'finance']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
      await setDoc(doc(d, 'users/admR'), { role: 'admin', status: 'active', zoneId: 'z1' });
      await setDoc(doc(d, 'users/repR'), { role: 'sales_rep', status: 'active', zoneId: 'z1' });
      await setDoc(doc(d, 'users/repR2'), { role: 'sales_rep', status: 'active', zoneId: 'z1' });
    });
    await assertSucceeds(setDoc(doc(as('dirR'), 'stsb_role_changes/c1'), ask('dirR', 'repR')));
    await assertSucceeds(setDoc(doc(as('hrR'), 'stsb_role_changes/c2'), ask('hrR', 'repR')));
    await assertSucceeds(setDoc(doc(as('admR'), 'stsb_role_changes/c3'), ask('admR', 'repR')));
    await assertFails(setDoc(doc(as('finR'), 'stsb_role_changes/c4'), ask('finR', 'repR')), 'not Finance');
    await assertFails(setDoc(doc(as('repR'), 'stsb_role_changes/c5'), ask('repR', 'repR2')), 'not reps');
    await assertFails(setDoc(doc(as('dirR'), 'stsb_role_changes/c6'), ask('dirR', 'dirR')), 'never your own');
    await assertFails(setDoc(doc(as('dirR'), 'stsb_role_changes/c7'), ask('hrR', 'repR')), 'in their own name');
    await assertFails(setDoc(doc(as('dirR'), 'stsb_role_changes/c8'), ask('dirR', 'repR', { reason: 'x' })), 'a reason');
    await assertFails(setDoc(doc(as('dirR'), 'stsb_role_changes/c9'), ask('dirR', 'repR', { status: 'done' })), 'never the result');
    await assertFails(updateDoc(doc(as('dirR'), 'stsb_role_changes/c1'), { role: 'admin' }), 'kept as asked');
    await assertFails(deleteDoc(doc(as('dirR'), 'stsb_role_changes/c1')), 'never deleted');
    await assertSucceeds(getDoc(doc(as('hrR'), 'stsb_role_changes/c1')));
    await assertSucceeds(getDoc(doc(as('admR'), 'stsb_role_changes/c3')), 'an admin reads their own');
    await assertFails(getDoc(doc(as('admR'), 'stsb_role_changes/c1')), 'not others');
    await assertFails(updateDoc(doc(as('dirR'), 'users/repR'), { role: 'finance', updatedBy: 'dirR' }), 'the role itself only through the server');
  });
});

describe('Leavers: the checklist is the server\'s; HR, the Director and admins read it', () => {
  test('read, never written by the apps', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['hrL', 'hr_manager'], ['dirL', 'director'], ['finL', 'finance']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
      await setDoc(doc(d, 'users/repL'), { role: 'sales_rep', status: 'active' });
      await setDoc(doc(d, 'stsb_leavers/repL'), { uid: 'repL', open: 3, items: [] });
    });
    for (const u of ['hrL', 'dirL']) await assertSucceeds(getDoc(doc(as(u), 'stsb_leavers/repL')), u);
    await assertFails(getDoc(doc(as('finL'), 'stsb_leavers/repL')), 'not Finance');
    await assertFails(getDoc(doc(as('repL'), 'stsb_leavers/repL')), 'not the leaver');
    await assertFails(updateDoc(doc(as('hrL'), 'stsb_leavers/repL'), { open: 0 }), 'ticks go through the server');
    await assertFails(setDoc(doc(as('dirL'), 'stsb_leavers/x'), { uid: 'x' }));
  });
});

describe('Stops and loading: the Distribution In-charge sets the stop order and the depot', () => {
  test('stop numbers and the depot', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'stsb_users/dicS'), { role: 'dic', status: 'active' });
      await setDoc(doc(d, 'stsb_users/finS'), { role: 'finance', status: 'active' });
      await setDoc(doc(d, 'stsb_orders/so1'), { status: 'processing', deliveryStatus: 'assigned', total: 10 });
    });
    const stop = (n) => ({ stopNo: n, stopPlannedAt: 'now', stopPlannedBy: 'dicS', updatedAt: 'now' });
    await assertSucceeds(updateDoc(doc(as('dicS'), 'stsb_orders/so1'), stop(3)));
    await assertFails(updateDoc(doc(as('dicS'), 'stsb_orders/so1'), stop(0)), 'from 1');
    await assertFails(updateDoc(doc(as('dicS'), 'stsb_orders/so1'), stop(1.5)), 'whole numbers');
    await assertFails(updateDoc(doc(as('dicS'), 'stsb_orders/so1'), { ...stop(2), total: 1 }), 'only the stop');
    await assertFails(updateDoc(doc(as('finS'), 'stsb_orders/so1'), stop(2)), 'not Finance');
    const depot = { depotLat: 4.6, depotLng: 101.1, updatedBy: 'dicS', updatedAt: 'now' };
    await assertSucceeds(setDoc(doc(as('dicS'), 'stsb_config/loadOrder'), depot));
    await assertFails(setDoc(doc(as('dicS'), 'stsb_config/loadOrder'), { ...depot, depotLat: 95 }), 'a real latitude');
    await assertFails(setDoc(doc(as('finS'), 'stsb_config/loadOrder'), depot));
    await assertSucceeds(getDoc(doc(as('dicS'), 'stsb_config/loadOrder')));
  });
});

describe('Expiry clearance: the server proposes; Start, Stop and Dismiss are pressed in the ERP', () => {
  test('who presses what', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['whC', 'warehouse_manager'], ['hsC', 'head_of_sales'], ['finC', 'finance']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
      await setDoc(doc(d, 'stsb_clearance/i1__A'), { status: 'proposed', pct: 30, qty: 10 });
    });
    const press = (by, extra = {}) => ({ action: 'start', actionBy: by, actionAt: 'now', actionPct: 30, ...extra });
    await assertSucceeds(updateDoc(doc(as('whC'), 'stsb_clearance/i1__A'), press('whC')));
    await assertSucceeds(updateDoc(doc(as('hsC'), 'stsb_clearance/i1__A'), press('hsC', { action: 'stop', actionAt: 'later' })));
    await assertFails(updateDoc(doc(as('whC'), 'stsb_clearance/i1__A'), press('whC', { actionPct: 95 })), 'at most 90%');
    await assertFails(updateDoc(doc(as('whC'), 'stsb_clearance/i1__A'), press('hsC')), 'in their own name');
    await assertFails(updateDoc(doc(as('whC'), 'stsb_clearance/i1__A'), { ...press('whC'), status: 'live' }), 'the status is the server\'s');
    await assertFails(updateDoc(doc(as('finC'), 'stsb_clearance/i1__A'), press('finC')), 'not Finance');
    await assertFails(setDoc(doc(as('whC'), 'stsb_clearance/new'), { status: 'proposed' }), 'proposals come from the server');
    await assertFails(getDoc(doc(as('finC'), 'stsb_clearance/i1__A')));
    const tiers = { auto: true, tiers: [{ days: 30, pct: 15 }], updatedBy: 'hsC', updatedAt: 'now' };
    await assertSucceeds(setDoc(doc(as('hsC'), 'stsb_config/clearance'), tiers));
    await assertFails(setDoc(doc(as('finC'), 'stsb_config/clearance'), { ...tiers, updatedBy: 'finC' }));
  });
});

describe('Credit applications: reps apply, Finance decides, the server changes the outlet', () => {
  const app = (by, extra = {}) => ({ outletId: 'oc1', outletName: 'Kedai', company: 'Kedai Sdn Bhd', regNo: '202301012345', ownerIc: '850101145678', phone: '0123456789',
    businessType: 'grocery', yearsTrading: 3, ownership: 'rented', bankRef: '', requestedLimit: 3000, requestedTerm: '14', photos: { shop: 'u', ssm: 'u', ic: 'u' }, note: '',
    status: 'pending', createdBy: by, createdByName: by, createdAt: 'now', ...extra });
  test('apply and decide', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['finA', 'finance'], ['astA', 'accounts_assistant'], ['dirA', 'director']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
    });
    await assertFails(setDoc(doc(as('rep'), 'stsb_credit_applications/oc1'), app('rep', { status: 'approved' })), 'starts pending');
    await assertFails(setDoc(doc(as('rep'), 'stsb_credit_applications/oc1'), app('rep', { requestedLimit: 500000 })), 'a sensible limit');
    await assertFails(setDoc(doc(as('rep'), 'stsb_credit_applications/oc2'), app('rep')), 'one per outlet, under its id');
    await assertFails(setDoc(doc(as('rep'), 'stsb_credit_applications/oc1'), app('rep2')), 'in their own name');
    await assertSucceeds(setDoc(doc(as('rep'), 'stsb_credit_applications/oc1'), app('rep')));
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_credit_applications/oc1')), 'the rep sees the answer');
    await assertFails(getDoc(doc(as('rep2'), 'stsb_credit_applications/oc1')), 'not other reps');
    await assertFails(updateDoc(doc(as('rep'), 'stsb_credit_applications/oc1'), { requestedLimit: 9000 }), 'not changed after sending');
    const decide = (by, extra = {}) => ({ decision: 'approve', decisionLimit: 2500, decisionTerm: '14', decisionNote: '', decidedBy: by, decidedAt: 'now', ...extra });
    await assertFails(updateDoc(doc(as('astA'), 'stsb_credit_applications/oc1'), decide('astA')), 'not the accounts assistant');
    await assertSucceeds(getDoc(doc(as('astA'), 'stsb_credit_applications/oc1')));
    await assertFails(updateDoc(doc(as('finA'), 'stsb_credit_applications/oc1'), decide('finA', { status: 'approved' })), 'the status is the server\'s');
    await assertFails(updateDoc(doc(as('finA'), 'stsb_credit_applications/oc1'), decide('dirA')), 'in their own name');
    await assertSucceeds(updateDoc(doc(as('finA'), 'stsb_credit_applications/oc1'), decide('finA')));
    await assertSucceeds(updateDoc(doc(as('dirA'), 'stsb_credit_applications/oc1'), decide('dirA', { decision: 'reject', decisionNote: 'Owes elsewhere' })));
    await assertFails(deleteDoc(doc(as('finA'), 'stsb_credit_applications/oc1')));
  });
});

describe('Price changes: planned by the Head of Sales or the Director, read by reps', () => {
  const plan = (by, extra = {}) => ({ productId: 'p1', productName: 'Fish ball', unit: 'pkt', oldPrice: 9, newPrice: 9.5, effectiveDate: '2027-01-05', notify: true, reason: '',
    status: 'scheduled', createdBy: by, createdByName: by, createdAt: 'now', ...extra });
  test('plan, read, cancel', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['hsP', 'head_of_sales'], ['finP', 'finance'], ['whP', 'warehouse_manager']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
    });
    await assertSucceeds(setDoc(doc(as('hsP'), 'stsb_price_changes/c1'), plan('hsP')));
    await assertFails(setDoc(doc(as('hsP'), 'stsb_price_changes/c2'), plan('hsP', { status: 'applied' })), 'starts scheduled');
    await assertFails(setDoc(doc(as('hsP'), 'stsb_price_changes/c3'), plan('hsP', { effectiveDate: '5 Jan' })), 'a date');
    await assertFails(setDoc(doc(as('whP'), 'stsb_price_changes/c4'), plan('whP')), 'not the warehouse');
    await assertFails(setDoc(doc(as('rep'), 'stsb_price_changes/c5'), plan('rep')), 'not reps');
    await assertSucceeds(getDoc(doc(as('rep'), 'stsb_price_changes/c1')), 'reps see what is coming');
    await assertSucceeds(getDoc(doc(as('finP'), 'stsb_price_changes/c1')));
    await assertFails(updateDoc(doc(as('hsP'), 'stsb_price_changes/c1'), { newPrice: 20 }), 'cancel only');
    await assertSucceeds(updateDoc(doc(as('hsP'), 'stsb_price_changes/c1'), { status: 'cancelled', cancelledBy: 'hsP', cancelledAt: 'now' }));
    await assertFails(updateDoc(doc(as('hsP'), 'stsb_price_changes/c1'), { status: 'scheduled' }), 'cancelled stays cancelled');
    await assertSucceeds(setDoc(doc(as('hsP'), 'stsb_config/priceNotice'), { noticeDays: 7, lang: 'both', updatedBy: 'hsP', updatedAt: 'now' }));
    await assertFails(setDoc(doc(as('hsP'), 'stsb_config/priceNotice'), { noticeDays: 60, lang: 'en', updatedBy: 'hsP', updatedAt: 'now' }), 'at most 30 days');
    await assertSucceeds(getDoc(doc(as('hsP'), 'products/none')), 'the Head of Sales reads the catalog');
  });
});

describe('Shop offers: the Head of Sales sends, a Director approves', () => {
  const offer = (by, extra = {}) => ({ name: 'Frozen mix', kind: 'mix', pids: ['p1', 'p2'], productNames: ['A', 'B'], unit: 'CTN', steps: [{ minQty: 10, pct: 2 }],
    tiers: [], startDate: '', endDate: '', status: 'pending', createdBy: by, createdByName: by, createdAt: 'now', ...extra });
  test('send, approve, turn down, end', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['hsO', 'head_of_sales'], ['dirO', 'director'], ['finO', 'finance']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
    });
    await assertSucceeds(setDoc(doc(as('hsO'), 'stsb_shop_offers/a'), offer('hsO')));
    await assertFails(setDoc(doc(as('hsO'), 'stsb_shop_offers/b'), offer('hsO', { status: 'live', approvedBy: 'hsO' })), 'the Head of Sales cannot set one live');
    await assertFails(setDoc(doc(as('finO'), 'stsb_shop_offers/c'), offer('finO')), 'not Finance');
    await assertFails(setDoc(doc(as('hsO'), 'stsb_shop_offers/d'), offer('hsO', { steps: [] })), 'a step');
    await assertFails(setDoc(doc(as('hsO'), 'stsb_shop_offers/e'), offer('hsO', { unit: 'BOX' })));
    await assertSucceeds(setDoc(doc(as('dirO'), 'stsb_shop_offers/f'), offer('dirO', { status: 'live', approvedBy: 'dirO', approvedByName: 'D', approvedAt: 'now' })), 'a Director sets it live');
    await assertFails(getDoc(doc(as('finO'), 'stsb_shop_offers/a')));
    await assertFails(updateDoc(doc(as('hsO'), 'stsb_shop_offers/a'), { status: 'live', approvedBy: 'hsO', approvedByName: 'H', approvedAt: 'now' }), 'not their own approval');
    await assertFails(updateDoc(doc(as('dirO'), 'stsb_shop_offers/a'), { status: 'live', approvedBy: 'dirO', approvedAt: 'now', steps: [{ minQty: 1, pct: 50 }] }), 'approve only');
    await assertSucceeds(updateDoc(doc(as('dirO'), 'stsb_shop_offers/a'), { status: 'live', approvedBy: 'dirO', approvedByName: 'D', approvedAt: 'now' }));
    await assertFails(updateDoc(doc(as('dirO'), 'stsb_shop_offers/a'), { status: 'rejected', approvedBy: 'dirO' }), 'decided once');
    await assertSucceeds(updateDoc(doc(as('hsO'), 'stsb_shop_offers/a'), { status: 'ended', endedBy: 'hsO', endedByName: 'H', endedAt: 'now' }), 'the sender ends their own');
    await assertFails(updateDoc(doc(as('hsO'), 'stsb_shop_offers/f'), { status: 'ended', endedBy: 'hsO', endedAt: 'now' }), 'not someone else\'s');
    await assertSucceeds(updateDoc(doc(as('dirO'), 'stsb_shop_offers/f'), { status: 'ended', endedBy: 'dirO', endedByName: 'D', endedAt: 'now' }));
    await assertSucceeds(setDoc(doc(as('hsO'), 'stsb_shop_offers/g'), offer('hsO')));
    await assertSucceeds(updateDoc(doc(as('dirO'), 'stsb_shop_offers/g'), { status: 'rejected', approvedBy: 'dirO', approvedByName: 'D', approvedAt: 'now', rejectReason: 'Too much' }));
    await assertFails(deleteDoc(doc(as('dirO'), 'stsb_shop_offers/g')));
  });
});

describe('Bank deposits recorded as outlet payments; backup checks are the server\'s', () => {
  test('the payment is noted on the bank line', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const [u, role] of [['finB', 'finance'], ['astB', 'accounts_assistant']]) await setDoc(doc(d, `stsb_users/${u}`), { role, status: 'active' });
      await setDoc(doc(d, 'stsb_bank_lines/L1'), { statementId: 's', date: '2026-12-01', desc: 'IBG', ref: '', amount: 200, balance: null, status: 'open' });
      await setDoc(doc(d, 'stsb_backup_checks/2026-12-22'), { ok: true });
    });
    const mark = { paymentId: 'col1', outletId: 'o1', matchedBy: 'finB', matchedByName: 'Fin', matchedAt: 'now' };
    await assertSucceeds(updateDoc(doc(as('finB'), 'stsb_bank_lines/L1'), mark));
    await assertFails(updateDoc(doc(as('finB'), 'stsb_bank_lines/L1'), { amount: 300 }), 'the bank amount never changes');
    await assertFails(updateDoc(doc(as('astB'), 'stsb_bank_lines/L1'), mark), 'not the accounts assistant');
    await assertSucceeds(getDoc(doc(as('owner'), 'stsb_backup_checks/2026-12-22')));
    await assertFails(getDoc(doc(as('finB'), 'stsb_backup_checks/2026-12-22')));
    await assertFails(setDoc(doc(as('owner'), 'stsb_backup_checks/x'), { ok: true }), 'server only');
  });
});

describe('shop problem reports (functions/shop-problems.js)', () => {
  test('fetched by the server; an ERP admin accepts or turns one down, nothing else', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      const base = { orderRef: 'WEB-ABC', erpOrderId: 'WEB-ABC', lines: [{ sku: 'A', qty: 1 }], resolution: 'refund', value: 10 };
      await setDoc(doc(d, 'stsb_shop_problems/p1'), { ...base, status: 'open' });
      await setDoc(doc(d, 'stsb_shop_problems/p2'), { ...base, status: 'accepted' });
    });
    const by = (uid, extra = {}) => ({ status: 'accepted', decisionNote: '', decidedBy: uid, decidedByName: uid, decidedAt: 'x', ...extra });
    await assertSucceeds(getDoc(doc(as('owner'), 'stsb_shop_problems/p1')));
    await assertFails(getDoc(doc(as('rep'), 'stsb_shop_problems/p1')));
    await assertFails(setDoc(doc(as('owner'), 'stsb_shop_problems/p3'), { status: 'open' }), 'server only');
    await assertFails(updateDoc(doc(as('rep'), 'stsb_shop_problems/p1'), by('rep')));
    await assertFails(updateDoc(doc(as('owner'), 'stsb_shop_problems/p1'), by('someoneElse')), 'in their own name');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_shop_problems/p1'), { ...by('owner'), value: 999 }), 'the report stays the customer\'s');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_shop_problems/p1'), by('owner', { status: 'rejected' })), 'a reason to turn down');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_shop_problems/p1'), by('owner', { status: 'done' })), 'only the server settles it');
    await assertFails(updateDoc(doc(as('owner'), 'stsb_shop_problems/p2'), by('owner')), 'already decided');
    await assertSucceeds(updateDoc(doc(as('owner'), 'stsb_shop_problems/p1'), by('owner')));
    await assertFails(deleteDoc(doc(as('owner'), 'stsb_shop_problems/p1')));
  });
});
