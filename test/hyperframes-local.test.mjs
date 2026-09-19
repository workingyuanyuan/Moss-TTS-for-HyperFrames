import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { json, exists } from '../scripts/lib/common.mjs';
import { temp, CLI, run, fakeEnv, preload, transcriber, cleanEnv } from './helpers.mjs';

const skills = process.env.HF_SKILLS_DIR;
for (const workflow of ['product-launch-video','faceless-explainer','pr-to-video']) {
  test(`actual ${workflow} wrapper + original engine preserve Moss voice through generate/fetch-sfx`, {skip: !skills && 'Set HF_SKILLS_DIR to an existing HyperFrames skills directory.'}, async t => {
    const dir = await temp(t), mock = await preload(dir), cli = await transcriber(dir), log = join(dir,'calls.log');
    // Stop the default engine's dotenv walk at this empty fixture, and isolate HeyGen credentials.
    await writeFile(join(dir,'.env'),'');
    await writeFile(join(dir,'SCRIPT.md'),'## Hook (Frame 1)\n\n    Hello\n');
    await writeFile(join(dir,'STORYBOARD.md'),'---\nformat: 16:9\nmusic: none\n---\n\n## Frame 1 — Hook\n- duration: 2s\n- sfx: click\n');
    const env = cleanEnv({...fakeEnv,NODE_OPTIONS:`--import="${pathToFileURL(mock).href}"`,MOCK_CALL_LOG:log,HEYGEN_CONFIG_DIR:join(dir,'empty-heygen')});
    const wrapper=resolve(skills,workflow,'scripts','audio.mjs'), defaultEngine=resolve(skills,'media-use','audio','scripts','audio.mjs');
    const args=['run-hyperframes','--provider','moss','--default-engine',defaultEngine,'--transcribe-cli',cli,'--',wrapper];
    const first=run(CLI,[...args,'--hyperframes',dir],{env});assert.equal(first.status,0,first.stderr);
    const meta=await json(join(dir,'audio_meta.json')), neutral=await json(join(dir,'audio_engine_meta.json'));
    assert.equal(meta.voices[0].frame,1);assert.equal(meta.voices[0].path,'assets/voice/01.wav');assert.equal(meta.voices[0].words[0].start,0.1);
    assert.equal(neutral.tts_provider,'moss');assert.equal(neutral.voice_id,'test-voice');assert.equal(neutral.total_duration_s,1);
    const second=run(CLI,[...args,'fetch-sfx','--hyperframes',dir],{env});assert.equal(second.status,0,second.stderr);
    const after=await json(join(dir,'audio_meta.json')), neutralAfter=await json(join(dir,'audio_engine_meta.json'));
    assert.deepEqual(after.voices,meta.voices);assert.deepEqual(neutralAfter.voices,neutral.voices);
    assert.equal(neutralAfter.tts_provider,'moss');assert.equal(neutralAfter.voice_id,'test-voice');assert.equal(neutralAfter.total_duration_s,1);
    assert.equal(after.sfx.length,1);assert.equal(after.sfx[0].frame,1);assert.equal(await exists(join(dir,after.sfx[0].file)),true);
    assert.equal(await readFile(log,'utf8'),'POST\n');
  });
}
