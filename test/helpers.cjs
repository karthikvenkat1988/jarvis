// Shared by the end-to-end tests.
// Builds 21 landmarks whose cursor (index tip, or thumb+index for a pinch) lands on screen point (sx, sy).
function hand(sx, sy, kind, W, H) {
  const tx = 0.12 + (1 - sx / W) * 0.76, ty = 0.08 + (sy / H) * 0.7; // inverse of toScreen()
  const up = { point: [1, 0, 0, 0], two: [1, 1, 0, 0], palm: [1, 1, 1, 1], rest: [0, 0, 0, 0], pinch: [0, 0, 0, 0] }[kind];
  const cx = tx + 0.045, cy = ty + (up[0] ? 0.1 : -0.12);
  const L = Array.from({ length: 21 }, () => ({ x: cx, y: cy + 0.25, z: 0 }));
  [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]].forEach((f, i) => {
    const x = cx + (i - 1.5) * 0.03;
    L[f[0]] = { x, y: cy + 0.1, z: 0 };
    L[f[1]] = { x, y: cy, z: 0 };
    L[f[2]] = { x, y: up[i] ? cy - 0.05 : cy + 0.05, z: 0 };
    L[f[3]] = { x, y: up[i] ? cy - 0.1 : cy + 0.12, z: 0 };
  });
  L[1] = { x: cx + 0.06, y: cy + 0.2, z: 0 };
  L[2] = { x: cx + 0.08, y: cy + 0.15, z: 0 };
  L[3] = { x: cx + 0.09, y: cy + 0.12, z: 0 };
  L[4] = kind === 'pinch' ? { ...L[8] } : { x: cx + 0.1, y: cy + 0.1, z: 0 };
  return L;
}

module.exports = { hand };
