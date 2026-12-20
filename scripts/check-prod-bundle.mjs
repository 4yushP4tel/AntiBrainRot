#!/usr/bin/env node
// Fails if dev/test hooks or forbidden permissions leak into the production build.
// Run via `npm run check:prod` (which builds first).
import fs from 'node:fs';
import path from 'node:path';
import { PROD_DIR } from './paths.mjs';

const FORBIDDEN_STRINGS = ['__abrTest', 'abr-dev'];
const FORBIDDEN_PERMISSIONS = ['tabs', 'scripting'];
const TEXT_EXT = new Set(['.js', '.mjs', '.html', '.css', '.json']);

const errors = [];
const manifestPath = path.join(PROD_DIR, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`check-prod-bundle: ${manifestPath} not found. Run \`npm run build\` first.`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const permissions = [...(manifest.permissions ?? []), ...(manifest.optional_permissions ?? [])];
for (const perm of FORBIDDEN_PERMISSIONS) {
  if (permissions.includes(perm)) errors.push(`manifest.json requests forbidden permission "${perm}"`);
}
if (/\(DEV\)/.test(manifest.name ?? '')) errors.push(`manifest name is "${manifest.name}" (dev build?)`);

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

let scanned = 0;
for (const file of walk(PROD_DIR)) {
  if (!TEXT_EXT.has(path.extname(file))) continue;
  scanned++;
  const text = fs.readFileSync(file, 'utf8');
  for (const needle of FORBIDDEN_STRINGS) {
    if (text.includes(needle)) errors.push(`${path.relative(PROD_DIR, file)} contains "${needle}"`);
  }
}

if (errors.length) {
  console.error(`check-prod-bundle: FAILED (${errors.length} problem(s)) in ${PROD_DIR}`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`check-prod-bundle: OK (${scanned} files scanned, permissions: ${permissions.join(', ')})`);
