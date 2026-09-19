#!/usr/bin/env node
import { readdir, mkdir, copyFile, writeFile, rename, rm, lstat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { parseArgs, exists, safePath, json, jsonText, sha256, reportError } from './lib/common.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE = ['package.json', 'README.md', 'SKILL.md', 'agents', 'references', 'scripts'];
const forbidden = p => resolve(p).split(/[\\/]/).some(s => s.toLowerCase() === '.codex');

async function list(path, prefix = '') {
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) throw Error('Release files must not be symlinks.');
  if (stat.isFile()) return [prefix];
  if (!stat.isDirectory()) throw Error('Unsupported release file type.');
  const results = [];
  for (const name of (await readdir(path)).sort()) results.push(...await list(join(path, name), prefix ? `${prefix}/${name}` : name));
  return results;
}

export async function verifyInstall(destination) {
  const root = resolve(destination), manifest = await json(join(root, 'INSTALLATION.json'));
  if (manifest.package !== 'moss-tts-skill' || !Array.isArray(manifest.files) || !manifest.files.length) throw Error('Invalid installation manifest.');
  const expected = new Set(['INSTALLATION.json']);
  for (const entry of manifest.files) {
    if (!entry.path || entry.path.startsWith('/') || entry.path.includes('\\') || entry.path.split('/').some(x => x === '..' || x === '.' || !x)) throw Error('Unsafe installation manifest path.');
    expected.add(entry.path);
    await safePath(join(root, entry.path));
    if (sha256(await readFile(join(root, entry.path))) !== entry.sha256) throw Error(`Checksum mismatch: ${entry.path}`);
  }
  const actual = await list(root);
  if (actual.length !== expected.size || actual.some(x => !expected.has(x))) throw Error('Installation contains missing or extra files.');
  return manifest;
}

export async function install(destination) {
  const to = resolve(destination);
  if (forbidden(ROOT) || forbidden(to)) throw Error('Moss-TTS packages must be outside .codex directories.');
  if (to.toLowerCase() === ROOT.toLowerCase() || !relative(ROOT, to).startsWith('..')) throw Error('Install destination must be outside the source package.');
  await safePath(to);
  if (await exists(to)) throw Error('Destination already exists; install into a new version directory.');
  let commit = null;
  if (await exists(join(ROOT, '.git'))) {
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();
    if (status) throw Error('Commit source changes before installing a release.');
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();
  } else if (await exists(join(ROOT, 'INSTALLATION.json'))) commit = (await verifyInstall(ROOT)).source_commit;
  const pkg = await json(join(ROOT, 'package.json'));
  const files = [];
  for (const item of RELEASE) files.push(...await list(join(ROOT, item), item));
  await mkdir(dirname(to), { recursive: true });
  const stage = join(dirname(to), `.moss-install-${randomUUID()}`);
  await mkdir(stage);
  try {
    const manifest = { package: pkg.name, version: pkg.version, source_commit: commit, files: [] };
    for (const path of files) {
      await mkdir(dirname(join(stage, path)), { recursive: true });
      await copyFile(join(ROOT, path), join(stage, path));
      manifest.files.push({ path, sha256: sha256(await readFile(join(stage, path))) });
    }
    await writeFile(join(stage, 'INSTALLATION.json'), jsonText(manifest));
    await verifyInstall(stage);
    if (await exists(to)) throw Error('Install destination appeared while packaging.');
    await rename(stage, to);
    return manifest;
  } finally { await rm(stage, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    const o = parseArgs(process.argv.slice(2), ['to', 'verify']);
    if (!!o.to === !!o.verify) throw Error('Use --to <new directory> or --verify <installed directory>.');
    const manifest = o.to ? await install(o.to) : await verifyInstall(o.verify);
    console.log(`${o.to ? 'Installed' : 'Verified'} ${manifest.package} ${manifest.version}; ${manifest.files.length} files; commit ${manifest.source_commit || 'unavailable'}`);
  })().catch(reportError);
}
