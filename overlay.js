// Eén tekenaar voor de datum: gebruikt tijdens afspelen én bij het exporteren.
const M = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
const D = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
export const MONTHS = M, DAYS = D;
export const FONTS = {
  sf: ['SF Pro', '600', '-apple-system, system-ui, Inter, sans-serif'], rond: ['SF Rounded', '600', 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif'],
  ny: ['New York', '500', 'ui-serif, "New York", Georgia, serif'], mono: ['SF Mono', '500', 'ui-monospace, "SF Mono", Menlo, monospace'],
  avenir: ['Avenir Next', '600', '"Avenir Next", system-ui, sans-serif'], futura: ['Futura', '500', 'Futura, system-ui, sans-serif'], didot: ['Didot', '400', 'Didot, Georgia, serif'],
};
export const FORMATS = { lang: '1 JANUARI 2027', normaal: '1 januari 2027', dag: 'vrijdag 1 januari', kort: '1 JAN 2027', cijfers: '01.01.2027' };
export const DEFAULTS = { datum: true, tijd: true, dagnr: false, plaats: false, positie: 'links', formaat: 'lang', font: 'sf', grootte: 100, dekking: 95, schaduw: true, duur: 'altijd', fit: 'vaag' };

export const dayNr = wall => Math.round((Date.UTC(+wall.slice(0, 4), +wall.slice(5, 7) - 1, +wall.slice(8, 10)) - Date.UTC(+wall.slice(0, 4), 0, 1)) / 864e5) + 1;
export function fmtDate(wall, f = 'normaal') {
  const y = wall.slice(0, 4), m = +wall.slice(5, 7) - 1, d = +wall.slice(8, 10);
  if (f === 'cijfers') return `${wall.slice(8, 10)}.${wall.slice(5, 7)}.${y}`;
  if (f === 'kort') return `${d} ${M[m] === 'maart' ? 'MRT' : M[m].slice(0, 3).toUpperCase()} ${y}`;
  if (f === 'dag') return `${D[new Date(Date.UTC(+y, m, d)).getUTCDay()]} ${d} ${M[m]}`;
  const s = `${d} ${M[m]} ${y}`; return f === 'lang' ? s.toUpperCase() : s;
}
export function lines(c, S) {
  const a = [];
  if (S.dagnr) a.push([`DAG ${String(dayNr(c.wall)).padStart(3, '0')}`, .62]);
  if (S.datum) a.push([fmtDate(c.wall, S.formaat), 1]);
  const sub = [S.tijd && c.wall.slice(11, 16), S.plaats && c.place].filter(Boolean).join('  ·  ');
  if (sub) a.push([sub, .72]);
  return a;
}
export function drawOverlay(ctx, W, H, c, S) {
  const L = lines(c, S); if (!L.length) return false;
  const base = H * .041 * S.grootte / 100, [, weight, fam] = FONTS[S.font], mx = H * .065, right = S.positie === 'rechts';
  ctx.save(); ctx.globalAlpha = S.dekking / 100; ctx.fillStyle = '#fff'; ctx.textAlign = right ? 'right' : 'left'; ctx.textBaseline = 'alphabetic';
  if (S.schaduw) { ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = base * .35; ctx.shadowOffsetY = base * .05; }
  let y = H - mx;
  for (const [t, k] of L.toReversed()) {
    let size = base * k; ctx.font = `${weight} ${size}px ${fam}`;
    const w = ctx.measureText(t).width, max = W - 2 * mx; if (w > max) { size *= max / w; ctx.font = `${weight} ${size}px ${fam}`; }
    ctx.fillText(t, right ? W - mx : mx, y); y -= size * 1.32;
  }
  ctx.restore(); return true;
}
