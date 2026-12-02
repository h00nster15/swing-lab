// Squash court geometry (WSF singles court, metres; x across from the left wall,
// y back from the front wall) and the image → floor mapping (a homography).
export const COURT = { width: 6.4, length: 9.75, shortLine: 5.44, box: 1.6 };
export const T_POINT = { x: COURT.width / 2, y: COURT.shortLine };

/** The four floor points the user clicks, in order — all visible from behind the back wall. */
export const CAL_POINTS = [
  { key: 'FL', label: 'Front-left corner (where front wall, left wall and floor meet)', x: 0, y: 0 },
  { key: 'FR', label: 'Front-right corner', x: COURT.width, y: 0 },
  { key: 'SR', label: 'Right end of the short line (on the right wall)', x: COURT.width, y: COURT.shortLine },
  { key: 'SL', label: 'Left end of the short line (on the left wall)', x: 0, y: COURT.shortLine },
];

/** Homography H (3×3, row-major array of 9) mapping src points to dst points (4 pairs). */
export function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  return h ? [...h, 1] : null;
}

export function applyH(H, x, y) {
  const d = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / d, y: (H[3] * x + H[4] * y + H[5]) / d };
}

/** Gaussian elimination with partial pivoting. Returns null when singular. */
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
