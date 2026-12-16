// Puts a version on the ERP portal's /vendor/ script addresses.
//
// Hosting serves *.js with a one-year "immutable" cache (firebase.json), so
// a browser that once loaded /vendor/accounting.js never asks for it again.
// Without a version in the address, a new portal page would run with old
// shared files ("AC(...).journalPlan is not a function"). The build
// (build.js) stamps each address with a hash of the file's contents:
//   <script defer src="/vendor/accounting.js?v=3f2a9c1d">
// and the language loader's files with a hash of all the vendor files.
// Running it again replaces the old stamp. Tested in tests/vendor-stamp.test.js.
'use strict';
const crypto = require('crypto');

const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);

/**
 * @param {string} html     the portal page
 * @param {object} versions { 'vendor/x.js': hash } for each vendor file
 * @param {string} all      one hash for every vendor file (the language loader)
 */
function stamp(html, versions, all) {
  // <script ... src="/vendor/x.js"> or src="/vendor/x.js?v=old"
  let out = html.replace(/(src=["'])\/(vendor\/[A-Za-z0-9_./-]+?\.js)(?:\?v=\w*)?(["'])/g, (m, a, file, b) =>
    versions[file] ? `${a}/${file}?v=${versions[file]}${b}` : m);
  // The language loader: '/vendor/i18n.js' and '/vendor/i18n/'+l+'.js' …
  out = out.replace(/('\/vendor\/[A-Za-z0-9_./-]*?\.js)(?:\?v=\w*)?'/g, (m, a) => `${a}?v=${all}'`);
  out = out.replace(/(\+l\+'\.js)(?:\?v=\w*)?'/g, (m, a) => `${a}?v=${all}'`);
  return out;
}

module.exports = { hash, stamp };
