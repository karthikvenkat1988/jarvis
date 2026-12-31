// Everything drawn on the full-screen canvas: the glowing hand skeleton, ink, sparks and cursors.
import { toScreen } from './hands.js';

const CYAN = [61, 245, 255];
const HOT = [255, 77, 109];
const AMBER = [255, 209, 102];
const GREEN = [93, 245, 138];
const rgba = ([r, g, b], a) => `rgba(${r},${g},${b},${a})`;

const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
const TIPS = [4, 8, 12, 16, 20];

export class FX {
  constructor(canvas) {
    this.cv = canvas;
    this.g = canvas.getContext('2d');
    this.strokes = []; // finished + current strokes, each an array of [x, y]
    this.cur = null;
    this.goodLen = 0;
    this.sparks = [];
    this.hand = null; // { landmarks, gesture, cursor, hold, holdKind }
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize() {
    this.dpr = Math.min(devicePixelRatio || 1, 1.5); // cap: full-res 4K glow is wasted GPU time
    this.W = innerWidth;
    this.H = innerHeight;
    this.cv.width = Math.round(this.W * this.dpr);
    this.cv.height = Math.round(this.H * this.dpr);
  }

  // ---------- ink ----------
  penDown(x, y) { this.cur = [[x, y]]; this.goodLen = 1; this.strokes.push(this.cur); }
  penMove(x, y, confident = true) {
    if (!this.cur) return;
    const last = this.cur[this.cur.length - 1];
    if (Math.hypot(x - last[0], y - last[1]) < 1.5) return; // ignore sub-pixel jitter
    this.cur.push([x, y]);
    if (confident) this.goodLen = this.cur.length;
    // sparks fly off the pen tip
    for (let i = 0; i < 2; i++) this.spawn(x, y, CYAN, 0.9);
  }
  penUp() {
    // Folding the finger moves the tip; drop the points drawn while it folded (plus 2 on longer strokes).
    if (this.cur) this.cur.length = Math.max(1, this.goodLen - (this.goodLen > 8 ? 2 : 0));
    this.cur = null;
  }
  get hasInk() { return this.strokes.some((s) => s.length > 2); }

  clearInk(burst = true) {
    if (burst) for (const s of this.strokes) for (let i = 0; i < s.length; i += 3) this.spawn(s[i][0], s[i][1], CYAN, 1.6);
    this.strokes = [];
    this.cur = null;
  }

  // The ink breaks into particles that stream into the orb.
  dissolveInto(tx, ty) {
    for (const s of this.strokes)
      for (let i = 0; i < s.length; i += 2) {
        const [x, y] = s[i];
        this.sparks.push({ x, y, vx: (Math.random() - 0.5) * 60, vy: (Math.random() - 0.5) * 60, life: 1.4 + Math.random() * 0.6,
          max: 2, size: 2.2, color: CYAN, target: [tx, ty], delay: Math.random() * 0.35 });
      }
    this.strokes = [];
    this.cur = null;
  }

  spawn(x, y, color, speed = 1) {
    if (this.sparks.length > 2500) return;
    const a = Math.random() * Math.PI * 2, v = (20 + Math.random() * 70) * speed;
    this.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 10, life: 0.5 + Math.random() * 0.7, max: 1.2, size: 1 + Math.random() * 1.8, color });
  }

  // Black-on-white picture of the ink, cropped to what was written: what Claude reads.
  inkToPng() {
    const pts = this.strokes.flat();
    if (pts.length < 3) return null;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    const w = Math.max(...xs) - x0 || 1, h = Math.max(...ys) - y0 || 1, pad = 40;
    const s = Math.min(1400 / w, 600 / h, 1.5);
    const o = document.createElement('canvas');
    o.width = Math.round(w * s + pad * 2);
    o.height = Math.round(h * s + pad * 2);
    const g = o.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, o.width, o.height);
    g.strokeStyle = '#000';
    g.lineWidth = 7;
    g.lineCap = g.lineJoin = 'round';
    for (const st of this.strokes) smoothPath(g, st.map(([x, y]) => [(x - x0) * s + pad, (y - y0) * s + pad]));
    return o.toDataURL('image/png').split(',')[1];
  }

  // ---------- frame ----------
  draw(dt) {
    const g = this.g;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.W, this.H);
    g.globalCompositeOperation = 'lighter';
    g.lineCap = g.lineJoin = 'round';

    // ink: a wide faint halo, then a bright core
    for (const [width, alpha] of [[16, 0.07], [8, 0.14], [3.2, 0.95]])
      for (const s of this.strokes) {
        g.strokeStyle = rgba(width < 4 ? [200, 255, 255] : CYAN, alpha);
        g.lineWidth = width;
        smoothPath(g, s);
      }

    this.drawSparks(dt);
    if (this.hand?.landmarks) this.drawHand(this.hand);
    if (this.hand?.cursor) this.drawCursor(this.hand);
    g.globalCompositeOperation = 'source-over';
  }

  drawSparks(dt) {
    const g = this.g;
    const next = [];
    for (const p of this.sparks) {
      if (p.delay > 0) { p.delay -= dt; next.push(p); continue; }
      p.life -= dt;
      if (p.life <= 0) continue;
      if (p.target) {
        // home in on the orb, faster as they get close
        const dx = p.target[0] - p.x, dy = p.target[1] - p.y, d = Math.hypot(dx, dy) || 1;
        p.vx += (dx / d) * 1400 * dt;
        p.vy += (dy / d) * 1400 * dt;
        p.vx *= 0.92;
        p.vy *= 0.92;
        if (d < 24) continue;
      } else {
        p.vy += 30 * dt;
        p.vx *= 0.98;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const a = Math.min(1, p.life / p.max);
      g.fillStyle = rgba(p.color, a * 0.9);
      g.beginPath();
      g.arc(p.x, p.y, p.size, 0, 6.283);
      g.fill();
      next.push(p);
    }
    this.sparks = next;
  }

  drawHand({ landmarks: l, gesture }) {
    const g = this.g;
    const P = l.map((pt) => toScreen(pt, this.W, this.H));
    const z = l.map((pt) => Math.max(0.4, Math.min(1.6, 1 - pt.z * 8))); // nearer joints draw bigger
    const color = gesture === 'pinch' ? AMBER : gesture === 'point' ? HOT : CYAN;
    for (const [a, b] of BONES) {
      g.strokeStyle = rgba(CYAN, 0.12);
      g.lineWidth = 9 * z[a];
      line(g, P[a], P[b]);
      g.strokeStyle = rgba(CYAN, 0.55);
      g.lineWidth = 1.6;
      line(g, P[a], P[b]);
    }
    // only the fingertip doing the work lights up: index for writing, thumb + index for a pinch
    const active = gesture === 'point' ? [8] : gesture === 'pinch' ? [4, 8] : [];
    P.forEach(([x, y], i) => {
      const tip = TIPS.includes(i);
      const hot = active.includes(i);
      g.fillStyle = rgba(hot ? color : CYAN, tip ? 0.9 : 0.6);
      g.beginPath();
      g.arc(x, y, (hot ? 5 : tip ? 3.6 : 2.4) * z[i], 0, 6.283);
      g.fill();
    });
    // targeting brackets around the hand
    const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
    const x0 = Math.min(...xs) - 18, x1 = Math.max(...xs) + 18, y0 = Math.min(...ys) - 18, y1 = Math.max(...ys) + 18;
    g.strokeStyle = rgba(CYAN, 0.45);
    g.lineWidth = 1.2;
    const c = 12;
    for (const [x, y, sx, sy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
      g.beginPath();
      g.moveTo(x, y + sy * c);
      g.lineTo(x, y);
      g.lineTo(x + sx * c, y);
      g.stroke();
    }
    g.fillStyle = rgba(CYAN, 0.75);
    g.font = '11px ui-monospace, Menlo, Consolas, monospace';
    g.fillText(`HAND · ${gesture.toUpperCase()}`, x0, y0 - 6);
  }

  drawCursor({ cursor: { x, y }, gesture, hold, holdKind }) {
    const g = this.g;
    if (gesture === 'point') {
      radial(g, x, y, 22, HOT, 0.55);
      g.fillStyle = rgba([255, 230, 235], 1);
      g.beginPath();
      g.arc(x, y, 3.5, 0, 6.283);
      g.fill();
    } else if (gesture === 'pinch') {
      g.strokeStyle = rgba(AMBER, 0.95);
      g.lineWidth = 2.5;
      g.beginPath();
      g.arc(x, y, 9, 0, 6.283);
      g.stroke();
      radial(g, x, y, 26, AMBER, 0.3);
    } else {
      g.strokeStyle = rgba(CYAN, 0.8);
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(x, y, 14, 0, 6.283);
      g.stroke();
    }
    if (hold > 0) {
      g.strokeStyle = rgba(holdKind === 'palm' ? GREEN : AMBER, 0.95);
      g.lineWidth = 5;
      g.beginPath();
      g.arc(x, y, 26, -Math.PI / 2, -Math.PI / 2 + hold * Math.PI * 2);
      g.stroke();
    }
  }
}

export function smoothPath(g, P) {
  if (!P.length) return;
  g.beginPath();
  g.moveTo(P[0][0], P[0][1]);
  if (P.length < 3) {
    for (const p of P) g.lineTo(p[0], p[1]);
    if (P.length === 1) g.lineTo(P[0][0] + 0.1, P[0][1]);
  } else {
    for (let i = 1; i < P.length - 1; i++) {
      const mx = (P[i][0] + P[i + 1][0]) / 2, my = (P[i][1] + P[i + 1][1]) / 2;
      g.quadraticCurveTo(P[i][0], P[i][1], mx, my);
    }
    g.lineTo(P[P.length - 1][0], P[P.length - 1][1]);
  }
  g.stroke();
}

function line(g, a, b) {
  g.beginPath();
  g.moveTo(a[0], a[1]);
  g.lineTo(b[0], b[1]);
  g.stroke();
}

function radial(g, x, y, r, color, a) {
  const grad = g.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, rgba(color, a));
  grad.addColorStop(1, rgba(color, 0));
  g.fillStyle = grad;
  g.beginPath();
  g.arc(x, y, r, 0, 6.283);
  g.fill();
}
