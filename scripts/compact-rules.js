#!/usr/bin/env node
// ═══════════════ Firestore rules: the copy Firebase gets ═══════════════
// Google limits a ruleset's compiled size to 256,000 bytes. firestore.rules
// (the one people read and edit, and the one the unit tests check) went over
// it in December 2026, so Firebase refused every release after #238
// ("Total size of compiled executables must be smaller than 256000 bytes").
//
// firestore.deploy.rules is what firebase.json deploys and what the emulator
// tests run against. It is firestore.rules with:
//   - comments and blank lines taken out, and indentation dropped;
//   - the four longest expressions that repeat hundreds of times written as
//     calls to small helper functions, so each is compiled once:
//       request.resource.data.diff(resource.data).affectedKeys() → chg()
//       request.resource.data                                    → nd()
//       resource.data                                            → od()
//       request.auth.uid                                         → me()
// The rules mean exactly the same; only the text Firebase compiles is shorter.
//
// After changing firestore.rules: npm run rules  (tests/rules-compact.test.js
// fails until firestore.deploy.rules matches).
'use strict';
const fs = require('fs');
const path = require('path');

const HELPERS = [
  'function chg() { return request.resource.data.diff(resource.data).affectedKeys(); }',
  'function nd() { return request.resource.data; }',
  'function od() { return resource.data; }',
  'function me() { return request.auth.uid; }',
];

/** The source without comments, outside string literals. */
function stripComments(src) {
  let out = '', q = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      out += c;
      if (c === '\\') { out += src[++i] || ''; continue; }
      if (c === q) q = '';
      continue;
    }
    if (c === "'" || c === '"') { q = c; out += c; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); if (i < 0) i = src.length; else i++; continue; }
    out += c;
  }
  return out;
}

/** Replace outside string literals only. */
function replaceCode(src, re, to) {
  return src.split(/('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/).map((part, i) => (i % 2 ? part : part.replace(re, to))).join('');
}

function compact(src) {
  let s = stripComments(src);
  for (const name of ['chg', 'nd', 'od', 'me']) {
    if (new RegExp(`function\\s+${name}\\s*\\(`).test(s)) throw new Error(`firestore.rules already has a function ${name}(): rename it, scripts/compact-rules.js uses that name`);
  }
  s = replaceCode(s, /request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)/g, 'chg()');
  s = replaceCode(s, /request\.resource\.data\b/g, 'nd()');
  s = replaceCode(s, /(^|[^.\w])resource\.data\b/g, '$1od()');
  s = replaceCode(s, /request\.auth\.uid\b/g, 'me()');
  s = s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  const open = 'match /databases/{database}/documents {';
  const at = s.indexOf(open);
  if (at < 0) throw new Error('firestore.rules: no "' + open + '"');
  s = s.slice(0, at + open.length) + '\n' + HELPERS.join('\n') + s.slice(at + open.length);
  return '// Made from firestore.rules by scripts/compact-rules.js (npm run rules). Do not edit: edit firestore.rules.\n' + s + '\n';
}

module.exports = { compact, stripComments, replaceCode, HELPERS };

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const src = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const out = compact(src);
  fs.writeFileSync(path.join(root, 'firestore.deploy.rules'), out);
  console.log(`firestore.deploy.rules: ${out.length} characters (firestore.rules ${src.length})`);
}
