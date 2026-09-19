#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join, dirname, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiKey, speech, voices, DEFAULT_MODEL, validateSpeech } from './lib/api.mjs';
import { parseArgs, selectMoss, preflight, commitFiles, stageAt, json, jsonText, sha256, round, nodeProcess, reportError, exists } from './lib/common.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HELP = `Moss-TTS — Node.js 22+
  voices --provider moss [--limit 20] [--after cursor]
  synth --provider moss --text "..." --voice <id> --out <file.wav>
        [--text-file file instead of --text] [--metadata file.json]
        [--model moss-tts-1.5-flash|moss-tts-1.0-pro] [--speed 1] [--force]
  run-hyperframes --provider moss --default-engine <audio.mjs>
        [--voice id] [--model model] [--force]
        [--alignment hyperframes|none] [--transcribe-cli <Node CLI entrypoint>]
        [--transcribe-language auto|en|zh] -- <wrapper.mjs> [wrapper arguments]
Environment: MOSS_API_KEY, MOSS_VOICE_ID. Paths resolve from current directory.
Generic synth emits WAV plus .wav.json with words=[] (no timestamps).
HyperFrames defaults to real word transcription; --alignment none requires a captions-free workflow.
Speech requests are never automatically retried. Existing WAVs are never reused as cache.`;

export async function main(argv, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const [cmd, ...args] = argv;
  if (!cmd || cmd === '--help' || cmd === 'help') { console.log(HELP); return; }
  if (cmd === '--version') { console.log((await json(join(HERE, '..', 'package.json'))).version); return; }
  if (cmd === 'voices') {
    const o = parseArgs(args, ['provider', 'limit', 'after']);
    selectMoss(o.provider);
    const result = await voices(o, { key: apiKey(env), fetchImpl });
    console.log(jsonText(result));
    return result;
  }
  if (cmd === 'synth') {
    const o = parseArgs(args, ['provider', 'text', 'text-file', 'voice', 'out', 'metadata', 'model', 'speed'], ['force']);
    selectMoss(o.provider);
    if (('text' in o) === ('text-file' in o)) throw Error('Supply exactly one of --text or --text-file.');
    if (!o.out || extname(o.out).toLowerCase() !== '.wav') throw Error('--out must name a .wav file.');
    const out = resolve(o.out), metaPath = resolve(o.metadata || `${out}.json`);
    await preflight([out, metaPath], !!o.force);
    if (o['text-file'] && [out, metaPath].some(p => p.toLowerCase() === resolve(o['text-file']).toLowerCase())) throw Error('Input and output paths must differ.');
    const text = o.text ?? await readFile(resolve(o['text-file']), 'utf8');
    const voice = o.voice ?? env.MOSS_VOICE_ID, model = o.model ?? DEFAULT_MODEL, speed = o.speed ?? 1;
    validateSpeech({ text, voice, model, speed });
    const key = apiKey(env);
    return stageAt(dirname(out), async stage => {
      const result = await speech({ text, voice, model, speed }, { key, fetchImpl });
      const meta = { schema_version: 1, tts_provider: 'moss', voice_id: voice, model,
        path: relative(dirname(metaPath), out).split('\\').join('/'), duration_s: round(result.duration_s),
        sample_rate: result.sample_rate, channels: result.channels, words: [], alignment: 'none',
        input_sha256: sha256(text) };
      const stagedWav = join(stage, 'speech.wav'), stagedMeta = join(stage, 'metadata.json');
      await writeFile(stagedWav, result.bytes);
      await writeFile(stagedMeta, jsonText(meta));
      await commitFiles([{ source: stagedWav, target: out }, { source: stagedMeta, target: metaPath }], !!o.force);
      console.log(`WAV: ${out}\nMetadata: ${metaPath}`);
      return meta;
    });
  }
  if (cmd === 'run-hyperframes') {
    const separator = args.indexOf('--');
    if (separator < 0 || !args[separator + 1]) throw Error('Supply -- <wrapper.mjs> [arguments].');
    const o = parseArgs(args.slice(0, separator), ['provider', 'voice', 'model', 'default-engine', 'alignment', 'transcribe-cli', 'transcribe-language'], ['force']);
    selectMoss(o.provider);
    const wrapper = resolve(args[separator + 1]);
    if (!await exists(wrapper)) throw Error('Wrapper entrypoint does not exist.');
    if (!o['default-engine'] || !await exists(resolve(o['default-engine']))) throw Error('--default-engine must name the existing HyperFrames audio engine.');
    const bridge = join(HERE, 'hyperframes-engine.mjs');
    if (resolve(o['default-engine']).toLowerCase() === bridge.toLowerCase()) throw Error('Default engine must not point to the Moss bridge.');
    const mode = o.alignment ?? 'hyperframes';
    if (!['hyperframes', 'none'].includes(mode)) throw Error('--alignment must be hyperframes or none.');
    // Explicitly reset inherited optional settings; selection exists only for this child tree.
    const child = { ...env, HF_MEDIA_ENGINE: bridge, MOSS_TTS_SELECTION: 'moss', MOSS_DEFAULT_ENGINE: resolve(o['default-engine']),
      MOSS_VOICE_ID: o.voice ?? env.MOSS_VOICE_ID ?? '', MOSS_TTS_MODEL: o.model ?? DEFAULT_MODEL,
      MOSS_TTS_FORCE: o.force ? '1' : '0', MOSS_TTS_ALIGNMENT: mode,
      MOSS_TTS_LANGUAGE: o['transcribe-language'] ?? 'auto' };
    delete child.HF_TTS_PROVIDER;
    delete child.MOSS_TRANSCRIBE_CLI;
    if (o['transcribe-cli']) child.MOSS_TRANSCRIBE_CLI = resolve(o['transcribe-cli']);
    const output = await nodeProcess(wrapper, args.slice(separator + 2), { env: child });
    console.log(output.trim());
    return;
  }
  throw Error(`Unknown command: ${cmd}. Use --help.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(reportError);
