#!/usr/bin/env node
// Copies the production build (.output/chrome-mv3) to a stable, visible folder for daily use in your own Chrome
// (Load unpacked once, then reload after updates). Nothing keeps running afterwards.
// `npm run install-local` runs `npm run check:prod` (build + bundle check) first, then this script.
//
// Target: ~/AntiBrainRot-extension, or ABR_INSTALL_DIR. The folder is replaced as a whole: the new build is copied
// to a temporary folder next to it and then swapped in with two renames, so Chrome never reads a half-written
// folder. Safety: only an empty folder or a previous AntiBrainRot install is ever replaced, and nothing outside
// the target is deleted except the temporary folders this script creates next to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROD_DIR, ROOT } from './paths.mjs';

export const PRODUCT_NAME = 'AntiBrainRot';
export const DEFAULT_DIR_NAME = 'AntiBrainRot-extension';
/** Files the OS may drop into any folder; a folder holding only these counts as empty. */
const IGNORABLE = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Absolute install folder from `ABR_INSTALL_DIR` (a leading `~` means the home folder) or the default.
 * @param {string | undefined} override
 * @param {string} home
 */
export function resolveInstallDir(override, home = os.homedir()) {
  const raw = override?.trim();
  if (!raw) return path.join(home, DEFAULT_DIR_NAME);
  const expanded = raw === '~' ? home : raw.startsWith('~/') ? path.join(home, raw.slice(2)) : raw;
  return path.resolve(expanded);
}

/** @param {string} file */
function readManifest(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Checks that `target` may be (re)placed. Returns `{ previous }` (version of an earlier install, or null for a new
 * or empty folder) or throws with the reason.
 * @param {string} target absolute path
 * @param {{ home?: string, root?: string, source?: string }} [ctx]
 * @returns {{ previous: string | null }}
 */
export function checkTarget(target, { home = os.homedir(), root = ROOT, source = PROD_DIR } = {}) {
  if (!path.isAbsolute(target)) throw new Error(`install folder must be an absolute path: ${target}`);
  const parsed = path.parse(target);
  if (target === parsed.root) throw new Error('refusing to install into the filesystem root');
  if (path.resolve(target) === path.resolve(home)) throw new Error('refusing to install into your home folder itself');
  const inside = (child, parent) => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  if (inside(root, target)) throw new Error(`refusing to install into ${target}: it contains the repository`);
  if (inside(target, path.join(root, '.output')) || inside(target, source)) {
    throw new Error(`refusing to install into the build output (${target})`);
  }

  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return { previous: null };
    throw e;
  }
  if (stat.isSymbolicLink()) throw new Error(`${target} is a symbolic link; point ABR_INSTALL_DIR at a real folder`);
  if (!stat.isDirectory()) throw new Error(`${target} exists and is not a folder`);
  const entries = fs.readdirSync(target).filter((name) => !IGNORABLE.has(name));
  if (entries.length === 0) return { previous: null };
  const manifest = readManifest(path.join(target, 'manifest.json'));
  if (manifest?.name !== PRODUCT_NAME) {
    throw new Error(
      `${target} is not empty and does not look like an earlier ${PRODUCT_NAME} install ` +
        `(no manifest.json named "${PRODUCT_NAME}"). Nothing was changed. Empty it, remove it, or choose another ` +
        'folder with ABR_INSTALL_DIR=/path/to/folder.',
    );
  }
  return { previous: typeof manifest.version === 'string' ? manifest.version : '?' };
}

/**
 * Replaces `target` with a copy of `source`: copy to a sibling temp folder, then swap it in with renames.
 * @param {string} source built extension folder
 * @param {string} target install folder (already checked with `checkTarget`)
 */
export function installCopy(source, target) {
  const parent = path.dirname(target);
  const base = path.basename(target);
  fs.mkdirSync(parent, { recursive: true });
  const stamp = `${process.pid}-${Date.now()}`;
  const staging = path.join(parent, `.${base}.new-${stamp}`);
  const retired = path.join(parent, `.${base}.old-${stamp}`);
  try {
    fs.cpSync(source, staging, { recursive: true, errorOnExist: true, force: false });
    if (!readManifest(path.join(staging, 'manifest.json'))) throw new Error('copy is missing manifest.json');
    const hadTarget = fs.existsSync(target);
    if (hadTarget) fs.renameSync(target, retired);
    try {
      fs.renameSync(staging, target);
    } catch (e) {
      if (hadTarget) fs.renameSync(retired, target); // put the previous install back
      throw e;
    }
  } finally {
    // Only the temporary folders created above are removed, and the previous install only once a folder is back
    // in place at `target` (the new one, or the old one after a rollback).
    fs.rmSync(staging, { recursive: true, force: true });
    if (fs.existsSync(target)) fs.rmSync(retired, { recursive: true, force: true });
  }
}

function main() {
  const source = PROD_DIR;
  const built = readManifest(path.join(source, 'manifest.json'));
  if (!built) {
    console.error(`install-local: no production build at ${source}. Run \`npm run install-local\` (it builds first).`);
    process.exit(1);
  }
  if (built.name !== PRODUCT_NAME) {
    console.error(`install-local: ${source} is not a production build (manifest name "${built.name}").`);
    process.exit(1);
  }
  const target = resolveInstallDir(process.env.ABR_INSTALL_DIR);
  let previous;
  try {
    ({ previous } = checkTarget(target));
    installCopy(source, target);
  } catch (e) {
    console.error(`install-local: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }

  const version = built.version ?? '?';
  const line = '-'.repeat(72);
  console.log(`\n${line}`);
  console.log(
    previous
      ? `Updated ${PRODUCT_NAME} ${previous} -> ${version} in:\n  ${target}`
      : `Installed ${PRODUCT_NAME} ${version} to:\n  ${target}`,
  );
  console.log(`${line}
First time (one time only):
  1. Open chrome://extensions and turn on "Developer mode" (top right).
  2. Click "Load unpacked" and select the folder above.
After updates (run \`npm run install-local\` again):
  Click the reload icon on the ${PRODUCT_NAME} card in chrome://extensions, then refresh open YouTube tabs.
Turn off the ${PRODUCT_NAME} (DEV) extension if it's also loaded (only one build should run at a time).
Keep this folder where it is: Chrome remembers the extension (and its settings) by its folder path.
${line}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
