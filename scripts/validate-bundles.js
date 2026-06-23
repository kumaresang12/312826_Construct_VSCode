// @ts-check
'use strict';
const fs = require('fs');
const path = require('path');

const L10N_DIR = path.join(__dirname, '..', 'l10n');
const LOCALES = ['de', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-cn'];

const bundles = LOCALES.map(locale => {
  const file = path.join(L10N_DIR, `bundle.l10n.${locale}.json`);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { locale, keys: new Set(Object.keys(data)) };
});

const reference = bundles[0];
let failed = false;

for (const { locale, keys } of bundles.slice(1)) {
  const missing = [...reference.keys].filter(k => !keys.has(k));
  const extra = [...keys].filter(k => !reference.keys.has(k));
  if (missing.length) {
    console.error(`[${locale}] missing ${missing.length} key(s):\n  ${missing.join('\n  ')}`);
    failed = true;
  }
  if (extra.length) {
    console.error(`[${locale}] extra ${extra.length} key(s):\n  ${extra.join('\n  ')}`);
    failed = true;
  }
}

if (failed) {
  process.exit(1);
}
