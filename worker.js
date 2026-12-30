// Zwaar werk buiten het scherm om: importeren, miniaturen en de film samenstellen.
import { demux, SampleReader, buildMoov, FTYP, MDAT_HEADER, mdatHeader } from './mp4.js';
import * as db from './db.js';

const RATE = 48000;
const tick = () => new Promise(r => setTimeout(r, 2));
const pad = n => String(n).padStart(2, '0');
const wallOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

export function readDate(m, file) {
  const raw = m.meta['com.apple.quicktime.creationdate'];
  const x = raw && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?(Z|[+-]\d\d:?\d\d)?/.exec(raw);
  if (x) {
    if (x[2] && x[2] !== 'Z') { const z = x[2].includes(':') ? x[2] : x[2].slice(0, 3) + ':' + x[2].slice(3); return { wall: x[1], utc: Date.parse(x[1] + z), source: 'camera' }; }
    const utc = Date.parse(x[1] + (x[2] || '')); return { wall: wallOf(utc), utc, source: 'camera' };
  }
  if (m.created) return { wall: wallOf(m.created), utc: m.created, source: 'video' };
  return { wall: wallOf(file.lastModified), utc: file.lastModified, source: 'bestand' };
}

function paint(ctx, frame, rot, W, H, mode, pos) {
  const fw = frame.displayWidth, fh = frame.displayHeight, side = rot === 90 || rot === 270;
  const w = side ? fh : fw, h = side ? fw : fh;
  const put = (s, dx, dy) => { ctx.save(); ctx.translate(dx + w * s / 2, dy + h * s / 2); ctx.rotate(rot * Math.PI / 180); ctx.drawImage(frame, -fw * s / 2, -fh * s / 2, fw * s, fh * s); ctx.restore(); };
  const fit = Math.min(W / w, H / h), fill = Math.max(W / w, H / h);
  if (mode === 'vul' || Math.abs(fit - fill) < 0.004) return put(fill, (W - w * fill) / 2, (H - h * fill) * pos);
  if (mode === 'vaag') {
    // ctx.filter bestaat niet in Safari; sterk verkleinen en vergroten geeft dezelfde zachte achtergrond.
    const t = paint.tiny ??= new OffscreenCanvas(24, 14), c = t.getContext('2d');
    paint(c, frame, rot, 24, 14, 'vul', .5); c.fillStyle = 'rgba(0,0,0,.35)'; c.fillRect(0, 0, 24, 14);
    ctx.imageSmoothingQuality = 'high'; ctx.drawImage(t, 1, 1, 22, 12, 0, 0, W, H);
  } else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
  put(fit, (W - w * fit) / 2, (H - h * fit) / 2);
}

// Levert beeldjes in volgorde, met maximaal een handvol tegelijk in het geheugen.
class Frames {
  constructor(blob, t, from) {
    this.t = t; this.r = new SampleReader(blob, t); this.q = []; this.done = false;
    let i = 0; for (let k = 0; k < t.n; k++) if (t.sync[k] && t.pts[k] <= from + 1e-4) i = k; this.i = i;
    this.dec = new VideoDecoder({ output: f => this.dead ? f.close() : this.q.push(f), error: e => this.err = e });
    this.dec.configure({ codec: t.codec, description: t.desc, codedWidth: t.width, codedHeight: t.height, hardwareAcceleration: 'no-preference' });
    this.run = this.feed();
  }
  async feed() {
    try {
      for (; this.i < this.t.n && !this.dead && !this.err; this.i++) {
        while ((this.q.length > 4 || this.dec.decodeQueueSize > 4) && !this.dead && !this.err) await tick();
        if (this.dead || this.err) return;
        this.dec.decode(new EncodedVideoChunk({ type: this.t.sync[this.i] ? 'key' : 'delta', timestamp: Math.round(this.t.pts[this.i] * 1e6), data: await this.r.get(this.i) }));
      }
      await this.dec.flush();
    } catch (e) { if (!this.dead) this.err ??= e; } finally { this.done = true; }
  }
  async at(sec) { // laatste beeldje op of vóór dit moment
    const us = sec * 1e6 + 1500;
    for (;;) {
      if (this.err) throw this.err;
      if (!this.cur && this.q.length) this.cur = this.q.shift();
      if (this.cur && this.q.length) { if (this.q[0].timestamp <= us) { this.cur.close(); this.cur = this.q.shift(); continue; } return this.cur; }
      if (this.done) { if (!this.cur) throw new Error('Geen beeld kunnen lezen'); return this.cur; }
      await tick();
    }
  }
  close() { this.dead = true; this.cur?.close(); this.q.forEach(f => f.close()); this.q = []; if (this.dec.state !== 'closed') this.dec.close(); }
}

function planar(d) {
  const n = d.numberOfFrames, c = d.numberOfChannels, out = [], f = d.format;
  if (f.endsWith('-planar')) for (let ch = 0; ch < Math.min(2, c); ch++) {
    if (f === 'f32-planar') { const b = new Float32Array(n); d.copyTo(b, { planeIndex: ch }); out.push(b); }
    else { const b = new Int16Array(n); d.copyTo(b, { planeIndex: ch, format: 's16-planar' }); out.push(Float32Array.from(b, x => x / 32768)); }
  } else {
    const isF = f === 'f32', b = isF ? new Float32Array(n * c) : new Int16Array(n * c); d.copyTo(b, isF ? { planeIndex: 0 } : { planeIndex: 0, format: 's16' });
    for (let ch = 0; ch < Math.min(2, c); ch++) { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = b[i * c + ch] / (isF ? 1 : 32768); out.push(o); }
  }
  if (out.length === 1) out.push(out[0]);
  return out;
}

// Geluid van een fragment als 48 kHz stereo; ontbrekend geluid is stilte.
class Pcm {
  constructor(blob, t, from, dur) {
    this.t = t; this.from = from; this.dur = dur; this.parts = []; this.end = -Infinity; if (!t) { this.done = true; return; }
    this.r = new SampleReader(blob, t, 256 << 10);
    let i = 0; while (i + 1 < t.n && t.pts[i + 1] <= from - .1) i++; this.i = i;
    this.dec = new AudioDecoder({ output: d => { this.add(d); d.close(); }, error: e => this.err = e });
    this.dec.configure({ codec: t.codec, sampleRate: t.rate, numberOfChannels: t.channels, ...(t.desc && { description: t.desc }) });
  }
  add(d) {
    const src = planar(d), n = d.numberOfFrames, r = d.sampleRate, ts = d.timestamp / 1e6 - this.from;
    if (this.srcPos === undefined || Math.abs(ts * r - this.srcPos) > r * .03) { this.srcPos = Math.round(ts * r); this.tail = null; }
    const p0 = this.srcPos; this.srcPos += n;
    if (r === RATE) { this.parts.push({ s: p0, n, ch: src }); this.end = p0 + n; return; }
    // herbemonsteren (kubisch), met 3 samples overlap voor een naadloze overgang
    const tail = this.tail || src.map(() => new Float32Array(3)), ext = src.map((c, k) => { const e = new Float32Array(n + 3); e.set(tail[k]); e.set(c, 3); return e; });
    this.tail = src.map(c => { const x = new Float32Array(3); for (let i = 0; i < 3; i++) x[i] = c[n - 3 + i] ?? 0; return x; });
    const q = r / RATE, s = Math.ceil((p0 - 2) / q), e = Math.ceil((p0 + n - 2) / q), ch = [new Float32Array(e - s), new Float32Array(e - s)];
    for (let i = s; i < e; i++) { const x = i * q - (p0 - 3), j = Math.floor(x), f = x - j; for (let k = 0; k < 2; k++) { const y = ext[k], a = y[j - 1] ?? 0, b = y[j], c = y[j + 1], g = y[j + 2] ?? c; ch[k][i - s] = b + .5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - g + f * (3 * (b - c) + g - a))); } }
    this.parts.push({ s, n: e - s, ch }); this.end = e;
  }
  async read(pos, len) {
    while (!this.done && this.end < pos + len) {
      if (this.err) throw this.err;
      if (this.i < this.t.n) {
        if (this.dec.decodeQueueSize > 8) { await tick(); continue; }
        this.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(this.t.pts[this.i] * 1e6), data: await this.r.get(this.i) })); this.i++;
      } else { await this.dec.flush(); this.done = true; }
    }
    if (this.err) throw this.err;
    const out = new Float32Array(len * 2), max = Math.round(this.dur * RATE), fade = 192;
    this.parts = this.parts.filter(p => p.s + p.n > pos);
    for (const p of this.parts) for (let i = Math.max(pos, p.s, 0), e = Math.min(pos + len, p.s + p.n, max); i < e; i++) {
      const g = Math.min(1, i / fade, (max - i) / fade); out[i - pos] = p.ch[0][i - p.s] * g; out[len + i - pos] = p.ch[1][i - p.s] * g;
    }
    return out;
  }
  close() { if (this.dec && this.dec.state !== 'closed') this.dec.close(); this.parts = []; }
}

async function audioSetup() {
  const o = { sampleRate: RATE, numberOfChannels: 2, bitrate: 256000 };
  for (const [codec, frame] of [['mp4a.40.2', 1024], ['opus', 960]])
    if ((await AudioEncoder.isConfigSupported({ codec, ...o }).catch(() => ({}))).supported) return { codec, frame, cfg: { codec, ...o } };
  throw new Error('Dit toestel kan geen AAC-geluid schrijven. iOS 26 of nieuwer is nodig.');
}
function audioEncoder(a, onPacket, onError) {
  const s = {}; s.enc = new AudioEncoder({ output: (c, m) => { if (m?.decoderConfig?.description) s.desc = new Uint8Array(m.decoderConfig.description.slice?.(0) ?? m.decoderConfig.description); const b = new Uint8Array(c.byteLength); c.copyTo(b); onPacket(b); }, error: onError });
  s.enc.configure(a.cfg);
  s.push = (pcm, n, idx) => { const d = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfChannels: 2, numberOfFrames: n, timestamp: Math.round(idx / RATE * 1e6), data: pcm }); s.enc.encode(d); d.close(); };
  return s;
}
// Meet de vertraging van de geluidscodec op dit toestel, zodat beeld en geluid over de hele film gelijk lopen.
async function measureDelay(a) {
  try {
    const pk = []; let err; const e = audioEncoder(a, b => pk.push(b), x => err = x), F = a.frame, at = 12000;
    for (let k = 0; k < 40; k++) { const p = new Float32Array(F * 2); for (let i = 0; i < F; i++) { const x = k * F + i - at; if (x >= 0 && x < 48) p[i] = p[F + i] = .8 * Math.sin(x / 48 * Math.PI); } e.push(p, F, k * F); }
    await e.enc.flush(); e.enc.close(); if (err) throw err;
    let pos = 0, best = 0, where = at; const dec = new AudioDecoder({ output: d => { const c = planar(d)[0]; c.forEach((v, i) => { if (Math.abs(v) > best) { best = Math.abs(v); where = pos + i; } }); pos += c.length; d.close(); }, error: x => err = x });
    dec.configure({ codec: a.codec, sampleRate: RATE, numberOfChannels: 2, ...(e.desc && a.codec !== 'opus' && { description: e.desc }) });
    pk.forEach((b, i) => dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(i * F / RATE * 1e6), data: b })));
    await dec.flush(); dec.close();
    const D = where - at - 24; return best > .2 && D >= 0 && D < 5000 ? D : (a.codec === 'opus' ? 312 : 2112);
  } catch { return a.codec === 'opus' ? 312 : 2112; }
}

async function videoSetup(w, h, fps) {
  const uhd = h > 1100, px = w * h * fps / (1920 * 1080 * 30);
  const list = uhd ? [['hvc1.1.6.L153.B0', 26e6 * px / 4], ['avc1.640033', 45e6 * px / 4], ['avc1.640034', 45e6 * px / 4]] : [['avc1.640028', 14e6 * px], ['avc1.64002a', 14e6 * px], ['avc1.4d002a', 14e6 * px]];
  for (const [codec, br] of list) {
    const cfg = { codec, width: w, height: h, framerate: fps, bitrate: Math.round(br), latencyMode: 'quality', ...(codec.startsWith('avc') ? { avc: { format: 'avc' } } : { hevc: { format: 'hevc' } }) };
    if ((await VideoEncoder.isConfigSupported(cfg).catch(() => ({}))).supported) return cfg;
  }
  throw new Error(uhd ? '4K-export wordt op dit toestel niet ondersteund. Kies 1080p.' : 'Dit toestel kan geen video schrijven.');
}

const plain = e => { const m = e?.message || String(e); return e?.name === 'QuotaExceededError' ? 'Opslag is vol. Maak ruimte vrij en hervat.' : e?.name === 'NotFoundError' ? 'Het videobestand ontbreekt. Voeg de video opnieuw toe.' : /config|codec|decod/i.test(m) ? 'Het beeldformaat van dit fragment kan op dit toestel niet worden gelezen.' : m; };
let stop = false; const waiting = new Map();
const overlayFor = i => new Promise(r => { waiting.set(i, r); postMessage({ t: 'overlay', i }); });

async function exportJob(id) {
  stop = false;
  const job = await db.get('jobs', id), { fps, w, h } = job, S = job.settings;
  if (!job.setup) { // eenmalig vastleggen, zodat hervatten exact hetzelfde formaat geeft
    const a = await audioSetup(), v = await videoSetup(w, h, fps);
    Object.assign(job, { setup: { a, v, delay: await measureDelay(a) }, next: 0, off: MDAT_HEADER, frames: 0, packets: 0 });
  }
  const { a, v, delay } = job.setup, F = a.frame, drop = Math.ceil(delay / F), lead = drop * F - delay;
  const fh = await (await (await db.dir('films')).getFileHandle(job.file, { create: true })).createSyncAccessHandle();
  const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d', { alpha: false });
  const totalFrames = job.clips.reduce((n, c) => n + Math.max(1, Math.round((c.out - c.in) * fps)), 0);
  const t0 = performance.now(), f0 = job.frames; let ok = false;
  try {
    if (job.next === 0) { fh.truncate(0); fh.write(FTYP, { at: 0 }); fh.write(mdatHeader(0), { at: FTYP.length }); }
    else fh.truncate(job.off);
    job.status = 'bezig'; job.error = null; await db.put('jobs', id, job);
    while (job.next < job.clips.length) {
      const ci = job.next, c = job.clips[ci], N = Math.max(1, Math.round((c.out - c.in) * fps));
      let off = job.off, src, pcm, venc, ae, err; const fail = e => err ??= e;
      const seg = { v: { sizes: [], keys: [], cts: [], desc: null }, a: { sizes: [], desc: null }, chunks: [] };
      const vq = [], aq = []; let got = 0;
      const A = job.frames / fps * RATE, p0 = Math.round(A / F), p1 = Math.round((job.frames + N) / fps * RATE / F), P = p1 - p0;
      const flushQ = (k, q) => { if (!q.length) return; const n = q.reduce((s, b) => s + b.length, 0), b = new Uint8Array(n); let o = 0; for (const x of q) { b.set(x, o); o += x.length; } if (fh.write(b, { at: off }) !== n) throw new Error('Opslag is vol'); seg.chunks.push({ k, off, n: q.length }); off += n; q.length = 0; };
      let bmp;
      try {
        const blob = await db.file('clips', c.file), m = await demux(blob);
        bmp = await overlayFor(ci);
        src = new Frames(blob, m.video, c.in); pcm = new Pcm(blob, m.audio, c.in, N / fps);
        venc = new VideoEncoder({ output: (ch, meta) => {
          if (meta?.decoderConfig?.description) { const d = meta.decoderConfig.description; seg.v.desc = new Uint8Array(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0)); }
          const b = new Uint8Array(ch.byteLength); ch.copyTo(b); vq.push(b); const i = seg.v.sizes.push(b.length) - 1;
          if (ch.type === 'key') seg.v.keys.push(i); seg.v.cts.push(Math.round(ch.timestamp * fps / 1e6) - i);
        }, error: fail }); venc.configure(v);
        ae = audioEncoder(a, b => { if (got >= drop && got < drop + P) { aq.push(b); seg.a.sizes.push(b.length); } got++; }, fail);
        const need = drop + P + 3; let fed = 0; const base = p0 * F - A - lead;
        const pump = async until => { while (fed < need && fed * F < until) { while (ae.enc.encodeQueueSize > 12 && !err) await tick(); ae.push(await pcm.read(Math.round(base) + fed * F, F), F, fed * F); fed++; } };
        for (let k = 0; k < N; k++) {
          if (stop) throw 'stop'; if (err) throw err;
          const t = k / fps; paint(ctx, await src.at(c.in + t), m.video.rotation, w, h, c.fit, c.pos);
          if (bmp) { const al = S.duur === '3s' ? Math.max(0, Math.min(1, (3 - t) / .4)) : 1; if (al) { ctx.globalAlpha = al; ctx.drawImage(bmp, 0, 0); ctx.globalAlpha = 1; } }
          while (venc.encodeQueueSize > 3 && !err) await tick();
          const f = new VideoFrame(canvas, { timestamp: Math.round(k * 1e6 / fps), duration: Math.round(1e6 / fps) });
          venc.encode(f, { keyFrame: k % (fps * 2) === 0 }); f.close();
          if (k % fps === fps - 1) { await pump((t + 1) * RATE); flushQ('v', vq); flushQ('a', aq); const dn = job.frames + k + 1; postMessage({ t: 'progress', id, done: dn, total: totalFrames, clip: ci, eta: (performance.now() - t0) / (dn - f0) * (totalFrames - dn) / 1000 }); }
        }
        await pump(Infinity); await venc.flush(); await ae.enc.flush(); if (err) throw err;
        flushQ('v', vq); flushQ('a', aq);
        if (seg.v.sizes.length !== N) throw new Error('Niet alle beelden zijn geschreven'); 
        seg.a.desc = ae.desc || new Uint8Array(0);
      } catch (e) { throw e === 'stop' ? e : Object.assign(e instanceof Error ? e : new Error(String(e)), { clip: ci }); }
      finally { src?.close(); pcm?.close(); bmp?.close(); if (venc?.state !== 'closed') venc?.close(); if (ae && ae.enc.state !== 'closed') ae.enc.close(); }
      // Tussenstand: pas na een volledig fragment, eerst naar schijf en dan administratie.
      fh.flush(); await db.put('segs', [id, ci], seg);
      job.next++; job.off = off; job.frames += N; job.packets += P; await db.put('jobs', id, job);
    }
    const moov = buildMoov(await db.all('segs', db.segRange(id)), { fps, w, h, aframe: F, vcodec: v.codec, acodec: a.codec, abitrate: a.cfg.bitrate });
    fh.write(moov, { at: job.off }); fh.write(mdatHeader(job.off - MDAT_HEADER), { at: FTYP.length }); fh.flush();
    job.size = job.off + moov.length; ok = true;
  } finally { fh.close(); }
  if (ok) { job.status = 'klaar'; job.finished = Date.now(); await db.put('jobs', id, job); await db.del('segs', db.segRange(id)); postMessage({ t: 'done', id }); }
}

async function thumb(blob, t) {
  const f = new Frames(blob, t, Math.min(.4, t.duration / 3));
  try { const fr = await f.at(Math.min(.4, t.duration / 3)), c = new OffscreenCanvas(640, 360); paint(c.getContext('2d'), fr, t.rotation, 640, 360, 'vul', .4); return await c.convertToBlob({ type: 'image/jpeg', quality: .78 }); }
  finally { f.close(); }
}

async function importFile(file, known) {
  const m = await demux(file), v = m.video; if (!v) throw new Error('Geen video gevonden');
  if (!v.codec) throw new Error(`Videoformaat ${v.type} wordt niet ondersteund (ProRes?). Film in HEVC of H.264.`);
  const date = readDate(m, file), fp = `${date.utc}|${v.duration.toFixed(1)}`;
  if (known.includes(fp)) return { dup: true };
  const id = crypto.randomUUID(), name = id + (/\.\w+$/.exec(file.name)?.[0] || '.mov').toLowerCase();
  const fh = await (await (await db.dir('clips')).getFileHandle(name, { create: true })).createSyncAccessHandle();
  try {
    for (let o = 0; o < file.size; o += 4 << 20) { const b = await file.slice(o, o + (4 << 20)).arrayBuffer(); if (fh.write(b, { at: o }) !== b.byteLength) throw new Error('Opslag is vol'); postMessage({ t: 'copy', done: o + b.byteLength, total: file.size }); }
    fh.flush(); if (fh.getSize() !== file.size) throw new Error('Kopie is niet compleet');
  } catch (e) { fh.close(); await db.unlink('clips', name); throw e?.name === 'QuotaExceededError' ? new Error('Opslag is vol') : e; }
  fh.close();
  let th = null, warn = null;
  try { th = await thumb(file, v); } catch (e) { warn = plain(e); }
  if (!m.audio && m.hasOtherAudio) warn = 'Het geluidsformaat van deze video kan niet worden geëxporteerd.';
  const loc = /^([+-][\d.]+)([+-][\d.]+)/.exec(m.meta['com.apple.quicktime.location.ISO6709'] || '');
  const side = v.rotation % 180 !== 0;
  return { clip: { id, file: name, name: file.name, size: file.size, fp, wall: date.wall, utc: date.utc, sort: date.utc, source: date.source, dur: v.duration, in: 0, out: v.duration,
    w: side ? v.height : v.width, h: side ? v.width : v.height, fps: Math.round(v.n / v.duration), hdr: !!v.hdr, codec: v.codec, lat: loc ? +loc[1] : null, lon: loc ? +loc[2] : null, place: '', note: '', off: false, fit: '', pos: .5, thumb: th, warn, added: Date.now() } };
}

// Echte proef op dit toestel: schrijft, codeert en meet, in plaats van alleen te vragen of iets kan.
async function check() {
  const out = [], t = async (name, f) => { try { out.push([name, true, await f() || '']); } catch (e) { out.push([name, false, e.message || String(e)]); } };
  await t('Opslag op de iPhone', async () => { const d = await db.dir('films'), h = await (await d.getFileHandle('proef', { create: true })).createSyncAccessHandle(); try { const b = new Uint8Array(1 << 20).fill(7); h.write(b, { at: 0 }); h.flush(); const c = new Uint8Array(1 << 20); h.read(c, { at: 0 }); if (c[999999] !== 7) throw new Error('Teruglezen mislukt'); } finally { h.close(); await d.removeEntry('proef'); } });
  const write = async (w, h) => { const cfg = await videoSetup(w, h, 30); let n = 0, err; const e = new VideoEncoder({ output: () => n++, error: x => err = x }); e.configure(cfg); const c = new OffscreenCanvas(w, h), x = c.getContext('2d'), t0 = performance.now(); for (let i = 0; i < 30; i++) { x.fillStyle = `hsl(${i * 12} 60% 50%)`; x.fillRect(0, 0, w, h); while (e.encodeQueueSize > 3 && !err) await tick(); const f = new VideoFrame(c, { timestamp: i * 33333, duration: 33333 }); e.encode(f, { keyFrame: !i }); f.close(); } await e.flush(); e.close(); if (err || n !== 30) throw err || new Error('Onvolledig'); return `${(1000 / (performance.now() - t0)).toFixed(1).replace('.', ',')}× snelheid`; };
  await t('Film schrijven in 1080p', () => write(1920, 1080));
  await t('Film schrijven in 4K', () => write(3840, 2160));
  await t('iPhone-video lezen (HEVC)', async () => { for (const codec of ['hvc1.1.6.L153.B0', 'hvc1.2.4.L153.B0']) if (!(await VideoDecoder.isConfigSupported({ codec })).supported) throw new Error('Niet ondersteund; film in H.264'); });
  await t('Geluid schrijven (AAC)', async () => { const a = await audioSetup(); if (a.codec === 'opus') throw new Error('Geen AAC; iOS 26 of nieuwer nodig'); return `correctie ${Math.round(await measureDelay(a) / 48)} ms`; });
  return out;
}

onmessage = async ({ data: q }) => {
  if (q.t === 'overlay') { waiting.get(q.i)?.(q.bmp); waiting.delete(q.i); return; }
  if (q.t === 'stop') { stop = true; return; }
  if (q.t === 'check') { postMessage({ t: 'checked', r: await check() }); return; }
  if (q.t === 'import') { try { postMessage({ t: 'imported', ...(await importFile(q.file, q.known)) }); } catch (e) { postMessage({ t: 'imported', error: plain(e) }); } return; }
  if (q.t === 'export') {
    try { await exportJob(q.id); } catch (e) {
      const job = await db.get('jobs', q.id);
      job.status = 'gepauzeerd'; job.error = e === 'stop' ? null : plain(e); job.errorClip = e?.clip ?? null;
      await db.put('jobs', q.id, job); postMessage({ t: 'paused', id: q.id, error: job.error });
    }
  }
};
