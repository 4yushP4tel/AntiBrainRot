#!/usr/bin/env node
// Tells scripts/run-local.sh whether `npm ci` is needed, by comparing package-lock.json with the copy npm keeps of
// what is really installed (node_modules/.package-lock.json). Content-based on purpose: timestamps are unreliable
// (git checkouts touch files, npm writes both lockfiles within the same second).
// Exit 0: installed packages match the lockfile. Exit 1: missing or stale (reason on stdout). Exit 2: no lockfile.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './paths.mjs';

/**
 * Why node_modules does not match the lockfile, or null when it does.
 * @param {string} root repo root
 * @returns {string | null}
 */
export function staleReason(root) {
  const lockPath = path.join(root, 'package-lock.json');
  const installedPath = path.join(root, 'node_modules', '.package-lock.json');
  if (!fs.existsSync(path.join(root, 'node_modules'))) return 'node_modules is missing';
  if (!fs.existsSync(installedPath)) return 'node_modules/.package-lock.json is missing';
  let wanted;
  let installed;
  try {
    wanted = JSON.parse(fs.readFileSync(lockPath, 'utf8')).packages ?? {};
    installed = JSON.parse(fs.readFileSync(installedPath, 'utf8')).packages ?? {};
  } catch (e) {
    return `cannot read a lockfile (${e instanceof Error ? e.message : String(e)})`;
  }
  for (const [key, entry] of Object.entries(wanted)) {
    if (key === '') continue; // the project itself
    const have = installed[key];
    // Optional packages for other platforms (e.g. native binaries) are legitimately absent.
    if (!have) {
      if (entry.optional) continue;
      return `${key} is not installed`;
    }
    if (entry.version !== have.version) return `${key} is ${have.version ?? '?'}, lockfile wants ${entry.version}`;
  }
  return null;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (!fs.existsSync(path.join(ROOT, 'package-lock.json'))) {
    console.log('no package-lock.json');
    process.exit(2);
  }
  const reason = staleReason(ROOT);
  if (reason) {
    console.log(reason);
    process.exit(1);
  }
  process.exit(0);
}
