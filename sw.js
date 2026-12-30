/* Answers play/<path> from the locked bundles in d/. The loader page puts the key into IndexedDB and the locked list into Cache storage; this worker may be
   stopped by the browser at any time, so it reads both again. Bundles stay locked in Cache storage (their name = their content). */
const HOME = new URL('./', self.location).href, PLAY = HOME + 'play/', STATE = 'seoullo-state', DATA = 'seoullo-data', KEEP = 160e6;
const TYPE = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', woff2: 'font/woff2', ttf: 'font/ttf', glb: 'model/gltf-binary', mp4: 'video/mp4', webm: 'video/webm', txt: 'text/plain; charset=utf-8' };
let state = null, kept = 0;
const open = new Map();                                      // bundle name -> { p: Promise<Uint8Array>, size }, oldest first

addEventListener('install', () => skipWaiting());
addEventListener('activate', e => e.waitUntil(clients.claim()));
addEventListener('message', e => e.waitUntil((async () => {
  if (e.data === 'fresh') state = null;                      // the loader has stored a new list
  await clients.claim(); e.ports[0]?.postMessage('ok');      // claim again: after a forced reload the page has no worker
})()));

/* A request that gets no byte for QUIET is tried again, TRIES times in all, then given up and said. The total time has no limit: the clock is the last byte of ANY
   download (one line carries them all, and a server may send them one after the other), so a slow line is never thrown out. The game hears every piece (web/game/game.js). */
const QUIET = 20e3, TRIES = 4; let heard = 0, voice = null; try { voice = new BroadcastChannel('seoullo-bytes'); } catch { /* an old browser */ }
async function pull(url) {
  for (let n = 1; ; n++) {
    const cut = new AbortController(), from = Date.now(), watch = setInterval(() => { if (Date.now() - Math.max(from, heard) > QUIET) cut.abort(); }, 500);
    try {
      const r = await fetch(url, { cache: 'no-store', signal: cut.signal }); if (!r.ok) { const e = new Error('bundle ' + r.status); e.status = r.status; throw e; }
      const rd = r.body.getReader(), parts = []; for (;;) { const { done, value } = await rd.read(); if (done) break; heard = Date.now(); parts.push(value); voice?.postMessage({ got: value.length }); }
      return await new Blob(parts).arrayBuffer();
    } catch (e) { if ((e.status && e.status < 500) || n >= TRIES) throw e; await new Promise(ok => setTimeout(ok, n * 1000)); }
    finally { clearInterval(watch); }
  }
}
async function unlock(key, buf, z) {
  const u = new Uint8Array(buf), raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12) }, key, u.subarray(12));
  return new Uint8Array(z ? await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : raw);
}
const storedKey = () => new Promise((ok, no) => {
  const o = indexedDB.open('seoullo-link', 1); o.onupgradeneeded = () => o.result.createObjectStore('k'); o.onerror = () => no(o.error);
  o.onsuccess = () => { const db = o.result, g = db.transaction('k').objectStore('k').get('key'); g.onsuccess = () => { db.close(); ok(g.result); }; g.onerror = () => { db.close(); no(g.error); }; };
});
function read() {
  return state ||= (async () => {
    const c = await caches.open(STATE), k = await storedKey(), l = await c.match(HOME + '__list'); if (!k || !l) throw new Error('no key yet');
    const t = k.replace(/-/g, '+').replace(/_/g, '/'), key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(t), ch => ch.charCodeAt(0)), 'AES-GCM', false, ['decrypt']);
    return { key, list: JSON.parse(new TextDecoder().decode(await unlock(key, await l.arrayBuffer(), 1))) };
  })().catch(e => { state = null; throw e; });
}
/* a new version was published while this page was open: the old bundle is gone, the new list says where the file is now */
async function renew() {
  const buf = await pull(HOME + 'd/list.bin?' + Date.now());
  await (await caches.open(STATE)).put(HOME + '__list', new Response(buf)); state = null;
}
async function bundle(S, i) {
  const [name, , z] = S.list.bundles[i]; let o = open.get(name);
  if (o) { open.delete(name); open.set(name, o); return o.p; }
  o = { size: 0 };
  o.p = (async () => {
    const at = HOME + 'd/' + name + '.bin', c = await caches.open(DATA); let r = await c.match(at), buf;
    if (r) buf = await r.arrayBuffer();
    else {
      buf = await pull(at).catch(e => { e.gone = e.status === 404; throw e; }); c.put(at, new Response(buf)).catch(() => {});      // a full store only means: loaded again next time
    }
    const plain = await unlock(S.key, buf, z).catch(async e => { await c.delete(at); throw e; });
    o.size = plain.length; kept += o.size;
    for (const [n, q] of open) { if (kept <= KEEP || n === name) break; open.delete(n); kept -= q.size; }
    return plain;
  })();
  o.p.catch(() => open.delete(name)); open.set(name, o); return o.p;
}
async function file(path) {
  for (let again = 0; ; again++) {
    const S = await read(), f = S.list.files[path]; if (!f) return null;
    try { return (await bundle(S, f[0])).subarray(f[1], f[1] + f[2]); }
    catch (e) { if (again || !e.gone) throw e; await renew(); }
  }
}
async function answer(req) {
  let path = decodeURIComponent(new URL(req.url).pathname.slice(new URL(PLAY).pathname.length)).replace(/^~[0-9a-f]+\//, ''); if (!path || path.endsWith('/')) path += 'index.html';
  let b;
  try { b = await file(path); } catch (e) { voice?.postMessage({ lost: path }); return new Response('not loaded: ' + e.message, { status: 503 }); }
  if (!b) return new Response('not here', { status: 404 });
  const head = { 'Content-Type': TYPE[path.split('.').pop().toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (m && (m[1] || m[2])) {
    const n = b.length, from = m[1] ? +m[1] : Math.max(0, n - +m[2]), to = m[1] && m[2] ? Math.min(+m[2], n - 1) : n - 1;
    if (from > to) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + n } });
    head['Content-Range'] = `bytes ${from}-${to}/${n}`; head['Content-Length'] = to - from + 1;
    return new Response(b.slice(from, to + 1), { status: 206, headers: head });
  }
  head['Content-Length'] = b.length;
  return new Response(req.method === 'HEAD' ? null : b.slice(), { headers: head });
}
addEventListener('fetch', e => { if (e.request.url.startsWith(PLAY) && /^(GET|HEAD)$/.test(e.request.method)) e.respondWith(answer(e.request)); });
