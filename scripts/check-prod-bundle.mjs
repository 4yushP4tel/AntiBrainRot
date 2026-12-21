#!/usr/bin/env node
// Fails if dev/test hooks or forbidden permissions leak into the production build.
// Run via `npm run check:prod` (which builds first).
import fs from 'node:fs';
import path from 'node:path';
import { PROD_DIR } from './paths.mjs';

const FORBIDDEN_STRINGS = [
  '__abrTest',
  'abr-dev',
  'dev:advanceClock',
  'dev:setUsage',
  'dev:setLimits',
  'dev:reset',
  'dev:reload',
  'dev:fireAlarms',
  'dev:rules',
  'abr-reset',
  // The options page's Developer panel: its test id / class and its heading (module and CSS never shipped).
  'dev-panel',
  '>Developer<',
  "'Developer'",
  '"Developer"',
];
// Exact allow-lists: the prod manifest must request exactly these, nothing more, nothing less.
const ALLOWED_PERMISSIONS = ['storage', 'alarms', 'declarativeNetRequest', 'notifications'];
const ALLOWED_HOSTS = ['*://*.youtube.com/*', '*://youtu.be/*', '*://*.youtube-nocookie.com/*'];
const FORBIDDEN_MANIFEST_KEYS = ['optional_permissions', 'optional_host_permissions', 'externally_connectable'];
const TEXT_EXT = new Set(['.js', '.mjs', '.html', '.css', '.json']);

const errors = [];
const manifestPath = path.join(PROD_DIR, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`check-prod-bundle: ${manifestPath} not found. Run \`npm run build\` first.`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const sameSet = (a, b) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
const permissions = manifest.permissions ?? [];
const hosts = manifest.host_permissions ?? [];
if (!sameSet(permissions, ALLOWED_PERMISSIONS)) {
  errors.push(`manifest.json permissions are [${permissions.join(', ')}], expected exactly [${ALLOWED_PERMISSIONS.join(', ')}]`);
}
if (!sameSet(hosts, ALLOWED_HOSTS)) {
  errors.push(`manifest.json host_permissions are [${hosts.join(', ')}], expected exactly [${ALLOWED_HOSTS.join(', ')}]`);
}
for (const key of FORBIDDEN_MANIFEST_KEYS) {
  if (key in manifest) errors.push(`manifest.json must not contain "${key}"`);
}
// Exactly one web-accessible resource: the blocked page, for every site (so a YouTube link followed from any
// site lands on it; accepted trade-off: sites can detect the extension). Nothing else may be exposed.
const EXPECTED_WAR = [{ resources: ['blocked.html'], matches: ['<all_urls>'] }];
const war = manifest.web_accessible_resources ?? [];
if (JSON.stringify(war) !== JSON.stringify(EXPECTED_WAR)) {
  errors.push(`manifest.json web_accessible_resources are ${JSON.stringify(war)}, expected exactly ${JSON.stringify(EXPECTED_WAR)}`);
}
// One content script: YouTube and top-level youtube-nocookie.com pages, never accounts.youtube.com (Google
// sign-in), top frame only (embeds inside other sites never run it).
const cs = manifest.content_scripts ?? [];
const csOk =
  cs.length === 1 &&
  sameSet(cs[0].matches ?? [], ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*']) &&
  sameSet(cs[0].exclude_matches ?? [], ['*://accounts.youtube.com/*']) &&
  cs[0].all_frames !== true &&
  cs[0].match_about_blank !== true;
if (!csOk) errors.push(`manifest.json content_scripts are ${JSON.stringify(cs)}, expected one top-frame script on youtube.com and youtube-nocookie.com excluding accounts.youtube.com`);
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
