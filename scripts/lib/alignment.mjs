import { createRequire } from 'node:module';
import { join, resolve, dirname } from 'node:path';
import { exists, json, nodeProcess, stageAt } from './common.mjs';

export async function resolveTranscriber(project, explicit) {
  if (explicit) {
    const cli = resolve(explicit);
    if (!await exists(cli)) throw Error('HyperFrames transcribe CLI entrypoint does not exist.');
    return cli;
  }
  try {
    const require = createRequire(join(resolve(project), 'moss-resolve.cjs'));
    const manifest = require.resolve('hyperframes/package.json');
    const pkg = await json(manifest);
    const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.hyperframes;
    if (bin && await exists(resolve(dirname(manifest), bin))) return resolve(dirname(manifest), bin);
  } catch {}
  throw Error('Word timestamps require an installed HyperFrames CLI. Pass --transcribe-cli <Node entrypoint> or install hyperframes in the project.');
}

export function validateWords(value, duration) {
  if (!Array.isArray(value) || !value.length) throw Error('Transcription produced no word timestamps.');
  let previous = -1;
  return value.map((w, i) => {
    if (!w || typeof w.text !== 'string' || !w.text.trim() || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.start < 0 || w.start >= duration || w.end <= w.start || w.start < previous || w.end > duration + 0.05) throw Error('Transcription returned invalid word timestamps.');
    previous = w.start;
    return { id: `w${String(i + 1).padStart(3, '0')}`, text: w.text, start: w.start, end: Math.min(w.end, duration) };
  });
}

export async function align({ wav, project, cli, lang = 'auto', duration, stage }) {
  if (!/^(auto|[a-z]{2,3}(?:-[A-Za-z]{2,4})?)$/.test(lang)) throw Error('Invalid transcription language. Use auto, en, zh, etc.');
  return stageAt(stage, async dir => {
    const args = ['transcribe', wav, '--model', lang === 'en' ? 'small.en' : 'small', '--dir', dir];
    if (lang !== 'auto' && lang !== 'en') args.push('--language', lang);
    await nodeProcess(cli, args, { cwd: project });
    if (!await exists(join(dir, 'transcript.json'))) throw Error('HyperFrames transcription did not create transcript.json.');
    return validateWords(await json(join(dir, 'transcript.json')), duration);
  });
}
