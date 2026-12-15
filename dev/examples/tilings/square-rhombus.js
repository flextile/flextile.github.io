/*
Square Rhombus

Square Rhombus is periodic. A single parameter governs the angle of the
rhombus (0 to pi / 2). A periodic cell is made from two squares and two rhombi
meeting at a point with the squares meeting each other only at the point.
*/

// Implementation notes (contract v0.1):
// - All edges have length 1. Around the central vertex, counter-clockwise:
//   square (90°), rhombus (θ), square (90°), rhombus (180° − θ). The two rhombi
//   are congruent; the vertex meets the acute angle of one and the obtuse angle
//   of the other.
// - With unit edge directions u0..u3 leaving the central vertex, the cell
//   repeats by the lattice vectors u0 − u2 and u1 − u3, whose cell area is
//   2 + 2·sin θ (two squares and two rhombi).
// - At θ = 90° the rhombi are squares and this is the square tiling.

export const meta = {
  title: "Square Rhombus",
  description: "Two squares and two rhombi around every vertex. One parameter sets the rhombus angle.",
  // Sides are 1, so no vertex is more than 1 unit from its tile's centroid.
  maxTileSize: 1,
};

export const params = {
  theta: { type: "angle", min: 3, max: 90, value: 60, label: "Rhombus angle θ", animate: true },
  colouring: {
    type: "choice",
    options: ["shape", "cell position", "single"],
    value: "shape",
    label: "Colour by",
  },
};

export const presets = {
  "square tiling": { theta: 90 },
  "60°": { theta: 60 },
  "narrow rhombi": { theta: 15 },
};

let cacheKey = null;
let cacheCell = null;

function cell(thetaDeg) {
  if (thetaDeg === cacheKey) return cacheCell;
  const t = (thetaDeg * Math.PI) / 180;
  const dir = (a) => [Math.cos(a), Math.sin(a)];
  // Edge directions from the central vertex, counter-clockwise.
  const u0 = dir(0);
  const u1 = dir(Math.PI / 2);
  const u2 = dir(Math.PI / 2 + t);
  const u3 = dir(Math.PI + t);
  const add = (p, q) => [p[0] + q[0], p[1] + q[1]];
  const O = [0, 0];
  const tiles = [
    { poly: [O, u0, add(u0, u1), u1], shape: 0, pos: 0 },   // square
    { poly: [O, u1, add(u1, u2), u2], shape: 1, pos: 1 },   // rhombus, angle θ at O
    { poly: [O, u2, add(u2, u3), u3], shape: 0, pos: 2 },   // square
    { poly: [O, u3, add(u3, u0), u0], shape: 1, pos: 3 },   // rhombus, angle 180° − θ at O
  ].map((tile) => {
    const c = tile.poly.reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4], [0, 0]);
    return { ...tile, c };   // for a parallelogram, the centroid is the vertex average
  });
  const v1 = [u0[0] - u2[0], u0[1] - u2[1]];
  const v2 = [u1[0] - u3[0], u1[1] - u3[1]];
  cacheKey = thetaDeg;
  cacheCell = { tiles, v1, v2 };
  return cacheCell;
}

export function tiles(p, viewport) {
  const { xmin, ymin, xmax, ymax } = viewport;
  const { tiles: base, v1, v2 } = cell(p.theta);

  // Lattice coordinates (m, n) of the rectangle's corners bound the translates to try.
  const det = v1[0] * v2[1] - v1[1] * v2[0];
  const toMN = (x, y) => [(x * v2[1] - y * v2[0]) / det, (v1[0] * y - v1[1] * x) / det];
  const cs = [toMN(xmin, ymin), toMN(xmax, ymin), toMN(xmin, ymax), toMN(xmax, ymax)];
  const m0 = Math.floor(Math.min(...cs.map((c) => c[0]))) - 1;
  const m1 = Math.ceil(Math.max(...cs.map((c) => c[0]))) + 1;
  const n0 = Math.floor(Math.min(...cs.map((c) => c[1]))) - 1;
  const n1 = Math.ceil(Math.max(...cs.map((c) => c[1]))) + 1;

  const out = [];
  for (let m = m0; m <= m1; m++) {
    for (let n = n0; n <= n1; n++) {
      const dx = m * v1[0] + n * v2[0];
      const dy = m * v1[1] + n * v2[1];
      for (const t of base) {
        const cx = t.c[0] + dx, cy = t.c[1] + dy;
        if (cx < xmin || cx >= xmax || cy < ymin || cy >= ymax) continue;
        out.push({
          poly: t.poly.map(([x, y]) => [x + dx, y + dy]),
          cls: p.colouring === "shape" ? t.shape : p.colouring === "cell position" ? t.pos : 0,
        });
      }
    }
  }
  return { tiles: out, classes: { shape: 2, "cell position": 4, single: 1 }[p.colouring] };
}
