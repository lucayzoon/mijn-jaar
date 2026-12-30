// Speelt losse originelen achter elkaar af als één film. Er wordt niets gerenderd.
import * as db from './db.js';
import { drawOverlay, fmtDate } from './overlay.js';
import { icon, clock, esc } from './ui.js';

export class Film {
  constructor(root, clips, S, startAt = 0, onclose) {
    Object.assign(this, { root, S, onclose }); this.items = []; let t = 0;
    for (const c of clips) { const len = c.out - c.in; this.items.push({ c, t, len }); t += len; }
    this.total = t; this.cur = -1; this.token = 0; this.playing = false;
    root.innerHTML = `<div class="stage"><div class="screen"><canvas class="blur" width="32" height="18"></canvas><video playsinline webkit-playsinline preload="auto"></video><video playsinline webkit-playsinline preload="auto"></video><canvas class="ov"></canvas></div>
      <div class="hud"><div class="row"><button class="round" data-a="x" aria-label="Sluiten">${icon.x}</button><div style="text-align:center"><b class="d"></b><div class="small n" style="opacity:.7"></div></div><button class="round" data-a="turn" aria-label="Beeld draaien">${icon.turn}</button></div>
      <div class="mid"><button class="round" data-a="prev" aria-label="Vorig fragment">${icon.prev}</button><button class="round play" data-a="play" aria-label="Afspelen of pauzeren"></button><button class="round" data-a="next" aria-label="Volgend fragment">${icon.next}</button></div>
      <div><input type="range" min="0" max="${this.total}" step="0.05" value="0" aria-label="Positie in de film"><div class="row small num"><span class="t"></span><label style="position:relative">Ga naar datum<input type="date" style="position:absolute;inset:-10px;opacity:0;width:calc(100% + 20px)"></label><span>${clock(this.total)}</span></div></div></div></div>`;
    root.hidden = false;
    const q = s => root.querySelector(s); this.q = q; this.v = [...root.querySelectorAll('video')]; this.a = 0; this.ov = q('.ov'); this.bg = q('.blur');
    this.v.forEach(v => { v.addEventListener('ended', () => v === this.v[this.a] && this.step(1)); v.addEventListener('error', () => v === this.v[this.a] && v.src && this.playing && this.step(1)); });
    q('.stage').onclick = e => { const b = e.target.closest('[data-a]'); if (b) this.act(b.dataset.a); else if (!e.target.closest('input,label')) this.hud(q('.hud').classList.contains('off')); };
    const r = q('input[type=range]');
    r.oninput = () => { this.scrub = true; this.label(+r.value); clearTimeout(this.st); this.st = setTimeout(() => this.seek(+r.value), 90); };
    r.onchange = () => { clearTimeout(this.st); this.seek(+r.value).then(() => this.scrub = false); };
    q('input[type=date]').onchange = e => { const d = e.target.value; if (!d) return; const i = this.items.find(i => i.c.wall.slice(0, 10) >= d) || this.items.at(-1); this.seek(i.t); };
    this.size = () => { const s = q('.stage'), W = s.clientWidth, H = s.clientHeight, w = Math.min(W, H * 16 / 9), scr = q('.screen'); scr.style.width = w + 'px'; scr.style.height = w * 9 / 16 + 'px'; const k = Math.min(3, devicePixelRatio || 1); this.ov.width = w * k; this.ov.height = w * k * 9 / 16; this.draw(); };
    addEventListener('resize', this.size); this.size();
    // iOS staat geluid pas toe na een tik: ontgrendel beide spelers binnen deze tik.
    this.v.forEach(v => v.play().catch(() => { }));
    this.playing = true; this.seek(startAt); this.hud(true); this.loop();
  }
  async load(k, i, at) {
    const v = this.v[k], it = this.items[i]; if (!it) return false;
    if (v.dataset.i !== String(i)) {
      const old = v.src; v.dataset.i = i; let f;
      try { f = await db.file('clips', it.c.file); } catch { return false; }
      if (v.dataset.i !== String(i)) return false;
      v.src = URL.createObjectURL(f); if (old.startsWith('blob:')) URL.revokeObjectURL(old);
      const fit = it.c.fit || this.S.fit; v.style.objectFit = fit === 'vul' ? 'cover' : 'contain'; v.style.objectPosition = `50% ${it.c.pos * 100}%`;
    }
    v.pause(); if (v.readyState < 1) await new Promise(r => { v.onloadedmetadata = r; setTimeout(r, 4000); });
    if (Math.abs(v.currentTime - at) > .01) v.currentTime = at; return true;
  }
  async seek(t) {
    t = Math.max(0, Math.min(this.total - .05, t)); let i = this.items.findIndex(x => t < x.t + x.len); if (i < 0) i = this.items.length - 1;
    const my = ++this.token, it = this.items[i], k = this.v[this.a].dataset.i === String(i) ? this.a : 1 - this.a;
    const ok = await this.load(k, i, it.c.in + t - it.t); if (my !== this.token) return;
    if (!ok) { if (i + 1 < this.items.length) return this.seek(it.t + it.len); return this.pause(); }
    await this.show(k, i, my);
  }
  async show(k, i, my) {
    const v = this.v[k], old = this.v[1 - k];
    if (k !== this.a) old.pause();
    if (this.playing) await v.play().catch(() => { this.playing = false; });
    else if (v.readyState < 2) await new Promise(r => { v.onloadeddata = r; setTimeout(r, 1500); });
    if (my !== this.token) return;
    // Pas wisselen als het nieuwe beeld er staat; het oude beeld blijft tot dan zichtbaar.
    v.classList.add('on'); old.classList.remove('on');
    this.a = k; this.cur = i; this.swapping = false; this.draw(); this.icons(); this.load(1 - k, i + 1, this.items[i + 1]?.c.in ?? 0);
  }
  async step(d) {
    if (this.swapping) return; const i = this.cur + d;
    if (i >= this.items.length) { this.pause(); this.hud(true); return; }
    if (i < 0) return this.seek(0);
    this.swapping = true;
    if (d === 1 && this.v[1 - this.a].dataset.i === String(i) && this.v[1 - this.a].readyState >= 2) return this.show(1 - this.a, i, ++this.token);
    this.swapping = false; return this.seek(this.items[i].t);
  }
  pos() { const it = this.items[this.cur]; return it ? it.t + Math.max(0, Math.min(it.len, this.v[this.a].currentTime - it.c.in)) : 0; }
  loop() {
    if (this.dead) return; requestAnimationFrame(() => this.loop());
    const it = this.items[this.cur]; if (!it) return; const v = this.v[this.a];
    if (this.playing && v.currentTime >= it.c.out - .02) this.step(1);
    if (!this.scrub) this.label(this.pos());
    if (this.S.duur === '3s') this.ov.style.opacity = this.playing ? Math.max(0, Math.min(1, (3 - (v.currentTime - it.c.in)) / .4)) : 1;
    const n = performance.now();
    if ((it.c.fit || this.S.fit) === 'vaag' && Math.abs(it.c.w / it.c.h - 16 / 9) > .02) { this.bg.hidden = false; if (n - (this.bt || 0) > 160 && v.readyState >= 2) { this.bt = n; const s = 32 / it.c.w, h = it.c.h * s; try { this.bg.getContext('2d').drawImage(v, 0, (18 - h) / 2, 32, h); } catch { } } } else this.bg.hidden = true;
  }
  label(t) {
    const it = this.items.find(x => t < x.t + x.len) || this.items.at(-1), q = this.q, r = q('input[type=range]');
    if (!this.scrub) r.value = t; r.style.setProperty('--p', t / this.total * 100 + '%');
    q('.t').textContent = clock(t); q('.d').textContent = fmtDate(it.c.wall); q('.n').textContent = [it.c.wall.slice(11, 16), it.c.place, it.c.note].filter(Boolean).join(' · ');
  }
  draw() { const c = this.items[this.cur]?.c, x = this.ov.getContext('2d'); x.clearRect(0, 0, this.ov.width, this.ov.height); if (c) drawOverlay(x, this.ov.width, this.ov.height, c, this.S); }
  icons() { this.q('.play').innerHTML = this.playing ? icon.pause : icon.play; }
  pause() { this.playing = false; this.v[this.a].pause(); this.icons(); }
  act(a) {
    if (a === 'x') return this.close();
    if (a === 'turn') { this.q('.stage').classList.toggle('turn'); this.size(); }
    if (a === 'next') this.step(1);
    if (a === 'prev') this.pos() - this.items[this.cur].t > 1.5 ? this.seek(this.items[this.cur].t) : this.step(-1);
    if (a === 'play') { if (this.playing) this.pause(); else { this.playing = true; if (this.pos() >= this.total - .1) this.seek(0); else this.v[this.a].play(); this.icons(); } }
    this.hud(true);
  }
  hud(on) { this.q('.hud').classList.toggle('off', !on); clearTimeout(this.ht); if (on) this.ht = setTimeout(() => this.playing && !this.scrub && !this.dead && this.q('.hud').classList.add('off'), 3200); }
  close() { this.dead = true; this.token++; removeEventListener('resize', this.size); this.v.forEach(v => { v.pause(); const s = v.src; v.removeAttribute('src'); v.load(); if (s) URL.revokeObjectURL(s); }); this.root.hidden = true; this.root.innerHTML = ''; this.onclose?.(); }
}
