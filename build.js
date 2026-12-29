/**
 * STFM Unified Build Script
 * Generates production bundles for both:
 *  - Firebase Hosting (public/)
 *  - Capacitor Android APK (www/)
 *
 * Run: node build.js
 */

const { minify: minifyJS }   = require('terser');
const { minify: minifyHTML } = require('html-minifier-terser');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const pkg = require('./package.json');

// Exact script loading sequence matching index.html (boot.js MUST be last)
const JS_FILES = [
  'node_modules/qrcode-generator/qrcode.js', // global qrcode() for invoice QR codes
  'js/countries.js',                       // Money, dates, time zone, phones by country (tests/countries.test.js)
  'js/plan.js',                            // SaaS: the company's plan (tests/plan.test.js)
  'js/security.js',                        // The security policy (tests/security.test.js)
  'js/i18n.js',                            // Languages: English text → the user's language (tests/i18n.test.js)
  'js/i18n/ms.js',                         // Bahasa Melayu
  'js/i18n/bn.js',                         // Bengali
  'js/i18n/hi.js',                         // Hindi
  'js/i18n/ur.js',                         // Urdu (right to left)
  'js/i18n/ne.js',                         // Nepali
  'js/i18n/th.js',                         // Thai
  'js/i18n/ar.js',                         // Arabic (right to left)
  'js/invoice-template.js',                   // renderSalesInvoice(), shared with the ERP
  'js/roles.js',                           // Staff roles and their names (tests/roles.test.js)
  'js/role-change.js',                     // Who may change a role (tests/role-change.test.js)
  'js/admin-otp.js',                       // Admin sign-in codes (tests/otp.test.js)
  'js/visit-proof.js',                     // Was the rep at the outlet (tests/visit-proof.test.js)
  'js/outlet-visits.js',                   // Outlet check-in / check-out (tests/outlet-visits.test.js)
  'js/order-gate.js',                      // Orders at the outlet: check-in rule (tests/order-gate.test.js)
  'js/promotions.js',                      // Promotions and free goods (tests/promotions.test.js)
  'js/promo-admin.js',                     // Promotions screen and loading
  'js/field-returns.js',                   // Returns from the field: rules (tests/field-returns.test.js)
  'js/field-return-ui.js',                 // Returns from the field: screens
  'js/van-stock.js',                       // Van stock: rules (tests/van-stock.test.js)
  'js/van-ui.js',                          // Van stock: My Van, van sales, evening count
  'js/shelf-check.js',                     // Shelf & competitor check: rules (tests/shelf-check.test.js)
  'js/shelf-check-ui.js',                  // Shelf & competitor check: form at check-out, report
  'js/feature-access.js',                  // Who gets the temperature check / free goods (tests/feature-access.test.js)
  'js/cold-chain.js',                      // Temperature check at loading: rules (tests/cold-chain.test.js)
  'js/cold-chain-ui.js',                   // Temperature check: banner on My Deliveries, form
  'js/free-goods.js',                      // Free samples & display gifts: rules (tests/free-goods.test.js)
  'js/free-goods-ui.js',                   // Free samples & display gifts: form, my list
  'js/outlet-feedback.js',                 // Outlet feedback: rules (tests/outlet-feedback.test.js)
  'js/outlet-feedback-ui.js',              // Outlet feedback: form at the visit
  'js/freezers.js',                        // Freezers at outlets: rules (tests/freezers.test.js)
  'js/freezers-ui.js',                     // Freezers at outlets: check at the visit
  'js/cash-handover.js',                   // Driver cash handover: rules (tests/cash-handover.test.js)
  'js/cash-handover-ui.js',                // Driver cash handover: form on My Deliveries
  'js/receipts.js',                        // Payment / handover receipts, signed invoice copy: rules (tests/receipts.test.js)
  'js/receipts-ui.js',                     // Receipts: print, share, WhatsApp; signed copy viewer
  'js/statement.js',                       // Statement of account: lines, ageing, print, WhatsApp (tests/statement.test.js)
  'js/core.js',
  'js/ui.js',
  'js/auth.js',
  'js/notif-target.js',
  'js/push-devices.js',                    // Push tokens per device (tests/push-devices.test.js)
  'js/fcm.js',
  'js/tracking.js',
  'js/targets.js',
  'js/merchant.js',                        // The company's own QR for collections (tests/merchant.test.js)
  'js/urgent-delivery.js',                 // Urgent delivery by rented transport, charge quoted (tests/urgent-delivery.test.js)
  'js/route-profit.js',                    // Route profit, minimum order per route (tests/route-profit.test.js)
  'js/load-order.js',                      // Stop order and load sheet (tests/load-order.test.js)
  'js/onboarding.js',                      // Credit application score and decision (tests/onboarding.test.js)
  'js/credit-app.js',                      // Credit application form for reps
  'js/day-route.js',                       // The rep's day on a map (tests/day-route.test.js)
  'js/price-notice.js',                    // Price changes with notice (tests/price-notice.test.js)
  'js/dashboard.js',
  'js/payslip.js',                         // Payslip: pay from attendance (tests/payslip.test.js)
  'js/attendance.js',
  'js/suggested-order.js',                 // Suggested order at the outlet (tests/suggested-order.test.js)
  'js/order-sheet.js', 'js/order-draft.js', 'js/must-sell.js', 'js/must-sell-ui.js',                     // Quick order sheet and running order bar (tests/order-sheet.test.js)
  'js/outlet-account.js',
  'js/orders.js',
  'js/outlet-dupes.js',
  'js/outlets.js',
  'js/acting.js', 'js/approval-matrix.js', 'js/discount-chain.js',   // Chain of command: discounts (tests/chain-of-command.test.js)
  'js/promises.js', 'js/promises-ui.js', 'js/quiet-outlets.js', 'js/quiet-ui.js',     // Promise to pay (tests/promises.test.js)
  'js/product-storage.js',                 // Frozen / fresh / others (tests/product-storage.test.js)
  'js/products.js',
  'js/collect.js',                         // Record payment: invoices owed, methods, checks, list (tests/collect.test.js)
  'js/followup.js',                        // Follow-ups, promises to pay, collection targets (tests/followup.test.js)
  'js/collections.js',
  'js/route-access.js',                    // New Order: route cards, route requests, visits this week (tests/route-access.test.js)
  'js/route-plan.js',
  'js/routes.js',
  'js/route-access-ui.js',                 // 🔐 Route permission page (home tile)
  'js/day-summary.js',                     // 📋 My day: a rep's end-of-day summary (tests/day-summary.test.js)
  'js/deliveries.js',
  'js/rep-reports.js',                     // Rep Perf + Timeline logic (tests/rep-reports.test.js)
  'js/reports.js',
  'js/user-import.js',                     // Users bulk import (tests/user-import.test.js)
  'js/staff-invite.js',                    // Invite staff by email (tests/staff-invite.test.js)
  'js/users.js',
  'js/outlet-import.js',                   // Shops bulk import (tests/outlet-import.test.js)
  'js/setup-guide.js',                     // Getting started list for a new company (tests/setup-guide.test.js)
  'js/setup-guide-ui.js',
  'js/delete.js',
  'js/broadcast.js',
  'js/misc.js',
  'js/price-floor.js',
  'js/price-lists.js',                     // Customer price lists (tests/price-lists.test.js)
  'js/load-state.js',                      // Failed loads shown, not hidden (tests/load-state.test.js)
  'js/delivery-status.js',
  'js/catalogue.js',
  'js/chat-attach.js',                     // Chat photos, files and product cards (tests/chat-attach.test.js)
  'js/shop-chats.js',                      // Shop Chats for admins / RMs
  'js/staff-chat-crypto.js',               // Staff chat: end-to-end encryption (tests/staff-chat-crypto.test.js)
  'js/staff-chat-core.js',                 // Staff chat: keys, chats, groups (emulator-tests/staff-chat.test.js)
  'js/staff-chat.js',                      // Staff chat screens (also the ERP portal)
  'js/staff-chat-app.js',
  'js/hr-statutory.js',                    // HR: EPF / SOCSO / EIS / PCB (tests/hr-statutory.test.js)
  'js/hr-rules.js',                        // HR: deduction rules outside Malaysia (tests/hr-rules.test.js)
  'js/hr-payroll.js',                      // HR: payslips (tests/hr-payroll.test.js)
  'js/earnings.js',                        // My earnings this month (tests/earnings.test.js)
  'js/hr-leave.js',                        // HR: leave (tests/hr-leave.test.js)
  'js/my-hr.js',                           // My HR: leave, claims, overtime, payslips
  'js/advance-core.js',
  'js/advances.js',
  'js/boot.js'
];

// Static assets copied to both public/ and www/
const COPY_FILES = [
  'app.css',
  'manifest.json',
  'sw.js',
  'firebase-messaging-sw.js',
  'appcheck-config.js',
  'fcm-client.js',
  'icon-192.png',
  'icon-512.png',
  'logo.png',
  'favicon.png'
];

// Third-party browser files served as-is (the ERP portal loads these).
const VENDOR_FILES = {
  'node_modules/qrcode-generator/qrcode.js': 'vendor/qrcode.js',
  'js/invoice-template.js': 'vendor/invoice-template.js',
  'js/advance-core.js': 'vendor/advance-core.js',
  'js/product-import.js': 'vendor/product-import.js',
  'js/delivery-report.js': 'vendor/delivery-report.js',
  'js/order-filters.js': 'vendor/order-filters.js',
  'js/reorder.js': 'vendor/reorder.js',
  'js/hr-statutory.js': 'vendor/hr-statutory.js',
  'js/hr-rules.js': 'vendor/hr-rules.js',
  'js/hr-payroll.js': 'vendor/hr-payroll.js',
  'js/hr-leave.js': 'vendor/hr-leave.js',
  'js/rep-reports.js': 'vendor/rep-reports.js',
  'js/hr-portal.js': 'vendor/hr-portal.js',
  'js/roles.js': 'vendor/roles.js',
  'js/role-change.js': 'vendor/role-change.js',
  'js/payment-controls.js': 'vendor/payment-controls.js',
  'js/write-offs.js': 'vendor/write-offs.js',
  'js/approvals.js': 'vendor/approvals.js',
  'js/admin-otp.js': 'vendor/admin-otp.js',
  'js/countries.js': 'vendor/countries.js',
  'js/plan.js': 'vendor/plan.js',
  'js/security.js': 'vendor/security.js',
  'js/receivables.js': 'vendor/receivables.js',
  'js/mgmt-dashboard.js': 'vendor/mgmt-dashboard.js',
  'js/shelf-check.js': 'vendor/shelf-check.js',
  'js/push-devices.js': 'vendor/push-devices.js',
  'js/product-storage.js': 'vendor/product-storage.js',
  'js/cold-chain.js': 'vendor/cold-chain.js',
  'js/feature-access.js': 'vendor/feature-access.js',
  'js/batches.js': 'vendor/batches.js',
  'js/free-goods.js': 'vendor/free-goods.js',
  'js/outlet-feedback.js': 'vendor/outlet-feedback.js',
  'js/freezers.js': 'vendor/freezers.js',
  'js/cash-handover.js': 'vendor/cash-handover.js',
  'js/receipts.js': 'vendor/receipts.js',
  'js/erp-menu.js': 'vendor/erp-menu.js',
  'js/statement.js': 'vendor/statement.js',
  'js/followup.js': 'vendor/followup.js',
  'js/stock-take.js': 'vendor/stock-take.js',
  'js/sync-monitor.js': 'vendor/sync-monitor.js',
  'js/payables.js': 'vendor/payables.js',
  'js/fx.js': 'vendor/fx.js',
  'js/price-lists.js': 'vendor/price-lists.js',
  'js/must-sell.js': 'vendor/must-sell.js',
  'js/load-state.js': 'vendor/load-state.js',
  'functions/accounting.js': 'vendor/accounting.js',
  'functions/group.js': 'vendor/group.js',
  'functions/approval-matrix.js': 'vendor/approval-matrix.js',
  'functions/acting.js': 'vendor/acting.js',
  'functions/director-dash.js': 'vendor/director-dash.js',
  'functions/scorecard.js': 'vendor/scorecard.js',
  'functions/supply-stop.js': 'vendor/supply-stop.js',
  'js/targets.js': 'vendor/targets.js',
  'js/merchant.js': 'vendor/merchant.js',
  'functions/delivery-feedback.js': 'vendor/delivery-feedback.js',
  'js/urgent-delivery.js': 'vendor/urgent-delivery.js',
  'js/route-profit.js': 'vendor/route-profit.js',
  'js/leaver.js': 'vendor/leaver.js',
  'js/load-order.js': 'vendor/load-order.js',
  'js/clearance.js': 'vendor/clearance.js',
  'js/onboarding.js': 'vendor/onboarding.js',
  'js/price-notice.js': 'vendor/price-notice.js',
  'js/bank-match.js': 'vendor/bank-match.js',
  'functions/shop-offers.js': 'vendor/shop-offers.js',
  'functions/data-export.js': 'vendor/data-export.js',
  'functions/approval-history.js': 'vendor/approval-history.js',
  'functions/approval-delays.js': 'vendor/approval-delays.js',
  'functions/three-way-match.js': 'vendor/three-way-match.js',
  'functions/period-close.js': 'vendor/period-close.js',
  'functions/budget.js': 'vendor/budget.js',
  'functions/access-review.js': 'vendor/access-review.js',
  'functions/access-conflicts.js': 'vendor/access-conflicts.js',
  'functions/cash-forecast.js': 'vendor/cash-forecast.js',
  'functions/payment-run.js': 'vendor/payment-run.js',
  'functions/late-payers.js': 'vendor/late-payers.js',
  'functions/promises.js': 'vendor/promises.js',
  'functions/credit-review.js': 'vendor/credit-review.js',
  'functions/quiet-outlets.js': 'vendor/quiet-outlets.js',
  'functions/bank-import.js': 'vendor/bank-import.js',
  'js/chat-attach.js': 'vendor/chat-attach.js',
  'js/staff-chat-crypto.js': 'vendor/staff-chat-crypto.js',
  'js/staff-chat-core.js': 'vendor/staff-chat-core.js',
  'js/staff-chat.js': 'vendor/staff-chat.js',
  'node_modules/html2canvas/dist/html2canvas.min.js': 'vendor/html2canvas.js', // invoice PDF (loaded on use)
  'node_modules/jspdf/dist/jspdf.umd.min.js': 'vendor/jspdf.js',
  'node_modules/read-excel-file/bundle/read-excel-file.min.js': 'vendor/read-excel-file.js',
  'node_modules/write-excel-file/bundle/write-excel-file.min.js': 'vendor/write-excel-file.js',
  'js/i18n.js': 'vendor/i18n.js',
  'js/supplier-prices.js': 'vendor/supplier-prices.js',
  'js/fixed-assets.js': 'vendor/fixed-assets.js',
};
// Languages for the ERP: the Sales App's list plus the ERP's own (loaded only
// in the chosen language, see the loader in public/portal/index.html).
for (const f of fs.readdirSync('js/i18n').filter((x) => /^[a-z]{2}\.js$/.test(x))) VENDOR_FILES[`js/i18n/${f}`] = `vendor/i18n/${f}`;
for (const f of fs.readdirSync('js/i18n/erp').filter((x) => /^[a-z]{2}\.js$/.test(x))) VENDOR_FILES[`js/i18n/erp/${f}`] = `vendor/i18n/erp-${f}`;

const TARGET_DIRS = ['public', 'www'];

async function build() {
  console.log('🚀 Starting STFM build process...\n');

  // 1. Ensure target directories exist
  for (const dir of TARGET_DIRS) {
    fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
  }

  // 2. Minify JS bundle
  console.log('⚙️  Minifying JavaScript bundle...');
  const code = {};
  for (const f of JS_FILES) {
    if (!fs.existsSync(f)) {
      throw new Error(`Required JS file not found: ${f}`);
    }
    code[f] = fs.readFileSync(f, 'utf8');
  }

  const jsResult = await minifyJS(code, {
    compress: {
      drop_console: false, // Keep logs for production debugging if needed
      drop_debugger: true
    },
    mangle: true
  });

  if (!jsResult.code) {
    throw new Error('JS minification returned empty code');
  }

  for (const dir of TARGET_DIRS) {
    const targetJs = path.join(dir, 'js', 'app.min.js');
    fs.writeFileSync(targetJs, jsResult.code, 'utf8');
    const kb = (fs.statSync(targetJs).size / 1024).toFixed(1);
    console.log(`   ✅ ${targetJs} (${kb} KB)`);
  }

  // 3. Process and minify index.html
  console.log('\n⚙️  Processing index.html...');
  let html = fs.readFileSync('index.html', 'utf8');

  // Replace individual script tags with single minified script bundle
  const scriptRegex = /<script\s+src=["']js\/(invoice-template|core|ui|auth|fcm|tracking|dashboard|attendance|orders|outlets|products|collections|routes|deliveries|reports|users|outlet-import|setup-guide|setup-guide-ui|delete|broadcast|misc|advance-core|advances|boot|payslip|rep-reports|user-import|hr-statutory|hr-rules|hr-payroll|earnings|hr-leave|my-hr|shop-chats|staff-chat-crypto|staff-chat-core|staff-chat|staff-chat-app|roles|admin-otp|visit-proof|outlet-visits|order-gate|promotions|promo-admin|field-returns|field-return-ui|van-stock|van-ui|shelf-check|shelf-check-ui|feature-access|cold-chain|cold-chain-ui|free-goods|free-goods-ui|outlet-feedback|outlet-feedback-ui|freezers|freezers-ui|cash-handover|cash-handover-ui|receipts|receipts-ui|collect|statement|followup|suggested-order|order-sheet|order-draft|must-sell|must-sell-ui|route-access|route-access-ui|day-summary|push-devices|product-storage|countries|plan|security|i18n|i18n\/[a-z]{2})\.js["']><\/script>\s*/gi;
  html = html.replace(scriptRegex, '');

  // Version = hash of the shipped JS + CSS. It goes into the asset URLs so
  // the year-long immutable cache can never serve stale code, and names the
  // over-the-air package the Android app downloads (step 6).
  const css = fs.readFileSync('app.css', 'utf8');
  const version = crypto.createHash('sha256').update(jsResult.code).update(css).digest('hex').slice(0, 12);
  html = html.replace(/href=(["'])app\.css\1/, `href="app.css?v=${version}"`);
  // Android app ids registered in google-services.json. Native push needs
  // Firebase initialised for the APK's own id — registering without it
  // kills the app — so js/fcm.js only registers when its id is listed.
  let pushAppIds = [];
  try {
    const gs = JSON.parse(fs.readFileSync('android/app/google-services.json', 'utf8'));
    pushAppIds = (gs.client || []).map(c => c.client_info?.android_client_info?.package_name).filter(Boolean);
  } catch (e) { /* no Firebase config: native push stays off */ }
  const versionTag = `<script>window.__APP_VERSION='${version}';window.__PUSH_APP_IDS=${JSON.stringify(pushAppIds)};</script>`;
  const bundleTag = `<script src="js/app.min.js?v=${version}"></script>`;

  // Inject bundle before closing body or right before custom scripts
  if (html.includes('</body>')) {
    html = html.replace('</body>', `    ${versionTag}\n    ${bundleTag}\n</body>`);
  } else {
    html += `\n${versionTag}\n${bundleTag}`;
  }

  const htmlResult = await minifyHTML(html, {
    collapseWhitespace:        true,
    removeComments:            true,
    removeRedundantAttributes: true,
    removeEmptyAttributes:     true,
    minifyCSS:                 true,
    minifyJS:                  false // Inline scripts already handled or large
  });

  for (const dir of TARGET_DIRS) {
    const targetHtml = path.join(dir, 'index.html');
    fs.writeFileSync(targetHtml, htmlResult, 'utf8');
    const kb = (fs.statSync(targetHtml).size / 1024).toFixed(1);
    console.log(`   ✅ ${targetHtml} (${kb} KB)`);
  }

  console.log(`   🏷️  version ${version}`);

  // 4. Copy static assets
  console.log('\n⚙️  Copying static assets...');
  for (const file of COPY_FILES) {
    if (fs.existsSync(file)) {
      for (const dir of TARGET_DIRS) {
        fs.copyFileSync(file, path.join(dir, file));
        console.log(`   📋 ${path.join(dir, file)}`);
      }
    } else {
      console.warn(`   ⚠️ Asset not found to copy: ${file}`);
    }
  }

  for (const [from, to] of Object.entries(VENDOR_FILES)) {
    for (const dir of TARGET_DIRS) {
      fs.mkdirSync(path.join(dir, path.dirname(to)), { recursive: true });
      fs.copyFileSync(from, path.join(dir, to));
      console.log(`   📋 ${path.join(dir, to)}`);
    }
  }

  // Versions on the portal's /vendor/ addresses, so browsers fetch the new
  // files instead of year-old cached ones (scripts/vendor-stamp.js).
  {
    const VS = require('./scripts/vendor-stamp.js');
    const versions = {};
    const all = crypto.createHash('sha256');
    for (const [from, to] of Object.entries(VENDOR_FILES)) {
      const buf = fs.readFileSync(from);
      versions[to] = VS.hash(buf);
      all.update(to).update(buf);
    }
    const portalFile = path.join('public', 'portal', 'index.html');
    const before = fs.readFileSync(portalFile, 'utf8');
    const after = VS.stamp(before, versions, all.digest('hex').slice(0, 10));
    if (after !== before) fs.writeFileSync(portalFile, after, 'utf8');
    console.log(`   🔖 public/portal/index.html: ${(after.match(/\/vendor\/[^"']+\?v=/g) || []).length} vendor addresses versioned`);
  }

  // The ERP portal also ships inside the app: storemen work in its
  // warehouse pages (js/boot.js _openWarehouse). public/portal is its source.
  fs.mkdirSync(path.join('www', 'portal'), { recursive: true });
  fs.copyFileSync(path.join('public', 'portal', 'index.html'), path.join('www', 'portal', 'index.html'));
  console.log('   📋 www/portal/index.html');

  // Firebase App Check: the site key from APPCHECK_SITE_KEY (a repository or company
  // setting) into appcheck-config.js. Not set: the file stays empty and App Check off.
  const acKey = String(process.env.APPCHECK_SITE_KEY || '').trim();
  if (acKey) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(acKey)) throw new Error('APPCHECK_SITE_KEY is not a reCAPTCHA Enterprise site key');
    for (const dir of TARGET_DIRS) fs.writeFileSync(path.join(dir, 'appcheck-config.js'), `window.STSB_APPCHECK_KEY = ${JSON.stringify(acKey)};\n`);
    console.log('   🛡️  App Check site key set');
  }

  // Remove stale source maps so previous builds cannot leak original source code.
  for (const dir of TARGET_DIRS) {
    const jsDir = path.join(dir, 'js');
    if (fs.existsSync(jsDir)) {
      for (const file of fs.readdirSync(jsDir)) {
        if (file.endsWith('.map')) {
          fs.unlinkSync(path.join(jsDir, file));
          console.log(`   🛡️ Removed source map: ${dir}/js/${file}`);
        }
      }
    }
  }

  // 6. Over-the-air package for the Android app: the same files the APK
  //    bundles, zipped, with a sha256 the updater plugin verifies before
  //    installing. Raise stfm.otaMinNativeBuild in package.json whenever
  //    a change also needs a new APK (new plugin, permission, native code).
  console.log('\n📦 Publishing over-the-air update package...');
  const otaDir = path.join('public', 'ota');
  fs.rmSync(otaDir, { recursive: true, force: true });
  fs.mkdirSync(otaDir, { recursive: true });
  const zip = new AdmZip();
  // vendor/ holds libraries the app loads on use (PDF: html2canvas, jsPDF);
  // without them an updated phone could not make or share invoice PDFs.
  const vendorFiles = fs.existsSync(path.join('www', 'vendor')) ? fs.readdirSync(path.join('www', 'vendor')).map(f => 'vendor/' + f) : [];
  for (const file of ['index.html', 'js/app.min.js', ...COPY_FILES, ...vendorFiles, 'portal/index.html']) {
    const src = path.join('www', file);
    if (fs.existsSync(src)) zip.addLocalFile(src, path.dirname(file) === '.' ? '' : path.dirname(file));
  }
  const zipName = `${version}.zip`;
  const zipBuf = zip.toBuffer();
  fs.writeFileSync(path.join(otaDir, zipName), zipBuf);
  const ota = pkg.stfm || {};
  fs.writeFileSync(path.join(otaDir, 'latest.json'), JSON.stringify({
    version,
    url: zipName,
    checksum: crypto.createHash('sha256').update(zipBuf).digest('hex'),
    minNativeBuild: ota.otaMinNativeBuild || 0,
    apkUrl: ota.apkUrl || '',
    builtAt: new Date().toISOString(),
  }, null, 2) + '\n', 'utf8');
  console.log(`   ✅ public/ota/${zipName} (${(zipBuf.length / 1024).toFixed(1)} KB) + latest.json`);

  // 5. Clean up any sensitive files from output folders
  console.log('\n🔒 Verifying security of distribution directories...');
  for (const dir of TARGET_DIRS) {
    const files = fs.readdirSync(dir);
    for (const f of files) {
      if (f.endsWith('.json') && (f.includes('service-account') || f.includes('stfm-sales') || f.includes('-sa'))) {
        fs.unlinkSync(path.join(dir, f));
        console.log(`   🛡️ Removed sensitive credential from ${dir}/${f}`);
      }
    }
  }

  console.log('\n✨ Build complete! Targets updated: [public/] (Firebase) & [www/] (Capacitor)');
}

build().catch(err => {
  console.error('\n❌ Build failed:', err.message);
  process.exit(1);
});
