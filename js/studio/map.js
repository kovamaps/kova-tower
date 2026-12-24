// The drawing surface: raster tiles under an SVG of the floor, with select, move, vertex and draw tools. It knows
// geometry, not documents: it is given shapes to draw and reports what was drawn, moved or picked. No dependencies.
'use strict';
import { toWorld, fromWorld, round7, same, polygonsOf, runsOf, mapGeometry, bboxOf, inGeometry, insidePoint, frame, distance, closeRing } from './geo.js';
import { GLYPHS } from './look.js';

export const BASEMAPS = {
  osm: { label: 'OpenStreetMap', max: 19, url: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`, credit: '© OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright' },
  usgs: { label: 'USGS aerial', max: 16, url: (z, x, y) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`, credit: 'USGS The National Map: Orthoimagery', href: 'https://www.usgs.gov/programs/national-geospatial-program/national-map' },
  none: { label: 'No basemap', max: 0, credit: '', href: '' },
};
const NS = 'http://www.w3.org/2000/svg', MIN = 3, MAX = 23, SNAP = 9, HIT = 7;
const svg = (name, attrs = {}, kids = []) => { const n = document.createElementNS(NS, name); for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v); n.append(...kids); return n; };
const div = cls => { const n = document.createElement('div'); n.className = cls; return n; };
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

/** on: { select(id, add), move(ids, dLon, dLat), reshape(id, geometry), draw(geometry), tool(name), view(view), status(text), nudge(dx, dy), remove() }
 *  Items to draw: { id, geom, cls, label, rank, ghost, outline, look }. An item's look (look.js) is how the preview draws it. */
export function createMap(host, on, view) {
  const tiles = div('smap-tiles'), art = svg('svg', { class: 'smap-art', 'aria-hidden': 'true' });
  const layers = Object.fromEntries(['ghost', 'areas', 'lines', 'points', 'marks', 'labels', 'edit'].map(k => [k, svg('g', { class: 'smap-' + k })]));
  art.append(...Object.values(layers)); host.append(tiles, art);
  let size = [host.clientWidth || 800, host.clientHeight || 600], items = [], chosen = new Set(), tool = 'select', basemap = 'osm', drag = null, sketch = null, vertex = null, hover = null, spaceDown = false, dirty = 0, gone = false, preview = false, marks = [];
  const pointers = new Map(), imgs = new Map(), boxes = new WeakMap(), worlds = new WeakMap();
  const boxOf = g => { let b = boxes.get(g); if (!b) boxes.set(g, b = bboxOf(g)); return b; };
  const worldOf = g => { let w = worlds.get(g); if (!w) worlds.set(g, w = mapGeometry(g, toWorld)); return w; };

  const scale = () => 256 * 2 ** view.z;
  const toScreen = w => [(w[0] - view.x) * scale() + size[0] / 2, (w[1] - view.y) * scale() + size[1] / 2];
  const screen = p => toScreen(toWorld(p));
  const unscreen = ([x, y]) => fromWorld([view.x + (x - size[0] / 2) / scale(), view.y + (y - size[1] / 2) / scale()]).map(round7);
  const metresPerPx = () => { const lat = fromWorld([view.x, view.y])[1]; return 40075016.686 * Math.cos(lat * Math.PI / 180) / scale(); };
  const n1 = n => Math.round(n * 10) / 10;
  const path = (run, close) => run.map((p, i) => { const s = toScreen(p); return (i ? 'L' : 'M') + n1(s[0]) + ' ' + n1(s[1]); }).join('') + (close ? 'Z' : '');
  const shape = g => { const w = worldOf(g); return g.type === 'LineString' ? path(w.coordinates) : polygonsOf(w).flat().map(r => path(r.slice(0, -1), true)).join(''); };

  // ---- Painting --------------------------------------------------------------------------------------------------
  const queue = () => { if (!dirty && !gone) dirty = requestAnimationFrame(paint); };
  function paint() {
    dirty = 0; if (gone) return;
    paintTiles();
    art.setAttribute('viewBox', `0 0 ${size[0]} ${size[1]}`);
    if (preview) paintPreview(); else { marks = []; layers.marks.replaceChildren(); paintPlan(); }
    paintEdit();
  }
  const clear = (box, taken) => !taken.some(p => p[0] < box[2] && box[0] < p[2] && p[1] < box[3] && box[1] < p[3]);
  /** The floor as the apps show it: flat fills, gate pills, and badges with their names while there is room for them. */
  function paintPreview() {
    const a = unscreen([-60, size[1] + 60]), b = unscreen([size[0] + 60, -60]), out = { areas: [], lines: [] }, found = [], shapes = [], taken = [], texts = [], text = (x, y, lines, cls) => lines.forEach((l, i) => { const t = svg('text', { x: n1(x), y: n1(y + 4 + (i - (lines.length - 1) / 2) * 13), class: cls }); t.textContent = l; texts.push(t); });
    marks = [];
    for (const it of items) {
      const bb = boxOf(it.geom), look = it.look; if (it.ghost || !look || bb[0] > b[0] || bb[2] < a[0] || bb[1] > b[1] || bb[3] < a[1]) continue;
      const on = chosen.has(it.id), g = on && drag?.preview?.get(it.id) || it.geom, state = (on ? ' on' : '') + (hover === it.id ? ' hover' : '');
      if (g.type === 'Point') { const [x, y] = toScreen(worldOf(g).coordinates); if (look.badge) found.push({ it, look, x, y, on, point: true, room: Infinity }); continue; }
      out[g.type === 'LineString' ? 'lines' : 'areas'].push(svg('path', { class: `${g.type === 'LineString' ? 'ln' : 'ar'} f-${look.fill || 'path'}${state}`, d: shape(g) }));
      const mid = g.type === 'LineString' ? g.coordinates[g.coordinates.length >> 1] : look.badge || look.center ? insidePoint(g) : null; if (!mid) continue;
      const [x, y] = screen(mid), w = (bb[2] - bb[0]) / 360 * scale(), h = Math.abs(screen([bb[0], bb[1]])[1] - screen([bb[0], bb[3]])[1]);
      if (look.badge) found.push({ it, look, x, y, on, room: g.type === 'LineString' ? Infinity : Math.min(w, h) }); else if (on || (view.z >= 17 && w > look.center.length * 6.4 && h > 14)) shapes.push({ x, y, look });
    }
    // The chosen first, then checkpoints, gates and named places. What has no room is a small dot of its color.
    found.sort((p, q) => q.on - p.on || q.look.rank - p.look.rank);
    const named = [];
    for (const m of found) {
      const { x, y, look, on } = m, pill = look.pill && (view.z >= 16 || on), w = pill ? Math.max(20, look.pill.length * 7.2 + 10) / 2 : 9, h = pill ? 8.5 : 9, box = [x - w, y - h, x + w, y + h];
      if (pill || (look.glyph && (view.z >= 17.25 || on) && (on || m.room >= 13))) {
        if (on || clear(box, taken)) {
          taken.push(box); marks.push({ it: m.it, box }); const kids = pill ? [svg('rect', { x: n1(-w), y: -h, width: n1(2 * w), height: 2 * h, rx: 4 })] : [svg('circle', { r: 9 }), svg('path', { class: GLYPHS[look.glyph].solid ? 'solid' : null, d: GLYPHS[look.glyph].d, transform: 'translate(-6 -6) scale(.5)' })];
          if (pill) { const t = svg('text', { y: 4 }); t.textContent = look.pill; kids.push(t); }
          m.node = svg('g', { class: `${pill ? 'pill' : 'badge b-' + look.badge}${on ? ' on' : ''}`, transform: `translate(${n1(x)} ${n1(y)})` }, kids); if (!pill && look.lines?.length) named.push(m); continue;
        }
        if (!m.point) continue;
      }
      if ((m.point || view.z >= 16) && (on || clear([x - 1, y - 1, x + 1, y + 1], taken))) m.node = svg('circle', { class: `tiny b-${look.badge}${on ? ' on' : ''}`, cx: n1(x), cy: n1(y), r: on ? 4 : 2.5 });
    }
    if (view.z >= 17.25) for (const m of named) {
      const { lines } = m.look, w = Math.max(...lines.map(l => l.length)) * 6.3, box = [m.x + 11, m.y - 7 * lines.length, m.x + 13 + w, m.y + 7 * lines.length]; if (!m.on && !clear(box, taken)) continue;
      taken.push(box); text(m.x + 13, m.y, lines, m.on ? 'on' : null);
    }
    for (const s of shapes) { const w = s.look.center.length * 3.2, box = [s.x - w, s.y - 8, s.x + w, s.y + 8]; if (clear(box, taken)) { taken.push(box); text(s.x, s.y, [s.look.center], 'mid'); } }
    layers.ghost.replaceChildren(); layers.points.replaceChildren(); layers.areas.replaceChildren(...out.areas); layers.lines.replaceChildren(...out.lines);
    layers.marks.replaceChildren(...found.filter(m => m.node).reverse().map(m => m.node)); layers.labels.replaceChildren(...texts);
  }
  function paintPlan() {
    const a = unscreen([-60, size[1] + 60]), b = unscreen([size[0] + 60, -60]), out = { ghost: [], areas: [], lines: [], points: [] }, labels = [];
    for (const it of items) {
      const bb = boxOf(it.geom); if (bb[0] > b[0] || bb[2] < a[0] || bb[1] > b[1] || bb[3] < a[1]) continue;
      const on = chosen.has(it.id), g = on && drag?.preview?.get(it.id) || it.geom, cls = `${it.cls}${on ? ' on' : ''}${hover === it.id ? ' hover' : ''}`;
      if (g.type === 'Point') {
        const [x, y] = toScreen(worldOf(g).coordinates), r = view.z >= 17.5 || on ? 6 : view.z >= 16 ? 4 : 2.5;
        out[it.ghost ? 'ghost' : 'points'].push(it.square ? svg('rect', { class: 'pt ' + cls, x: n1(x - r), y: n1(y - r), width: 2 * r, height: 2 * r, rx: 2 }) : svg('circle', { class: 'pt ' + cls, cx: n1(x), cy: n1(y), r }));
        if (!it.ghost && it.label) labels.push({ it, x, y: y + r + 3, on, below: true });
      } else {
        out[it.ghost ? 'ghost' : g.type === 'LineString' ? 'lines' : 'areas'].push(svg('path', { class: (g.type === 'LineString' ? 'ln ' : 'ar ') + cls, d: shape(g) }));
        if (!it.ghost && it.label && g.type !== 'LineString') {
          const [x, y] = screen(insidePoint(g)), w = (bb[2] - bb[0]) / 360 * scale(), h = Math.abs(screen([bb[0], bb[1]])[1] - screen([bb[0], bb[3]])[1]);
          if (on || (w > it.label.length * 5.4 && h > 14)) labels.push({ it, x, y, on });
        }
      }
    }
    for (const k in out) layers[k].replaceChildren(...out[k]);
    // Labels: the chosen first, then by rank; one that would touch another is left out.
    const placed = [], texts = [];
    if (view.z >= 16) for (const l of labels.sort((p, q) => q.on - p.on || q.it.rank - p.it.rank)) {
      const text = l.it.label.length > 28 ? l.it.label.slice(0, 27) + '…' : l.it.label, w = text.length * 3.3 + 3, box = [l.x - w, l.below ? l.y : l.y - 8, l.x + w, l.below ? l.y + 14 : l.y + 8];
      if (!l.on && (placed.length > 220 || placed.some(p => p[0] < box[2] && box[0] < p[2] && p[1] < box[3] && box[1] < p[3]))) continue;
      placed.push(box); const t = svg('text', { x: n1(l.x), y: n1(l.below ? l.y + 10 : l.y + 4), class: l.on ? 'on' : null }); t.textContent = text; texts.push(t);
    }
    layers.labels.replaceChildren(...texts);
  }
  function paintTiles() {
    const map = BASEMAPS[preview ? 'none' : basemap], want = new Map();
    if (map.url) {
      const z = clamp(Math.round(view.z + (devicePixelRatio > 1 ? .5 : 0)), 0, map.max), n = 2 ** z, px = scale() / n, half = [size[0] / 2 / px, size[1] / 2 / px], cx = view.x * n, cy = view.y * n;
      for (let x = Math.floor(cx - half[0]); x <= Math.floor(cx + half[0]); x++) for (let y = Math.max(0, Math.floor(cy - half[1])); y <= Math.min(n - 1, Math.floor(cy + half[1])); y++) want.set(`${basemap}/${z}/${x}/${y}`, { z, x, y, wx: ((x % n) + n) % n, px, left: (x - cx) * px + size[0] / 2, top: (y - cy) * px + size[1] / 2 });
    }
    for (const [k, img] of imgs) if (!want.has(k)) { img.remove(); imgs.delete(k); }
    for (const [k, t] of want) {
      let img = imgs.get(k);
      if (!img) {
        img = new Image(); img.alt = ''; img.draggable = false; img.decoding = 'async'; img.referrerPolicy = 'strict-origin-when-cross-origin'; // tile servers ask who is calling
        img.onload = () => img.classList.add('in'); img.onerror = () => { img.classList.add('off'); on.tileError?.(basemap); };
        img.src = map.url(t.z, t.wx, t.y); imgs.set(k, img); tiles.append(img);
      }
      const l = Math.round(t.left), tp = Math.round(t.top); Object.assign(img.style, { left: l + 'px', top: tp + 'px', width: Math.round(t.left + t.px) - l + 'px', height: Math.round(t.top + t.px) - tp + 'px' });
    }
  }
  const single = () => { if (chosen.size !== 1) return null; const id = [...chosen][0]; return items.find(i => i.id === id && !i.ghost) || null; };
  /** The corners of a shape that can be dragged: { run, i, p } (a ring's last corner is its first). */
  const corners = g => runsOf(g).flatMap((r, run) => (polygonsOf(g).length ? r.slice(0, -1) : r).map((p, i) => ({ run, i, p })));
  function paintEdit() {
    const kids = [], it = tool === 'select' && single();
    if (it && it.geom.type !== 'Point') {
      const g = drag?.preview?.get(it.id) || it.geom, all = corners(g);
      if (all.length <= 400) {
        if (!drag) runsOf(g).forEach((r, run) => { for (let i = 0; i + 1 < r.length; i++) { const p = screen(r[i]), q = screen(r[i + 1]); if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 28) kids.push(svg('circle', { class: 'mid', cx: n1((p[0] + q[0]) / 2), cy: n1((p[1] + q[1]) / 2), r: 3.5 })); } });
        for (const c of all) { const [x, y] = screen(c.p); kids.push(svg('rect', { class: 'vx' + (vertex && vertex.run === c.run && vertex.i === c.i ? ' on' : ''), x: n1(x - 4), y: n1(y - 4), width: 8, height: 8, rx: 1.5 })); }
      }
    }
    if (sketch) {
      const pts = [...sketch.pts, ...(sketch.at ? [sketch.at] : [])], ghost = tool === 'rect' ? rectangle(pts) : null, run = ghost || pts;
      if (run.length > 1) kids.push(svg('path', { class: 'sketch' + (tool === 'line' ? ' open' : ''), d: run.map((p, i) => { const s = screen(p); return (i ? 'L' : 'M') + n1(s[0]) + ' ' + n1(s[1]); }).join('') + (tool === 'line' || run.length < 3 ? '' : 'Z') }));
      for (const p of sketch.pts) { const [x, y] = screen(p); kids.push(svg('circle', { class: 'dot', cx: n1(x), cy: n1(y), r: 3.5 })); }
      if (run.length > 1) { const f = run.length - 1, p = tool === 'rect' && sketch.pts.length > 1 ? run[1] : run[f - 1], q = tool === 'rect' && sketch.pts.length > 1 ? run[2] : run[f], s = screen(p), e = screen(q), t = svg('text', { class: 'len', x: n1((s[0] + e[0]) / 2), y: n1((s[1] + e[1]) / 2 - 8) }); t.textContent = distance(p, q).toFixed(1) + ' m'; kids.push(t); }
    }
    const snap = sketch?.snap || drag?.snap; if (snap) { const [x, y] = screen(snap); kids.push(svg('circle', { class: 'snap', cx: n1(x), cy: n1(y), r: 7 })); }
    layers.edit.replaceChildren(...kids);
  }

  // ---- Finding and snapping ---------------------------------------------------------------------------------------
  const pxDistance = (s, g) => { // pixels from a screen position to a shape's edge
    let d = Infinity;
    for (const r of runsOf(worldOf(g))) { const pts = r.map(toScreen); if (pts.length === 1) d = Math.min(d, Math.hypot(pts[0][0] - s[0], pts[0][1] - s[1])); for (let i = 0; i + 1 < pts.length; i++) d = Math.min(d, segment(s, pts[i], pts[i + 1]).d); }
    return d;
  };
  const segment = (s, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, t = l ? clamp(((s[0] - a[0]) * dx + (s[1] - a[1]) * dy) / l, 0, 1) : 0, at = [a[0] + t * dx, a[1] + t * dy]; return { d: Math.hypot(s[0] - at[0], s[1] - at[1]), at }; };
  const near = (g, s, px) => { const b = boxOf(g), [x0, y0] = screen([b[0], b[3]]), [x1, y1] = screen([b[2], b[1]]); return s[0] >= x0 - px && s[0] <= x1 + px && s[1] >= y0 - px && s[1] <= y1 + px; };
  /** What a click means: points first, then lines, then the smallest area under it. The chosen shape wins a tie. */
  function pick(s) {
    const mark = marks.find(m => s[0] >= m.box[0] && s[0] <= m.box[2] && s[1] >= m.box[1] && s[1] <= m.box[3]); if (mark) return mark.it;
    const p = unscreen(s); let best = null;
    for (const it of items) {
      if (it.ghost || !near(it.geom, s, HIT + 3)) continue;
      const g = it.geom; let rank, size = 0;
      if (g.type === 'Point') { const d = pxDistance(s, g); if (d > HIT + 3) continue; rank = 0; size = d; } else if (g.type === 'LineString') { const d = pxDistance(s, g); if (d > HIT) continue; rank = 1; size = d; } else {
        const inside = inGeometry(p, g); if (it.outline ? pxDistance(s, g) > HIT : !inside) continue; // a building outline is picked by its edge, so rooms inside stay easy to reach
        const b = boxOf(g); rank = it.outline ? 1.5 : 2; size = (b[2] - b[0]) * (b[3] - b[1]);
      }
      if (!best || rank < best.rank || (rank === best.rank && size < best.size)) best = { it, rank, size };
    }
    return best?.it || null;
  }
  function snapTo(s, skip, off) {
    if (off) return null;
    let corner = null, edge = null;
    for (const it of items) {
      if (it.id === skip || !near(it.geom, s, SNAP)) continue;
      for (const r of runsOf(worldOf(it.geom))) { const pts = r.map(toScreen); pts.forEach((q, i) => { const d = Math.hypot(q[0] - s[0], q[1] - s[1]); if (d < SNAP && (!corner || d < corner.d)) corner = { d, w: r[i] }; if (i && it.geom.type !== 'Point') { const e = segment(s, pts[i - 1], q); if (e.d < SNAP && (!edge || e.d < edge.d)) edge = { d: e.d, at: e.at }; } }); }
    }
    return corner ? fromWorld(corner.w).map(round7) : edge ? unscreen(edge.at) : null;
  }
  // Shift keeps a new edge square to the last one (or to north for the first).
  function squared(p, pts) {
    const last = pts.at(-1); if (!last) return p;
    const f = frame(last), v = f.to(p), before = pts.at(-2), base = before ? Math.atan2(...f.to(before).reverse()) : 0, len = Math.hypot(...v), a = Math.atan2(v[1], v[0]), step = Math.PI / 4, k = base + Math.round((a - base) / step) * step, along = len * Math.cos(a - k);
    return f.from([Math.cos(k) * along, Math.sin(k) * along]).map(round7);
  }
  /** One side by two clicks, then the depth: rooms are rarely square to north. */
  function rectangle(pts) {
    if (pts.length < 3) return null;
    const f = frame(pts[0]), b = f.to(pts[1]), c = f.to(pts[2]), len = Math.hypot(...b); if (!len) return null;
    const n = [-b[1] / len, b[0] / len], h = (c[0] - b[0]) * n[0] + (c[1] - b[1]) * n[1];
    return [pts[0], pts[1], f.from([b[0] + n[0] * h, b[1] + n[1] * h]).map(round7), f.from([n[0] * h, n[1] * h]).map(round7)];
  }

  // ---- Drawing ----------------------------------------------------------------------------------------------------
  function aim(s, e) { const pts = sketch?.pts || []; let p = null; const snap = snapTo(s, null, e.altKey); p = snap || unscreen(s); if (e.shiftKey && !snap) p = squared(p, pts); return { p, snap }; }
  function finish() {
    if (!sketch) return;
    const { pts } = sketch, clean = pts.filter((p, i) => !i || !same(p, pts[i - 1]));
    if (tool === 'line') { if (clean.length < 2) return; sketch = null; on.draw({ type: 'LineString', coordinates: clean }); }
    else if (tool === 'poly') { if (clean.length > 1 && same(clean[0], clean.at(-1))) clean.pop(); if (clean.length < 3) { on.status('A shape needs three corners.'); return; } sketch = null; on.draw({ type: 'Polygon', coordinates: [closeRing(clean)] }); }
    queue();
  }
  function place(s, e) {
    const { p } = aim(s, e);
    if (tool === 'point') { on.draw({ type: 'Point', coordinates: p }); return; }
    sketch ||= { pts: [] };
    const first = sketch.pts[0];
    if (tool === 'poly' && sketch.pts.length > 2) { const f = screen(first); if (Math.hypot(f[0] - s[0], f[1] - s[1]) < SNAP) { finish(); return; } }
    if (sketch.pts.length && same(sketch.pts.at(-1), p)) return;
    sketch.pts.push(p);
    if (tool === 'rect' && sketch.pts.length === 3) { const r = rectangle(sketch.pts); if (!r || distance(r[1], r[2]) < .05) { sketch.pts.pop(); return; } sketch = null; on.draw({ type: 'Polygon', coordinates: [closeRing(r)] }); }
    say(); queue();
  }
  function say() {
    const n = sketch?.pts.length || 0;
    on.status(tool === 'rect' ? ['Click one corner.', 'Click the end of that side.', 'Click for the depth.'][n] : tool === 'poly' ? (n < 3 ? 'Click each corner. Shift keeps it square, Alt turns snapping off.' : 'Click the first corner or press Enter to finish.') : tool === 'line' ? (n < 2 ? 'Click each point of the line.' : 'Press Enter to finish.') : tool === 'point' ? 'Click where it is.' : '');
  }

  // ---- Pointer ------------------------------------------------------------------------------------------------------
  const at = e => { const r = host.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const ours = e => e.target === host || tiles.contains(e.target) || art.contains(e.target);
  function down(e) {
    if (!ours(e) || e.button === 2) return;
    host.focus({ preventScroll: true }); e.preventDefault();
    const s = at(e); pointers.set(e.pointerId, s); host.setPointerCapture?.(e.pointerId);
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; drag = { kind: 'pinch', d: Math.hypot(a[0] - b[0], a[1] - b[1]), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], z: view.z }; queue(); return; }
    const pan = { kind: 'pan', s, x: view.x, y: view.y, moved: false };
    if (e.button === 1 || spaceDown || tool === 'hand') { drag = pan; return; }
    if (tool !== 'select') { drag = { ...pan, tap: true }; return; }
    const it = single();
    if (it && it.geom.type !== 'Point') {
      const reach = e.pointerType === 'touch' ? 16 : 9, close = p => { const q = screen(p); return Math.hypot(q[0] - s[0], q[1] - s[1]); };
      const c = corners(it.geom).map(x => ({ ...x, d: close(x.p) })).filter(x => x.d < reach).sort((a, b) => a.d - b.d)[0];
      if (c) { vertex = { run: c.run, i: c.i }; drag = { kind: 'vertex', it, s, geom: it.geom, preview: new Map(), moved: false }; queue(); return; }
      let mid = null; runsOf(it.geom).forEach((r, run) => { for (let i = 0; i + 1 < r.length; i++) { const p = screen(r[i]), q = screen(r[i + 1]); if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 28 && Math.hypot((p[0] + q[0]) / 2 - s[0], (p[1] + q[1]) / 2 - s[1]) < reach) mid = { run, i: i + 1 }; } });
      if (mid) { const p = unscreen(s); vertex = mid; drag = { kind: 'vertex', it, s, geom: editRun(it.geom, mid.run, r => [...r.slice(0, mid.i), p, ...r.slice(mid.i)]), preview: new Map(), moved: false }; queue(); return; }
    }
    const hit = pick(s), held = hit && chosen.has(hit.id);
    drag = held && !hit.locked ? { kind: 'move', s, hit, preview: new Map(), moved: false, add: e.shiftKey } : { ...pan, hit, click: true, add: e.shiftKey || e.metaKey || e.ctrlKey };
  }
  function editRun(g, run, fn) {
    let k = -1; const each = r => (++k === run ? fn(r) : r);
    if (g.type === 'LineString') return { type: g.type, coordinates: each(g.coordinates) };
    const ring = r => { if (++k !== run) return r; const open = fn(r.slice(0, -1)); return [...open, open[0]]; };
    return g.type === 'Polygon' ? { type: g.type, coordinates: g.coordinates.map(ring) } : { type: g.type, coordinates: g.coordinates.map(p => p.map(ring)) };
  }
  function move(e) {
    const s = at(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, s);
    on.cursor?.(unscreen(s));
    if (drag?.kind === 'pinch' && pointers.size === 2) {
      const [a, b] = [...pointers.values()], mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      view.x -= (mid[0] - drag.mid[0]) / scale(); view.y -= (mid[1] - drag.mid[1]) / scale(); drag.mid = mid;
      zoomTo(drag.z + Math.log2(Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])) / Math.max(1, drag.d)), mid); return;
    }
    if (!drag) {
      if (sketch || ['rect', 'poly', 'line', 'point'].includes(tool)) { const a = aim(s, e); if (sketch) { sketch.at = a.p; sketch.snap = a.snap; } else if (a.snap) { layers.edit.replaceChildren(svg('circle', { class: 'snap', cx: screen(a.snap)[0], cy: screen(a.snap)[1], r: 7 })); return; } queue(); return; }
      if (tool === 'select' && e.pointerType === 'mouse') { const id = pick(s)?.id || null; if (id !== hover) { hover = id; host.classList.toggle('over', !!id); queue(); } }
      return;
    }
    const dx = s[0] - drag.s[0], dy = s[1] - drag.s[1];
    if (!drag.moved && Math.hypot(dx, dy) < (e.pointerType === 'touch' ? 8 : 4)) return;
    drag.moved = true;
    if (drag.kind === 'pan') { view.x = drag.x - dx / scale(); view.y = drag.y - dy / scale(); moved(); return; }
    if (drag.kind === 'move') { const a = unscreen(drag.s), b = unscreen(s), d = [b[0] - a[0], b[1] - a[1]]; drag.by = d; for (const it of items) if (chosen.has(it.id) && !it.ghost && !it.locked) drag.preview.set(it.id, mapGeometry(it.geom, p => [round7(p[0] + d[0]), round7(p[1] + d[1])])); }
    if (drag.kind === 'vertex') { drag.snap = snapTo(s, drag.it.id, e.altKey); const p = drag.snap || unscreen(s); drag.preview.set(drag.it.id, editRun(drag.geom, vertex.run, r => r.map((q, i) => (i === vertex.i ? p : q)))); }
    queue();
  }
  function up(e) {
    pointers.delete(e.pointerId);
    const d = drag, s = at(e); if (!d) return;
    if (d.kind === 'pinch') { drag = null; const left = [...pointers.values()][0]; if (left) drag = { kind: 'pan', s: left, x: view.x, y: view.y, moved: true }; return; }
    drag = null;
    if (e.type === 'pointercancel') { queue(); return; }
    if (d.kind === 'pan' && !d.moved) { if (d.tap) place(s, e); else if (d.click) { vertex = null; on.select(d.hit?.id || null, d.add); } }
    if (d.kind === 'move') { if (d.moved && d.by) on.move([...d.preview.keys()], ...d.by); else if (d.add) on.select(d.hit.id, true); else if (chosen.size > 1) on.select(d.hit.id, false); else { const under = pick(s); if (under && under.id !== d.hit.id) on.select(under.id, false); else { vertex = null; queue(); } } }
    if (d.kind === 'vertex' && d.moved) on.reshape(d.it.id, d.preview.get(d.it.id));
    queue();
  }
  function zoomTo(z, s = [size[0] / 2, size[1] / 2]) {
    const before = [view.x + (s[0] - size[0] / 2) / scale(), view.y + (s[1] - size[1] / 2) / scale()];
    view.z = clamp(z, MIN, MAX); view.x = before[0] - (s[0] - size[0] / 2) / scale(); view.y = before[1] - (s[1] - size[1] / 2) / scale(); moved();
  }
  function moved() { view.y = clamp(view.y, 0, 1); on.view(view); queue(); }
  function wheel(e) { if (!host.contains(e.target) || e.target.closest('.smap-ui')) return; e.preventDefault(); zoomTo(view.z - clamp(e.deltaY * (e.deltaMode ? 20 : 1), -120, 120) / (e.ctrlKey ? 60 : 240), at(e)); }

  function dropVertex() {
    const it = single(); if (!it || !vertex) return false;
    const g = it.geom, ring = polygonsOf(g).length > 0, n = runsOf(g)[vertex.run].length - (ring ? 1 : 0);
    if (n <= (ring ? 3 : 2)) { on.status(ring ? 'A shape needs three corners.' : 'A line needs two points.'); return true; }
    const v = vertex; vertex = null; on.reshape(it.id, editRun(g, v.run, r => r.filter((_, i) => i !== v.i))); return true;
  }
  const DIR = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
  function key(e) {
    if (e.target !== host || e.metaKey || e.ctrlKey) return;
    const k = e.key;
    if (k === ' ') { spaceDown = true; host.classList.add('panning'); }
    else if (k === 'Enter' && sketch) finish();
    else if (k === 'Escape') { if (sketch) { sketch = null; say(); queue(); } else if (vertex) { vertex = null; queue(); } else if (tool !== 'select') on.tool('select'); else on.select(null); }
    else if ((k === 'Backspace' || k === 'Delete') && sketch) { sketch.pts.pop(); if (!sketch.pts.length) sketch = null; say(); queue(); }
    else if (k === 'Backspace' || k === 'Delete') { if (!dropVertex() && chosen.size) on.remove(); }
    else if (DIR[k]) { const [x, y] = DIR[k]; if (chosen.size && tool === 'select') on.nudge(x * (e.shiftKey ? 1 : .1), y * (e.shiftKey ? 1 : .1)); else { view.x += x * 80 / scale(); view.y -= y * 80 / scale(); moved(); } }
    else if (k === '+' || k === '=') zoomTo(view.z + .5); else if (k === '-') zoomTo(view.z - .5);
    else return;
    e.preventDefault();
  }
  const keyUp = e => { if (e.key === ' ') { spaceDown = false; host.classList.remove('panning'); } };
  const calm = e => { if (!e.target.closest?.('.smap-ui')) e.stopPropagation(); }; // the shell's pull-to-refresh would otherwise read a pan as a pull
  const stop = [
    ['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['wheel', wheel, { passive: false }], ['keydown', key], ['keyup', keyUp], ['blur', () => { spaceDown = false; host.classList.remove('panning'); }],
    ['touchstart', calm, { passive: true }], ['touchmove', calm, { passive: true }], ['dblclick', e => { if (ours(e) && sketch) finish(); }], ['pointerleave', () => { if (hover) { hover = null; queue(); } }],
  ].map(([t, fn, o]) => { host.addEventListener(t, fn, o); return () => host.removeEventListener(t, fn, o); });
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { const s = [host.clientWidth, host.clientHeight]; if (s[0] && s[1] && (s[0] !== size[0] || s[1] !== size[1])) { size = s; queue(); } }) : null;
  watch?.observe(host);
  queue();

  return {
    draw(list, ids) { const was = [...chosen].join(); items = list; chosen = new Set(ids); if ([...chosen].join() !== was) vertex = null; const it = single(); if (vertex && (!it || !(runsOf(it.geom)[vertex.run]?.length > vertex.i))) vertex = null; queue(); },
    setTool(t) { tool = t; sketch = null; vertex = null; host.dataset.tool = t; say(); queue(); },
    /** The drawing over its basemap, or the floor as the apps show it. Editing is the same in both. */
    setPreview(p) { preview = !!p; host.dataset.look = preview ? 'preview' : 'plan'; queue(); },
    setBasemap(b) { basemap = Object.hasOwn(BASEMAPS, b) ? b : 'none'; host.dataset.base = basemap; queue(); },
    zoom: by => zoomTo(view.z + by),
    centre: () => fromWorld([view.x, view.y]).map(round7),
    metresPerPx, flush() { if (dirty) cancelAnimationFrame(dirty); paint(); },
    /** Shows a box, in the part of the map no panel covers. */
    fit(b, max = 20.5) {
      const p = toWorld([b[0], b[3]]), q = toWorld([b[2], b[1]]), w = Math.max(q[0] - p[0], 1e-9), h = Math.max(q[1] - p[1], 1e-9);
      view.x = (p[0] + q[0]) / 2; view.y = (p[1] + q[1]) / 2; view.z = clamp(Math.min(Math.log2(size[0] * .84 / 256 / w), Math.log2(size[1] * .78 / 256 / h)), MIN, max); moved();
    },
    sees(g) { const b = bboxOf(g), [x0, y0] = screen([b[0], b[3]]), [x1, y1] = screen([b[2], b[1]]); return x1 > 0 && y1 > 0 && x0 < size[0] && y0 < size[1] && Math.max(x1 - x0, y1 - y0) < size[0] * 3; },
    destroy() { gone = true; if (dirty) cancelAnimationFrame(dirty); watch?.disconnect(); stop.forEach(f => f()); tiles.remove(); art.remove(); },
  };
}
