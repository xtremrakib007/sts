const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('ERP cross-project credentials use ADC, not a committed private key', () => {
  const source = read('STSB-ERP/functions/index.js');
  assert.match(source, /credential:\s*admin\.credential\.applicationDefault\(\)/);
  assert.doesNotMatch(source, /BEGIN PRIVATE KEY|private_key_id\s*:|credential\.cert\(/);
});

test('root user rules do not allow self-provisioning or self role escalation', () => {
  const rules = read('firestore.rules');
  const start = rules.indexOf('match /users/{uid} {');
  const end = rules.indexOf('// ZONES', start);
  assert.ok(start >= 0 && end > start, 'users rule block exists');
  const block = rules.slice(start, end);
  assert.doesNotMatch(block, /request\.auth\.uid\s*==\s*uid\s*\n\s*\)\s*\n\s*\);/);
  assert.match(block, /request\.auth\.uid != uid/);
  assert.match(block, /affectedKeys\(\)\.hasOnly\(\[/);
  assert.match(block, /request\.resource\.data\.get\('zoneId',''\) == resource\.data\.get\('zoneId',''\)/);
});

test('push queue cannot be written directly by signed-in clients', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /match \/pushQueue\/{docId} \{\s*\/\/[^\n]*\n\s*allow create: if false;/);
});

test('ERP user self-updates are allowlisted and zone checks fail closed', () => {
  const rules = read('STSB-ERP/firestore.rules');
  assert.match(rules, /request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasOnly\(\[/);
  assert.match(rules, /docZone != null[\s\S]*docZone != ''[\s\S]*userDoc\(\)\.zone == docZone/);
  assert.match(rules, /allow create: if isSuperAdmin\(\)[\s\S]*request\.resource\.data\.get\('role',''\) in \['sub_admin','sales_rep','delivery_man'\]/);
  assert.match(rules, /request\.resource\.data\.get\('zone',''\) == userDoc\(\)\.zone/);
  assert.match(rules, /resource\.data\.get\('role',''\) != 'super_admin'/);
  assert.match(rules, /request\.auth\.uid != userId[\s\S]*resource\.data\.get\('role',''\) != 'super_admin'/);
  assert.doesNotMatch(rules, /allow create, update: if isERPUser\(\)\s*\|\|\s*\(isAuth\(\) && request\.auth\.uid == userId\)/);
});

test('build removes stale JavaScript source maps', () => {
  assert.match(read('build.js'), /file\.endsWith\('\.map'\)/);
});

test('manual deployment fallback cannot run on every push', () => {
  const workflow = read('.github/workflows/deploy.yaml');
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^\s*push:/m);
});

test('Functions package engine matches configured Node 22 runtime', () => {
  const pkg = JSON.parse(read('functions/package.json'));
  assert.equal(pkg.engines.node, '22');
});


test('ERP zone admins cannot create or promote super admins or change users across zones', () => {
  const rules = read('STSB-ERP/firestore.rules');
  const start = rules.indexOf('match /users/{userId} {');
  const end = rules.indexOf('//  config — company profile', start);
  assert.ok(start >= 0 && end > start, 'ERP users rule block exists');
  const block = rules.slice(start, end);
  assert.match(block, /request\.resource\.data\.get\('role',''\) in \['sub_admin','sales_rep','delivery_man'\]/);
  assert.match(block, /request\.resource\.data\.get\('zone',''\) == userDoc\(\)\.zone/);
  assert.match(block, /request\.resource\.data\.get\('zone',''\) == resource\.data\.get\('zone',''\)/);
  assert.match(block, /resource\.data\.get\('role',''\) != 'super_admin'/);
});



test('ERP attendance records cannot change their owner during update', () => {
  const rules = read('STSB-ERP/firestore.rules');
  const start = rules.indexOf('match /attendance/{recordId} {');
  const end = rules.indexOf('//  fcmTokens', start);
  assert.ok(start >= 0 && end > start, 'attendance rule block exists');
  const block = rules.slice(start, end);
  assert.match(block, /resource\.data\.uid == request\.auth\.uid[\s\S]*request\.resource\.data\.uid == resource\.data\.uid/);
});

test('ERP FCM tokens can only be written by their owning user', () => {
  const rules = read('STSB-ERP/firestore.rules');
  const start = rules.indexOf('match /fcmTokens/{tokenId} {');
  const end = rules.indexOf('//  stsb_* prefixed collections', start);
  assert.ok(start >= 0 && end > start, 'ERP FCM token rule block exists');
  const block = rules.slice(start, end);
  assert.match(block, /allow create, update: if isKnownUser\(\) && request\.auth\.uid == tokenId/);
  assert.match(block, /allow delete: if isSuperAdmin\(\) \|\| \(isKnownUser\(\) && request\.auth\.uid == tokenId\)/);
  assert.doesNotMatch(block, /allow write: if isKnownUser\(\)/);
});

test('service worker precaches the actual hosted bundle and refreshes its cache version', () => {
  const sw = read('sw.js');
  assert.match(sw, /const CACHE_VERSION = 'stfm-v13'/);
  assert.match(sw, /'\/js\/app\.min\.js'/);
  assert.doesNotMatch(sw, /'\/app\.js'/);
});


test('root delete requests require an internal requester and valid pending request data', () => {
  const rules = read('firestore.rules');
  const start = rules.indexOf('match /deleteRequests/{reqId} {');
  const end = rules.indexOf('// DEVICE APPROVAL', start);
  assert.ok(start >= 0 && end > start, 'root deleteRequests rule block exists');
  const block = rules.slice(start, end);
  assert.match(block, /allow create: if isSignedIn\(\)[\s\S]*isStfmUser\(\)/);
  assert.match(block, /get\('requestedBy', ''\) == request\.auth\.uid/);
  assert.match(block, /get\('status', ''\) == 'pending'/);
  assert.match(block, /'outlet', 'order', 'collection', 'product', 'route', 'broadcast'/);
  assert.match(block, /get\('reason', ''\) is string[\s\S]*get\('reason', ''\)\.size\(\) > 0/);
  assert.match(block, /get\('_zoneId', ud\(\)\.get\('zoneId', ''\)\) == ud\(\)\.get\('zoneId', ''\)/);
});


test('delivery staff updates are limited to valid status transitions and actual app fields', () => {
  const rules = read('firestore.rules');
  const mirrorStart = rules.indexOf('// ROOT MIRROR COLLECTIONS');
  const start = rules.indexOf('match /orders/{orderId} {', mirrorStart);
  const end = rules.indexOf('match /outlets/{outletId} {', start);
  assert.ok(start >= 0 && end > start, 'root orders rule block exists');
  const block = rules.slice(start, end);
  assert.match(block, /resource\.data\.deliveryManId == request\.auth\.uid/);
  assert.match(block, /resource\.data\.get\('status', ''\) == 'Assigned'[\s\S]*request\.resource\.data\.get\('status', ''\) == 'In Transit'/);
  assert.match(block, /resource\.data\.get\('status', ''\) == 'In Transit'[\s\S]*request\.resource\.data\.get\('status', ''\) in \['Delivered', 'Failed'\]/);
  assert.match(block, /'inTransitAt','inTransitBy'[\s\S]*'deliveredAt','deliveredBy'[\s\S]*'failureReason','failedAt','failedBy'/);
  assert.match(block, /request\.resource\.data\.inTransitBy == request\.auth\.uid/);
  assert.match(block, /request\.resource\.data\.deliveredBy == request\.auth\.uid/);
  assert.match(block, /request\.resource\.data\.failedBy == request\.auth\.uid/);
});


test('sales reps can only edit route descriptions, not assignments or ownership', () => {
  const rules = read('firestore.rules');
  const routeBlocks = [];
  let pos = -1;
  while ((pos = rules.indexOf('match /routes/{routeId} {', pos + 1)) >= 0) {
    const end = rules.indexOf('match /broadcasts/{broadcastId} {', pos);
    assert.ok(end > pos, 'route rule block has a closing section');
    routeBlocks.push(rules.slice(pos, end));
  }
  assert.equal(routeBlocks.length, 2, 'zone and root route rules both exist');
  for (const block of routeBlocks) {
    assert.ok(block.includes("resource.data.repId == request.auth.uid"), 'sales rep ownership is checked');
    assert.ok(block.includes("hasOnly(['name','description','days','updatedAt'])"), 'only descriptive fields and visit days are editable');
  }
  const app = read('js/routes.js');
  assert.ok(app.includes('if(isAdmin()){\n        data.repId=repIdVal;\n        data.delivManId=delivManIdVal;\n      }'), 'assignment fields are admin-only on edit');
});


test('ERP bulk sync does not embed service-account private keys or load credential JSON', () => {
  const source = read('STSB-ERP/bulk_sync.js');
  assert.match(source, /applicationDefault\(\)/);
  assert.doesNotMatch(source, /BEGIN PRIVATE KEY|private_key_id\s*:|credential\.cert\(/);
  assert.doesNotMatch(source, /require\(['"]\.\/stfm-sales-sa\.json['"]\)/);
  assert.match(source, /offset \+= 450/);
});


test('ERP Functions bulk sync uses ADC and bounded batches without credential JSON', () => {
  const source = read('STSB-ERP/functions/bulk_sync.js');
  assert.match(source, /applicationDefault\(\)/);
  assert.match(source, /offset \+= 450/);
  assert.doesNotMatch(source, /BEGIN PRIVATE KEY|private_key_id\s*:|credential\.cert\(/);
  assert.doesNotMatch(source, /require\(['"]\.\/stfm-sales-sa\.json['"]\)|require\(['"]\.\/stsb-erp-sa\.json['"]\)/);
});


test('customer portal modal can be closed even if a prior opener set inline display', () => {
  const ui=read('js/ui.js');
  assert.match(ui,/function closeM\(id\)[\s\S]*classList\.remove\('show'\)[\s\S]*style\.setProperty\('display','none'\)/);
  assert.match(ui,/function openM\(id\)[\s\S]*style\.removeProperty\('display'\)[\s\S]*classList\.add\('show'\)/);
  assert.match(read('index.html'),/window\.openCustomerPortal = function\(\)[\s\S]*window\.openM\('mCustomerPortal'\)/);
});

test('audit log rules restrict reading, validate authorship, and make entries append-only', () => {
  const rules=read('firestore.rules'), start=rules.indexOf('match /audit_log/{entryId} {'), end=rules.indexOf('// CATCH-ALL',start);
  assert.ok(start>=0&&end>start);
  const block=rules.slice(start,end);
  assert.match(block,/allow read: if isSignedIn\(\) && _isAdminOrSub\(ud\(\)\)/);
  assert.match(block,/get\('userId', ''\) == request\.auth\.uid/);
  assert.match(block,/get\('timestamp', null\) is timestamp/);
  assert.match(block,/allow update, delete: if false/);
});

test('data export validates date range, allowlists collections, and creates CSV and Excel-compatible files safely', () => {
  const app=read('index.html');
  assert.match(app,/allowedCollections = new Set\(\['orders','outlets','collections','products','attendance'\]\)/);
  assert.match(app,/fromVal > toVal/);
  assert.match(app,/application\/vnd\.ms-excel/);
  assert.match(app,/_stsbSafeCsvCell/);
  assert.ok(app.includes(String.raw`if (/^\s*[=+@]/.test(text)`));
  assert.ok(app.includes(String.raw`join('\r\n')`));
  assert.ok(app.includes(String.raw`new Blob(['\uFEFF'+csv]`));
  assert.match(app,/URL\.revokeObjectURL\(url\)/);
  assert.match(app,/_auditVisibleCount/);
  assert.match(app,/function _renderAuditPage\(\)/);
});

test('ERP portal resolves at both /portal and nested portal URLs', () => {
  const config = JSON.parse(read('firebase.json'));
  const rewrites = config.hosting.rewrites;
  assert.ok(rewrites.some((r) => r.source === '/portal' && r.destination === '/portal/index.html'));
  assert.ok(rewrites.some((r) => r.source === '/portal/**' && r.destination === '/portal/index.html'));
  assert.ok(read('public/portal/index.html').includes('<title>STSB ERP</title>'));
});


test('ERP module boot calls the tenant initializer through window', () => {
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script type="module">[\s\S]*?window\.selectTenant = function\(tenantId\)/);
  assert.match(portal, /window\.selectTenant\('tenant_stsb'\);/);
  assert.doesNotMatch(portal, /\n\s*selectTenant\('tenant_stsb'\);/);
});


test('STSB ERP tenant collections have explicit role-gated rules before deny-all catch-all', () => {
  const rules = read('firestore.rules');
  const start = rules.indexOf('// STSB ERP tenant collections');
  const end = rules.indexOf('// CATCH-ALL — deny everything not matched above', start);
  assert.ok(start >= 0 && end > start, 'STSB ERP rules exist before catch-all');
  const block = rules.slice(start, end);
  assert.match(block, /function stsbProfile\(\)[\s\S]*stsb_users\/[\s\S]*: ud\(\);/);
  assert.match(block, /function isStsbERPAdmin\(\)[\s\S]*_isOwner\(stsbProfile\(\)\)[\s\S]*stsbProfile\(\)\.get\('role', ''\) == 'super_admin'/);
  for (const collection of ['users','products','orders','inventory','invoices','suppliers','transfers','hq_orders','collections','config']) {
    assert.match(block, new RegExp('match \\/stsb_' + collection + '\\/{'));
  }
  const ordersRule = block.slice(block.indexOf('match /stsb_orders/{orderId} {'), block.indexOf('match /stsb_', block.indexOf('match /stsb_orders/{orderId} {') + 10));
  assert.match(ordersRule, /stsbProfile\(\)\.get\('role', ''\) == 'sales_rep' && resource\.data\.repId == request\.auth\.uid/, 'reps read their own ERP orders');
  assert.match(ordersRule, /allow create: if isStsbERPAdmin\(\);/, 'only the server bridge and ERP admins create ERP orders');
  assert.doesNotMatch(block, /allow read, write: if isSignedIn\(\);/);
});

test('STSB ERP portal subscribes to Firestore changes and cleans up listeners', () => {
  const portal = read('public/portal/index.html');
  assert.match(portal, /const REALTIME_COLLECTIONS = \[[\s\S]*'users',[\s\S]*'products',[\s\S]*'orders',[\s\S]*'inventory',[\s\S]*'invoices'/);
  assert.match(portal, /onSnapshot\(\s*collection\(_db, livePath\)/);
  assert.match(portal, /function queueRealtimeRefresh\(\)[\s\S]*window\.goPage\(page\)[\s\S]*updateBadges\(\)/);
  assert.match(portal, /function stopRealtimeSync\(\)[\s\S]*_realtimeUnsubs\.forEach/);
  assert.match(portal, /startRealtimeSync\(\);/);
  assert.match(portal, /stopRealtimeSync\(\);[\s\S]*authScreen/);
  assert.match(portal, /realtimePageIsBeingEdited\(\)/);
});


test('ERP includes salesman-wise/day-wise order reporting and printable delivery top sheet date filtering', () => {
  const portal = read('public/portal/index.html');
  assert.match(portal, /data-page="salesmanOrdersReport"/);
  assert.match(portal, /async function salesmanOrdersReport\(\)/);
  assert.match(portal, /window\.applySalesmanOrdersReport = function\(\)/);
  assert.match(portal, /repId \|\| o\.salesmanId \|\| o\.salesRepId/);
  assert.match(portal, /window\.printSalesmanOrdersReport = function\(\)/);
  assert.match(portal, /const orderDay = v\.deliveryDate \|\| v\.scheduledDeliveryDate \|\| v\.date \|\| _localDate\(v\.createdAt\)/);
  assert.match(portal, /if \(orderDay !== dateStr\) return;/);
});

test('user list: zone admins see only their zone; owner follows Zone View', () => {
  const users = read('js/users.js'), core = read('js/core.js'), boot = read('js/boot.js');
  assert.doesNotMatch(users, /getDocs\(rootCol\('users'\)\)/, 'no unfiltered users read');
  assert.match(users, /_scopeUsers\(uSnpAll\.docs\.map\(d=>\(\{\.\.\.d\.data\(\)\}\)\), false\)/, 'owner not listed in a zone');
  assert.match(core, /if \(isOwner\(\)\) return _ownerZoneFilter \|\| null;/);
  assert.match(core, /return CU\.zoneId \|\| '__none__';/, 'zone admin without a zone sees no one else');
  assert.doesNotMatch(boot, /u\.isOwner\|\|u\.zoneId===CU\.zoneId/);
  // Load the helpers and check the filter.
  const src = core.slice(core.indexOf('function _userScopeZone'), core.indexOf('let csvParsedRows'));
  const mk = (cu, filt) => new Function('CU', '_ownerZoneFilter', 'isOwner', src + '; return _scopeUsers;')(cu, filt, () => !!cu.isOwner);
  const list = [{ uid: 'o', isOwner: true }, { uid: 'a', zoneId: 'perak' }, { uid: 'b', zoneId: 'penang' }, { uid: 'c' }];
  assert.deepEqual(mk({ uid: 'a', zoneId: 'perak' })(list, false).map((u) => u.uid), ['a']);
  assert.deepEqual(mk({ uid: 'o', isOwner: true }, 'perak')(list, false).map((u) => u.uid), ['o', 'a']);
  assert.deepEqual(mk({ uid: 'o', isOwner: true }, null)(list, false).map((u) => u.uid), ['o', 'a', 'b', 'c']);
  assert.deepEqual(mk({ uid: 'a', zoneId: 'perak' })(list, true).map((u) => u.uid), ['o', 'a'], 'owner kept for name lookups only');
});

test('outlet address auto-fill: lookup hosts allowed by the CSP, native GPS, no forbidden headers', () => {
  const html = read('index.html'), js = read('js/outlets.js');
  const csp = html.match(/connect-src ([^;]+);/)[1];
  assert.match(csp, /https:\/\/nominatim\.openstreetmap\.org/);
  assert.match(csp, /https:\/\/api\.bigdatacloud\.net/);
  assert.match(js, /nominatim\.openstreetmap\.org\/reverse/);
  assert.match(js, /api\.bigdatacloud\.net\/data\/reverse-geocode-client/);
  assert.doesNotMatch(js, /'User-Agent'/, 'a User-Agent header forces a CORS preflight the lookup refuses');
  assert.match(js, /_getPositionNative\(\)/, 'APK uses the native GPS plugin');
});

test('ERP login never makes anyone admin by default; a doubtful profile is refused', async () => {
  const portal = read('public/portal/index.html');
  assert.doesNotMatch(portal, /role:\s*'admin',\s*name:\s*user\.email/, 'no made-up admin profile');
  assert.doesNotMatch(portal, /role !== ''\)/, 'an empty role is not let through');
  // Run the real resolver with a fake Firestore.
  const start = portal.indexOf('// ── Who is signing in ──');
  const end = portal.indexOf('async function denyPortalLogin');
  assert.ok(start > 0 && end > start);
  const make = new Function('getDoc', 'doc', 'C', '_db',
    portal.slice(start, end) + '\nreturn { resolvePortalProfile, normalizePortalRole };');
  const run = (docs, app = 'erp', fail = false) => {
    const getDoc = async (path) => {
      if (fail) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
      return { exists: () => path in docs, data: () => docs[path] };
    };
    const doc = (_db, col, id) => `${col}/${id}`;
    const C = (n) => 'stsb_' + n;
    return make(getDoc, doc, C, {}).resolvePortalProfile({ uid: 'u1', email: 'a@b.c' }, app);
  };
  // Scoped profile first; shared only when it is missing.
  let r = await run({ 'stsb_users/u1': { role: 'Super-Admin' }, 'users/u1': { role: 'storeman' } });
  assert.deepEqual([r.ok, r.profile.role], [true, 'super_admin']);
  r = await run({ 'users/u1': { role: 'superadmin' } });
  assert.deepEqual([r.ok, r.profile.role], [true, 'super_admin']);
  // Refused: no profile, no role, unknown role, wrong app, failed read.
  assert.match((await run({})).error, /No staff profile/);
  assert.match((await run({ 'stsb_users/u1': { name: 'x' } })).error, /no role/);
  assert.match((await run({ 'stsb_users/u1': { role: 'owner2' } })).error, /Access denied/);
  assert.match((await run({ 'stsb_users/u1': { role: 'storeman' } }, 'sales')).error, /Access denied/);
  r = await run({ 'stsb_users/u1': { role: 'admin' } }, 'erp', true);
  assert.equal(r.ok, false);
  assert.match(r.error, /permission-denied/);
});
