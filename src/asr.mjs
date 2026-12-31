// Speech-to-text, fully on this computer: OpenAI's Whisper model run by transformers.js.
// Runs as an Electron utility process, so recognition never freezes the overlay.
// Messages in:  { type: 'init', cacheDir, model } | { type: 'transcribe', id, audio: Float32Array (16 kHz mono) }
// Messages out: { type: 'progress', pct, file } | { type: 'ready' } | { type: 'result', id, text } | { type: 'error', id?, message }
import { pipeline, env } from '@huggingface/transformers';

const port = process.parentPort;
let asr = null;
let loading = null;

function load(cacheDir, model) {
  env.cacheDir = cacheDir;
  const files = {};
  loading = pipeline('automatic-speech-recognition', model, {
    dtype: 'q8', // 8-bit weights: ~80 MB, fast on a laptop CPU, near-identical accuracy
    progress_callback: (p) => {
      if (p.status === 'progress' && p.total) {
        files[p.file] = [p.loaded, p.total];
        const [done, total] = Object.values(files).reduce((a, [l, t]) => [a[0] + l, a[1] + t], [0, 0]);
        port.postMessage({ type: 'progress', pct: Math.round((100 * done) / total), file: p.file });
      }
    },
  })
    .then((p) => {
      asr = p;
      port.postMessage({ type: 'ready' });
      return p;
    })
    .catch((e) => {
      loading = null;
      port.postMessage({ type: 'error', message: `Couldn't load the speech model: ${e.message}` });
      throw e;
    });
  return loading;
}

port.on('message', async ({ data }) => {
  if (data.type === 'init') {
    load(data.cacheDir, data.model).catch(() => {});
    return;
  }
  if (data.type === 'transcribe') {
    try {
      const p = asr || (await loading);
      if (!p) throw new Error('Speech model not loaded');
      const out = await p(data.audio, { language: 'en', task: 'transcribe', chunk_length_s: 30 });
      port.postMessage({ type: 'result', id: data.id, text: cleanTranscript(out.text) });
    } catch (e) {
      port.postMessage({ type: 'error', id: data.id, message: e.message });
    }
  }
});

// Whisper sometimes "hears" stock phrases in silence or noise; treat those as nothing.
const HALLUCINATIONS = /^(thanks? (you )?(for watching|so much)[.!]*|you|bye[.!]*|\[.*\]|\(.*\)|\.+)$/i;
function cleanTranscript(t) {
  const s = String(t || '').trim();
  return HALLUCINATIONS.test(s) ? '' : s;
}
