// Geometry for Floor Plan Studio: Web Mercator, map cells and polygon tests. Pure functions, no DOM.
// Positions are GeoJSON [longitude, latitude]; rings are closed (first position repeated last).
'use strict';

export const CELL = 0.006, MARGIN = 0.002; // the apps' cell size and overlap (iOS Scripts/fetch_indoor_venues.py)
const R = 6378137, RAD = Math.PI / 180;
const M_PER_DEG = R * RAD;

export const round7 = n => { const r = Math.round(n * 1e7) / 1e7; return r === 0 ? 0 : r; };
export const same = (a, b) => a[0] === b[0] && a[1] === b[1];
export const finite = p => Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number' && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
export const closeRing = pts => pts.length && !same(pts[0], pts[pts.length - 1]) ? [...pts, pts[0]] : pts;

// ---- Web Mercator: "world" coordinates run 0…1 across the map ----------------------------------------------
export const toWorld = ([lon, lat]) => { const s = Math.sin(lat * RAD); return [lon / 360 + .5, .5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)]; };
export const fromWorld = ([x, y]) => [(x - .5) * 360, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD];

/** A flat frame in metres around `origin`; good to millimetres over a venue. */
export function frame(origin) {
  const kx = M_PER_DEG * Math.cos(origin[1] * RAD), ky = M_PER_DEG;
  return { to: p => [(p[0] - origin[0]) * kx, (p[1] - origin[1]) * ky], from: p => [p[0] / kx + origin[0], p[1] / ky + origin[1]] };
}
export const distance = (a, b) => { const p = frame(a).to(b); return Math.hypot(p[0], p[1]); };

// ---- Shapes ---------------------------------------------------------------------------------------------------
/** Every polygon of a Polygon or MultiPolygon as [outer, ...holes]. */
export const polygonsOf = g => !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
/** Every run of positions in a geometry, for walking or bounding it. */
export const runsOf = g => !g ? [] : g.type === 'Point' ? [[g.coordinates]] : g.type === 'LineString' ? [g.coordinates] : polygonsOf(g).flat();
export function mapGeometry(g, fn) {
  if (g.type === 'Point') return { type: 'Point', coordinates: fn(g.coordinates) };
  if (g.type === 'LineString') return { type: g.type, coordinates: g.coordinates.map(fn) };
  if (g.type === 'Polygon') return { type: g.type, coordinates: g.coordinates.map(r => r.map(fn)) };
  return { type: g.type, coordinates: g.coordinates.map(p => p.map(r => r.map(fn))) };
}
export function bboxOf(g) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const run of runsOf(g)) for (const [x, y] of run) { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; }
  return b;
}
/** Larger than any building: a shape this wide or detailed is damaged data, and walking its cells or edges would hang the page. */
export function tooBig(g) {
  if (runsOf(g).reduce((n, r) => n + r.length, 0) > 5000) return true;
  const b = bboxOf(g); return b[2] - b[0] > .2 || b[3] - b[1] > .2;
}
export const joinBoxes = boxes => boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])], [Infinity, Infinity, -Infinity, -Infinity]);
export const boxesTouch = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** Twice the signed area, relative to the first position so real coordinates do not cancel out. */
export function signedArea(ring) {
  const [ox, oy] = ring[0]; let s = 0;
  for (let i = 0; i + 1 < ring.length; i++) s += (ring[i][0] - ox) * (ring[i + 1][1] - oy) - (ring[i + 1][0] - ox) * (ring[i][1] - oy);
  return s;
}
export const areaM2 = ring => Math.abs(signedArea(ring.map(frame(ring[0]).to))) / 2;
/** RFC 7946 winding: outer rings counterclockwise, holes clockwise. */
/** The same polygon or line always written the same way: rings from their lowest corner, holes and pieces in order. */
export const canon = g => {
  const turn = r => { const c = r.slice(0, -1).map(p => JSON.stringify(p)), i = c.indexOf([...c].sort()[0]); return [...r.slice(i, -1), ...r.slice(0, i), r[i]]; }, sorted = list => list.map(x => [JSON.stringify(x), x]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(x => x[1]);
  if (!polygonsOf(g).length) return g;
  const w = wind(g), poly = p => [turn(p[0]), ...sorted(p.slice(1).map(turn))]; return w.type === 'Polygon' ? { ...w, coordinates: poly(w.coordinates) } : { ...w, coordinates: sorted(w.coordinates.map(poly)) };
};
/** Whether two areas are the same piece of floor, to a centimetre, however their corners are listed. */
export const coincide = (a, b) => polygonsOf(a).length > 0 && polygonsOf(b).length > 0 && boxesTouch(bboxOf(a), bboxOf(b)) && covers(a, b, .01) && covers(b, a, .01);
export const wind = g => {
  const poly = rings => rings.map((r, i) => (signedArea(r) > 0) === (i === 0) ? r : [...r].reverse());
  return g.type === 'Polygon' ? { type: g.type, coordinates: poly(g.coordinates) } : g.type === 'MultiPolygon' ? { type: g.type, coordinates: g.coordinates.map(poly) } : g;
};
export function centroid(g) {
  if (g.type === 'Point') return g.coordinates;
  const mean = pts => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  if (g.type === 'LineString') return mean(g.coordinates);
  const ring = polygonsOf(g).map(p => p[0]).reduce((a, b) => Math.abs(signedArea(b)) > Math.abs(signedArea(a)) ? b : a);
  const a = signedArea(ring), [ox, oy] = ring[0];
  if (!a) return mean(ring.slice(0, -1));
  let x = 0, y = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const p = [ring[i][0] - ox, ring[i][1] - oy], q = [ring[i + 1][0] - ox, ring[i + 1][1] - oy], c = p[0] * q[1] - q[0] * p[1];
    x += (p[0] + q[0]) * c; y += (p[1] + q[1]) * c;
  }
  return [x / (3 * a) + ox, y / (3 * a) + oy];
}

export function inRing([x, y], ring) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}
export const inPolygon = (p, rings) => inRing(p, rings[0]) && !rings.slice(1).some(h => inRing(p, h));
export const inGeometry = (p, g) => polygonsOf(g).some(rings => inPolygon(p, rings));

function toSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return { d: Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy), t, at: [a[0] + t * dx, a[1] + t * dy] };
}
/** The nearest place on a run of positions: { d (in the run's units), index, at }. */
export function nearestOn(p, run) {
  let best = { d: Infinity, index: -1, at: null };
  for (let i = 0; i + 1 < run.length; i++) { const s = toSegment(p, run[i], run[i + 1]); if (s.d < best.d) best = { d: s.d, index: i, at: s.at }; }
  return best;
}
/** Metres from a position to a geometry's edge. */
export function edgeDistance(p, g) {
  const f = frame(p); let d = Infinity;
  for (const run of runsOf(g)) d = Math.min(d, run.length === 1 ? Math.hypot(...f.to(run[0])) : nearestOn([0, 0], run.map(f.to)).d);
  return d;
}
/** A place inside a polygon for a label or an anchor: its centroid when that is inside, else the roomiest middle of a span. */
export function insidePoint(g) {
  const c = centroid(g);
  if (!polygonsOf(g).length || (inGeometry(c, g) && edgeDistance(c, g) > .05)) return c;
  let best = null;
  for (const rings of polygonsOf(g)) {
    const b = bboxOf({ type: 'Polygon', coordinates: rings });
    for (const k of [.5, .4, .6, .3, .7, .2, .8, .1, .9]) {
      const y = b[1] + (b[3] - b[1]) * k, xs = [];
      for (const r of rings) for (let i = 0; i + 1 < r.length; i++) { const p = r[i], q = r[i + 1]; if ((p[1] > y) !== (q[1] > y)) xs.push(p[0] + (y - p[1]) * (q[0] - p[0]) / (q[1] - p[1])); }
      xs.sort((m, n) => m - n);
      for (let i = 0; i + 1 < xs.length; i += 2) { const p = [(xs[i] + xs[i + 1]) / 2, y], room = edgeDistance(p, g); if (!best || room > best.room) best = { room, p }; }
    }
  }
  return best ? best.p : c;
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
/** Where segments pq and ab meet, as a fraction of pq, or null (parallel lines do not count). */
function meet(p, q, a, b) {
  const d = (q[0] - p[0]) * (b[1] - a[1]) - (q[1] - p[1]) * (b[0] - a[0]);
  if (!d) return null;
  const t = ((a[0] - p[0]) * (b[1] - a[1]) - (a[1] - p[1]) * (b[0] - a[0])) / d, u = ((a[0] - p[0]) * (q[1] - p[1]) - (a[1] - p[1]) * (q[0] - p[0])) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}
/** Whether a ring crosses or doubles back on itself. Checked on its exact coordinates. */
export function selfIntersects(ring) {
  const n = ring.length - 1;
  const on = (p, a, b) => cross(a, b, p) === 0 && Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
  const o = ring[0], r = ring.map(p => [p[0] - o[0], p[1] - o[1]]);
  for (let i = 0; i < n; i++) {
    const a = r[i], b = r[i + 1];
    if (same(a, b)) return true;
    const c = r[(i + 1) % n + 1]; // the next edge folding straight back over this one
    if (cross(a, b, c) === 0 && (a[0] - b[0]) * (c[0] - b[0]) + (a[1] - b[1]) * (c[1] - b[1]) > 0) return true;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const p = r[j], q = r[j + 1];
      if (Math.max(a[0], b[0]) < Math.min(p[0], q[0]) || Math.max(p[0], q[0]) < Math.min(a[0], b[0]) || Math.max(a[1], b[1]) < Math.min(p[1], q[1]) || Math.max(p[1], q[1]) < Math.min(a[1], b[1])) continue;
      if (Math.sign(cross(a, b, p)) * Math.sign(cross(a, b, q)) < 0 && Math.sign(cross(p, q, a)) * Math.sign(cross(p, q, b)) < 0) return true;
      if (on(p, a, b) || on(q, a, b) || on(a, p, q) || on(b, p, q)) return true;
    }
  }
  return false;
}

/** The middles of the pieces an edge pq is cut into by a geometry's edges. */
function piecesOf(p, q, rings) {
  const ts = [0, 1];
  for (const r of rings) for (let i = 0; i + 1 < r.length; i++) { const t = meet(p, q, r[i], r[i + 1]); if (t != null) ts.push(t); }
  ts.sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i + 1 < ts.length; i++) if (ts[i + 1] - ts[i] > 1e-9) { const t = (ts[i] + ts[i + 1]) / 2; out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  return out;
}
const flat = (g, f) => polygonsOf(g).map(rings => rings.map(r => r.map(f.to)));
const deepIn = (p, polys, tol) => polys.some(rings => inPolygon(p, rings) && rings.every(r => nearestOn(p, r).d > tol));
const nearIn = (p, polys, tol) => polys.some(rings => inPolygon(p, rings) || rings.some(r => nearestOn(p, r).d <= tol));
/** Whether `outer` covers `inner` (a polygon, line or point), forgiving `tol` metres at the edge. */
export function covers(outer, inner, tol = .05) {
  if (!inner || !polygonsOf(outer).length) return false;
  const f = frame(bboxOf(outer)), out = flat(outer, f), rings = out.flat();
  const runs = runsOf(inner).map(r => r.map(f.to));
  for (const run of runs) {
    if (!run.every(p => nearIn(p, out, tol))) return false;
    for (let i = 0; i + 1 < run.length; i++) if (!piecesOf(run[i], run[i + 1], rings).every(p => nearIn(p, out, tol))) return false;
  }
  // A courtyard of the outer shape inside the inner one is not covered.
  const inn = flat(inner, f), holes = polygonsOf(outer).flatMap(p => p.slice(1)), middle = h => f.to(insidePoint({ type: 'Polygon', coordinates: [h] }));
  return !inn.length || !holes.some(h => h.some(v => deepIn(f.to(v), inn, tol)) || deepIn(middle(h), inn, tol));
}
/** Whether two polygons share floor space deeper than `tol` metres from their edges. */
export function overlaps(a, b, tol = .1) {
  if (!boxesTouch(bboxOf(a), bboxOf(b))) return false;
  const f = frame(bboxOf(a)), A = flat(a, f), B = flat(b, f);
  const probe = (x, y) => x.some(rings => rings.some(r => { for (let i = 0; i + 1 < r.length; i++) if (piecesOf(r[i], r[i + 1], y.flat()).some(p => deepIn(p, y, tol))) return true; return r.some(p => deepIn(p, y, tol)); }));
  return probe(A, B) || probe(B, A) || deepIn(f.to(insidePoint(a)), B, tol) || deepIn(f.to(insidePoint(b)), A, tol);
}

/** How two rings (in metres) meet: `edge` when they run along each other, `points` where they only touch. */
function contact(a, b) {
  const near = .001, points = [], add = p => { if (!points.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < .01)) points.push(p); };
  for (const [x, y] of [[a, b], [b, a]]) for (let i = 0; i + 1 < x.length; i++) {
    const p = x[i], q = x[i + 1], long = Math.hypot(q[0] - p[0], q[1] - p[1]), ts = [0, 1];
    for (const v of y) { const s = toSegment(v, p, q); if (s.d <= near) { ts.push(s.t); add(v); } }
    ts.sort((m, n) => m - n);
    for (let j = 0; j + 1 < ts.length; j++) if ((ts[j + 1] - ts[j]) * long > .01) { const t = (ts[j] + ts[j + 1]) / 2; if (nearestOn([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t], y).d <= near) return { edge: true, points }; }
  }
  return { edge: false, points };
}
/** What is wrong with a polygon's rings, or ''. */
export function ringProblem(g) {
  const polys = polygonsOf(g), solid = r => ({ type: 'Polygon', coordinates: [r] });
  for (const p of polys) for (const r of p) {
    if (!r.every(finite)) return 'has a corner that is not a position on Earth';
    if (r.length < 4 || !same(r[0], r.at(-1))) return 'is not closed: its last corner must be its first';
    if (selfIntersects(r)) return 'crosses or doubles back on itself';
    if (areaM2(r) < .01) return 'has no area';
  }
  for (const [outer, ...holes] of polys) {
    if (holes.some(h => !covers(solid(outer), solid(h), .001))) return 'has a hole that reaches outside it';
    if (holes.some((h, i) => holes.slice(i + 1).some(k => overlaps(solid(h), solid(k), .001)))) return 'has holes that overlap';
    if (holes.length && areaM2(outer) - holes.reduce((n, h) => n + areaM2(h), 0) < .01) return 'has no area';
  }
  const f = polys.length ? frame(polys[0][0][0]) : null;
  for (const rings of polys) { // rings may touch at a point, but not run along each other or cut the shape in two
    const flatRings = rings.map(r => r.map(f.to)), group = rings.map((_, i) => i);
    for (let i = 0; i < rings.length; i++) for (let j = i + 1; j < rings.length; j++) {
      const c = contact(flatRings[i], flatRings[j]); if (c.edge) return i ? 'has holes that share an edge' : 'has a hole that runs along its edge';
      if (!c.points.length) continue;
      if (c.points.length > 1 || group[i] === group[j]) return 'is cut in two by its holes';
      const from = group[j], to = group[i]; group.forEach((g, k) => { if (g === from) group[k] = to; });
    }
  }
  if (polys.some((a, i) => polys.slice(i + 1).some(b => boxesTouch(bboxOf(solid(a[0])), bboxOf(solid(b[0]))) && contact(a[0].map(f.to), b[0].map(f.to)).edge))) return 'has parts that share an edge';
  if (polys.some((a, i) => polys.slice(i + 1).some(b => overlaps({ type: 'Polygon', coordinates: a }, { type: 'Polygon', coordinates: b }, .001)))) return 'has parts that overlap';
  return '';
}

/** The convex hull of positions as a closed counterclockwise ring, grown by `grow` metres. */
export function hull(points, grow = 0) {
  if (!points.length) return null;
  const f = frame(points[0]);
  let pts = points.map(f.to);
  if (grow) pts = pts.flatMap(([x, y]) => Array.from({ length: 8 }, (_, i) => [x + grow * Math.cos(i * Math.PI / 4), y + grow * Math.sin(i * Math.PI / 4)]));
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = list => { const h = []; for (const p of list) { while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop(); h.push(p); } h.pop(); return h; };
  const ring = [...half(pts), ...half([...pts].reverse())].map(p => f.from(p).map(round7));
  return ring.length < 3 ? null : closeRing(ring);
}

// ---- Cells ------------------------------------------------------------------------------------------------------
export const cellKey = (row, col) => row + '_' + col;
export const cellOf = ([lon, lat]) => [Math.floor(lat / CELL), Math.floor(lon / CELL)];
/** Every cell whose box, widened by MARGIN on each side, a bounding box touches: where the pipeline files an element. */
export function cellsTouching(b) {
  const out = [];
  for (let r = Math.floor((b[1] - MARGIN) / CELL) - 1; r <= Math.floor((b[3] + MARGIN) / CELL) + 1; r++) {
    for (let c = Math.floor((b[0] - MARGIN) / CELL) - 1; c <= Math.floor((b[2] + MARGIN) / CELL) + 1; c++) {
      const s = r * CELL - MARGIN, w = c * CELL - MARGIN;
      if (b[1] <= s + CELL + 2 * MARGIN && b[3] >= s && b[0] <= w + CELL + 2 * MARGIN && b[2] >= w) out.push(cellKey(r, c));
    }
  }
  return out;
}
/** The cells under a circle: what to load for a venue. */
export function cellsAround([lon, lat], radius) {
  const dy = radius / M_PER_DEG, dx = dy / Math.max(.05, Math.cos(lat * RAD)), out = [];
  const [r0, c0] = cellOf([lon - dx, lat - dy]), [r1, c1] = cellOf([lon + dx, lat + dy]);
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(cellKey(r, c));
  return out;
}
