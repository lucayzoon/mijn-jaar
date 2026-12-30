// MP4/MOV lezen en schrijven, zonder externe bibliotheken.
const td = new TextDecoder();
const fourcc = (d, o) => String.fromCharCode(d.getUint8(o), d.getUint8(o + 1), d.getUint8(o + 2), d.getUint8(o + 3));
const u64 = (d, o) => d.getUint32(o) * 4294967296 + d.getUint32(o + 4);

function* boxes(d, start, end) {
  let o = start;
  while (o + 8 <= end) {
    let size = d.getUint32(o), type = fourcc(d, o + 4), h = 8;
    if (size === 1) { size = u64(d, o + 8); h = 16; } else if (size === 0) size = end - o;
    if (size < h || o + size > end) return;
    yield { type, start: o + h, end: o + size };
    o += size;
  }
}
const kids = (d, b, skip = 0) => { const r = {}; for (const c of boxes(d, b.start + skip, b.end)) (r[c.type] ??= []).push(c); return r; };

async function readMoov(blob) {
  let o = 0, frag = false;
  while (o + 8 <= blob.size) {
    const d = new DataView(await blob.slice(o, o + 16).arrayBuffer());
    let size = d.getUint32(0); const type = fourcc(d, 4);
    if (size === 1) size = u64(d, 8); else if (size === 0) size = blob.size - o;
    if (type === 'moov') return new DataView(await blob.slice(o, o + size).arrayBuffer());
    if (type === 'moof') frag = true;
    if (size < 8) break;
    o += size;
  }
  throw new Error(frag ? 'Gefragmenteerde MP4 wordt niet ondersteund' : 'Geen geldige MOV- of MP4-video');
}

// Apple-metadata: moov/meta met keys + ilst
function appleMeta(d, moov) {
  const out = {};
  for (const m of [...(moov.meta || []), ...(moov.udta || []).flatMap(u => kids(d, u).meta || [])]) {
    // QuickTime-meta heeft geen versieveld, ISO-meta wel.
    const skip = fourcc(d, m.start + 4) === 'hdlr' ? 0 : 4;
    const k = kids(d, m, skip);
    if (!k.keys || !k.ilst) continue;
    const names = []; let o = k.keys[0].start + 8;
    for (let i = 0, n = d.getUint32(k.keys[0].start + 4); i < n; i++) {
      const s = d.getUint32(o); names.push(td.decode(new Uint8Array(d.buffer, o + 8, s - 8))); o += s;
    }
    o = k.ilst[0].start;
    while (o + 8 < k.ilst[0].end) {
      const s = d.getUint32(o), idx = d.getUint32(o + 4); if (s < 8) break;
      for (const b of boxes(d, o + 8, o + s)) if (b.type === 'data' && names[idx - 1])
        out[names[idx - 1]] = td.decode(new Uint8Array(d.buffer, b.start + 8, b.end - b.start - 8));
      o += s;
    }
  }
  return out;
}

const hex2 = v => v.toString(16).padStart(2, '0');
function hevcString(c) {
  const sp = ['', 'A', 'B', 'C'][c[1] >> 6], idc = c[1] & 31;
  let compat = ((c[2] << 24) | (c[3] << 16) | (c[4] << 8) | c[5]) >>> 0, rev = 0;
  for (let i = 0; i < 32; i++) { rev = ((rev << 1) | (compat & 1)) >>> 0; compat >>>= 1; }
  let s = `hvc1.${sp}${idc}.${rev.toString(16).toUpperCase()}.${c[1] & 32 ? 'H' : 'L'}${c[12]}`;
  let last = 11; while (last > 5 && !c[last]) last--;
  for (let i = 6; i <= last; i++) s += '.' + c[i].toString(16).toUpperCase();
  return s;
}
function parseEsds(u, o, end) {
  o += 4;
  const len = () => { let l = 0, b; do { b = u[o++]; l = (l << 7) | (b & 127); } while (b & 128); return l; };
  while (o < end) {
    const tag = u[o++], l = len();
    if (tag === 3) { const f = u[o + 2]; o += 3; if (f & 128) o += 2; if (f & 64) o += 1 + u[o]; if (f & 32) o += 2; }
    else if (tag === 4) o += 13;
    else if (tag === 5) return u.slice(o, o + l);
    else o += l;
  }
}

function parseTrack(d, trak, movieScale) {
  const u = new Uint8Array(d.buffer);
  const t = kids(d, trak), mdia = t.mdia && kids(d, t.mdia[0]); if (!mdia?.minf || !mdia.hdlr) return;
  const kind = fourcc(d, mdia.hdlr[0].start + 8);
  if (kind !== 'vide' && kind !== 'soun') return;
  const mh = mdia.mdhd[0].start, v1 = d.getUint8(mh) === 1;
  const scale = d.getUint32(mh + (v1 ? 20 : 12)), mediaDur = v1 ? u64(d, mh + 24) : d.getUint32(mh + 16);
  const stbl = kids(d, kids(d, mdia.minf[0]).stbl[0]);
  const tk = { kind, scale };
  // Bewerkingslijst: begin van het beeld/geluid en eventuele vertraging
  let mediaTime = 0, empty = 0, segDur = 0;
  const elst = t.edts && kids(d, t.edts[0]).elst?.[0];
  if (elst) {
    const ev = d.getUint8(elst.start), n = d.getUint32(elst.start + 4); let o = elst.start + 8;
    for (let i = 0; i < n; i++) {
      const sd = ev ? u64(d, o) : d.getUint32(o);
      const mt = ev ? (d.getInt32(o + 8) < 0 ? -1 : u64(d, o + 8)) : d.getInt32(o + 4);
      o += ev ? 20 : 12;
      if (mt === -1) empty += sd / movieScale; else { mediaTime = mt; segDur = sd / movieScale; break; }
    }
  }
  tk.duration = empty + (segDur || (mediaDur - mediaTime) / scale);
  // Beschrijving
  const e = stbl.stsd[0].start + 8, size = d.getUint32(e), type = fourcc(d, e + 4), end = e + size;
  tk.type = type;
  if (kind === 'vide') {
    tk.width = d.getUint16(e + 32); tk.height = d.getUint16(e + 34);
    const c = kids(d, { start: e + 86, end });
    if (c.avcC) { tk.desc = u.slice(c.avcC[0].start, c.avcC[0].end); tk.codec = 'avc1.' + hex2(tk.desc[1]) + hex2(tk.desc[2]) + hex2(tk.desc[3]); }
    else if (c.hvcC) { tk.desc = u.slice(c.hvcC[0].start, c.hvcC[0].end); tk.codec = hevcString(tk.desc); }
    if (c.colr) { const p = c.colr[0].start; const tr = d.getUint16(p + 6); tk.hdr = tr === 18 || tr === 16; }
    const m = t.tkhd[0].start + (d.getUint8(t.tkhd[0].start) ? 52 : 40);
    const a = d.getInt32(m), b = d.getInt32(m + 4);
    tk.rotation = ((Math.round(Math.atan2(b, a) * 180 / Math.PI) % 360) + 360) % 360;
  } else {
    const ver = d.getUint16(e + 16); tk.channels = d.getUint16(e + 24); tk.rate = d.getUint16(e + 32);
    const c = kids(d, { start: e + 36 + (ver === 1 ? 16 : ver === 2 ? 36 : 0), end });
    const es = c.esds?.[0] || (c.wave && kids(d, c.wave[0]).esds?.[0]);
    if (es) {
      tk.desc = parseEsds(u, es.start, es.end);
      if (tk.desc) {
        let aot = tk.desc[0] >> 3; if (aot === 31) aot = 32 + ((tk.desc[0] & 7) << 3 | tk.desc[1] >> 5);
        tk.codec = 'mp4a.40.' + aot;
        const fi = (tk.desc[0] & 7) << 1 | tk.desc[1] >> 7;
        if (fi < 13) { tk.rate = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350][fi]; tk.channels = (tk.desc[1] >> 3) & 15 || tk.channels; }
      }
    } else if (type === 'Opus') tk.codec = 'opus';
  }
  // Sampletabellen
  const sz = stbl.stsz[0].start, fixed = d.getUint32(sz + 4), n = d.getUint32(sz + 8);
  const sizes = new Uint32Array(n), offs = new Float64Array(n), pts = new Float64Array(n), sync = new Uint8Array(n);
  for (let i = 0; i < n; i++) sizes[i] = fixed || d.getUint32(sz + 12 + i * 4);
  const co = stbl.co64?.[0] || stbl.stco[0], wide = !!stbl.co64, nc = d.getUint32(co.start + 4);
  const sc = stbl.stsc[0].start, ns = d.getUint32(sc + 4); let s = 0, si = 0;
  for (let c = 1; c <= nc && s < n; c++) {
    while (si + 1 < ns && d.getUint32(sc + 8 + (si + 1) * 12) <= c) si++;
    let off = wide ? u64(d, co.start + 8 + (c - 1) * 8) : d.getUint32(co.start + 8 + (c - 1) * 4);
    for (let k = d.getUint32(sc + 12 + si * 12); k-- && s < n; s++) { offs[s] = off; off += sizes[s]; }
  }
  const shift = empty - mediaTime / scale;
  const tt = stbl.stts[0].start; let dts = 0; s = 0;
  for (let i = 0, m = d.getUint32(tt + 4); i < m; i++) for (let k = d.getUint32(tt + 8 + i * 8), dl = d.getUint32(tt + 12 + i * 8); k-- && s < n; s++) { pts[s] = dts; dts += dl; }
  if (stbl.ctts) { const ct = stbl.ctts[0].start; s = 0; for (let i = 0, m = d.getUint32(ct + 4); i < m; i++) for (let k = d.getUint32(ct + 8 + i * 8), of = d.getInt32(ct + 12 + i * 8); k-- && s < n; s++) pts[s] += of; }
  for (let i = 0; i < n; i++) pts[i] = pts[i] / scale + shift;
  if (stbl.stss) { const ss = stbl.stss[0].start; for (let i = 0, m = d.getUint32(ss + 4); i < m; i++) sync[d.getUint32(ss + 8 + i * 4) - 1] = 1; } else sync.fill(1);
  return Object.assign(tk, { n, sizes, offs, pts, sync });
}

export async function demux(blob) {
  const d = await readMoov(blob), moov = kids(d, { start: 8, end: d.byteLength });
  const mv = moov.mvhd[0].start, v1 = d.getUint8(mv) === 1;
  const scale = d.getUint32(mv + (v1 ? 20 : 12)), created = v1 ? u64(d, mv + 4) : d.getUint32(mv + 4);
  const tracks = moov.trak.map(t => { try { return parseTrack(d, t, scale); } catch { } }).filter(Boolean);
  const audios = tracks.filter(t => t.kind === 'soun');
  return {
    video: tracks.find(t => t.kind === 'vide' && t.n), audio: audios.find(t => t.codec && t.n),
    hasOtherAudio: audios.length > 0, meta: appleMeta(d, moov), created: created > 2082844800 ? (created - 2082844800) * 1000 : 0,
  };
}

// Leest samples in blokken zodat er nooit een heel bestand in het geheugen staat.
export class SampleReader {
  constructor(blob, track, block = 2 << 20) { this.b = blob; this.t = track; this.block = block; this.s = 0; this.e = 0; }
  async get(i) {
    const o = this.t.offs[i], z = this.t.sizes[i];
    if (o < this.s || o + z > this.e) {
      this.s = o; this.e = Math.min(this.b.size, o + Math.max(z, this.block));
      this.buf = new Uint8Array(await this.b.slice(this.s, this.e).arrayBuffer());
    }
    return this.buf.subarray(o - this.s, o - this.s + z);
  }
}

// ---------- schrijven ----------
const enc = new TextEncoder();
const be32 = v => [v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255];
const be16 = v => [v >> 8 & 255, v & 255];
const be64 = v => [...be32(Math.floor(v / 4294967296)), ...be32(v % 4294967296)];
function cat(parts) {
  const a = parts.map(p => typeof p === 'string' ? enc.encode(p) : p instanceof Uint8Array ? p : Uint8Array.from(p));
  const r = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { r.set(x, o); o += x.length; } return r;
}
const box = (type, ...p) => { const b = cat(p); return cat([be32(b.length + 8), type, b]); };
const full = (type, v, flags, ...p) => box(type, [v, flags >> 16 & 255, flags >> 8 & 255, flags & 255], ...p);
const table = (n, w, fill) => { const u = new Uint8Array(n * w), d = new DataView(u.buffer); for (let i = 0; i < n; i++) fill(d, i * w, i); return u; };
const zeros = n => new Uint8Array(n);
const MATRIX = cat([be32(65536), zeros(12), be32(65536), zeros(12), be32(0x40000000)]);

export const FTYP = cat([box('ftyp', 'mp42', be32(0), 'isommp42'), box('free')]);
export const MDAT_HEADER = FTYP.length + 16;
export const mdatHeader = len => cat([be32(1), 'mdat', be64(len + 16)]);

const descr = (tag, ...p) => { const b = cat(p); return cat([[tag, 0x80, 0x80, 0x80, b.length], b]); };
function videoEntry(kind, desc, w, h) {
  const [t, c] = kind.startsWith('hvc') || kind.startsWith('hev') ? ['hvc1', 'hvcC'] : ['avc1', 'avcC'];
  return box(t, zeros(6), be16(1), zeros(16), be16(w), be16(h), be32(0x480000), be32(0x480000), zeros(4), be16(1), zeros(32), be16(24), [255, 255],
    box(c, desc), box('colr', 'nclx', be16(1), be16(1), be16(1), [0]), box('pasp', be32(1), be32(1)));
}
function audioEntry(codec, desc, bitrate) {
  const head = [zeros(6), be16(1), zeros(8), be16(2), be16(16), zeros(4), be32(48000 * 65536)];
  if (codec === 'opus') return box('Opus', ...head, box('dOps', [0, 2], be16(0), be32(48000), be16(0), [0]));
  return box('mp4a', ...head, full('esds', 0, 0, descr(3, be16(0), [0],
    descr(4, [0x40, 0x15], [0, 0, 0], be32(bitrate), be32(bitrate), descr(5, desc)), descr(6, [2]))));
}

// segs: [{v:{sizes,keys,cts,desc}, a:{sizes,desc}, chunks:[{k:'v'|'a',off,n}]}] in filmvolgorde
export function buildMoov(segs, o) {
  const now = Math.floor((o.created || Date.now()) / 1000) + 2082844800, T = 1000;
  const vt = { sizes: [], keys: [], cts: [], descs: [], chunks: [] }, at = { sizes: [], descs: [], chunks: [] };
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const descIdx = (list, x) => { let i = list.findIndex(y => same(x, y)); if (i < 0) i = list.push(x) - 1; return i + 1; };
  for (const s of segs) {
    const vi = descIdx(vt.descs, s.v.desc), ai = s.a.sizes.length ? descIdx(at.descs, s.a.desc) : 0;
    for (const k of s.v.keys) vt.keys.push(vt.sizes.length + k + 1);
    for (const x of s.v.sizes) vt.sizes.push(x); for (const x of s.v.cts) vt.cts.push(x);
    for (const x of s.a.sizes) at.sizes.push(x);
    for (const c of s.chunks) (c.k === 'v' ? vt : at).chunks.push([c.off, c.n, c.k === 'v' ? vi : ai]);
  }
  const vd = vt.sizes.length / o.fps, ad = at.sizes.length * o.aframe / 48000, dur = Math.max(vd, ad);
  const common = (t, delta) => {
    const sc = []; t.chunks.forEach(([, n, di], i) => { const l = sc.at(-1); if (!l || l[1] !== n || l[2] !== di) sc.push([i + 1, n, di]); });
    return [full('stts', 0, 0, be32(1), be32(t.sizes.length), be32(delta)),
      full('stsc', 0, 0, be32(sc.length), table(sc.length, 12, (d, p, i) => sc[i].forEach((x, j) => d.setUint32(p + j * 4, x)))),
      full('stsz', 0, 0, be32(0), be32(t.sizes.length), table(t.sizes.length, 4, (d, p, i) => d.setUint32(p, t.sizes[i]))),
      full('co64', 0, 0, be32(t.chunks.length), table(t.chunks.length, 8, (d, p, i) => { d.setUint32(p, Math.floor(t.chunks[i][0] / 4294967296)); d.setUint32(p + 4, t.chunks[i][0] % 4294967296); }))];
  };
  const trak = (id, isV, d, scale, mdur, entries, tables) => box('trak',
    full('tkhd', 0, 3, be32(now), be32(now), be32(id), be32(0), be32(Math.round(d * T)), zeros(12), be16(isV ? 0 : 256), be16(0), MATRIX, be32(isV ? o.w * 65536 : 0), be32(isV ? o.h * 65536 : 0)),
    box('edts', full('elst', 0, 0, be32(1), be32(Math.round(d * T)), be32(0), be32(65536))),
    box('mdia', full('mdhd', 0, 0, be32(now), be32(now), be32(scale), be32(mdur), be16(0x55c4), be16(0)),
      full('hdlr', 0, 0, be32(0), isV ? 'vide' : 'soun', zeros(12), isV ? 'Beeld\0' : 'Geluid\0'),
      box('minf', isV ? full('vmhd', 0, 1, zeros(8)) : full('smhd', 0, 0, zeros(4)),
        box('dinf', full('dref', 0, 0, be32(1), full('url ', 0, 1))),
        box('stbl', full('stsd', 0, 0, be32(entries.length), ...entries), ...tables))));
  const vs = o.fps * 1000;
  const vTables = common(vt, 1000);
  vTables.push(full('stss', 0, 0, be32(vt.keys.length), table(vt.keys.length, 4, (d, p, i) => d.setUint32(p, vt.keys[i]))));
  if (vt.cts.some(x => x)) vTables.push(full('ctts', 1, 0, be32(vt.cts.length), table(vt.cts.length, 8, (d, p, i) => { d.setUint32(p, 1); d.setInt32(p + 4, vt.cts[i] * 1000); })));
  const traks = [trak(1, true, vd, vs, vt.sizes.length * 1000, vt.descs.map(x => videoEntry(o.vcodec, x, o.w, o.h)), vTables)];
  if (at.sizes.length) traks.push(trak(2, false, ad, 48000, at.sizes.length * o.aframe, at.descs.map(x => audioEntry(o.acodec, x, o.abitrate)), common(at, o.aframe)));
  return box('moov', full('mvhd', 0, 0, be32(now), be32(now), be32(T), be32(Math.round(dur * T)), be32(65536), be16(256), zeros(10), MATRIX, zeros(24), be32(3)), ...traks);
}
