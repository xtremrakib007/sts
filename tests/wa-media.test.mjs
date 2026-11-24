// WhatsApp photos and files for the ERP inbox: what the sender program uploads,
// the server copies from the Cloud API, and the inbox shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mediaOf } from '../wa-sender/lib.js';
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('the sender program recognises photos and files', () => {
  assert.deepEqual(mediaOf({ imageMessage: { mimetype: 'image/jpeg', fileLength: 5000 } }), { type: 'image', mime: 'image/jpeg', ext: 'jpg', fileName: '', size: 5000 });
  assert.deepEqual(mediaOf({ documentMessage: { mimetype: 'application/pdf', fileName: 'PO-123.pdf' } }), { type: 'document', mime: 'application/pdf', ext: 'pdf', fileName: 'PO-123.pdf', size: 0 });
  assert.equal(mediaOf({ documentMessage: { mimetype: 'application/vnd.ms-excel', fileName: 'list.xls' } }).ext, 'xls');
  assert.equal(mediaOf({ conversation: 'hi' }), null);
});

test('wiring: upload, server copy from Meta, rules, inbox display', () => {
  assert.match(read('wa-sender/orders.js'), /await uploadBytes\(storageRef\(storage, path\), buf, \{ contentType: media\.mime \}\)/);
  const fn = read('functions/index.js');
  assert.match(fn, /if \(mediaId && !mediaPath\) await _cloudMedia\(mediaId, key, msgId\)/);
  assert.match(fn, /await admin\.storage\(\)\.bucket\(\)\.file\(path\)\.save\(buf, \{ contentType: mime, resumable: false \}\)/);
  assert.match(read('storage.rules'), /match \/wa_media\/\{phone\}\/\{file\} \{\n      allow read: if isWaAgent\(\);/);
  assert.match(read('firestore.rules'), /'mediaPath', 'mime', 'fileName', 'mediaType', 'mediaError'\]\)/);
  assert.match(read('public/portal/index.html'), /class="wi-media" data-path=/);
});
