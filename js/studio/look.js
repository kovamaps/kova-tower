// How a floor looks in the preview: flat fills, gate pills and round badges, as in the Kova apps' dark indoor maps.
// Rules only, no DOM: js/studio/map.js draws them and styles.css (.smap[data-look=preview]) has the colors.
'use strict';
import { polygonsOf, areaM2, distance } from './geo.js';

// Drawn on a 24 by 24 grid for this file. "solid" glyphs are filled, the others are strokes.
const two = 'M7.5 2.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM4.8 7.6h5.4v6.6H9.3V21H5.7v-6.8h-.9ZM16.5 2.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM15 7.6h3l2.3 8h-2V21h-3.6v-5.4h-2Z';
export const GLYPHS = {
  food: { d: 'M6 3.5v5a2.6 2.6 0 0 0 5.2 0v-5M8.6 3.5v17M17.5 20.5v-17c-2 1.7-3 5-3 9.5h3' },
  cup: { d: 'M5 8.5h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5ZM16 10h1.5a2.2 2.2 0 0 1 0 4.4H16M8.5 3v2.3M12.5 3v2.3' },
  glass: { d: 'M4.5 4.5h15L12 13ZM12 13v7M8 20h8' },
  bag: { solid: true, d: 'M8 8V7a4 4 0 0 1 8 0v1h3.2l-1 12.5H5.8L4.8 8Zm2 0h4V7a2 2 0 0 0-4 0Z' },
  book: { d: 'M12 6.5C10 5 7 4.6 4 4.6v13.6c3 0 6 .4 8 1.9 2-1.5 5-1.9 8-1.9V4.6c-3 0-6 .4-8 1.9ZM12 6.5v13.6' },
  health: { d: 'M12 5v14M5 12h14' },
  money: { d: 'M16 8c-.7-1.6-2.2-2.3-4-2.3-2.3 0-4 1.1-4 3s1.7 2.7 4 3.2 4 1.4 4 3.3-1.8 3.2-4 3.2c-2 0-3.5-.8-4.2-2.4M12 3v18' },
  info: { d: 'M12 11v8M12 5.4v.2' },
  people: { solid: true, d: two },
  man: { solid: true, d: 'M12 2a2.3 2.3 0 1 1 0 4.6A2.3 2.3 0 0 1 12 2ZM8.8 7.8h6.4v7.4h-1.1V22H9.9v-6.8H8.8Z' },
  woman: { solid: true, d: 'M12 2a2.3 2.3 0 1 1 0 4.6A2.3 2.3 0 0 1 12 2ZM10.3 7.8h3.4l2.8 8.7H14V22h-4v-5.5H7.5Z' },
  hand: { solid: true, d: 'M6 13V8a1.3 1.3 0 0 1 2.6 0v3h.5V4.8a1.3 1.3 0 0 1 2.6 0V11h.5V4a1.3 1.3 0 0 1 2.6 0v7h.5V6a1.3 1.3 0 0 1 2.6 0v8.4l1-1.3a1.3 1.3 0 0 1 2.1 1.5l-3.2 5.1a4 4 0 0 1-3.4 1.9H11a5 5 0 0 1-5-5Z' },
  case: { d: 'M4.5 8.5h15v11h-15ZM9 8.5V5h6v3.5' },
  desk: { d: 'M6 12.5l4 4 8-9' },
  car: { d: 'M4 16.5v-4.3l2.2-5.2h11.6l2.2 5.2v4.3ZM4.5 12h15M7 16.5v2.5M17 16.5v2.5' },
  bus: { d: 'M6 4h12v13H6ZM6 11.5h12M8.5 17v3M15.5 17v3' },
  train: { d: 'M7 4h10v12H7ZM7 10.5h10M9 16l-2.5 4.5M15 16l2.5 4.5' },
  park: { d: 'M8.5 20V4.5h4.7a4.4 4.4 0 0 1 0 8.8H8.5' },
  lift: { d: 'M4.5 10 8 5l3.5 5M12.5 14l3.5 5 3.5-5M8 5v14M16 5v14' },
  escalator: { d: 'M3.5 19H8l8.5-12h4' },
  stairs: { d: 'M4 19.5h4V15h4v-4.5h4V6h4' },
  dot: { solid: true, d: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z' },
};
// category: [badge color, glyph]. Everything with no line here (rooms, corridors, areas) gets no badge.
const BADGES = {
  restaurant: ['food', 'food'], fast_food: ['food', 'food'], cafe: ['food', 'cup'], bar: ['food', 'glass'], lounge: ['food', 'glass'], shop: ['shop', 'bag'], pharmacy: ['shop', 'health'],
  restroom: ['restroom', 'people'], restroom_male: ['restroom', 'man'], restroom_female: ['restroom', 'woman'], checkpoint: ['security', 'hand'],
  information: ['info', 'info'], bank: ['info', 'money'], atm: ['info', 'money'], amenity: ['info', 'dot'], checkin: ['info', 'desk'], baggage: ['info', 'case'],
  taxi: ['info', 'car'], pickup: ['info', 'car'], car_rental: ['info', 'car'], bus: ['info', 'bus'], rail: ['info', 'train'], parking: ['info', 'park'],
  elevator: ['info', 'lift'], escalator: ['info', 'escalator'], stairs: ['info', 'stairs'],
};
const MONEY = new Set(['bureau_de_change', 'money_transfer', 'payment_centre']), BOOKS = new Set(['books', 'newsagent']);
const FILLS = { corridor: 'hall', area: 'hall', gate: 'hall', baggage: 'hall', checkpoint: 'security', restroom: 'restroom', restroom_male: 'restroom', restroom_female: 'restroom', restricted: 'service', elevator: 'shaft', escalator: 'shaft', stairs: 'shaft' };
const RANK = { checkpoint: 6, gate: 5, restroom: 3, restroom_male: 3, restroom_female: 3, elevator: 1, escalator: 1, stairs: 1 };

/** A name on one line, or on two of about the same length. */
export function linesOf(name, max = 14, most = 22) {
  const cut = s => (s.length > most ? s.slice(0, most - 1).trimEnd() + '…' : s), words = name.trim().split(/\s+/);
  if (name.length <= max || words.length < 2) return [cut(words.join(' '))];
  let best = null;
  for (let i = 1; i < words.length; i++) { const a = words.slice(0, i).join(' '), b = words.slice(i).join(' '), n = Math.max(a.length, b.length); if (!best || n < best.n) best = { n, lines: [a, b] }; }
  return best.lines.map(cut);
}
/** How wide a shape is on average, in metres: a service strip is long and thin. */
const widthOf = g => { let area = 0, edge = 0; for (const [r] of polygonsOf(g)) { area += areaM2(r); for (let i = 0; i + 1 < r.length; i++) edge += distance(r[i], r[i + 1]); } return edge ? 2 * area / edge : 0; };
const STRIP = 3; // metres

/** What the preview draws for a feature: { fill, pill, badge, glyph, lines, center, rank }. */
export function lookOf(f) {
  const point = f.geom.type === 'Point', name = f.name.trim();
  if (f.type === 'outline') return { fill: 'terminal', rank: 0 }; // the venue is named by the button below the map
  if (f.type === 'line') return { fill: f.cat === 'wall' ? 'wall' : 'path', rank: 0 };
  const fill = !polygonsOf(f.geom).length ? '' : f.type !== 'connector' && !f.floors.length ? 'outside' : f.cat === 'restricted' && widthOf(f.geom) < STRIP ? 'strip' : FILLS[f.cat] || 'room', rank = RANK[f.cat] || (name ? 4 : 2);
  if (f.cat === 'gate') { const code = (f.ref || name).replace(/^gates?\s+/i, '').trim(); return { fill, pill: code.length > 9 ? code.slice(0, 8) + '…' : code, badge: 'gate', rank }; }
  let [badge, glyph] = BADGES[f.cat] || [];
  if (f.cat === 'amenity' && MONEY.has(f.sub)) glyph = 'money';
  if (f.cat === 'shop' && BOOKS.has(f.sub)) glyph = 'book';
  if (!badge) return { fill, rank: 0, ...(point ? { badge: 'info' } : {}), ...(name && !['corridor', 'area', 'restricted'].includes(f.cat) ? { center: name } : {}) };
  const lines = badge === 'restroom' || f.type === 'connector' ? [] : f.cat === 'checkpoint' && (!name || /^security( check(point)?)?$/i.test(name)) ? ['Security', 'Checkpoint'] : name ? linesOf(name) : [];
  return { fill, badge, glyph, lines, rank };
}
