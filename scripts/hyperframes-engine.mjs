#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODEL, apiKey, speech, validateSpeech } from './lib/api.mjs';
import { align, resolveTranscriber } from './lib/alignment.mjs';
import { parseArgs, selectMoss, safeId, safePath, inside, preflight, commitFiles, stageAt, exists, json, jsonText, sha256, round, childEnv, nodeProcess, reportError } from './lib/common.mjs';

const SELF = fileURLToPath(import.meta.url);
const VALUES = ['request', 'hyperframes', 'out', 'only', 'provider', 'voice', 'model', 'speed', 'lang', 'alignment', 'transcribe-cli', 'default-engine', 'bgm-mode', 'sfx-lib', 'lyria-recipe', 'seed-seconds'];

export async function runEngine(argv, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const o = parseArgs(argv, VALUES, ['force', 'no-bgm']);
  selectMoss(o.provider ?? env.MOSS_TTS_SELECTION);
  const project = await safePath(resolve(o.hyperframes || '.'));
  const requestPath = resolve(o.request || join(project, 'audio_request.json'));
  const out = inside(project, resolve(o.out || join(project, 'audio_meta.json')));
  if (out.toLowerCase() === requestPath.toLowerCase()) throw Error('Request and metadata paths must differ.');
  await preflight([out], true);
  const request = await json(requestPath);
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('Request must be an object.');
  const only = (o.only || 'tts,bgm,sfx').split(',');
  if (!only.length || only.some(x => !['tts', 'bgm', 'sfx'].includes(x)) || new Set(only).size !== only.length) throw Error('--only must contain distinct tts,bgm,sfx entries.');
  if (request.lines !== undefined && !Array.isArray(request.lines)) throw Error('request.lines must be an array.');
  const lines = request.lines || [];
  const ids = new Set();
  // Even SFX-only ids can become paths in the downstream engine.
  for (const line of lines) {
    if (!line || typeof line !== 'object') throw Error('Each line must be an object.');
    const id = safeId(line.id);
    if (ids.has(id.toLowerCase())) throw Error('Line IDs must be unique, including case.');
    ids.add(id.toLowerCase());
  }
  const force = !!o.force || env.MOSS_TTS_FORCE === '1';
  const mode = o.alignment ?? env.MOSS_TTS_ALIGNMENT ?? 'hyperframes';
  if (!['hyperframes', 'none'].includes(mode)) throw Error('--alignment must be hyperframes or none.');
  const lang = o.lang ?? env.MOSS_TTS_LANGUAGE ?? request.lang ?? 'auto';
  if (!/^(auto|[a-z]{2,3}(?:-[A-Za-z]{2,4})?)$/.test(lang)) throw Error('Invalid transcription language.');
  const model = o.model ?? env.MOSS_TTS_MODEL ?? DEFAULT_MODEL;
  const voice = o.voice ?? (env.MOSS_VOICE_ID || undefined) ?? request.voice;
  const speed = o.speed ?? request.speed ?? 1;
  const tts = only.includes('tts');
  const targetPaths = tts ? lines.map(l => join(project, 'assets', 'voice', `${safeId(l.id)}.wav`)) : [];
  for (const p of targetPaths) if ([requestPath, out].some(x => x.toLowerCase() === p.toLowerCase())) throw Error('Audio, request, and metadata paths must differ.');
  await preflight(targetPaths, force);
  let cli, key;
  if (tts && lines.length) {
    if (request.provider && !['auto', 'moss'].includes(request.provider)) throw Error('Request explicitly selects another TTS provider; use provider auto or moss for Moss.');
    for (const line of lines) validateSpeech({ text: line.text, voice, model, speed });
    key = apiKey(env);
    if (mode === 'hyperframes') cli = await resolveTranscriber(project, o['transcribe-cli'] ?? env.MOSS_TRANSCRIBE_CLI);
  }
  const others = only.filter(x => x !== 'tts');
  let fallback;
  if (others.length) {
    const path = o['default-engine'] ?? env.MOSS_DEFAULT_ENGINE;
    if (!path) throw Error('BGM/SFX handoff requires --default-engine or the launcher setting.');
    fallback = resolve(path);
    if (fallback.toLowerCase() === SELF.toLowerCase() || !await exists(fallback)) throw Error('Default engine is missing or recursively points to the Moss bridge.');
  }
  const prev = await exists(out) ? await json(out) : {};
  if (!prev || typeof prev !== 'object' || Array.isArray(prev)) throw Error('Previous metadata must be an object.');
  return stageAt(dirname(out), async stage => {
    const meta = { bgm: null, sfx: [], voices: [], tts_provider: null, voice_id: null, ...prev };
    const entries = [];
    if (tts) {
      meta.voices = [];
      meta.tts_provider = 'moss';
      meta.voice_id = voice ?? null;
      meta.moss = { version: 1, model, alignment: mode, transcription_language: mode === 'none' ? null : lang };
      for (const [i, line] of lines.entries()) {
        const id = safeId(line.id), wav = join(stage, `${id}.wav`);
        const result = await speech({ text: line.text, voice, model, speed }, { key, fetchImpl });
        await writeFile(wav, result.bytes, { flag: 'wx' });
        const words = mode === 'none' ? [] : await align({ wav, project, cli, lang, duration: result.duration_s, stage });
        meta.voices.push({ id, path: `assets/voice/${id}.wav`, duration_s: round(result.duration_s), words });
        entries.push({ source: wav, target: targetPaths[i] });
      }
      meta.moss.request_sha256 = sha256(jsonText({ model, voice, speed: 1, lines: lines.map(l => ({ id: String(l.id), text: l.text })) }));
    }
    meta.total_duration_s = round((meta.voices || []).reduce((sum, v) => sum + (v.duration_s || 0), 0));
    const stageMeta = join(stage, 'metadata.json');
    await writeFile(stageMeta, jsonText(meta));
    if (others.length) {
      const handoffRequest = { ...request, provider: 'auto' };
      delete handoffRequest.voice;
      const handoffPath = join(stage, 'request.json');
      await writeFile(handoffPath, jsonText(handoffRequest));
      const args = ['--request', handoffPath, '--hyperframes', project, '--out', stageMeta, '--only', others.join(',')];
      for (const key of ['bgm-mode', 'sfx-lib', 'lyria-recipe', 'seed-seconds']) if (o[key] !== undefined) args.push(`--${key}`, o[key]);
      if (o['no-bgm']) args.push('--no-bgm');
      const handoffOutput = await nodeProcess(fallback, args, { cwd: project, env: childEnv(env) });
      if (handoffOutput.trim()) console.error(handoffOutput.trim());
      const merged = await json(stageMeta);
      // Import only requested sections. Preserve TTS ownership even if a future engine drops extra fields.
      for (const [key, value] of Object.entries(merged)) {
        if ((others.includes('bgm') && (key === 'bgm' || key.startsWith('bgm_'))) || (others.includes('sfx') && key === 'sfx')) meta[key] = value;
      }
      await writeFile(stageMeta, jsonText(meta));
    }
    // Metadata may be merged without --force; existing audio requires explicit replacement.
    await commitFiles([...entries, { source: stageMeta, target: out, replace: true }], force);
    return meta;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  runEngine(process.argv.slice(2)).then(meta => console.log(`Moss audio: ${meta.voices.length} voice(s), ${meta.total_duration_s}s`)).catch(reportError);
}
