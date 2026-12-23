// The little of ZIP that Studio needs: write stored entries, read stored or deflated ones. No dependencies.
'use strict';
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ n >>> 1 : n >>> 1; return n >>> 0; });
export const crc32 = bytes => { let c = 0xFFFFFFFF; for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ c >>> 8; return (c ^ 0xFFFFFFFF) >>> 0; };

/** files: [{ name, text }]. Same input, same bytes (entries carry a fixed 1980 date). */
export function writeZip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let at = 0;
  const header = (sig, size, fill) => { const b = new Uint8Array(size), v = new DataView(b.buffer); v.setUint32(0, sig, true); fill(v); return b; };
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.text), crc = crc32(data), offset = at;
    const common = (v, o) => { v.setUint16(o, 20, true); v.setUint16(o + 2, 0x0800, true); v.setUint16(o + 8, 0x21, true); v.setUint32(o + 10, crc, true); v.setUint32(o + 14, data.length, true); v.setUint32(o + 18, data.length, true); v.setUint16(o + 22, name.length, true); };
    parts.push(header(0x04034b50, 30, v => common(v, 4)), name, data);
    central.push(header(0x02014b50, 46, v => { v.setUint16(4, 20, true); common(v, 6); v.setUint32(42, offset, true); }), name);
    at += 30 + name.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.length, 0);
  const all = [...parts, ...central, header(0x06054b50, 22, v => { v.setUint16(8, files.length, true); v.setUint16(10, files.length, true); v.setUint32(12, size, true); v.setUint32(16, at, true); })];
  const out = new Uint8Array(at + size + 22); let i = 0;
  for (const p of all) { out.set(p, i); i += p.length; }
  return out;
}

const LIMIT = 80e6; // unpacked bytes: a venue is a few MB, so more than this is a mistake or a zip bomb
/** Reads the entries whose name passes `want`: [{ name, text }]. */
export async function readZip(bytes, want = () => true) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), bad = why => new Error('This ZIP cannot be read: ' + why + '.');
  let end = bytes.length - 22;
  while (end >= 0 && end > bytes.length - 65558 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0 || v.getUint32(end, true) !== 0x06054b50) throw bad('it has no file list');
  const count = v.getUint16(end + 10, true), dec = new TextDecoder('utf-8', { fatal: true }), out = [];
  let at = v.getUint32(end + 16, true), total = 0;
  try {
    for (let i = 0; i < count; i++) {
      if (v.getUint32(at, true) !== 0x02014b50) throw bad('its file list is damaged');
      const flags = v.getUint16(at + 8, true), method = v.getUint16(at + 10, true), crc = v.getUint32(at + 16, true), packed = v.getUint32(at + 20, true), size = v.getUint32(at + 24, true), n = v.getUint16(at + 28, true), offset = v.getUint32(at + 42, true);
      const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + n));
      at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
      if (name.endsWith('/') || name.includes('__MACOSX/') || !want(name)) continue;
      if (flags & 1) throw bad('it is password protected');
      if (packed === 0xFFFFFFFF || size === 0xFFFFFFFF) throw bad('it uses ZIP64');
      if ((total += size) > LIMIT) throw bad('it is too large once unpacked');
      const start = offset + 30 + v.getUint16(offset + 26, true) + v.getUint16(offset + 28, true);
      let data = bytes.subarray(start, start + packed);
      if (method === 8) data = await inflate(data, size, bad); else if (method !== 0) throw bad('it uses an unknown compression');
      if (data.length !== size || crc32(data) !== crc) throw bad(`${name} is damaged`);
      out.push({ name, text: dec.decode(data).replace(/^\ufeff/, '') });
    }
  } catch (e) { throw e instanceof RangeError || e instanceof TypeError ? bad('it is cut short or not text') : e; }
  return out;
}
async function inflate(data, size, bad) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), out = new Uint8Array(size);
  let n = 0;
  for (;;) {
    const { done, value } = await stream.read().catch(() => { throw bad('its data is damaged'); });
    if (done) break;
    if (n + value.length > size) { stream.cancel().catch(() => {}); throw bad('a file is larger than it claims'); }
    out.set(value, n); n += value.length;
  }
  return out.subarray(0, n);
}
