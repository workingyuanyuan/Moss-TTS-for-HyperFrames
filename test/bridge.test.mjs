import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { runEngine } from '../scripts/hyperframes-engine.mjs';
import { json, exists } from '../scripts/lib/common.mjs';
import { temp, fakeEnv, mockFetch, saveJson, transcriber, fallback, CLI, run, cleanEnv } from './helpers.mjs';

async function setup(t, request = { provider: 'auto', speed: 1, lines: [{ id: '01', text: 'Hello' }], bgm: { mode: 'none' } }) {
  const dir = await temp(t), req = join(dir, 'request.json'), out = join(dir, 'meta.json');
  await saveJson(req, request);
  const args = ['--provider', 'moss', '--hyperframes', dir, '--request', req, '--out', out];
  return { dir, req, out, args };
}
test('bridge runs transcription on returned WAV and merges BGM/SFX without losing Moss fields', async t => {
  const f = await setup(t), cli = await transcriber(f.dir), engine = await fallback(f.dir);
  let calls = 0;
  const deps = { env: {...fakeEnv, HF_MEDIA_ENGINE:'recursive', HF_TTS_PROVIDER:'moss'}, fetchImpl: async () => { calls++; return mockFetch(); } };
  const one = await runEngine([...f.args, '--only', 'tts,bgm', '--transcribe-cli', cli, '--default-engine', engine], deps);
  assert.equal(one.tts_provider, 'moss'); assert.equal(one.voice_id, 'test-voice');
  assert.equal(one.total_duration_s, 1); assert.equal(one.voices[0].path, 'assets/voice/01.wav');
  assert.deepEqual(one.voices[0].words[0], {id:'w001',text:'Hello',start:0.1,end:0.6});
  assert.equal(one.bgm_pending, true);
  await saveJson(f.req, { provider: 'moss', lines: [{id:'01',sfx:['click']}] });
  const two = await runEngine([...f.args, '--only', 'sfx', '--default-engine', engine], { env: {}, fetchImpl: deps.fetchImpl });
  assert.equal(calls, 1); assert.deepEqual(two.voices, one.voices); assert.deepEqual(two.bgm, one.bgm);
  assert.deepEqual(two.moss, one.moss); assert.equal(two.tts_provider,'moss'); assert.equal(two.total_duration_s,1); assert.equal(two.sfx.length,1);
  assert.equal((await json(f.out)).voices[0].words.length, 1);
});

test('bridge validation rejects dangerous IDs, unsupported speed and missing alignment before any synthesis', async t => {
  const f = await setup(t);
  let calls = 0;
  const deps = { env:fakeEnv, fetchImpl: async () => {calls++; return mockFetch();} };
  for (const id of ['../escape', 'a/b', 'a\\b', 'CON', 'LPT1', 'a.b', '', 'a:ads']) {
    await saveJson(f.req, {lines:[{id,text:'hello'}]});
    await assert.rejects(runEngine([...f.args,'--only','tts','--alignment','none'],deps), /id/);
  }
  await saveJson(f.req, {lines:[{id:'A',text:'a'},{id:'a',text:'b'}]});
  await assert.rejects(runEngine([...f.args,'--only','tts','--alignment','none'],deps), /unique/);
  await saveJson(f.req, {speed:1.5,lines:[{id:'01',text:'hello'}]});
  await assert.rejects(runEngine([...f.args,'--only','tts'],deps), /speed/);
  await saveJson(f.req, {lines:[{id:'01',text:'hello'}]});
  await assert.rejects(runEngine([...f.args,'--only','tts'],deps), /HyperFrames CLI/);
  await assert.rejects(runEngine(f.args.slice(2),deps), /Explicit/);
  assert.equal(calls,0);
});

test('failed second line, transcription, or handoff leaves no partial voices or success metadata', async t => {
  for (const mode of ['second-line','alignment','handoff']) {
    const f = await setup(t, {lines:[{id:'01',text:'hello'},{id:'02',text:'world'}]});
    let calls = 0;
    const deps = {env:fakeEnv,fetchImpl:async () => { calls++; return mode === 'second-line' && calls === 2 ? new Response('',{status:503}) : mockFetch(); }};
    let args = [...f.args,'--only','tts','--alignment','none'];
    if (mode === 'alignment') args = [...f.args,'--only','tts','--transcribe-cli',await transcriber(f.dir, [])];
    if (mode === 'handoff') {
      const fail = join(f.dir,'fail.mjs'); await writeFile(fail,'process.exit(1)');
      args = [...f.args,'--only','tts,bgm','--alignment','none','--default-engine',fail];
    }
    await assert.rejects(runEngine(args,deps));
    assert.equal(await exists(f.out),false); assert.equal(await exists(join(f.dir,'assets','voice','01.wav')),false);
    assert.equal((await readdir(f.dir)).some(x => x.startsWith('.moss-')),false);
  }
});

test('only TTS preserves other metadata and refuses cached audio unless force is explicit', async t => {
  const f = await setup(t), deps = {env:fakeEnv,fetchImpl:mockFetch};
  await saveJson(f.out,{tts_provider:'kokoro',bgm:{path:'music.mp3'},sfx:[{id:'01',file:'click.mp3'}]});
  const args = [...f.args,'--only','tts','--alignment','none'];
  const first = await runEngine(args,deps);
  assert.equal(first.tts_provider,'moss'); assert.equal(first.bgm.path,'music.mp3'); assert.equal(first.sfx.length,1);
  await assert.rejects(runEngine(args,deps),/exists/);
  await runEngine([...args,'--force'],deps);
});

test('launcher isolates explicit selection and handles paths containing spaces', async t => {
  const dir = await temp(t), wrapper = join(dir,'wrapper with spaces.mjs'), fallbackPath = await fallback(dir), log=join(dir,'env.json');
  await writeFile(wrapper, `import{writeFileSync}from'node:fs';writeFileSync(process.argv[2],JSON.stringify({selection:process.env.MOSS_TTS_SELECTION,engine:process.env.HF_MEDIA_ENGINE,force:process.env.MOSS_TTS_FORCE,lang:process.env.MOSS_TTS_LANGUAGE}));`);
  const env=cleanEnv({...fakeEnv,MOSS_TTS_FORCE:'1',MOSS_TTS_LANGUAGE:'en'});
  const args=['run-hyperframes','--provider','moss','--default-engine',fallbackPath,'--',wrapper,log];
  const r=run(CLI,args,{env});assert.equal(r.status,0,r.stderr);
  const got=await json(log);assert.equal(got.selection,'moss');assert.match(got.engine,/hyperframes-engine.mjs$/);assert.equal(got.force,'0');assert.equal(got.lang,'auto');
  assert.equal(env.HF_MEDIA_ENGINE,undefined);
});

test('junction output escape and incomplete handoff configuration fail before synthesis', async t => {
  const f=await setup(t), outside=await temp(t);
  let calls=0;
  const deps={env:fakeEnv,fetchImpl:async()=>{calls++;return mockFetch();}};
  await assert.rejects(runEngine([...f.args,'--alignment','none'],deps),/default-engine/);
  await symlink(outside,join(f.dir,'assets'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(runEngine([...f.args,'--only','tts','--alignment','none'],deps),/Symlink/);
  assert.equal(calls,0);assert.deepEqual(await readdir(outside),[]);
});
