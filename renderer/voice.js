// Listening: records from the microphone at 16 kHz and decides when you've finished speaking.
// The microphone is only open while Jarvis is listening.
const RATE = 16000;

export class Mic {
  constructor() {
    this.active = null;
  }

  get listening() {
    return !!this.active;
  }

  // Resolves with the recorded speech (Float32Array), or null if nobody spoke.
  async listen({ onLevel = () => {}, maxMs = 20000, silenceMs = 1500, noSpeechMs = 6000 } = {}) {
    if (this.active) throw new Error('Already listening');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const ctx = new AudioContext({ sampleRate: RATE });
    await ctx.audioWorklet.addModule('mic-worklet.js');
    const src = ctx.createMediaStreamSource(stream);
    const tap = new AudioWorkletNode(ctx, 'mic-tap');
    src.connect(tap);

    return new Promise((resolve) => {
      const chunks = [];
      let total = 0, ema = 0, floor = null, floorSamples = [], speechAt = -1, loudRun = 0, lastLoud = 0;
      const t0 = performance.now();
      const finish = (keep) => {
        if (!this.active) return;
        this.active = null;
        tap.port.onmessage = null;
        src.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        ctx.close();
        onLevel(0);
        if (!keep || speechAt < 0) return resolve(null);
        // keep 0.3 s before speech started, so the first word isn't clipped
        const start = Math.max(0, speechAt - 0.3 * RATE);
        const out = new Float32Array(total - start);
        let o = 0, pos = 0;
        for (const c of chunks) {
          const from = Math.max(0, start - pos);
          if (from < c.length) { out.set(c.subarray(from), o); o += c.length - from; }
          pos += c.length;
        }
        resolve(out);
      };
      this.active = { stop: () => finish(true), abort: () => finish(false) };

      tap.port.onmessage = ({ data }) => {
        chunks.push(data);
        total += data.length;
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        const rms = Math.sqrt(sum / data.length);
        ema = ema * 0.85 + rms * 0.15; // ~50 ms smoothing, so dips between syllables don't count as silence
        const t = performance.now() - t0;
        // learn the room's background level during the first quarter second
        if (floor === null) {
          floorSamples.push(rms);
          if (t > 250) floor = floorSamples.sort((a, b) => a - b)[Math.floor(floorSamples.length / 2)] || 0.002;
          return;
        }
        const threshold = Math.max(0.012, floor * 2.8);
        onLevel(Math.min(1, ema / (threshold * 4)));
        if (ema > threshold) {
          loudRun += data.length;
          lastLoud = t;
          if (speechAt < 0 && loudRun > 0.15 * RATE) speechAt = total - loudRun; // 150 ms of voice = speech
        } else loudRun = 0;
        if (speechAt >= 0 && t - lastLoud > silenceMs) finish(true);
        else if (speechAt < 0 && t > noSpeechMs) finish(false);
        else if (t > maxMs) finish(true);
      };
    });
  }

  stop() { this.active?.stop(); }
  abort() { this.active?.abort(); }
}
