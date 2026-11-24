// The online shop's extras in the ERP: stock changes from the shop's admin,
// "Chat with us" chats and business sign-ups (functions/shop-extras.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const X = require('../functions/shop-extras.js');
const SL = require('../functions/stock-ledger.js');
const shop = require('../functions/shop-sync.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const NOW = '2026-11-22T02:00:00.000Z';
const index = { bySku: { 'rice-5': 'inv1' }, byName: { 'gula 2kg': 'inv2' } };

test('a stock change from the shop becomes an ERP stock request, posted or approved as the ERP\'s own', () => {
  assert.equal(X.invIdFor({ sku: 'RICE-5' }, index), 'inv1');
  assert.equal(X.invIdFor({ sku: '', name: 'Gula 2kg' }, index), 'inv2');
  assert.equal(X.invIdFor(null, index), '');
  const { request } = X.erpStockRequest({ type: 'receipt', qty: 24, reason: 'Received in the online shop from A', reference: 'DO-9', supplier: 'A', requestedBy: 'u1', requestedByName: 'Siti' }, 'R1', 'inv1', NOW);
  assert.deepEqual([request.type, request.invId, request.qty, request.ref, request.status, request.requestedBy, request.requestedByRole, request.source],
    ['receipt', 'inv1', 24, 'DO-9', 'requested', 'shop:u1', 'shop', 'shop']);
  assert.match(request.requestedByName, /Siti \(online shop\)/);
  assert.equal(SL.validateRequest(request), null);
  const count = X.erpStockRequest({ type: 'count', countedQty: 0, reason: 'Shelf recount', requestedBy: 'u1' }, 'R2', 'inv1', NOW).request;
  assert.deepEqual([count.countedQty, 'qty' in count], [0, false]);
  // Large adjustments wait for an ERP admin; the shop is not "the same person" as any ERP admin
  const adj = X.erpStockRequest({ type: 'adjust_out', qty: 50, reason: 'Damaged', requestedBy: 'u1' }, 'R3', 'inv1', NOW).request;
  assert.equal(SL.needsApproval(adj, { qty: 100, avgCost: 10 }, SL.DEFAULT_CONFIG), true);
  assert.equal(SL.needsApproval(adj, { qty: 100, avgCost: 1 }, SL.DEFAULT_CONFIG), false);
  assert.ok(SL.canApprove(adj, 'adminUid'));
  // Never a sale or anything the shop may not ask for; never without a stock item
  assert.match(X.erpStockRequest({ type: 'sale', qty: 1 }, 'R4', 'inv1', NOW).error, /Unknown/);
  assert.match(X.erpStockRequest({ type: 'receipt', qty: 1 }, 'R5', '', NOW).error, /No ERP stock item/);
  assert.match(X.erpStockRequest({ type: 'adjust_in', qty: 0, reason: 'x' }, 'R6', 'inv1', NOW).error, /more than zero/);
});

test('the shop sees what the ERP did with its request', () => {
  assert.deepEqual(X.shopRequestPatch({ status: 'posted', qtyAfter: 64 }), { status: 'posted', qtyAfter: 64, error: '' });
  assert.equal(X.shopRequestPatch({ status: 'pending_approval' }).status, 'pending_approval');
  assert.deepEqual(X.shopRequestPatch({ status: 'rejected', decisionNote: 'Wrong count' }), { status: 'rejected', error: 'Wrong count' });
  assert.equal(X.shopRequestPatch({ status: 'failed', error: 'Not enough stock' }).error, 'Not enough stock');
  assert.equal(X.shopRequestPatch({ status: 'requested' }), null);
  assert.equal(X.shopRequestPatch(null), null);
});

test('chats: copies are marked as fetched; only an ERP reply goes back to the shop', () => {
  const c = X.chatCopy({ name: 'Ah Seng', phone: '012', uid: 'u', lastText: 'Hi', lastFrom: 'customer', staffUnread: true, status: 'open' }, NOW);
  assert.deepEqual([c.loggedIn, c.staffUnread, c.lastFrom, c.syncedAt], [true, true, 'customer', NOW]);
  const m = X.messageCopy({ from: 'customer', text: 'Do you have Milo?' }, NOW);
  assert.deepEqual([m.from, m.viaShop, m.at], ['customer', true, NOW]);
  assert.equal(X.replyForShop(m), null, 'a fetched message never goes back');
  assert.equal(X.replyForShop({ from: 'customer', text: 'x' }), null);
  assert.equal(X.replyForShop({ from: 'staff', text: '   ' }), null);
  assert.deepEqual(X.replyForShop({ from: 'staff', text: ' Yes, in stock. ', by: 'Siti' }), { from: 'staff', text: 'Yes, in stock.', by: 'Siti', viaErp: true });
});

test('sign-ups: kept for approval; the outlet form is filled in from them; approval gives customer prices', () => {
  const s = X.signupCopy({ company: 'Kedai Baru Sdn Bhd', regNo: '2024', contact: 'Ali', phone: '60125550101', address: 'No 1, Jalan Baru', city: 'Ipoh', state: 'Perak', postcode: '30000', businessType: 'Restaurant' }, 'm60125550101', NOW);
  assert.deepEqual([s.status, s.uid, s.receivedAt], ['pending', 'm60125550101', NOW]);
  assert.deepEqual(X.outletPrefill(s), {
    name: 'KEDAI BARU SDN BHD', contact: 'Ali', phone: '+60125550101', roc: '2024',
    address: 'No 1, Jalan Baru, 30000 Ipoh, Perak', area: 'Ipoh',
  });
  const cur = { role: 'customer', active: true, signupPending: true, mustChangePassword: false };
  const doc = shop.customerUserDoc({ id: 'o1', name: 'KEDAI BARU', phone: '0125550101' }, cur, NOW);
  assert.deepEqual([doc.signupPending, doc.erpOutletId, doc.priceTier, doc.role], [false, 'o1', 'member', 'customer']);
  assert.equal('signupPending' in shop.customerUserDoc({ id: 'o2', phone: '0125550102' }, null, NOW), false, 'other accounts unchanged');
});

test('wiring: fetched with the orders; triggers; rules; ERP page; Sales App approval', () => {
  const idx = read('functions/index.js');
  for (const f of ['shopChatReply', 'shopSignupDecision']) assert.match(idx, new RegExp(`exports\\.${f} =`), f);
  assert.equal((idx.match(/await _importShopExtras\(cfg\);/g) || []).length, 2, 'scheduled pull and the shop ping');
  assert.match(idx, /db\(\)\.doc\(`\$\{erp\.erpCol\('stock_requests'\)\}\/\$\{erpId\}`\)\.create\(out\.request\)/, 'one ERP request per shop request');
  const rules = read('firestore.rules');
  assert.match(rules, /match \/shopChats\/\{chatId\}[\s\S]*?allow create, delete: if false;/);
  assert.match(rules, /match \/shopSignups\/\{uid\}[\s\S]*?resource\.data\.status == 'pending'/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /goPage\('shopChats'\)/);
  assert.match(portal, /window\.shopChats = function/);
  const outlets = read('js/outlets.js');
  assert.match(outlets, /function approveShopSignup/);
  assert.match(outlets, /status:'approved',outletId:newRef\.id/);
  assert.match(read('index.html'), /id="shopSignupsSection"/);
});

test('photos: the shop keeps its own when the ERP has none, and gives it to the ERP; the ERP photo wins', () => {
  const p = { id: 'p1', sku: 'RICE-5', name: 'Beras', price: 20 };
  assert.equal('imageUrl' in shop.shopProduct(p, 5, shop.DEFAULT_CONFIG, NOW), false, 'no ERP photo: the shop photo is not erased');
  assert.equal(shop.shopProduct({ ...p, photo: 'https://erp/x.jpg' }, 5, shop.DEFAULT_CONFIG, NOW).imageUrl, 'https://erp/x.jpg');
  assert.ok(shop.sameShopProduct({ ...shop.shopProduct(p, 5, shop.DEFAULT_CONFIG, NOW), imageUrl: 'https://shop/a.jpg' }, shop.shopProduct(p, 5, shop.DEFAULT_CONFIG, NOW)));
  assert.equal(X.photoFromShop({ photo: '' }, { imageUrl: 'https://shop/a.jpg' }), 'https://shop/a.jpg');
  assert.equal(X.photoFromShop({}, { imageUrl: 'https://shop/a.jpg' }), 'https://shop/a.jpg');
  assert.equal(X.photoFromShop({ photo: 'https://erp/x.jpg' }, { imageUrl: 'https://shop/a.jpg' }), '', 'the ERP photo wins');
  assert.equal(X.photoFromShop({ photo: '' }, { imageUrl: 'javascript:alert(1)' }), '');
  assert.equal(X.photoFromShop(null, { imageUrl: 'https://shop/a.jpg' }), '');
  const idx = read('functions/index.js');
  assert.match(idx, /\['photos', _importShopPhotos\]/);
  assert.match(idx, /where\('photoForErp', '==', true\)/);
});

test('Sales App: Shop Chats screen for admins, RMs and the owner', () => {
  const html = read('index.html');
  assert.match(html, /\{ page:'shopChats',[^}]*roles:\[\.\.\.R_ADMIN\]/, 'home tile for admins / RMs');
  assert.match(html, /id="pageShopChats"/);
  assert.match(html, /<script src="js\/shop-chats\.js"><\/script>/);
  assert.match(read('build.js'), /'js\/shop-chats\.js'/);
  const js = read('js/shop-chats.js');
  assert.match(js, /\['admin', 'sub_admin', 'super_admin', 'owner'\]\.includes\(CU\.role\)/);
  assert.match(js, /from: 'staff', text: text\.slice\(0, 1000\)/);
  assert.match(js, /staffUnread: false, erpReadAt:/);
  assert.match(read('js/ui.js'), /if\(pg==='shopChats'\)loadShopChats\(\);/);
  assert.match(read('js/fcm.js'), /t\.action === 'shopChat'\) later\(\(\) => openShopChat\(t\.id\)\)/);
  const rules = read('firestore.rules');
  const blk = rules.slice(rules.indexOf('match /shopChats/{chatId}'), rules.indexOf('match /shopSignups/{uid}'));
  assert.equal((blk.match(/_isAdminOrSub\(ud\(\)\) \|\| isStsbERPAdmin\(\)/g) || []).length, 4, 'read/update, messages read/create');
  assert.match(read('functions/index.js'), /newsChats\.size === 1 \? \{ chatId:/);
});
