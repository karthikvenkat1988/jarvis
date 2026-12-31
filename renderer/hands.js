// Hand tracking and gesture recognition.
// Gestures (thumb only matters for pinch):
//   point  index finger up, others folded         -> write
//   pinch  thumb tip touching index tip           -> grab a note card
//   palm   all four fingers up                    -> hold: talk / send writing
//   two    index + middle up (V)                  -> hold: clear / cancel
//   rest   anything else (fist, relaxed hand)     -> pen up, move freely
import { HandLandmarker, FilesetResolver } from '/node_modules/@mediapipe/tasks-vision/vision_bundle.mjs';

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function classify(l, wasPinching = false) {
  const palm = dist(l[0], l[9]) || 1e-6; // wrist to middle knuckle: the hand's own scale
  const up = [[8, 6], [12, 10], [16, 14], [20, 18]].map(([tip, pip]) => dist(l[tip], l[0]) > dist(l[pip], l[0]) * 1.1);
  const pinchGap = dist(l[4], l[8]) / palm;
  // hysteresis: harder to start a pinch than to keep one, so a grab doesn't drop mid-drag
  if (pinchGap < (wasPinching ? 0.45 : 0.3)) return 'pinch';
  const [i, m, r, p] = up;
  if (i && m && r && p) return 'palm';
  if (i && m && !r && !p) return 'two';
  if (i && !m && !r && !p) return 'point';
  return 'rest';
}

// Time-based debounce: a new gesture counts after 60 ms of agreement; leaving point or pinch
// (lifting the pen, releasing a card) needs 150 ms, so flicker and short dropouts are bridged.
export class GestureFilter {
  constructor() { this.reset(); }
  reset() { this.cand = 'none'; this.since = 0; this.stable = 'none'; }
  push(raw, now) {
    if (raw !== this.cand) { this.cand = raw; this.since = now; }
    const sticky = this.stable === 'point' || this.stable === 'pinch';
    if (this.cand !== this.stable && now - this.since >= (sticky ? 150 : 60)) this.stable = this.cand;
    return this.stable;
  }
}

// One Euro filter: smooths jitter when the finger is slow, stays responsive when it's fast.
export function oneEuro(minCutoff = 1.2, beta = 0.015, dCutoff = 1) {
  let x = null, dx = 0, t = 0;
  const alpha = (c, dt) => 1 / (1 + 1 / (2 * Math.PI * c * dt));
  return {
    reset() { x = null; },
    filter(v, now) {
      if (x === null) { x = v; t = now; return v; }
      const dt = Math.max((now - t) / 1000, 1e-3);
      t = now;
      dx += alpha(dCutoff, dt) * ((v - x) / dt - dx);
      x += alpha(minCutoff + beta * Math.abs(dx), dt) * (v - x);
      return x;
    },
  };
}

// The comfortable middle of the camera's view maps to the whole screen, mirrored,
// so you don't have to reach to the edges of the frame.
const ZONE = { x0: 0.12, x1: 0.88, y0: 0.08, y1: 0.78 };
export function toScreen(pt, W, H) {
  const u = (pt.x - ZONE.x0) / (ZONE.x1 - ZONE.x0);
  const v = (pt.y - ZONE.y0) / (ZONE.y1 - ZONE.y0);
  return [Math.min(1.05, Math.max(-0.05, 1 - u)) * W, Math.min(1.05, Math.max(-0.05, v)) * H];
}

export class HandTracker {
  constructor(video) {
    this.video = video;
    this.filter = new GestureFilter();
    this.fx = oneEuro();
    this.fy = oneEuro();
    this.listeners = [];
    this.injected = undefined; // tests can feed landmarks instead of the camera
    this.frameTimes = [];
    this.drops = 0;
    this.pinching = false;
  }

  onFrame(cb) { this.listeners.push(cb); }

  async start() {
    this.fileset = await FilesetResolver.forVisionTasks('/node_modules/@mediapipe/tasks-vision/wasm');
    this.opts = (delegate) => ({
      baseOptions: { modelAssetPath: '/assets/hand_landmarker.task', delegate },
      runningMode: 'VIDEO', numHands: 1,
      minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.3, minTrackingConfidence: 0.3,
    });
    // GPU is much faster; use the CPU when there's no working WebGL2 (blocked or broken drivers)
    const gl = document.createElement('canvas').getContext('webgl2');
    this.delegate = gl ? 'GPU' : 'CPU';
    try {
      this.landmarker = await HandLandmarker.createFromOptions(this.fileset, this.opts(this.delegate));
    } catch {
      this.delegate = 'CPU';
      this.landmarker = await HandLandmarker.createFromOptions(this.fileset, this.opts('CPU'));
    }
    this.video.srcObject = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } }, audio: false,
    });
    await this.video.play();
    this.loop();
  }

  loop() {
    let last = -1;
    const tick = () => {
      if (this.injected === undefined && !this.switching && this.video.currentTime !== last && this.video.readyState >= 2) {
        last = this.video.currentTime;
        try {
          const r = this.landmarker.detectForVideo(this.video, performance.now());
          this.process(r.landmarks[0] || null);
        } catch (e) {
          // a GPU that set up fine can still fail on the first frame: switch to the CPU once
          if (this.delegate !== 'GPU' || this.switching) throw e;
          this.switching = true;
          console.warn('Hand tracking on GPU failed, switching to CPU:', e.message);
          HandLandmarker.createFromOptions(this.fileset, this.opts('CPU')).then((lm) => {
            this.landmarker.close();
            this.landmarker = lm;
            this.delegate = 'CPU';
            this.switching = false;
          });
        }
      }
      if (this.video.requestVideoFrameCallback) this.video.requestVideoFrameCallback(tick);
      else requestAnimationFrame(tick);
    };
    tick();
  }

  // Tests call this directly with fake landmarks (or null for "no hand").
  inject(landmarks) {
    this.injected = landmarks;
    this.process(landmarks);
  }

  process(l) {
    const now = performance.now();
    this.frameTimes.push(now);
    while (this.frameTimes[0] < now - 1000) this.frameTimes.shift();
    const raw = l ? classify(l, this.pinching) : 'none';
    const prev = this.filter.stable;
    const gesture = this.filter.push(raw, now);
    this.pinching = gesture === 'pinch';
    if (!l && (prev === 'point' || prev === 'pinch') && this.filter.cand === 'none') this.drops++;
    let cursor = null;
    if (l) {
      // writing uses the index fingertip; grabbing uses the point between thumb and index
      const tip = gesture === 'pinch' ? { x: (l[4].x + l[8].x) / 2, y: (l[4].y + l[8].y) / 2 } : l[8];
      const [x, y] = toScreen(tip, innerWidth, innerHeight);
      cursor = { x: this.fx.filter(x, now), y: this.fy.filter(y, now) };
    } else if (gesture === 'none') {
      this.fx.reset();
      this.fy.reset();
    }
    const frame = { landmarks: l, raw, gesture, cursor, now, fps: this.frameTimes.length, drops: this.drops };
    for (const cb of this.listeners) cb(frame);
  }
}
