import * as db from './db.js';
import { DEFAULTS, FONTS, FORMATS, MONTHS, dayNr, fmtDate, drawOverlay } from './overlay.js';
import { icon, clock, esc, bytes, today } from './ui.js';
import { Film } from './player.js';

const $ = s => document.querySelector(s), view = $('#view'), sheetEl = $('#sheet');
let clips = [], jobs = [], S, year = +today().slice(0, 4), tab = 'home', month = +today().slice(5, 7) - 1, film = null, running = null, pendingRec = false, importing = null, ex = null;
const LS = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { } } };

// ---------- gegevens ----------
const sorted = l => l.sort((a, b) => a.sort - b.sort || a.added - b.added);
const inYear = (y = year) => clips.filter(c => +c.wall.slice(0, 4) === y);
const inFilm = l => l.filter(c => !c.off);
const len = l => l.reduce((n, c) => n + c.out - c.in, 0);
const daysOf = l => new Set(l.map(c => c.wall.slice(0, 10)));
const yearDays = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365;
const save = c => db.put('clips', c.id, c);
const saveS = () => db.put('kv', 'settings', S);
const urls = new Map();
const th = c => { if (!c?.thumb) return ''; if (!urls.has(c.id)) urls.set(c.id, URL.createObjectURL(c.thumb)); return urls.get(c.id); };
const img = c => th(c) ? `<img src="${th(c)}" alt="" loading="lazy">` : '';
const cap = s => s[0].toUpperCase() + s.slice(1);
const nl = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const dayName = w => cap(fmtDate(w, 'dag'));
function toast(t, ms = 3600) { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), ms); }

// Eerder benoemde plek binnen 300 meter? Dan dezelfde naam, zonder dat locaties het toestel verlaten.
function guessPlace(c) {
  if (c.lat == null) return ''; let best = .3, name = '';
  for (const o of clips) if (o.place && o.lat != null) { const x = (o.lon - c.lon) * 111.3 * Math.cos(c.lat * Math.PI / 180), y = (o.lat - c.lat) * 111.3, d = Math.hypot(x, y); if (d < best) { best = d; name = o.place; } }
  return name;
}

// ---------- importeren ----------
let imp; const impWorker = () => imp ??= new Worker('worker.js', { type: 'module' });
const ask = (w, msg, type, on) => new Promise((ok, no) => { const h = ({ data }) => { if (data.t === type) { w.removeEventListener('message', h); ok(data); } else on?.(data); }; w.addEventListener('message', h); w.onerror = e => no(new Error(e.message || 'Fout in de app')); w.postMessage(msg); });
async function importFiles(files) {
  if (!files.length || importing) return;
  navigator.storage?.persist?.(); pendingRec = false; importing = { i: 0, n: files.length, p: 0 }; const lock = await wake(); render();
  let ok = 0, dup = 0; const bad = [], added = [], pend = await db.get('kv', 'backup') || {}; let last;
  for (const f of files) {
    importing.i++; importing.p = 0; showImport();
    try {
      const r = await ask(impWorker(), { t: 'import', file: f, known: clips.map(c => c.fp) }, 'imported', m => { importing.p = m.done / m.total; showImport(); });
      if (r.dup) dup++; else if (r.error) bad.push([f.name, r.error]);
      else { const c = r.clip; Object.assign(c, pend[c.fp] || {}); if (!c.place) c.place = guessPlace(c); await save(c); clips.push(c); ok++; last = c; added.push(c); if (c.warn) bad.push([f.name, c.warn]); if (c.source !== 'camera') bad.push([f.name, 'Geen camera-datum gevonden. Controleer de datum in de tijdlijn.']); }
    } catch (e) { bad.push([f.name, e.message]); }
  }
  sorted(clips); importing = null; lock?.release?.(); if (last && !added.some(c => +c.wall.slice(0, 4) === year)) year = +last.wall.slice(0, 4); render();
  if (bad.length) sheet(`<h2>Let op</h2><p class="soft">${nl(ok, 'moment', 'momenten')} toegevoegd${dup ? `, ${dup} stond${dup > 1 ? 'en' : ''} er al in` : ''}.</p><div class="list">${bad.map(([n, e]) => `<div style="display:block;padding:12px 0"><b>${esc(n)}</b><p class="soft small">${esc(e)}</p></div>`).join('')}</div>`);
  else toast(ok ? `${nl(ok, 'moment', 'momenten')} toegevoegd${dup ? `, ${dup} stond al in je dagboek` : ''}` : 'Deze video’s stonden al in je dagboek');
}
const showImport = () => { const e = $('#imp'); if (e && importing) { e.querySelector('b').textContent = `Video ${importing.i} van ${importing.n}`; e.querySelector('i').style.setProperty('--p', importing.p * 100 + '%'); } };
const wake = async () => { try { return await navigator.wakeLock.request('screen'); } catch { } };

// ---------- exporteren ----------
const PERIODS = { dag: 'Dag', week: 'Week', maand: 'Maand', eigen: 'Periode', jaar: 'Jaar' };
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00Z') + n * 864e5).toISOString().slice(0, 10);
function range(x) {
  if (x.p === 'dag') return [x.d, x.d];
  if (x.p === 'week') { const w = (new Date(x.d + 'T00:00Z').getUTCDay() + 6) % 7; return [addDays(x.d, -w), addDays(x.d, 6 - w)]; }
  if (x.p === 'maand') return [x.d.slice(0, 7) + '-01', x.d.slice(0, 7) + '-31'];
  if (x.p === 'jaar') return [year + '-01-01', year + '-12-31'];
  return x.a <= x.b ? [x.a, x.b] : [x.b, x.a];
}
const pick = (a, b) => inFilm(clips).filter(c => c.wall.slice(0, 10) >= a && c.wall.slice(0, 10) <= b);
const rate = x => (x.q === '4k' ? 27e6 : 14.3e6) * x.fps / 30 / 8;
const title = x => { const [a, b] = range(x); return x.p === 'dag' ? fmtDate(a) : x.p === 'maand' ? `${cap(MONTHS[+a.slice(5, 7) - 1])} ${a.slice(0, 4)}` : x.p === 'jaar' ? `Mijn ${year}` : `${fmtDate(a)} t-m ${fmtDate(b)}`; };
async function startExport() {
  const x = ex, sets = []; const [a, b] = range(x);
  if (x.p === 'jaar' && x.split) for (let m = 1; m <= 12; m++) { const q = `${year}-${String(m).padStart(2, '0')}`; const l = pick(q + '-01', q + '-31'); if (l.length) sets.push([`Mijn ${year} - ${String(m).padStart(2, '0')} ${MONTHS[m - 1]}`, l]); } else sets.push([title(x), pick(a, b)]);
  for (const [name, l] of sets) {
    const id = Date.now() + Math.random().toString(36).slice(2, 6), [w, h] = x.q === '4k' ? [3840, 2160] : [1920, 1080];
    const j = { id, name, file: id + '.mp4', w, h, fps: x.fps, status: 'wacht', created: Date.now(), frames: 0, dur: len(l), settings: { ...S, datum: x.datum, tijd: x.tijd, dagnr: x.datum && S.dagnr, plaats: x.datum && S.plaats }, clips: l.map(c => ({ file: c.file, in: c.in, out: c.out, fit: c.fit || S.fit, pos: c.pos, wall: c.wall, place: c.place })) };
    await db.put('jobs', id, j); jobs.push(j);
  }
  closeSheet(); go('film'); runNext();
}
async function runNext() {
  if (running) return; const j = jobs.find(j => j.status === 'wacht'); if (!j) return;
  const w = new Worker('worker.js', { type: 'module' }); running = { id: j.id, w, p: 0, eta: null }; running.lock = await wake(); render();
  const end = async () => { w.terminate(); running?.lock?.release?.(); running = null; jobs = await db.all('jobs'); render(); };
  w.onerror = async e => { const k = await db.get('jobs', j.id); k.status = 'gepauzeerd'; k.error = e.message || 'De export is onderbroken'; await db.put('jobs', k.id, k); end(); };
  w.onmessage = async ({ data: m }) => {
    if (m.t === 'overlay') { const c = new OffscreenCanvas(j.w, j.h), has = drawOverlay(c.getContext('2d'), j.w, j.h, j.clips[m.i], j.settings), bmp = has ? c.transferToImageBitmap() : null; w.postMessage({ t: 'overlay', i: m.i, bmp }, bmp ? [bmp] : []); }
    if (m.t === 'progress') { running.p = m.done / m.total; running.eta = m.eta; const e = $('#run'); if (e) { e.style.setProperty('--p', running.p * 100 + '%'); $('#runt').textContent = runText(); } }
    if (m.t === 'done') { await end(); toast(`${j.name} is klaar`); runNext(); }
    if (m.t === 'paused') { await end(); if (m.error) toast(m.error); }
  };
  w.postMessage({ t: 'export', id: j.id });
}
const runText = () => running.eta == null ? 'Voorbereiden' : `${Math.floor(running.p * 100)}%, nog ongeveer ${running.eta > 90 ? Math.ceil(running.eta / 60) + ' minuten' : Math.max(1, Math.ceil(running.eta)) + ' seconden'}`;
async function dropJob(id) { const j = jobs.find(j => j.id === id); await db.unlink('films', j.file); await db.del('segs', db.segRange(id)); await db.del('jobs', id); jobs = jobs.filter(j => j.id !== id); render(); }
async function shareJob(id) {
  const j = jobs.find(j => j.id === id), raw = await db.file('films', j.file), f = new File([raw], j.name + '.mp4', { type: 'video/mp4' });
  if (navigator.canShare?.({ files: [f] })) { try { return await navigator.share({ files: [f] }); } catch (e) { if (e.name === 'AbortError') return; toast('Delen lukte niet. Gebruik “Bestanden”.'); } } else saveFile(f);
}
function saveFile(f) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e5); }

// ---------- schermen ----------
const V = {
  home() {
    const l = inYear(), d = daysOf(l), t = today(), now = +t.slice(0, 4) === year ? dayNr(t) : 0, last = l.at(-1), n = yearDays(year), per = {};
    for (const c of l) { const k = dayNr(c.wall); per[k] = (per[k] || 0) + c.out - c.in; }
    const max = Math.max(1, ...Object.values(per)), ticks = Array.from({ length: n }, (_, i) => { const k = i + 1; return `<i class="${k === now ? 'now' : per[k] ? 'f' : now && k < now ? 'past' : ''}" ${per[k] ? `style="--h:${40 + 55 * Math.sqrt(per[k] / max)}%"` : ''}></i>`; }).join('');
    const [, m, day] = t.split('-'), back = clips.filter(c => c.wall.slice(5, 10) === t.slice(5) && +c.wall.slice(0, 4) < +t.slice(0, 4));
    return `<div class="home"><div class="row"><button class="row" data-a="year" style="gap:4px"><h2>${year}</h2><span class="soft" style="transform:rotate(90deg) scale(.7)">${icon.right}</span></button><button class="round" data-a="settings" aria-label="Instellingen">${icon.gear}</button></div>
    <div class="today"><span>${+day}</span><span>${MONTHS[+m - 1]}</span></div>
    <button data-a="stats" aria-label="Voortgang van het jaar" style="text-align:left"><div class="ruler">${ticks}</div><div class="months">${MONTHS.map(x => `<span>${x[0].toUpperCase()}</span>`).join('')}</div></button>
    <div class="stats num"><div><b>${d.size}</b><span class="soft small">${d.size === 1 ? 'dag' : 'dagen'} van ${n}</span></div><div><b>${l.length}</b><span class="soft small">${l.length === 1 ? 'video' : 'video’s'}</span></div><div><b>${clock(len(inFilm(l)))}</b><span class="soft small">speelduur</span></div></div>
    ${importing ? `<div class="note" id="imp" style="margin:0 0 18px"><b>Video ${importing.i} van ${importing.n}</b><div class="bar"><i></i></div><p class="soft small">Houd de app open.</p></div>` : pendingRec ? `<div class="note" style="margin:0 0 18px"><b>Klaar met filmen?</b><button class="pill main" data-a="add">Zet je opname in de film</button></div>` : ''}
    ${last ? `<button class="last" data-a="clip" data-id="${last.id}">${img(last)}<div><b>${dayName(last.wall)}</b><span class="small" style="display:block;opacity:.8">${[last.wall.slice(11, 16), last.place, last.note].filter(Boolean).map(esc).join(' · ')}</span></div></button>`
      : `<div class="note" style="margin:0"><b>Begin met filmen</b><p class="soft small">Stel eerst één keer de opnameknop in. Daarna open je met één tik de Camera van Apple.</p><button class="pill" data-a="setup">Opnameknop instellen</button></div>`}
    ${back.length ? `<button class="note row" data-a="back" style="width:100%;text-align:left;display:flex"><span><b>Op deze dag</b><br><span class="soft small">${[...new Set(back.map(c => c.wall.slice(0, 4)))].join(', ')}</span></span>${icon.play}</button>` : ''}
    <div class="actions"><button class="side" data-a="add"><span class="round">${icon.plus}</span>Toevoegen</button><button class="rec" data-a="rec" aria-label="Film een moment"></button><button class="side" data-a="play" ${l.length ? '' : 'disabled style="opacity:.35"'}><span class="round">${icon.play}</span>Jaarfilm</button></div></div>`;
  },
  kalender() {
    const l = inYear(), by = {}; for (const c of l) (by[c.wall.slice(0, 10)] ??= []).push(c);
    const first = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7, n = new Date(Date.UTC(year, month + 1, 0)).getUTCDate(), t = today(), pre = `${year}-${String(month + 1).padStart(2, '0')}-`;
    let cells = '<span></span>'.repeat(first), cnt = 0;
    for (let i = 1; i <= n; i++) { const k = pre + String(i).padStart(2, '0'), a = by[k]; if (a) cnt++; cells += `<button class="day ${a ? 'has' : ''} ${k === t ? 'today-c' : ''} ${k > t ? 'fut' : ''}" data-a="day" data-d="${k}" aria-label="${fmtDate(k)}${a ? ', ' + nl(a.length, 'video', 'video’s') : ''}">${a ? img(a[0]) : ''}<span>${i}</span>${a?.length > 1 ? `<em>${a.length}</em>` : ''}</button>`; }
    return `<div class="row"><div><h1>${cap(MONTHS[month])}</h1><span class="soft">${year}, ${nl(cnt, 'dag', 'dagen')} gefilmd</span></div><div class="row" style="gap:8px"><button class="round" data-a="mon" data-n="-1" aria-label="Vorige maand">${icon.left}</button><button class="round" data-a="mon" data-n="1" aria-label="Volgende maand">${icon.right}</button></div></div>
    <div class="week">${['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'].map(x => `<span>${x}</span>`).join('')}</div><div class="grid">${cells}</div>
    <section><button class="pill" data-a="add">${icon.plus} Momenten toevoegen</button></section>`;
  },
  tijdlijn() {
    const l = inYear(); let h = `<div class="row"><h1>Tijdlijn</h1><button class="round" data-a="add" aria-label="Momenten toevoegen">${icon.plus}</button></div>`, m = '';
    if (!l.length) return h + `<p class="soft" style="margin-top:14px">Nog geen momenten in ${year}. Voeg video’s toe uit Apple Foto’s.</p><section><button class="pill main" data-a="add">Video’s kiezen</button></section>`;
    for (const c of l) { const k = c.wall.slice(0, 7); if (k !== m) { m = k; const s = l.filter(x => x.wall.startsWith(k)); h += `<div class="mhead row"><h2>${cap(MONTHS[+k.slice(5) - 1])}</h2><span class="soft small num">${clock(len(inFilm(s)))}</span></div>`; } h += row(c); }
    return h;
  },
  film() {
    const l = inFilm(inYear()), done = jobs.filter(j => j.status === 'klaar').reverse(), open = jobs.filter(j => j.status !== 'klaar');
    const opt = (o, v) => Object.entries(o).map(([k, x]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${Array.isArray(x) ? x[0] : x}</option>`).join('');
    return `<div class="row"><h1>Mijn ${year}</h1><button class="round" data-a="exp" aria-label="Exporteren" ${l.length ? '' : 'disabled style="opacity:.35"'}>${icon.share}</button></div><p class="soft num" style="margin:4px 0 16px">${l.length ? `${nl(l.length, 'moment', 'momenten')}, ${clock(len(l))}` : 'Je film groeit mee zodra je momenten toevoegt'}</p>
    <button class="poster" data-a="play" ${l.length ? '' : 'disabled'} aria-label="Jaarfilm afspelen">${img(l.at(-1))}<canvas id="pv" width="1280" height="720"></canvas>${l.length ? `<span class="go">${icon.play}</span>` : ''}</button>
    ${open.map(j => running?.id === j.id ? `<div class="job"><div class="row"><b>${esc(j.name)}</b><button class="soft" data-a="stop">Pauzeer</button></div><div class="bar" id="run" style="--p:${running.p * 100}%"><i></i></div><p class="soft small num" id="runt">${runText()}</p><p class="soft small">Houd de app open en je iPhone aan de lader. Na een onderbreking ga je verder vanaf het laatste fragment.</p></div>`
      : `<div class="job"><div class="row"><b>${esc(j.name)}</b><span class="soft small num">${j.status === 'wacht' ? 'Wacht' : `${j.next || 0} van ${j.clips.length} klaar`}</span></div>${j.error ? `<p class="small" style="color:var(--rec)">${esc(j.error)}</p>` : ''}<div class="two"><button class="pill" data-a="dropjob" data-id="${j.id}">Verwijder</button><button class="pill main" data-a="resume" data-id="${j.id}">Hervat</button></div>${j.errorClip != null && j.error ? `<button class="pill" data-a="skip" data-id="${j.id}">Sla fragment van ${fmtDate(j.clips[j.errorClip].wall, 'kort')} over</button>` : ''}</div>`).join('')}
    ${done.length ? `<section><h2>Geëxporteerd</h2>${done.map(j => `<div class="job"><div><b>${esc(j.name)}</b><p class="soft small num">${clock(j.frames / j.fps)}, ${j.h === 2160 ? '4K' : '1080p'}, ${bytes(j.size)}</p></div><div class="two"><button class="pill main" data-a="share" data-id="${j.id}">Bewaar of deel</button><button class="pill" data-a="tofiles" data-id="${j.id}">Bestanden</button></div><button class="soft small" data-a="dropjob" data-id="${j.id}">Verwijder uit de app</button></div>`).join('')}</section>` : ''}
    <section><h2>Datum in beeld</h2><div class="list">
      ${tog('datum', 'Datum')}${tog('tijd', 'Tijd')}${tog('dagnr', 'Dagnummer')}${tog('plaats', 'Plaats')}
      <label>Weergave<select data-s="formaat">${opt(FORMATS, S.formaat)}</select></label><label>Lettertype<select data-s="font">${opt(FONTS, S.font)}</select></label>
      <label>Plek<select data-s="positie">${opt({ links: 'Linksonder', rechts: 'Rechtsonder' }, S.positie)}</select></label><label>Zichtbaar<select data-s="duur">${opt({ altijd: 'Hele fragment', '3s': 'Eerste 3 seconden' }, S.duur)}</select></label>
      <label>Grootte${rng('grootte', 60, 200)}</label><label>Dekking${rng('dekking', 20, 100)}</label>${tog('schaduw', 'Slagschaduw')}</div></section>
    <section><h2>Staande video’s</h2><div class="list"><label>In 16:9<select data-s="fit">${opt({ vaag: 'Vage achtergrond', vul: 'Horizontale uitsnede', pas: 'Zwarte balken' }, S.fit)}</select></label></div><p class="soft small" style="margin-top:10px">Een uitsnede uit staande 4K-video is 2160 × 1215 pixels. Dat is genoeg voor een volledig scherpe 1080p-film.</p></section>`;
  },
};
const row = c => `<button class="clip ${c.off ? 'off' : ''}" data-a="clip" data-id="${c.id}"><div class="th">${img(c)}</div><div><b>${dayName(c.wall)}</b><span class="soft small num">${c.wall.slice(11, 16)}${c.source !== 'camera' ? ', datum controleren' : ''}${c.off ? ', niet in de film' : ''}</span>${c.note || c.place ? `<span class="soft small">${esc([c.place, c.note].filter(Boolean).join(' · '))}</span>` : ''}</div><span class="soft small num">${clock(c.out - c.in)}</span></button>`;
const tog = (k, t, o = S, a = 's') => `<label>${t}<input type="checkbox" data-${a}="${k}" ${o[k] ? 'checked' : ''}></label>`;
const rng = (k, a, b) => `<input type="range" data-s="${k}" min="${a}" max="${b}" value="${S[k]}" style="--p:${(S[k] - a) / (b - a) * 100}%">`;
const TABS = [['home', 'Home', icon.home], ['kalender', 'Kalender', icon.cal], ['tijdlijn', 'Tijdlijn', icon.line], ['film', 'Film', icon.film]];
function render() {
  document.documentElement.dataset.theme = S.thema || 'auto';
  const y = scrollY; view.innerHTML = V[tab](); scrollTo(0, y);
  $('#tabs').innerHTML = TABS.map(([k, t, i]) => `<button data-a="tab" data-t="${k}" ${k === tab ? 'aria-current="page"' : ''}>${i}${t}</button>`).join(''); preview(); showImport();
}
function preview() { const c = $('#pv'); if (!c) return; const x = c.getContext('2d'); x.clearRect(0, 0, 1280, 720); drawOverlay(x, 1280, 720, inFilm(inYear()).at(-1) || { wall: `${year}-01-01T14:32:00`, place: '' }, S); }
function go(t) { tab = t; scrollTo(0, 0); render(); }

// ---------- panelen ----------
let sheetClose;
function sheet(html, onclose) { closeSheet(); sheetClose = onclose; sheetEl.innerHTML = `<div role="dialog" aria-modal="true"><button class="round" data-a="close" aria-label="Sluiten" style="justify-self:end;margin-bottom:-62px;z-index:3">${icon.x}</button>${html}</div>`; sheetEl.hidden = false; document.body.style.overflow = 'hidden'; }
function closeSheet() { if (sheetEl.hidden) return; const f = sheetClose; sheetClose = null; f?.(); sheetEl.hidden = true; sheetEl.innerHTML = ''; document.body.style.overflow = ''; }

function daySheet(d) {
  const l = clips.filter(c => c.wall.slice(0, 10) === d);
  sheet(`<div style="padding-right:56px"><h2>${dayName(d)}</h2><p class="soft">Dag ${dayNr(d)}${l.length ? `, ${nl(l.length, 'moment', 'momenten')}` : ''}</p></div>${l.length ? `<div>${l.map(row).join('')}</div><button class="pill main" data-a="playday" data-d="${d}">${icon.play} Speel deze dag</button>` : '<p class="soft">Op deze dag heb je nog niets vastgelegd.</p>'}<button class="pill" data-a="add">${icon.plus} Voeg een moment toe</button><p class="soft small">Video’s komen vanzelf op de dag waarop ze zijn opgenomen.</p>`);
}
async function clipSheet(id) {
  const c = clips.find(c => c.id === id), wide = Math.abs(c.w / c.h - 16 / 9) < .02, year_ = inYear(+c.wall.slice(0, 4)), at = year_.indexOf(c);
  let u;
  sheet(`<div style="padding-right:56px"><h2>${dayName(c.wall)}</h2><p class="soft num">${c.wall.slice(11, 16)}, ${c.w} × ${c.h}, ${c.fps} fps${c.hdr ? ', HDR' : ''}</p></div>
  <div class="preview"><video playsinline controls preload="auto"></video></div>
  <div><div class="row small"><span class="soft">Inkorten</span><span class="num" id="tl"></span></div><div class="trim"><div class="rail"><i></i></div><input type="range" id="ti" min="0" max="${c.dur}" step="0.05" value="${c.in}" aria-label="Begin"><input type="range" id="to" min="0" max="${c.dur}" step="0.05" value="${c.out}" aria-label="Einde"></div></div>
  <div class="list"><label>In de jaarfilm<input type="checkbox" data-c="film" ${c.off ? '' : 'checked'}></label><label>Beschrijving<input type="text" data-c="note" value="${esc(c.note)}" placeholder="Optioneel" maxlength="120"></label><label>Plaats<input type="text" data-c="place" value="${esc(c.place)}" placeholder="${c.lat != null ? 'Geef deze plek een naam' : 'Optioneel'}" maxlength="60"></label><label>Opgenomen<input type="datetime-local" step="1" data-c="wall" value="${c.wall}"></label></div>
  ${wide ? '' : `<div class="list"><label>Beeldvulling<select data-c="fit"><option value="">Standaard</option><option value="vaag" ${c.fit === 'vaag' ? 'selected' : ''}>Vage achtergrond</option><option value="vul" ${c.fit === 'vul' ? 'selected' : ''}>Uitsnede</option><option value="pas" ${c.fit === 'pas' ? 'selected' : ''}>Zwarte balken</option></select></label><label>Hoogte uitsnede<input type="range" data-c="pos" min="0" max="1" step="0.01" value="${c.pos}" style="--p:${c.pos * 100}%"></label></div>`}
  <div class="two"><button class="pill" data-a="move" data-n="-1" data-id="${id}" ${at < 1 ? 'disabled' : ''}>Eerder</button><button class="pill" data-a="move" data-n="1" data-id="${id}" ${at >= year_.length - 1 ? 'disabled' : ''}>Later</button></div>
  ${c.sort !== c.utc ? `<button class="pill" data-a="chrono" data-id="${id}">Zet terug op opnametijd</button>` : ''}
  <button class="pill warn" data-a="delclip" data-id="${id}">Verwijder uit dagboek</button><p class="soft small" style="text-align:center">De originele video blijft in Apple Foto’s staan.</p>`, () => { const v = sheetEl.querySelector('video'); v?.pause(); if (u) URL.revokeObjectURL(u); render(); });
  const v = sheetEl.querySelector('video'), ti = $('#ti'), to = $('#to'), rail = sheetEl.querySelector('.rail');
  const paint = () => { rail.style.setProperty('--a', ti.value / c.dur * 100 + '%'); rail.style.setProperty('--b', 100 - to.value / c.dur * 100 + '%'); $('#tl').textContent = `${(+to.value - +ti.value).toFixed(1).replace('.', ',')} van ${c.dur.toFixed(1).replace('.', ',')} s`; };
  const min = Math.min(.3, c.dur);
  ti.oninput = () => { if (+ti.value > +to.value - min) ti.value = +to.value - min; v.pause(); v.currentTime = +ti.value; paint(); };
  to.oninput = () => { if (+to.value < +ti.value + min) to.value = +ti.value + min; v.pause(); v.currentTime = +to.value; paint(); };
  ti.onchange = to.onchange = () => { c.in = +ti.value; c.out = c.dur - +to.value < .06 ? c.dur : +to.value; save(c); };
  paint();
  sheetEl.querySelector('.list').parentElement.addEventListener('change', async e => {
    const k = e.target.dataset.c, x = e.target; if (!k) return;
    if (k === 'film') c.off = !x.checked; else if (k === 'pos') c.pos = +x.value;
    else if (k === 'wall') { if (!x.value) return; const nw = x.value.length === 16 ? x.value + ':00' : x.value.slice(0, 19), dl = Date.parse(nw + 'Z') - Date.parse(c.wall + 'Z'), was = c.sort === c.utc; c.utc += dl; if (was) c.sort = c.utc; c.wall = nw; c.source = 'camera'; sorted(clips); }
    else c[k] = x.value.trim?.() ?? x.value; await save(c);
  });
  try { u = URL.createObjectURL(await db.file('clips', c.file)); v.src = u; v.onloadedmetadata = () => v.currentTime = c.in; v.ontimeupdate = () => { if (!v.paused && v.currentTime >= c.out) v.pause(); }; } catch { toast('Het videobestand ontbreekt. Voeg de video opnieuw toe.'); }
}
function exportSheet() {
  const l = inFilm(inYear()); ex ??= { p: 'maand', d: l.at(-1).wall.slice(0, 10), a: l[0].wall.slice(0, 10), b: l.at(-1).wall.slice(0, 10), q: '1080', fps: 30, datum: S.datum, tijd: S.tijd, split: false };
  const [a, b] = range(ex), n = pick(a, b), d = len(n), seg = (k, o) => `<div class="seg">${Object.entries(o).map(([v, t]) => `<button data-a="ex" data-k="${k}" data-v="${v}" aria-pressed="${String(ex[k]) === v}">${t}</button>`).join('')}</div>`;
  const y = sheetEl.firstElementChild?.scrollTop || 0;
  sheet(`<h2 style="padding:10px 56px 8px 0">Exporteren</h2>${seg('p', PERIODS)}
  ${ex.p === 'jaar' ? '' : `<div class="list">${ex.p === 'eigen' ? `<label>Van<input type="date" data-e="a" value="${ex.a}"></label><label>Tot en met<input type="date" data-e="b" value="${ex.b}"></label>` : `<label>${ex.p === 'dag' ? 'Datum' : `Dag in deze ${ex.p}`}<input type="date" data-e="d" value="${ex.d}"></label>`}</div>`}
  ${seg('q', { 1080: '1080p', '4k': '4K' })}${seg('fps', { 30: '30 fps', 60: '60 fps' })}
  <div class="list">${tog('datum', 'Datum in beeld', ex, 'e')}${tog('tijd', 'Tijd in beeld', ex, 'e')}${ex.p === 'jaar' ? tog('split', 'Eén film per maand', ex, 'e') : ''}</div>
  <div><b>${n.length ? `${nl(n.length, 'moment', 'momenten')}, ${clock(d)}` : 'Geen momenten in deze periode'}</b><p class="soft small" id="room">${n.length ? `Ongeveer ${bytes(d * rate(ex))}` : 'Kies een andere datum.'}</p></div>
  <button class="pill main" data-a="startexp" ${n.length ? '' : 'disabled'}>Maak film</button>`); sheetEl.firstElementChild.scrollTop = y;
  navigator.storage?.estimate?.().then(e => { const r = $('#room'), free = e.quota - e.usage; if (r && n.length && d * rate(ex) > free) { r.textContent = `Ongeveer ${bytes(d * rate(ex))}, maar er is ${bytes(free)} beschikbaar. Kies 1080p of een kortere periode.`; r.style.color = 'var(--rec)'; } });
}
const HELP = `<h2 style="padding:10px 56px 0 0">Opnameknop instellen</h2><p class="soft">Eén keer doen, ongeveer twee minuten.</p><ol class="steps"><li>Open <b>Opdrachten</b> en maak een nieuwe opdracht.</li><li>Kies de actie <b>Open app</b> en selecteer <b>Camera</b>.</li><li>Noem de opdracht precies <code class="nm"></code>.</li><li>Zet in Instellingen, Camera, Behoud instellingen de <b>Cameramodus</b> aan. De Camera blijft dan op Video staan.</li><li>Kies in Instellingen, Actieknop, Opdracht dezelfde opdracht.</li></ol><p class="soft small">De handleiding beschrijft ook het automatisch vullen van je album en de dagelijkse herinnering.</p><button class="pill main" data-a="tryrec">Probeer de opnameknop</button>`;
function setupSheet() { sheet(HELP); sheetEl.querySelector('.nm').textContent = S.opdracht; }
function record() {
  if (!LS.get('rec')) return setupSheet();
  pendingRec = true; LS.set('pending', '1'); location.href = 'shortcuts://run-shortcut?name=' + encodeURIComponent(S.opdracht);
}
async function settingsSheet() {
  const e = await navigator.storage?.estimate?.() || {}, p = await navigator.storage?.persisted?.();
  sheet(`<h2 style="padding:10px 56px 8px 0">Instellingen</h2><div class="list"><label>Uiterlijk<select data-s="thema">${[['auto', 'Volgt iPhone'], ['licht', 'Licht'], ['donker', 'Donker']].map(([k, t]) => `<option value="${k}" ${S.thema === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label>Naam opdracht<input type="text" data-s="opdracht" value="${esc(S.opdracht)}"></label><button data-a="setup">Opnameknop instellen<span class="soft">${icon.right}</span></button><button data-a="help">Handleiding<span class="soft">${icon.right}</span></button></div>
  <div class="list"><div>Werkkopieën<span class="soft num">${bytes(clips.reduce((n, c) => n + c.size, 0) || 1)}</span></div><div>Totaal in gebruik<span class="soft num">${e.usage ? bytes(e.usage) : 'onbekend'}</span></div><div>Beschermd tegen opruimen<span class="soft">${p ? 'Ja' : 'Nog niet'}</span></div></div>
  <div class="list"><button data-a="backup">Bewaar reservekopie van je indeling<span class="soft">${icon.share}</span></button><button data-a="restore">Zet reservekopie terug<span class="soft">${icon.right}</span></button></div><p class="soft small">De reservekopie bevat inkortingen, volgorde, plaatsen en beschrijvingen. De video’s zelf staan veilig in Apple Foto’s.</p>
  <button class="pill" data-a="check">Test dit toestel</button><div id="chk"></div>`);
}
async function runCheck() {
  $('#chk').innerHTML = '<p class="soft">Bezig met testen…</p>'; const w = new Worker('worker.js', { type: 'module' });
  try { const { r } = await ask(w, { t: 'check' }, 'checked'); if ($('#chk')) $('#chk').innerHTML = `<div class="list">${r.map(([n, ok, d]) => `<div><span>${n}${ok ? '' : `<br><span class="small" style="color:var(--rec)">${esc(d)}</span>`}</span><span class="soft small">${ok ? d || 'Werkt' : 'Werkt niet'}</span></div>`).join('')}</div>`; } catch (e) { if ($('#chk')) $('#chk').textContent = e.message; } finally { w.terminate(); }
}
const KEEP = ['in', 'out', 'sort', 'wall', 'utc', 'place', 'note', 'off', 'fit', 'pos'];
async function backup() { const o = { app: 'mijn-jaar', versie: 1, settings: S, clips: Object.fromEntries(clips.map(c => [c.fp, Object.fromEntries(KEEP.map(k => [k, c[k]]))])) }; const f = new File([JSON.stringify(o)], `Mijn jaar ${today()}.json`, { type: 'application/json' }); if (navigator.canShare?.({ files: [f] })) navigator.share({ files: [f] }).catch(() => { }); else saveFile(f); }
async function restore(f) {
  try { const o = JSON.parse(await f.text()); if (o.app !== 'mijn-jaar') throw 0; const cur = await db.get('kv', 'backup') || {}; const clean = {};
    for (const [fp, m] of Object.entries(o.clips)) { if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(m.wall) || !['', 'vaag', 'vul', 'pas'].includes(m.fit) || !['in', 'out', 'sort', 'utc', 'pos'].every(k => Number.isFinite(m[k]))) continue; clean[fp] = { in: m.in, out: m.out, sort: m.sort, wall: m.wall, utc: m.utc, place: String(m.place), note: String(m.note), off: !!m.off, fit: m.fit, pos: m.pos }; }
    await db.put('kv', 'backup', { ...cur, ...clean }); let n = 0; for (const c of clips) if (clean[c.fp]) { Object.assign(c, clean[c.fp]); await save(c); n++; }
    sorted(clips); closeSheet(); render(); toast(`${n} van ${Object.keys(clean).length} momenten hersteld. De rest volgt zodra je de video’s toevoegt.`, 6000);
  } catch { toast('Dit is geen reservekopie van deze app'); }
}
function statsSheet() {
  const l = inYear(), d = [...daysOf(l)].sort(), m = MONTHS.map((_, i) => len(l.filter(c => +c.wall.slice(5, 7) === i + 1))), mx = Math.max(1, ...m); let best = 0, run = 0, prev = ''; for (const x of d) { run = prev && addDays(prev, 1) === x ? run + 1 : 1; best = Math.max(best, run); prev = x; }
  const r = (a, b) => `<div>${a}<span class="soft num">${b}</span></div>`;
  sheet(`<h2 style="padding:10px 56px 0 0">${year} in cijfers</h2><div><div class="bars">${m.map(x => `<i class="${x ? '' : 'z'}" style="--h:${x / mx * 100}%"></i>`).join('')}</div><div class="months" style="text-align:center">${MONTHS.map(x => `<span>${x[0].toUpperCase()}</span>`).join('')}</div></div><div class="list">${r('Dagen gefilmd', `${d.length} van ${yearDays(year)}`)}${r('Momenten', l.length)}${r('Speelduur', clock(len(l)))}${r('Langste reeks', nl(best, 'dag', 'dagen'))}${r('Gemiddeld per moment', l.length ? clock(len(l) / l.length) : '0:00')}</div>`);
}
function yearSheet() { const n = +today().slice(0, 4), ys = [...new Set([...clips.map(c => +c.wall.slice(0, 4)), n, n + 1])].sort((a, b) => b - a); sheet(`<h2 style="padding:10px 56px 8px 0">Kies een jaar</h2><div class="list">${ys.map(y => `<button data-a="setyear" data-y="${y}"><b>${y}</b><span class="soft num">${nl(inYear(y).length, 'video', 'video’s')}</span></button>`).join('')}</div>`); }
function play(l, at = 0) { if (!l.length) return; film = new Film($('#film'), l, S, at, () => { film = null; }); }

// ---------- bediening ----------
const A = {
  help: () => { location.href = 'handleiding.html'; },
  tab: b => go(b.dataset.t), close: closeSheet, add: () => { $('#pick').value = ''; $('#pick').click(); }, rec: record, setup: setupSheet, settings: settingsSheet, stats: statsSheet, year: yearSheet, check: runCheck, backup, restore: () => $('#pickjson').click(),
  tryrec: () => { LS.set('rec', '1'); closeSheet(); record(); }, setyear: b => { year = +b.dataset.y; ex = null; closeSheet(); render(); },
  play: () => play(inFilm(inYear())), playday: b => { const d = b.dataset.d; closeSheet(); play(inFilm(clips).filter(c => c.wall.startsWith(d))); }, back: () => play(inFilm(clips).filter(c => c.wall.slice(5, 10) === today().slice(5) && +c.wall.slice(0, 4) < +today().slice(0, 4))),
  mon: b => { month += +b.dataset.n; if (month < 0) { month = 11; year--; } if (month > 11) { month = 0; year++; } render(); }, day: b => daySheet(b.dataset.d), clip: b => clipSheet(b.dataset.id),
  async move(b) { const c = clips.find(c => c.id === b.dataset.id), l = inYear(+c.wall.slice(0, 4)), n = +b.dataset.n, i = l.indexOf(c), o = l[i + n], q = l[i + 2 * n]; if (!o) return; c.sort = q ? (o.sort + q.sort) / 2 : o.sort + n * 1000; sorted(clips); await save(c); toast(n < 0 ? 'Eerder in de film gezet' : 'Later in de film gezet'); clipSheet(c.id); },
  async chrono(b) { const c = clips.find(c => c.id === b.dataset.id); c.sort = c.utc; sorted(clips); await save(c); clipSheet(c.id); },
  async delclip(b) { const c = clips.find(c => c.id === b.dataset.id); if (!confirm('Dit moment uit je dagboek verwijderen? Het origineel in Apple Foto’s blijft bewaard.')) return; const open = jobs.some(j => j.status !== 'klaar' && j.clips.some(x => x.file === c.file)); if (open) return toast('Dit fragment zit in een export die nog loopt. Rond die eerst af.'); await db.del('clips', c.id); await db.unlink('clips', c.file); clips = clips.filter(x => x !== c); closeSheet(); render(); },
  exp: exportSheet, ex: b => { const { k, v } = b.dataset; ex[k] = k === 'fps' ? +v : v; exportSheet(); }, startexp: startExport, stop: () => running?.w.postMessage({ t: 'stop' }), share: b => shareJob(b.dataset.id),
  tofiles: async b => { const j = jobs.find(j => j.id === b.dataset.id); saveFile(new File([await db.file('films', j.file)], j.name + '.mp4', { type: 'video/mp4' })); },
  dropjob: b => { if (confirm('Deze film uit de app verwijderen? Een versie die je al hebt bewaard, blijft bestaan.')) dropJob(b.dataset.id); },
  async resume(b) { const j = jobs.find(j => j.id === b.dataset.id); j.status = 'wacht'; j.error = null; await db.put('jobs', j.id, j); render(); runNext(); },
  async skip(b) { const j = jobs.find(j => j.id === b.dataset.id); j.clips.splice(j.errorClip, 1); j.errorClip = null; if (!j.clips.length) return dropJob(j.id); return A.resume(b); },
};
document.addEventListener('click', e => { if (e.target === sheetEl) return closeSheet(); if (e.target.closest('#film')) return; const b = e.target.closest('[data-a]'); if (b && !b.disabled) A[b.dataset.a]?.(b); });
document.addEventListener('input', e => { const x = e.target, k = x.dataset.s; if (x.type === 'range' && !x.closest('.trim,#film')) x.style.setProperty('--p', (x.value - x.min) / (x.max - x.min) * 100 + '%'); if (k) { S[k] = x.type === 'checkbox' ? x.checked : x.type === 'range' ? +x.value : x.value; preview(); } });
document.addEventListener('change', e => { const x = e.target; if (x.dataset.s) { saveS(); if (x.dataset.s === 'thema') document.documentElement.dataset.theme = x.value; } if (x.dataset.e) { if (!x.value) return; ex[x.dataset.e] = x.type === 'checkbox' ? x.checked : x.value; exportSheet(); } });
$('#pick').onchange = e => importFiles([...e.target.files]); $('#pickjson').onchange = e => { if (e.target.files[0]) restore(e.target.files[0]); e.target.value = ''; };
let seen = today();
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') return; if (running) wake().then(l => running && (running.lock = l)); if (LS.get('pending')) { LS.set('pending', ''); pendingRec = true; tab = 'home'; } if (today() !== seen) { if (year === +seen.slice(0, 4)) year = +today().slice(0, 4); seen = today(); month = +seen.slice(5, 7) - 1; } if (!film && sheetEl.hidden && !importing) render(); });

(async () => {
  try {
    S = { ...DEFAULTS, opdracht: 'Mijn jaar opnemen', thema: 'auto', ...(await db.get('kv', 'settings')) }; clips = sorted(await db.all('clips')); jobs = await db.all('jobs');
    // Exports die tijdens een afsluiting liepen, zijn hervatbaar.
    for (const j of jobs) if (j.status === 'bezig' || j.status === 'wacht') { j.status = 'gepauzeerd'; await db.put('jobs', j.id, j); }
    if (LS.get('pending')) { LS.set('pending', ''); pendingRec = true; }
    navigator.storage?.persist?.(); render();
  } catch (e) { view.innerHTML = `<h1>De app kan niet starten</h1><p class="soft" style="margin-top:12px">${esc(e.message || e)}</p>`; }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
})();
