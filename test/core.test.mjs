import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { main } from '../scripts/moss-tts.mjs';
import { speech, requestApi, voices, wavInfo } from '../scripts/lib/api.mjs';
import { commitFiles, exists, json, childEnv } from '../scripts/lib/common.mjs';
import { validateWords } from '../scripts/lib/alignment.mjs';
import { temp, fakeEnv, wav, mockFetch, CLI, ENGINE, run, cleanEnv, preload, FAKE_KEY } from './helpers.mjs';

test('generic synthesis emits verified WAV, movable metadata and exact documented request', async t => {
  const dir = await temp(t), out = join(dir, 'voice.wav');
  let calls = 0;
  const text = '繁體中文 "&"\nEmoji 🌿 [pause 1.0s]';
  const meta = await main(['synth', '--provider', 'moss', '--text', text, '--out', out], {
    env: fakeEnv, fetchImpl: async (url, o) => {
      calls++; assert.equal(url, 'https://api.mosi.cn/v1/audio/speech'); assert.equal(o.method, 'POST');
      assert.equal(o.headers.Authorization, `Bearer ${FAKE_KEY}`); assert.equal(o.redirect, 'error');
      assert.deepEqual(JSON.parse(o.body), { model: 'moss-tts-1.5-flash', input: text, voice_id: 'test-voice', response_format: 'wav', delivery_method: 'audio' });
      return new Response(wav());
    },
  });
  assert.equal(calls, 1); assert.deepEqual(await readFile(out), wav());
  assert.equal(meta.path, 'voice.wav'); assert.equal(meta.duration_s, 1); assert.deepEqual(meta.words, []);
  assert.equal((await json(`${out}.json`)).tts_provider, 'moss');
  assert.deepEqual((await readdir(dir)).sort(), ['voice.wav', 'voice.wav.json']);
});

test('validation, explicit selection, credentials and existing outputs fail before fetch', async t => {
  const dir = await temp(t), out = join(dir, 'voice.wav');
  let calls = 0;
  const opts = { env: fakeEnv, fetchImpl: async () => { calls++; return mockFetch(); } };
  const base = ['synth', '--text', 'Hello', '--out', out];
  await assert.rejects(main(base, opts), /Explicit/);
  await assert.rejects(main([...base, '--provider', 'auto'], opts), /Explicit/);
  await assert.rejects(main([...base, '--provider', 'moss'], { ...opts, env: { MOSS_VOICE_ID: 'voice' } }), /MOSS_API_KEY/);
  await assert.rejects(main([...base, '--provider', 'moss'], { ...opts, env: { MOSS_API_KEY: FAKE_KEY } }), /voice ID/);
  for (const extra of [['--speed', '1.2'], ['--model', 'unknown'], ['--lang', 'zh'], ['--provider', 'moss']]) {
    await assert.rejects(main([...base, '--provider', 'moss', ...extra], opts));
  }
  await writeFile(out, 'old-provider-audio');
  await assert.rejects(main([...base, '--provider', 'moss'], opts), /exists/);
  assert.equal(calls, 0); assert.equal(await readFile(out, 'utf8'), 'old-provider-audio');
  await main([...base, '--provider', 'moss', '--force'], opts);
  assert.equal(calls, 1); assert.deepEqual(await readFile(out), wav());
});

for (const status of [400, 401, 402, 403, 404, 429, 500, 502, 503, 504]) {
  test(`HTTP ${status} is bounded to one request and redacts arbitrary error bodies`, async () => {
    let calls = 0;
    await assert.rejects(speech({ text: 'hello', voice: 'voice' }, { key: FAKE_KEY, fetchImpl: async () => {
      calls++; return new Response(JSON.stringify({ error: { message: `secret ${FAKE_KEY}` } }), { status, headers: { 'retry-after': '10' } });
    } }), e => e.message.includes(`HTTP ${status}`) && !e.message.includes(FAKE_KEY) && /No automatic retry/.test(e.message));
    assert.equal(calls, 1);
  });
}

test('transport errors and timeout do not retry', async () => {
  let calls = 0;
  await assert.rejects(requestApi('/v1/audio/speech', { key: FAKE_KEY, body: {}, fetchImpl: async () => { calls++; throw Error(FAKE_KEY); } }), /may have been billed/);
  await assert.rejects(requestApi('/v1/audio/speech', { key: FAKE_KEY, body: {}, timeoutMs: 5,
    fetchImpl: (_url, o) => new Promise((_ok, fail) => o.signal.addEventListener('abort', () => { calls++; fail(Error('timeout')); })) }), /timed out/);
  assert.equal(calls, 2);
});

test('invalid and truncated WAV never creates final output; forced replacement preserves prior files on API error', async t => {
  const dir = await temp(t), out = join(dir, 'test.wav');
  const base = ['synth', '--provider', 'moss', '--text', 'hello', '--out', out];
  for (const bytes of [Buffer.from('{}'), wav().subarray(0, 80)]) {
    await assert.rejects(main(base, { env: fakeEnv, fetchImpl: async () => new Response(bytes) }), /WAV/);
    assert.deepEqual(await readdir(dir), []);
  }
  await writeFile(out, 'old'); await writeFile(`${out}.json`, 'old-meta');
  await assert.rejects(main([...base, '--force'], { env: fakeEnv, fetchImpl: async () => new Response('', {status: 402}) }), /402/);
  assert.equal(await readFile(out, 'utf8'), 'old'); assert.equal(await readFile(`${out}.json`, 'utf8'), 'old-meta');
});

test('commit rollback restores prior file if metadata cannot be installed', async t => {
  const dir = await temp(t), source = join(dir, 'new'), target = join(dir, 'old'), blocked = join(dir, 'directory');
  await writeFile(source, 'new'); await writeFile(target, 'old'); await mkdir(blocked);
  await assert.rejects(commitFiles([{ source, target }, { source, target: blocked }], true));
  assert.equal(await readFile(target, 'utf8'), 'old');
});

for (const script of [CLI, ENGINE]) {
  const bridge = script === ENGINE;
  test(`${bridge ? 'bridge' : 'synth'} --force restores audio when backing up metadata fails`, async t => {
    const dir = await temp(t), mock = await preload(dir), meta = join(dir, 'meta.json');
    const path = bridge ? 'assets/voice/01.wav' : 'voice.wav', out = join(dir, path);
    const oldWav = wav(2), voice = { path, duration_s: 2 };
    const oldMeta = JSON.stringify(bridge ? { voices: [{ id: '01', ...voice }], total_duration_s: 2 } : voice);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, oldWav);
    await writeFile(meta, oldMeta);
    if (bridge) await writeFile(join(dir, 'audio_request.json'), JSON.stringify({ lines: [{ id: '01', text: 'hello' }] }));

    // Fail only the metadata backup in this child, independent of OS path limits or permissions.
    await appendFile(mock, `
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const rename = fs.rename;
fs.rename = async (from, to) => {
  if (from === process.env.MOCK_META) throw Error('Metadata backup blocked');
  return rename(from, to);
};
syncBuiltinESMExports();`);
    const env = cleanEnv({ ...fakeEnv, NODE_OPTIONS: `--import="${pathToFileURL(mock).href}"`, MOCK_META: meta });
    const args = bridge ? ['--hyperframes', dir, '--only', 'tts', '--alignment', 'none', '--out', meta]
      : ['synth', '--text', 'hello', '--out', out, '--metadata', meta];
    const result = run(script, [...args, '--provider', 'moss', '--force'], { env });
    assert.equal(result.status, 1);
    assert.ok((await readFile(out)).equals(oldWav), 'original WAV should be restored');
    assert.equal(await readFile(meta, 'utf8'), oldMeta);
    assert.match(result.stderr, /Metadata backup blocked/);
    assert.deepEqual((await readdir(dir, { recursive: true })).filter(p => p.includes('.moss-')), []);
  });
}

test('voice listing validates pagination and does not choose a voice', async () => {
  const response = { object: 'list', data: [{ id: 'v1', name: 'Voice' }], has_more: true, next_cursor: 'abc' };
  const result = await voices({ limit: 150, after: 'a b' }, { key: FAKE_KEY, fetchImpl: async (url, opts) => {
    assert.match(url, /limit=150&after=a\+b$/); assert.equal(opts.method, 'GET'); return Response.json(response);
  } });
  assert.deepEqual(result, response);
  await assert.rejects(voices({limit: 151}, {key: FAKE_KEY}), /limit/);
});

test('word validation rejects synthetic-looking malformed timing containers and preserves valid times', () => {
  for (const words of [null, [], [{text:'a',start:0,end:2}], [{text:'a',start:0.5,end:0.1}], [{text:'a',start:'0',end:1}]]) assert.throws(() => validateWords(words, 1));
  assert.equal(validateWords([{text:'字',start:0.2,end:0.7}], 1)[0].end, 0.7);
  assert.equal(wavInfo(wav()).sample_rate, 8000);
});

test('real CLI in clean environment requires explicit selection before mock HTTP', async t => {
  const dir = await temp(t), mock = await preload(dir), log = join(dir, 'calls.txt');
  const env = cleanEnv({ ...fakeEnv, NODE_OPTIONS: `--import="${pathToFileURL(mock).href}"`, MOCK_CALL_LOG: log });
  const args = ['synth', '--text', 'hello', '--out', join(dir, 'a.wav')];
  assert.notEqual(run(CLI, args, { env }).status, 0); assert.equal(await exists(log), false);
  const r = run(CLI, [...args, '--provider', 'moss'], { env });
  assert.equal(r.status, 0, r.stderr); assert.equal(await readFile(log, 'utf8'), 'POST\n');
});

test('case-insensitive Windows environment names cannot leak selection or Moss credentials', () => {
  assert.deepEqual(childEnv({moss_api_key:FAKE_KEY,Moss_Tts_Selection:'moss',hf_media_engine:'recursive',Hf_Tts_Provider:'moss',PATH:'tools'}),{PATH:'tools'});
});

test('Windows CLI accepts case-insensitive paths', {skip: process.platform !== 'win32'}, () => {
  const r=run(CLI.toLowerCase(),['--version']);
  assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),'1.0.0');
});
