const i = p => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
export const icon = {
  home: i('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/>'), cal: i('<rect x="3.5" y="5" width="17" height="15.5" rx="4"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'),
  line: i('<rect x="3.5" y="4" width="7" height="6.5" rx="2"/><rect x="3.5" y="13.5" width="7" height="6.5" rx="2"/><path d="M14.5 6h6M14.5 15.500h6M14.500 9h3.500M14.500 18.500h3.500"/>'), film: i('<rect x="3" y="5.5" width="18" height="13" rx="3.500"/><path d="M10.300 9.300v5.400l4.500-2.700z" fill="currentColor"/>'),
  gear: i('<path d="M4 8h9M18.500 8H20M4 16h1.500M11 16h9"/><circle cx="15.700" cy="8" r="2.600"/><circle cx="8.300" cy="16" r="2.600"/>'), plus: i('<path d="M12 5v14M5 12h14"/>'), x: i('<path d="M6 6l12 12M18 6L6 18"/>'),
  play: i('<path d="M8 5.200v13.600L19 12z" fill="currentColor"/>'), pause: i('<path d="M8.500 5.500v13M15.500 5.500v13" stroke-width="3.600"/>'), prev: i('<path d="M18 6v12l-9-6zM6 6v12" fill="currentColor"/>'), next: i('<path d="M6 6v12l9-6zM18 6v12" fill="currentColor"/>'),
  left: i('<path d="M14.500 5.500L8 12l6.500 6.500"/>'), right: i('<path d="M9.500 5.500L16 12l-6.500 6.500"/>'), turn: i('<rect x="4" y="9" width="16" height="10.500" rx="2.500"/><path d="M9 5.500a8 8 0 016.500 0M15.800 2.800v3h-3"/>'), share: i('<path d="M12 15V3.500M8 7l4-3.800L16 7M6 11.500v7a2 2 0 002 2h8a2 2 0 002-2v-7"/>'),
};
const p2 = n => String(n).padStart(2, '0');
export const clock = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return h ? `${h}:${p2(m)}:${p2(s % 60)}` : `${m}:${p2(s % 60)}`; };
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const bytes = b => b > 1e9 ? (b / 1e9).toFixed(1).replace('.', ',') + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB';
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
