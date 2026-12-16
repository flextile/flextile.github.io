/*
Pinwheel (1, n)

There is one prototile - a right triangle with legs 1 and n - and one integer
parameter n >= 1. The tiling is a substitution tiling. To subdivide a tile,
drop the altitude from the right angle to the hypotenuse. This cuts the tile
into two right triangles similar to it: a small one and a large one, with
sides in the ratio 1 : n. The large one is cut into an n x n grid of copies of
the small one, using lines parallel to its three sides. Within that grid,
each pair of adjacent triangles that forms a rectangle is replaced by its
mirror image: the rectangle is split along its other diagonal. The result is
n^2 + 1 congruent tiles, each scaled by 1 / sqrt(n^2 + 1).

For n = 2 this is the Conway-Radin pinwheel. For every n >= 2 the tiles occur
in infinitely many orientations. For n = 1 the tile is an isosceles right
triangle, there are no rectangles to flip, and the tiling is periodic.
*/

// Implementation notes (contract v0.1):
// - Tiles have area 1/2 for every n (legs 1/sqrt(n) and sqrt(n)), so the
//   slider doesn't change the overall scale.
// - Covering the plane: the code looks for a descendant that lies strictly
//   inside its ancestor, a few levels down, and repeats that choice at every
//   level. The supertiles then grow outward around a fixed point, which is
//   placed at the origin, so they cover the whole plane.
// - For each requested rectangle, the smallest supertile containing it is
//   subdivided down to tile level, skipping branches that miss the rectangle.

export const meta = {
  title: "Pinwheel (1, n)",
  description: "A family of pinwheel tilings by right triangles with legs 1 and n. Infinitely many orientations for n ≥ 2.",
  // Farthest vertex from the centroid is 2/3 of the hypotenuse.
  maxTileSize: (p) => (2 / 3) * Math.sqrt((p.n * p.n + 1) / p.n),
};

export const params = {
  n: { type: "integer", min: 1, max: 6, value: 2, label: "n (legs 1 and n)" },
  colouring: {
    type: "choice",
    options: ["handedness", "position in parent", "single"],
    value: "handedness",
    label: "Colour by",
  },
};

export const presets = {
  "classic pinwheel (n = 2)": { n: 2 },
  "periodic (n = 1)": { n: 1 },
  "n = 3": { n: 3 },
};

// ---- Geometry helpers -------------------------------------------------------

const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);

// Label a right triangle as [C, A, B]: C the right angle, A the end of the
// short leg, B the end of the long leg.
function label(P) {
  let k = 0, best = -1;
  for (let i = 0; i < 3; i++) {
    const d = dist(P[(i + 1) % 3], P[(i + 2) % 3]);
    if (d > best) { best = d; k = i; }
  }
  const C = P[k], X = P[(k + 1) % 3], Y = P[(k + 2) % 3];
  return dist(C, X) < dist(C, Y) ? [C, X, Y] : [C, Y, X];
}

// The n^2 + 1 children of a labelled tile, in a fixed order.
function children([C, A, B], n) {
  const ab = [B[0] - A[0], B[1] - A[1]];
  const s = ((C[0] - A[0]) * ab[0] + (C[1] - A[1]) * ab[1]) / (ab[0] * ab[0] + ab[1] * ab[1]);
  const D = [A[0] + s * ab[0], A[1] + s * ab[1]];      // foot of the altitude
  const out = [label([A, C, D])];                      // the small piece
  // The large piece B, C, D (right angle at D), cut into an n x n grid.
  const P = (i, j) => [
    D[0] + (i / n) * (C[0] - D[0]) + (j / n) * (B[0] - D[0]),
    D[1] + (i / n) * (C[1] - D[1]) + (j / n) * (B[1] - D[1]),
  ];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n - i; j++) {
      if (i + j <= n - 2) {
        // This upright triangle and the inverted one beside it form a rectangle:
        // split it along its other diagonal instead.
        out.push(label([P(i, j), P(i + 1, j), P(i + 1, j + 1)]));
        out.push(label([P(i, j), P(i + 1, j + 1), P(i, j + 1)]));
      } else {
        out.push(label([P(i, j), P(i + 1, j), P(i, j + 1)]));
      }
    }
  }
  return out;
}

// Affine map sending labelled triangle S onto labelled triangle T (a similarity).
function mapBetween(S, T) {
  const [s0, s1, s2] = S, [t0, t1, t2] = T;
  const a = [s1[0] - s0[0], s1[1] - s0[1]], b = [s2[0] - s0[0], s2[1] - s0[1]];
  const c = [t1[0] - t0[0], t1[1] - t0[1]], d = [t2[0] - t0[0], t2[1] - t0[1]];
  const det = a[0] * b[1] - a[1] * b[0];
  // M = [c d] [a b]^-1
  const inv = [[b[1] / det, -b[0] / det], [-a[1] / det, a[0] / det]];
  const M = [
    [c[0] * inv[0][0] + d[0] * inv[1][0], c[0] * inv[0][1] + d[0] * inv[1][1]],
    [c[1] * inv[0][0] + d[1] * inv[1][0], c[1] * inv[0][1] + d[1] * inv[1][1]],
  ];
  const t = [t0[0] - (M[0][0] * s0[0] + M[0][1] * s0[1]), t0[1] - (M[1][0] * s0[0] + M[1][1] * s0[1])];
  return (p) => [M[0][0] * p[0] + M[0][1] * p[1] + t[0], M[1][0] * p[0] + M[1][1] * p[1] + t[1]];
}

function strictlyInside(tri, root) {
  const [r0, r1, r2] = root;
  const sgn = Math.sign(cross(r0, r1, r2));
  const scale = dist(r0, r1);
  return tri.every((q) =>
    [[r0, r1], [r1, r2], [r2, r0]].every(([u, v]) => sgn * cross(u, v, q) / dist(u, v) > 1e-9 * scale));
}

// ---- The supertile hierarchy, cached per n ------------------------------------

const cache = new Map();

function setup(n) {
  if (cache.has(n)) return cache.get(n);
  const s = 1 / Math.sqrt(n);                 // legs s and n·s, area 1/2
  let root = [[0, 0], [s, 0], [0, n * s]];

  // Breadth-first search for a descendant strictly inside the root.
  let path = null;
  let level = [{ tri: root, path: [] }];
  for (let depth = 1; !path && level.length * (n * n + 1) <= 200000; depth++) {
    const next = [];
    for (const { tri, path: pp } of level) {
      children(tri, n).forEach((c, k) => next.push({ tri: c, path: [...pp, k] }));
    }
    const hit = next.find((x) => strictlyInside(x.tri, root));
    if (hit) path = hit.path;
    level = next;
  }
  if (!path) throw new Error(`no interior descendant found for n = ${n}`);

  // Descend along the path to get the contraction F: root -> that descendant.
  const descend = (tri) => path.reduce((t, k) => children(t, n)[k], tri);
  const F = mapBetween(root, descend(root));
  // Fixed point of F, by iteration (F contracts by (n^2 + 1)^(-depth/2)).
  let fp = [0, 0];
  for (let i = 0; i < 200; i++) fp = F(fp);
  root = root.map((q) => [q[0] - fp[0], q[1] - fp[1]]);

  const setupForN = { root, path, supertiles: [root] };
  cache.set(n, setupForN);
  return setupForN;
}

// Supertile m: the triangle whose path-descendant is supertile m - 1.
function supertile(S, n, m) {
  while (S.supertiles.length <= m) {
    const prev = S.supertiles[S.supertiles.length - 1];
    const ref = S.root;
    const refDesc = S.path.reduce((t, k) => children(t, n)[k], ref);
    const G = mapBetween(refDesc, prev);       // takes the root's descendant onto prev
    S.supertiles.push(label(ref.map(G)));
  }
  return S.supertiles[m];
}

const contains = (tri, q) => {
  const sgn = Math.sign(cross(tri[0], tri[1], tri[2]));
  return [[0, 1], [1, 2], [2, 0]].every(([i, j]) => sgn * cross(tri[i], tri[j], q) >= 0);
};

// ---- tiles() ----------------------------------------------------------------

export function tiles(p, viewport) {
  const { n } = p;
  const { xmin, ymin, xmax, ymax } = viewport;
  const S = setup(n);
  const corners = [[xmin, ymin], [xmax, ymin], [xmin, ymax], [xmax, ymax]];

  let m = 0;
  while (!corners.every((q) => contains(supertile(S, n, m), q))) m++;
  const depth = m * S.path.length;

  const out = [];
  const classOf = (tri, pos) =>
    p.colouring === "handedness" ? (cross(tri[0], tri[1], tri[2]) > 0 ? 0 : 1)
      : p.colouring === "position in parent" ? pos : 0;

  const walk = (tri, d, pos) => {
    const bx0 = Math.min(tri[0][0], tri[1][0], tri[2][0]), bx1 = Math.max(tri[0][0], tri[1][0], tri[2][0]);
    const by0 = Math.min(tri[0][1], tri[1][1], tri[2][1]), by1 = Math.max(tri[0][1], tri[1][1], tri[2][1]);
    if (bx1 < xmin || bx0 > xmax || by1 < ymin || by0 > ymax) return;
    if (d === 0) {
      const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3, cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
      if (cx >= xmin && cx < xmax && cy >= ymin && cy < ymax) out.push({ poly: tri, cls: classOf(tri, pos) });
      return;
    }
    children(tri, n).forEach((c, k) => walk(c, d - 1, k));
  };
  walk(supertile(S, n, m), depth, 0);

  return { tiles: out, classes: { handedness: 2, "position in parent": n * n + 1, single: 1 }[p.colouring] };
}
