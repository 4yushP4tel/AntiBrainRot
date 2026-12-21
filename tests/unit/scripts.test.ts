// Safety and behaviour of the local tooling scripts (scripts/install-local.mjs, scripts/deps-check.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkTarget, installCopy, resolveInstallDir } from '../../scripts/install-local.mjs';
import { staleReason } from '../../scripts/deps-check.mjs';

let tmp: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'abr-scripts-')));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function write(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
const manifest = (name: string, version = '0.1.0') => JSON.stringify({ name, version, manifest_version: 3 });

describe('resolveInstallDir', () => {
  it('defaults to ~/AntiBrainRot-extension', () => {
    expect(resolveInstallDir(undefined, '/home/u')).toBe('/home/u/AntiBrainRot-extension');
    expect(resolveInstallDir('  ', '/home/u')).toBe('/home/u/AntiBrainRot-extension');
  });
  it('expands a leading ~ and resolves relative paths', () => {
    expect(resolveInstallDir('~/ext', '/home/u')).toBe('/home/u/ext');
    expect(resolveInstallDir('~', '/home/u')).toBe('/home/u');
    expect(resolveInstallDir('/opt/abr/', '/home/u')).toBe('/opt/abr');
    expect(resolveInstallDir('rel/dir', '/home/u')).toBe(path.resolve('rel/dir'));
  });
});

describe('checkTarget', () => {
  const ctx = () => ({ home: path.join(tmp, 'home'), root: path.join(tmp, 'repo'), source: path.join(tmp, 'repo/.output/chrome-mv3') });

  it('accepts a missing or empty folder as a first install', () => {
    expect(checkTarget(path.join(tmp, 'new'), ctx())).toEqual({ previous: null });
    fs.mkdirSync(path.join(tmp, 'empty'));
    expect(checkTarget(path.join(tmp, 'empty'), ctx())).toEqual({ previous: null });
    write(path.join(tmp, 'ds/.DS_Store'), '');
    expect(checkTarget(path.join(tmp, 'ds'), ctx())).toEqual({ previous: null });
  });

  it('accepts an earlier AntiBrainRot install and reports its version', () => {
    write(path.join(tmp, 'prev/manifest.json'), manifest('AntiBrainRot', '0.0.9'));
    expect(checkTarget(path.join(tmp, 'prev'), ctx())).toEqual({ previous: '0.0.9' });
  });

  it('refuses a non-empty folder that is not an earlier install', () => {
    write(path.join(tmp, 'docs/notes.txt'), 'keep me');
    expect(() => checkTarget(path.join(tmp, 'docs'), ctx())).toThrow(/does not look like an earlier AntiBrainRot install/);
    write(path.join(tmp, 'dev/manifest.json'), manifest('AntiBrainRot (DEV)'));
    expect(() => checkTarget(path.join(tmp, 'dev'), ctx())).toThrow(/does not look like/);
    write(path.join(tmp, 'bad/manifest.json'), '{not json');
    expect(() => checkTarget(path.join(tmp, 'bad'), ctx())).toThrow(/does not look like/);
    expect(fs.readFileSync(path.join(tmp, 'docs/notes.txt'), 'utf8')).toBe('keep me');
  });

  it('refuses files, symlinks, the root, the home folder, the repo and the build output', () => {
    write(path.join(tmp, 'file'), 'x');
    expect(() => checkTarget(path.join(tmp, 'file'), ctx())).toThrow(/not a folder/);
    fs.mkdirSync(path.join(tmp, 'real'));
    fs.symlinkSync(path.join(tmp, 'real'), path.join(tmp, 'link'));
    expect(() => checkTarget(path.join(tmp, 'link'), ctx())).toThrow(/symbolic link/);
    expect(() => checkTarget(path.parse(tmp).root, ctx())).toThrow(/filesystem root/);
    expect(() => checkTarget(path.join(tmp, 'home'), ctx())).toThrow(/home folder/);
    expect(() => checkTarget(path.join(tmp, 'repo'), ctx())).toThrow(/contains the repository/);
    expect(() => checkTarget(tmp, ctx())).toThrow(/contains the repository/);
    expect(() => checkTarget(path.join(tmp, 'repo/.output/chrome-mv3'), ctx())).toThrow(/build output/);
    expect(() => checkTarget(path.join(tmp, 'repo/.output'), ctx())).toThrow(/build output/);
    expect(() => checkTarget('relative/dir', ctx())).toThrow(/absolute/);
  });
});

describe('installCopy', () => {
  function build(version: string) {
    const src = path.join(tmp, `build-${version}`);
    write(path.join(src, 'manifest.json'), manifest('AntiBrainRot', version));
    write(path.join(src, 'background.js'), `// ${version}`);
    write(path.join(src, 'chunks/a.js'), `// chunk ${version}`);
    return src;
  }

  it('installs into a new folder (creating parents) and replaces an earlier install as a whole', () => {
    const parent = path.join(tmp, 'apps');
    const target = path.join(parent, 'ext');
    write(path.join(parent, 'neighbour.txt'), 'untouched');

    installCopy(build('1.0.0'), target);
    expect(JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8')).version).toBe('1.0.0');

    write(path.join(target, 'stale.js'), 'old file');
    const src2 = build('2.0.0');
    fs.rmSync(path.join(src2, 'chunks'), { recursive: true });
    installCopy(src2, target);

    expect(JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8')).version).toBe('2.0.0');
    expect(fs.readFileSync(path.join(target, 'background.js'), 'utf8')).toBe('// 2.0.0');
    expect(fs.existsSync(path.join(target, 'stale.js'))).toBe(false);
    expect(fs.existsSync(path.join(target, 'chunks'))).toBe(false);
    // No temporary folders left behind; neighbours untouched.
    expect(fs.readdirSync(parent).sort()).toEqual(['ext', 'neighbour.txt']);
    expect(fs.readFileSync(path.join(parent, 'neighbour.txt'), 'utf8')).toBe('untouched');
  });

  it('leaves the earlier install in place when the copy fails', () => {
    const target = path.join(tmp, 'ext');
    installCopy(build('1.0.0'), target);
    expect(() => installCopy(path.join(tmp, 'missing-build'), target)).toThrow();
    expect(JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8')).version).toBe('1.0.0');
    expect(fs.readdirSync(tmp).filter((n) => n.startsWith('.ext.'))).toEqual([]);
  });
});

describe('staleReason (deps-check)', () => {
  const lock = (packages: Record<string, { version: string; optional?: boolean }>) =>
    JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'x' }, ...packages } });

  it('reports a missing node_modules or installed lockfile', () => {
    write(path.join(tmp, 'package-lock.json'), lock({}));
    expect(staleReason(tmp)).toMatch(/node_modules is missing/);
    fs.mkdirSync(path.join(tmp, 'node_modules'));
    expect(staleReason(tmp)).toMatch(/\.package-lock\.json is missing/);
  });

  it('compares versions and ignores absent optional packages', () => {
    write(
      path.join(tmp, 'package-lock.json'),
      lock({ 'node_modules/a': { version: '1.0.0' }, 'node_modules/@x/linux-only': { version: '2.0.0', optional: true } }),
    );
    write(path.join(tmp, 'node_modules/.package-lock.json'), lock({ 'node_modules/a': { version: '1.0.0' } }));
    expect(staleReason(tmp)).toBeNull();

    write(path.join(tmp, 'node_modules/.package-lock.json'), lock({ 'node_modules/a': { version: '0.9.0' } }));
    expect(staleReason(tmp)).toMatch(/node_modules\/a is 0\.9\.0, lockfile wants 1\.0\.0/);

    write(path.join(tmp, 'node_modules/.package-lock.json'), lock({}));
    expect(staleReason(tmp)).toMatch(/node_modules\/a is not installed/);
  });
});
