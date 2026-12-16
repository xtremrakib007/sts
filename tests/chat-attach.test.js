// Chat photos, files and product cards: js/chat-attach.js (Sales App, ERP),
// the shop chat relay (functions/shop-extras.js), the rules, and Staff Chat's
// file encryption (js/staff-chat-crypto.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../js/chat-attach.js');
const shx = require('../functions/shop-extras.js');
const { shopSku } = require('../functions/shop-sync.js');
const C = require('../js/staff-chat-crypto.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const root = path.join(__dirname, '..');
const URL_OK = 'https://firebasestorage.googleapis.com/v0/b/stfm-sales.firebasestorage.app/o/shopChatFiles%2Fc1%2Fab?alt=media&token=t';

test('file types, names, sizes and why a file is refused', () => {
  assert.equal(A.typeOf('a.XLSX', ''), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(A.kindOf('audio/mp4'), 'audio');
  assert.equal(A.sizeText(1536), '2 KB');
  assert.equal(A.sizeText(5.5 * 1024 * 1024), '5.5 MB');
  assert.equal(A.cleanName('../../etc/pass<wd>'), '.._.._etc_passwd');
  assert.equal(A.shopProblem({ name: 'a.pdf', type: 'application/pdf', size: 10 }), '');
  assert.match(A.shopProblem({ name: 'a.html', type: 'text/html', size: 10 }), /can't be sent/);
  assert.match(A.shopProblem({ name: 'a.pdf', type: 'application/pdf', size: A.SHOP_MAX + 1 }), /The most is 20 MB/);
  assert.equal(A.staffProblem({ name: 'tool.exe', type: '', size: 10 }), '', 'Staff Chat takes any kind (encrypted)');
  assert.match(A.staffProblem({ name: 'big.zip', size: A.STAFF_MAX + 1 }), /The most is 25 MB/);
});

test('only Storage links of allowed files are stored or shown', () => {
  assert.deepEqual(A.fileOf({ url: URL_OK, name: 'a.pdf', type: 'application/pdf', size: 5 }), { url: URL_OK, name: 'a.pdf', type: 'application/pdf', size: 5, kind: 'doc' });
  for (const url of ['https://evil.example/a.pdf', 'javascript:alert(1)', URL_OK + '"><script>']) assert.equal(A.fileOf({ url, name: 'a.pdf', type: 'application/pdf', size: 5 }), null, url);
  assert.equal(A.fileHtml({ url: 'https://evil.example/a.pdf', name: 'a.pdf', type: 'application/pdf', size: 5 }), '');
  const html = A.fileHtml({ url: URL_OK, name: '<img onerror=x>.pdf', type: 'application/pdf', size: 5 });
  assert.ok(!html.includes('<img onerror'), 'names are escaped');
  assert.match(A.fileHtml({ url: URL_OK, name: 'p.jpg', type: 'image/jpeg', size: 5 }), /<img src=/);
  assert.match(A.cardHtml({ type: 'product', id: 'MILO-1KG', name: 'Milo' }, 'https://shop.example'), /href="https:\/\/shop\.example\/product\?id=MILO-1KG"/);
  assert.equal(A.cardHtml({ type: 'product', id: 'MILO', name: 'Milo' }, 'javascript:x').includes('javascript'), false);
});

test('the browser and the server check files and cards the same way', () => {
  const cases = [
    { url: URL_OK, name: 'a/b.pdf', type: 'application/pdf', size: 9 },
    { url: URL_OK, name: 'v.mp4', type: 'video/mp4', size: 9 },
    { url: URL_OK, name: 'x.html', type: 'text/html', size: 9 },
    { url: 'https://evil.example/x.pdf', name: 'x.pdf', type: 'application/pdf', size: 9 },
    { url: URL_OK, name: 'x.pdf', type: 'application/pdf', size: A.SHOP_MAX + 1 },
  ];
  for (const f of cases) assert.deepEqual(shx.chatFile(f), A.fileOf(f), JSON.stringify(f));
  const cards = [{ type: 'promotions' }, { type: 'product', id: 'A-1', name: 'Milo', imageUrl: 'https://x/y' }, { type: 'product', id: '../x', name: 'X' }, { type: 'product', id: 'A', name: '' }];
  for (const c of cards) assert.deepEqual(shx.chatCard(c), A.cardOf(c), JSON.stringify(c));
  const msgs = [{ text: 'Hi' }, { text: '', file: cases[0] }, { text: '', file: cases[1] }, { text: '', card: cards[1] }, { text: '', card: cards[0] }];
  for (const m of msgs) assert.equal(shx.chatSummary(m), A.summary(m), JSON.stringify(m));
  assert.equal(A.SHOP_TYPES.source, shx.CHAT_FILE_TYPES.source);
  assert.equal(A.SHOP_MAX, shx.CHAT_FILE_MAX);
});

test("a product card's id is the shop's id for that ERP product", () => {
  for (const p of [{ id: 'abc', sku: ' milo 1kg ' }, { id: 'x9', sku: '' }, { id: 'p/1', sku: '--A--' }]) assert.equal(A.shopId(p), shopSku(p));
  assert.deepEqual(A.productCard({ id: 'p1', sku: 'MILO1', name: 'Milo 1kg', photo: 'https://img/x.png' }), { type: 'product', id: 'MILO1', name: 'Milo 1kg', imageUrl: 'https://img/x.png' });
});

test('the relay carries files and cards both ways, and never an empty message', () => {
  const file = { url: URL_OK, name: 'a.pdf', type: 'application/pdf', size: 9 };
  const copy = shx.messageCopy({ from: 'customer', text: '', file, card: { type: 'promotions' } }, 'now');
  assert.equal(copy.file.kind, 'doc');
  assert.deepEqual(copy.card, { type: 'promotions' });
  assert.equal(shx.messageCopy({ from: 'customer', text: 'x', file: { ...file, url: 'https://evil/x' } }, 'now').file, undefined);
  const r = shx.replyForShop({ from: 'staff', text: '', by: 'Siti', card: { type: 'product', id: 'A', name: 'Milo', imageUrl: '' } });
  assert.deepEqual(r, { from: 'staff', text: '', by: 'Siti', viaErp: true, card: { type: 'product', id: 'A', name: 'Milo', imageUrl: '' } });
  assert.equal(shx.replyForShop({ from: 'staff', text: ' ', by: 'Siti' }), null);
  assert.equal(shx.replyForShop({ from: 'staff', text: '', file, viaShop: true }), null, 'never sends a fetched copy back');
});

test('the rules allow the same file types as the code', () => {
  const list = A.SHOP_TYPES.source.replace(/^\^\(|\)\$$/g, '').replace(/\\\//g, '/').replace(/\\\./g, '[.]');
  assert.ok(fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8').includes(list), 'firestore.rules');
  assert.ok(fs.readFileSync(path.join(root, 'storage.rules'), 'utf8').includes(list), 'storage.rules');
});

test('Staff Chat files: encrypted with their own key, bound to the chat and path', async () => {
  const bytes = new TextEncoder().encode('payslip Nov 2026');
  const e = await C.encryptFile(bytes, 'chat1', 'staffChatFiles/chat1/abc');
  assert.notDeepEqual(Buffer.from(e.ct).subarray(0, 16), Buffer.from(bytes));
  assert.deepEqual(Buffer.from(await C.decryptFile(e.ct, e.k, e.iv, 'chat1', 'staffChatFiles/chat1/abc')), Buffer.from(bytes));
  await assert.rejects(C.decryptFile(e.ct, e.k, e.iv, 'chat2', 'staffChatFiles/chat1/abc'), 'not in another chat');
  await assert.rejects(C.decryptFile(e.ct, e.k, e.iv, 'chat1', 'staffChatFiles/chat1/xyz'), 'not under another name');
  const bad = e.ct.slice(); bad[0] ^= 1;
  await assert.rejects(C.decryptFile(bad, e.k, e.iv, 'chat1', 'staffChatFiles/chat1/abc'), 'not changed');
  const e2 = await C.encryptFile(bytes, 'chat1', 'staffChatFiles/chat1/abc');
  assert.notEqual(e2.k, e.k, 'a new key for every file');
});

test('both apps load the helpers; the ERP gets them from /vendor; deploy sets the bucket CORS', () => {
  assert.match(fs.readFileSync(path.join(root, 'build.js'), 'utf8'), /'js\/chat-attach\.js': 'vendor\/chat-attach\.js'/);
  assert.match(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), /<script src="js\/chat-attach\.js"><\/script>/);
  const portal = fs.readFileSync(path.join(root, 'public/portal/index.html'), 'utf8');
  assert.match(portal, /<script defer src="\/vendor\/chat-attach\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /getBytes as _stBytes/);
  const cors = JSON.parse(fs.readFileSync(path.join(root, 'storage-cors.json'), 'utf8'));
  assert.deepEqual(cors[0].method, ['GET'], 'downloads only');
  const logs = [], cmds = [];
  const run = (cmd, args, o = {}) => { cmds.push([cmd, ...args].join(' ')); return o.json ? null : ''; };
  require('../saas/deploy.js').deploy('sairah', { only: 'backend', dryRun: true, log: (m) => logs.push(m), run });
  assert.ok(cmds.some((c) => /gcloud storage buckets update gs:\/\/stfm-sales\.firebasestorage\.app --cors-file=/.test(c)), cmds.join('\n'));
});

test('a chosen photo or video is previewed before sending; other files show an icon', () => {
  const made = [], freed = [];
  const saved = globalThis.URL;
  globalThis.URL = { createObjectURL: (f) => { made.push(f.name); return 'blob:' + f.name; }, revokeObjectURL: (u) => freed.push(u) };
  try {
    const photo = { name: 'shelf "1".jpg', type: 'image/jpeg', size: 1000 };
    assert.match(A.previewHtml(photo), /<img class="cha-pv" src="blob:shelf &quot;1&quot;\.jpg" alt="shelf &quot;1&quot;\.jpg">/);
    A.previewHtml(photo);
    assert.deepEqual(made, ['shelf "1".jpg'], 'one address per file, however often it is drawn');
    assert.match(A.previewHtml({ name: 'v.mp4', type: 'video/mp4' }), /<video class="cha-pv" src="blob:v\.mp4" muted playsinline/);
    assert.match(A.previewHtml({ name: 'a.pdf', type: 'application/pdf' }), /<span class="cha-pv-ico">📕<\/span>/);
    A.forgetPreview(photo);
    assert.deepEqual(freed, ['blob:shelf "1".jpg']);
    assert.equal(photo.__chaUrl, '');
  } finally { globalThis.URL = saved; }
  for (const f of ['js/staff-chat.js', 'js/shop-chats.js']) {
    const src = read(f);
    assert.match(src, /previewHtml\(/, f);
    assert.match(src, /forgetPreview\(/, f);
    assert.match(src, /zoomPreview\(/, f);
  }
});

test('photos open full screen inside the app, fitted, with a way back', () => {
  const src = read('js/chat-attach.js');
  assert.match(src, /\.cha-zoom img,\.cha-zoom video\{[^}]*max-width:100%;max-height:100%[^}]*object-fit:contain/);
  assert.match(src, /el\.id = 'photoViewer'/, 'the Android back button closes #photoViewer (js/ui.js)');
  assert.match(src, /class="cha-zbtn cha-zx" aria-label="Close"/);
  assert.match(src, /pushState\(\{ chaViewer: 1 \}/, 'browser back closes the photo');
  assert.match(src, /onclick="return !\(window\.ChatAttach&&ChatAttach\.viewLink\(this\)\)"/, 'shop chat photos too');
  assert.match(read('js/staff-chat.js'), /isImage\(b\.f\) && A\(\) && A\(\)\.viewMedia\) \{ A\(\)\.viewMedia\(st\.url, 'image', b\.f\.n\)/);
  assert.match(read('js/ui.js'), /if\(window\.__backPhoto\(\)\)return;/);
});

test('the back button closes a photo first and does nothing else', () => {
  const ui = read('js/ui.js'), html = read('index.html');
  assert.match(ui, /window\.__backPhoto=function\(fromHistory\)\{\s*if\(Date\.now\(\)-\(window\.__photoClosedAt\|\|0\)<600\)return true;/);
  assert.match(ui, /App\.addListener\('backButton',\(\)=>\{\s*\/\/[^\n]*\n\s*if\(window\.__backPhoto\(\)\)return;/);
  assert.match(html, /addEventListener\('popstate', function\(e\) \{\s*\/\/[^\n]*\n\s*if \(window\.__backPhoto && window\.__backPhoto\(true\)\) return;/);
  assert.match(html, /addListener\('backButton', \(\) => \{\s*\/\/[^\n]*\n\s*if \(window\.__backPhoto && window\.__backPhoto\(\)\) return;/);
  assert.match(read('js/chat-attach.js'), /root\.__photoClosedAt = Date\.now\(\);/);
  assert.match(read('js/attendance.js'), /function viewPhoto\(src\) \{\s*if\(window\.ChatAttach&&typeof ChatAttach\.viewMedia==='function'/);
});
