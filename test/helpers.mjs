import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = join(ROOT, 'scripts', 'moss-tts.mjs');
export const ENGINE = join(ROOT, 'scripts', 'hyperframes-engine.mjs');
export const FAKE_KEY = 'offline-test-credential';
export const fakeEnv = { MOSS_API_KEY: FAKE_KEY, MOSS_VOICE_ID: 'test-voice' };
export const wav = (seconds = 1) => {
  const rate = 8000, size = seconds * rate * 2, b = Buffer.alloc(44 + size);
  b.write('RIFF'); b.writeUInt32LE(36 + size, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(size, 40);
  return b;
};
export const mockFetch = async () => new Response(wav(), { headers: { 'content-type': 'audio/wav' } });
export async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'moss-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}
export const saveJson = (p, obj) => writeFile(p, JSON.stringify(obj));
export function cleanEnv(extra = {}) {
  const env = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']) if (process.env[key]) env[key] = process.env[key];
  return { ...env, ...extra };
}
export function run(script, args, { env = cleanEnv(), cwd = ROOT } = {}) {
  return spawnSync(process.execPath, [script, ...args], { env, cwd, encoding: 'utf8', timeout: 30000, windowsHide: true });
}
export async function preload(dir) {
  const p = join(dir, 'offline-fetch.mjs');
  await writeFile(p, `import { appendFileSync } from 'node:fs';
const bytes = Buffer.from('${wav().toString('base64')}', 'base64');
globalThis.fetch = async (url, options) => {
  if (String(url) !== 'https://api.mosi.cn/v1/audio/speech' || options?.headers?.Authorization !== 'Bearer ${FAKE_KEY}') throw Error('Forbidden network request in offline fixture');
  if (process.env.MOCK_CALL_LOG) appendFileSync(process.env.MOCK_CALL_LOG, 'POST\\n');
  return new Response(bytes, {headers:{'content-type':'audio/wav'}});
};`);
  return p;
}
export async function transcriber(dir, words = [{ text: 'Hello', start: 0.1, end: 0.6 }]) {
  const p = join(dir, 'transcriber.mjs');
  await writeFile(p, `import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const a = process.argv.slice(2);
if (a[0] !== 'transcribe' || readFileSync(a[1]).toString('ascii', 0, 4) !== 'RIFF' || !a.includes('--model')) throw Error('Bad transcription invocation');
if (process.env.MOSS_API_KEY || process.env.HF_MEDIA_ENGINE || process.env.MOSS_TTS_SELECTION) throw Error('Credential/selection leaked to transcription');
writeFileSync(join(a[a.indexOf('--dir') + 1], 'transcript.json'), JSON.stringify(${JSON.stringify(words)}));`);
  return p;
}
export async function fallback(dir) {
  const p = join(dir, 'fallback.mjs');
  await writeFile(p, `import { readFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2), arg = k => a[a.indexOf('--'+k)+1];
const req = JSON.parse(readFileSync(arg('request'))), m = JSON.parse(readFileSync(arg('out')));
if (req.provider !== 'auto' || req.voice || arg('only').includes('tts')) throw Error('Invalid BGM/SFX handoff');
if (process.env.MOSS_API_KEY || process.env.HF_MEDIA_ENGINE || process.env.MOSS_TTS_SELECTION || process.env.HF_TTS_PROVIDER) throw Error('Recursive or secret env leaked');
if (arg('only').includes('bgm')) { m.bgm = {path:'assets/bgm/music.mp3',volume:0.12}; m.bgm_pending=true; }
if (arg('only').includes('sfx')) m.sfx = [{id:'01',file:'assets/sfx/click.mp3'}];
m.tts_provider='wrong-provider';m.voice_id='wrong-voice';m.voices=[];m.total_duration_s=99;delete m.moss;
writeFileSync(arg('out'),JSON.stringify(m));`);
  return p;
}
