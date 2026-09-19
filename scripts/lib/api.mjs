export const DEFAULT_MODEL = 'moss-tts-1.5-flash';
const MODELS = [DEFAULT_MODEL, 'moss-tts-1.0-pro'];
const API = 'https://api.mosi.cn';

export function validateSpeech({ text, voice, model = DEFAULT_MODEL, speed = 1 }) {
  if (typeof text !== 'string' || !text.trim()) throw Error('Speech text must be nonempty.');
  if (typeof voice !== 'string' || !voice.trim() || /\s/.test(voice) || /^https?:/i.test(voice)) throw Error('A Moss account voice ID is required (--voice or MOSS_VOICE_ID).');
  if (!MODELS.includes(model)) throw Error(`Unsupported model. Choose ${MODELS.join(' or ')}.`);
  if (Number(speed) !== 1) throw Error('Synchronous WAV supports only speed=1 in this CLI; non-default speed is not documented for this API.');
  return { model, input: text, voice_id: voice, response_format: 'wav', delivery_method: 'audio' };
}

export function apiKey(env = process.env) {
  if (!env.MOSS_API_KEY?.trim()) throw Error('Set MOSS_API_KEY in the process environment.');
  return env.MOSS_API_KEY.trim();
}

export async function requestApi(path, { body, key = apiKey(), fetchImpl = globalThis.fetch, timeoutMs = 120000 } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${API}${path}`, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: controller.signal,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const reason = ({ 400: 'invalid request', 401: 'authentication failed', 402: 'insufficient credit or billing problem', 403: 'access denied', 404: 'resource not found', 429: 'rate or concurrency limit' })[res.status] || (res.status >= 500 ? 'service failure' : 'request failed');
      const retry = res.headers.get('retry-after');
      await res.body?.cancel();
      throw Error(`Moss API HTTP ${res.status}: ${reason}.${/^\d+$/.test(retry ?? '') ? ` Retry-After: ${retry}s.` : ''} No automatic retry was made.`);
    }
    const reader = res.body?.getReader();
    if (!reader) throw Error('Moss API returned no response body.');
    const chunks = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 64 * 1024 * 1024) { await reader.cancel(); throw Error('Moss response exceeds 64 MiB.'); }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } catch (e) {
    if (e.message.startsWith('Moss ')) throw e;
    throw Error('Moss API transport failed or timed out. The synthesis may have been billed; verify the account before a manual retry.');
  } finally { clearTimeout(timeout); }
}

export async function speech(params, options) {
  const bytes = await requestApi('/v1/audio/speech', { ...options, body: validateSpeech(params) });
  return { bytes, ...wavInfo(bytes) };
}

export async function voices({ limit = 20, after } = {}, options) {
  if (!Number.isInteger(Number(limit)) || Number(limit) < 1 || Number(limit) > 150) throw Error('--limit must be an integer from 1 to 150.');
  const query = new URLSearchParams({ limit: String(limit) });
  if (after) query.set('after', after);
  const bytes = await requestApi(`/v1/audio/voices?${query}`, options);
  let data;
  try { data = JSON.parse(bytes); } catch { throw Error('Invalid voice list response.'); }
  if (!Array.isArray(data.data)) throw Error('Invalid voice list response.');
  return data;
}

export function wavInfo(b) {
  const bad = () => { throw Error('Moss returned an invalid, truncated, or unsupported PCM/float WAV.'); };
  if (b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE' || b.readUInt32LE(4) + 8 !== b.length) bad();
  let fmt, dataBytes = 0, cursor = 12;
  while (cursor + 8 <= b.length) {
    const type = b.toString('ascii', cursor, cursor + 4), size = b.readUInt32LE(cursor + 4), start = cursor + 8;
    if (start + size > b.length) bad();
    if (type === 'fmt ') {
      if (size < 16) bad();
      fmt = { format: b.readUInt16LE(start), channels: b.readUInt16LE(start + 2), rate: b.readUInt32LE(start + 4), byteRate: b.readUInt32LE(start + 8), block: b.readUInt16LE(start + 12), bits: b.readUInt16LE(start + 14) };
      if (fmt.format === 65534 && size >= 40 && b.readUInt16LE(start + 16) >= 22) fmt.format = b.readUInt16LE(start + 24);
    }
    if (type === 'data') dataBytes += size;
    cursor = start + size + (size % 2);
  }
  if (cursor !== b.length || !fmt || ![1, 3].includes(fmt.format) || !fmt.channels || !fmt.rate || ![8, 16, 24, 32, 64].includes(fmt.bits) || !dataBytes || fmt.block !== fmt.channels * fmt.bits / 8 || fmt.byteRate !== fmt.rate * fmt.block || dataBytes % fmt.block) bad();
  return { duration_s: dataBytes / fmt.byteRate, sample_rate: fmt.rate, channels: fmt.channels };
}
