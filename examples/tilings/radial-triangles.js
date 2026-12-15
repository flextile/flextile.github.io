/*
Radial Triangles

There is one prototile - a triangle - and two parameters which govern the
shape of the triangle. If the vertices are A, B, C and the parameters are a
and b (both in the interval (0,1), then the angle at A is a * pi, and the
angle at B is (1-a) * b * pi. The tiling is made from six wedges. The central
vertex has vertex star A,A, B, B, C, C. The wedges are all completed by
rotating the starter triangles around the mid-points of the sides. Note that
there are no reflections required - only rotations.

The resulting tiling is non-periodic everywhere except at one critical point -
the equilateral triangle.
*/

// Implementation notes (contract v0.1):
// - The six starter triangles are rotated copies of one triangle, placed
//   counter-clockwise around the origin in the order A, A, B, B, C, C, each
//   wedge starting where the previous one ends.
// - Half-turns about edge midpoints fill each wedge with the triangle's
//   lattice tiling, restricted to the wedge.
// - The triangle is scaled so its average side is 1.

export const meta = {
  title: "Radial Triangles",
  description:
    "Six wedges of one triangle meeting at a vertex A, A, B, B, C, C. " +
    "Each wedge is filled by half-turns about edge midpoints. " +
    "Non-periodic except for the equilateral triangle.",
  // Average side length is normalised to 1, so the longest side is < 1.5 and
  // a centroid is never more than 1 unit from a vertex.
  maxTileSize: 1.5,
};

export const params = {
  a: { type: "number", min: 0.02, max: 0.98, value: 0.4, label: "a (angle A = a·π)", animate: true },
  b: { type: "number", min: 0.02, max: 0.98, value: 0.42, label: "b (angle B = (1 − a)·b·π)", animate: true },
  colouring: {
    type: "choice",
    options: ["wedge", "orientation", "wedge and orientation", "single"],
    value: "wedge",
    label: "Colour by",
  },
};

export const presets = {
  "equilateral (periodic)": { a: 1 / 3, b: 0.5 },
  "right angle at A": { a: 0.5, b: 0.4 },
  "slender": { a: 0.12, b: 0.3 },
};

// Six wedges, each given by the two edge vectors (u, v) leaving the centre,
// in counter-clockwise order. Cached per (a, b) because tiles() is called per chunk.
let cacheKey = null;
let cacheWedges = null;

function wedges(a, b) {
  const key = a + "," + b;
  if (key === cacheKey) return cacheWedges;

  const alpha = a * Math.PI;
  const beta = (1 - a) * b * Math.PI;
  const gamma = Math.PI - alpha - beta;

  // Side lengths by the law of sines, scaled so the average side is 1.
  let la = Math.sin(alpha), lb = Math.sin(beta), lc = Math.sin(gamma);
  const k = 3 / (la + lb + lc);
  la *= k; lb *= k; lc *= k;

  // Triangle ABC, counter-clockwise, A at the origin, B on the positive x-axis.
  const A = [0, 0];
  const B = [lc, 0];
  const C = [lb * Math.cos(alpha), lb * Math.sin(alpha)];

  const sub = (p, q) => [p[0] - q[0], p[1] - q[1]];
  // At each vertex, the two edges in counter-clockwise order, and the angle between them.
  const corner = {
    A: { u: sub(B, A), v: sub(C, A), angle: alpha },
    B: { u: sub(C, B), v: sub(A, B), angle: beta },
    C: { u: sub(A, C), v: sub(B, C), angle: gamma },
  };

  const rotate = (p, t) => {
    const c = Math.cos(t), s = Math.sin(t);
    return [c * p[0] - s * p[1], s * p[0] + c * p[1]];
  };

  const out = [];
  let theta = 0; // direction where the next wedge starts
  for (const name of ["A", "A", "B", "B", "C", "C"]) {
    const { u, v, angle } = corner[name];
    const turn = theta - Math.atan2(u[1], u[0]);
    out.push({ u: rotate(u, turn), v: rotate(v, turn) });
    theta += angle;
  }

  cacheKey = key;
  cacheWedges = out;
  return out;
}

export function tiles(p, viewport) {
  const { xmin, ymin, xmax, ymax } = viewport;
  const W = wedges(p.a, p.b);
  const result = [];

  const inRect = (x, y) => x >= xmin && x < xmax && y >= ymin && y < ymax;

  W.forEach(({ u, v }, w) => {
    // Point = s·u + t·v. Map the rectangle's corners into (s, t) to bound the loops.
    const det = u[0] * v[1] - u[1] * v[0];
    const toST = (x, y) => [(x * v[1] - y * v[0]) / det, (u[0] * y - u[1] * x) / det];
    const corners = [toST(xmin, ymin), toST(xmax, ymin), toST(xmin, ymax), toST(xmax, ymax)];
    const s0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0]))) - 1);
    const s1 = Math.ceil(Math.max(...corners.map((c) => c[0])));
    const t0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1]))) - 1);
    const t1 = Math.ceil(Math.max(...corners.map((c) => c[1])));
    if (s1 < 0 || t1 < 0) return;

    const pt = (s, t) => [s * u[0] + t * v[0], s * u[1] + t * v[1]];

    for (let i = s0; i <= s1; i++) {
      for (let j = t0; j <= t1; j++) {
        // Upright copy: a translate of the starter triangle.
        let c = pt(i + 1 / 3, j + 1 / 3);
        if (inRect(c[0], c[1])) {
          result.push({ poly: [pt(i, j), pt(i + 1, j), pt(i, j + 1)], cls: cls(p.colouring, w, 0) });
        }
        // Half-turned copy: the starter rotated by 180° about an edge midpoint.
        c = pt(i + 2 / 3, j + 2 / 3);
        if (inRect(c[0], c[1])) {
          result.push({ poly: [pt(i + 1, j), pt(i + 1, j + 1), pt(i, j + 1)], cls: cls(p.colouring, w, 1) });
        }
      }
    }
  });

  return { tiles: result, classes: classCount(p.colouring) };
}

function cls(mode, wedge, flipped) {
  switch (mode) {
    case "wedge": return wedge;
    case "orientation": return flipped;
    case "wedge and orientation": return wedge * 2 + flipped;
    default: return 0;
  }
}

function classCount(mode) {
  return { wedge: 6, orientation: 2, "wedge and orientation": 12 }[mode] ?? 1;
}
