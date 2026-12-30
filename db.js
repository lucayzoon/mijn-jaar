// Kleine IndexedDB-laag. Video's zelf staan in het bestandssysteem van de app (OPFS).
let p;
const open = () => p ??= new Promise((ok, no) => {
  const r = indexedDB.open('mijn-jaar', 1);
  r.onupgradeneeded = () => { for (const s of ['clips', 'jobs', 'segs', 'kv']) r.result.createObjectStore(s); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function tx(store, mode, f) {
  const d = await open();
  return new Promise((ok, no) => { const t = d.transaction(store, mode), r = f(t.objectStore(store)); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); });
}
export const get = (s, k) => tx(s, 'readonly', o => o.get(k));
export const all = (s, range) => tx(s, 'readonly', o => o.getAll(range));
export const put = (s, k, v) => tx(s, 'readwrite', o => o.put(v, k));
export const del = (s, k) => tx(s, 'readwrite', o => o.delete(k));
export const segRange = job => IDBKeyRange.bound([job, 0], [job, Infinity]);
export async function dir(name) { return (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true }); }
export async function file(d, name) { return (await (await dir(d)).getFileHandle(name)).getFile(); }
export async function unlink(d, name) { try { await (await dir(d)).removeEntry(name); } catch { } }
