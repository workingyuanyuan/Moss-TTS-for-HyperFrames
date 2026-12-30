import { lstat, mkdir, readFile, writeFile, rename, rm, mkdtemp, open } from 'node:fs/promises';
import { dirname, resolve, parse, join, relative, isAbsolute } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const json = async p => JSON.parse(await readFile(p, 'utf8'));
export const jsonText = x => JSON.stringify(x, null, 2) + '\n';
export const sha256 = x => createHash('sha256').update(x).digest('hex');
export const round = x => Math.round(x * 1000) / 1000;

export function isMain(url) {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url)); }
  catch { return false; }
}

export function parseArgs(argv, values, switches = []) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || (!values.includes(key) && !switches.includes(key))) throw Error(`Unknown option: ${argv[i]}`);
    if (key in out) throw Error(`Duplicate option: --${key}`);
    if (switches.includes(key)) out[key] = true;
    else {
      if (i + 1 === argv.length || argv[i + 1].startsWith('--')) throw Error(`Missing value: --${key}`);
      out[key] = argv[++i];
    }
  }
  return out;
}

export function selectMoss(value) {
  if (value !== 'moss') throw Error('Explicit Moss selection required: --provider moss (or use the Moss launcher).');
}

export function safeId(value) {
  const id = String(value ?? '');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id)) throw Error(`Unsafe line id: ${id}`);
  return id;
}

export async function exists(p) {
  try { await lstat(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

// Reject links/junctions at every existing component, including the destination.
export async function safePath(p) {
  p = resolve(p);
  const root = parse(p).root;
  let cursor = root;
  for (const piece of p.slice(root.length).split(/[\\/]/).filter(Boolean)) {
    cursor = join(cursor, piece);
    try {
      const stat = await lstat(cursor);
      if (stat.isSymbolicLink()) throw Error(`Symlink/junction is not a supported output path: ${cursor}`);
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return p;
}

export function inside(root, path) {
  const rel = relative(resolve(root), resolve(path));
  if (rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(rel)) throw Error('Output must stay inside the project.');
  return path;
}

export async function preflight(paths, force) {
  const seen = new Set();
  for (const p of paths) {
    const abs = await safePath(p);
    const key = abs.toLowerCase();
    if (seen.has(key)) throw Error('Output paths must be distinct.');
    seen.add(key);
    if (await exists(abs)) {
      if (!(await lstat(abs)).isFile()) throw Error(`Output is not a regular file: ${abs}`);
      if (!force) throw Error(`Output exists; choose a new path or pass --force: ${abs}`);
    }
  }
}

// Stage complete files first. Roll back ordinary I/O errors; metadata is installed last.
// A killed process can leave .moss-* recovery files; never auto-reuse them as cache.
export async function commitFiles(entries, force) {
  const changes = [];
  try {
    for (const { source, target, replace = force } of entries) {
      await preflight([target], replace);
      await mkdir(dirname(target), { recursive: true });
      const change = { target, installed: false, backup: null };
      if (await exists(target)) {
        change.backup = `${target}.moss-${randomUUID()}.bak`;
        await rename(target, change.backup);
      }
      // A failed rename leaves no backup to restore and must not block earlier rollbacks.
      changes.push(change);
      // Exclusive creation prevents an accidental clobber if another writer races us.
      const handle = await open(target, 'wx');
      change.installed = true;
      try { await handle.writeFile(await readFile(source)); } finally { await handle.close(); }
    }
  } catch (e) {
    for (const c of changes.reverse()) {
      if (c.installed) await rm(c.target, { force: true });
      if (c.backup) await rename(c.backup, c.target);
    }
    throw e;
  }
  for (const c of changes) if (c.backup) await rm(c.backup, { force: true });
}

export async function stageAt(parent, fn) {
  await safePath(parent);
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, '.moss-'));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

export function childEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => {
    const k = key.toUpperCase();
    return !k.startsWith('MOSS_') && !['HF_MEDIA_ENGINE', 'HF_TTS_PROVIDER'].includes(k);
  }));
}

export async function nodeProcess(script, args, { cwd, env = childEnv(), timeout = 600000 } = {}) {
  // No shell interpolation, including on Windows. Only Node entrypoints are accepted.
  return await new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    let timer = setTimeout(() => { child.kill(); }, timeout);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', b => { output = (output + b.toString()).slice(-8000); });
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) reject(Error(`Node subprocess failed (${signal || code}): ${output.trim()}`));
      else resolveResult(output);
    });
  });
}

export function reportError(e) {
  let message = e.message || String(e);
  if (process.env.MOSS_API_KEY) message = message.split(process.env.MOSS_API_KEY).join('[REDACTED]');
  console.error(`moss-tts: ${message}`);
  process.exitCode = 1;
}
