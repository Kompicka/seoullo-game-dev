/* Answers play/<path> from the locked bundles in d/. The loader page puts the key into IndexedDB and the locked list into Cache storage; this worker may be
   stopped by the browser at any time, so it reads both again. Bundles stay locked in Cache storage (their name = their content). */
const HOME = new URL('./', self.location).href, PLAY = HOME + 'play/', STATE = 'seoullo-state', DATA = 'seoullo-data', KEEP = 160e6;
const TYPE = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', woff2: 'font/woff2', ttf: 'font/ttf', glb: 'model/gltf-binary', mp4: 'video/mp4', webm: 'video/webm', txt: 'text/plain; charset=utf-8' };
let state = null, kept = 0;
const open = new Map();                                      // bundle name -> { p: Promise<Uint8Array>, size }, oldest first

addEventListener('install', () => skipWaiting());
addEventListener('activate', e => e.waitUntil(clients.claim()));
addEventListener('message', e => e.waitUntil((async () => {
  if (e.data === 'fresh') { state = null; street = null; }                      // the loader has stored a new list
  if (e.data?.stands !== undefined) { stands = !!e.data.stands; return; }
  if (e.data?.ahead) { await clients.claim(); return ahead(e.data.ahead.map, e.data.ahead.files); }
  await clients.claim(); e.ports[0]?.postMessage('ok');      // claim again: after a forced reload the page has no worker
})()));

/* Only silence of the whole line counts: when NO file at all has brought a byte for QUIET, an unfinished one is asked for again, TRIES times in all, then given up and said (TRY AGAIN, web/game/game.js).
   A waiting file has no time limit: the real host sends many files over one connection, one after another, so on a slow line one may wait minutes for its turn, begun or not. */
const QUIET = 20e3, TRIES = 3; let heard = 0, voice = null; try { voice = new BroadcastChannel('seoullo-bytes'); } catch { /* an old browser */ }
/* Once the street stands (web/game/game.js says so) no file is given up: the play goes on and what the line still owes (her umbrella, a voice, clothes) comes when it is back, without a reload. */
let stands = false;
async function pull(url, on, side) {
  const since = Date.now();
  for (let n = 1; ; n++) {
    const cut = new AbortController(), from = Date.now(); let last = 0, had = 0; if (side) side.stop = () => { side.aside = true; cut.abort(); };
    const watch = setInterval(() => { if (Date.now() - Math.max(from, last, heard) > QUIET) cut.abort(); }, 500);
    try {
      const r = await fetch(url, { cache: 'no-store', signal: cut.signal, ...(side?.behind ? { priority: 'low' } : {}) }); if (!r.ok) { const e = new Error('bundle ' + r.status); e.status = r.status; throw e; }
      last = Date.now();
      const rd = r.body.getReader(), parts = []; for (;;) { const { done, value } = await rd.read(); if (done) break; last = heard = Date.now(); parts.push(value); had += value.length; on?.(value.length); voice?.postMessage({ got: value.length }); }
      return await new Blob(parts).arrayBuffer();
    } catch (e) { on?.(-had); if (side?.aside) { e.aside = true; throw e; } if ((e.status && e.status < 500) || (!stands && n >= TRIES && Date.now() - Math.max(since, heard) > QUIET)) throw e; await new Promise(ok => setTimeout(ok, Math.min(n, 5) * 1000)); }      // a short break of the line (errors at once) is also given QUIET to come back
    finally { clearInterval(watch); }
  }
}
/* a bundle on its way is on its way once: the street fetched ahead and the file the game asks for meet here */
const coming = new Map();                                    // name -> { p, got, behind }
/* What the player asks for NOW goes before what is only fetched behind the play (behind: the packs of later fights): such a fetch steps aside, unless it is all but there, and starts again when the line is free. */
function fetched(name, behind = false, size = 0) {
  if (!behind) for (const [n, q] of coming) if (q.behind && n !== name && q.size - q.got > 1.5e6) { q.stop?.(); coming.delete(n); }
  let o = coming.get(name); if (o) { if (!behind) o.behind = false; return o.p; }
  o = { got: 0, behind, size, aside: false, stop: null }; coming.set(name, o); const at = HOME + 'd/' + name + '.bin';
  o.p = pull(at, n => { o.got += n; tell(); }, o).then(async buf => {
    await (await caches.open(DATA)).put(at, new Response(buf)).catch(() => {});      // a full store only means: loaded again next time
    street?.done.add(name); return buf;
  }).finally(() => { if (coming.get(name) === o) coming.delete(name); tell(); });
  return o.p;
}
/* THE STREET AHEAD (web/game/game.js asks: {ahead: {map, files}}): its bundles come one after the other while the menu stands, and every screen hears how far it is:
   {street: {map, have, need}} in bytes over the line, counting only what was not in the store when the download of this street began (all there = no word at all). */
let street = null, told = 0, later = 0;
function tell(now) {
  if (!street) return; if (!now && Date.now() - told < 250) { later ||= setTimeout(() => { later = 0; tell(true); }, 260); return; }
  told = Date.now(); let have = 0, need = 0;
  for (const [name, size] of street.fresh) { need += size; have += street.done.has(name) ? size : Math.min(size, coming.get(name)?.got || 0); }
  const word = have + '/' + need; if (need && (word !== street.word || now)) voice?.postMessage({ street: { map: street.map, have, need } }); street.word = word;
}
async function ahead(map, files) {
  if (street?.map === map && street.run) { tell(true); return street.run; }
  let S; try { S = await read(); } catch { return; }
  const c = await caches.open(DATA), state = await caches.open(STATE), list = [...new Set(files.map(f => S.list.files[f]?.[0]).filter(i => i !== undefined))].map(i => S.list.bundles[i]);
  const done = new Set(); for (const [name] of list) if (await c.match(HOME + 'd/' + name + '.bin')) done.add(name);
  /* what was missing when it began is kept in the store: a worker the browser stopped in between goes on counting the same */
  const key = HOME + '__street_' + map, kept = await state.match(key).then(r => r?.json()).catch(() => null), names = kept?.some(n => !done.has(n) && list.some(b => b[0] === n)) ? new Set(kept) : new Set(list.filter(b => !done.has(b[0])).map(b => b[0]));
  const me = street = { map, list, done, fresh: list.filter(b => names.has(b[0])), word: '', run: null };
  if (names.size) await state.put(key, new Response(JSON.stringify([...names]))).catch(() => {});
  me.run = (async () => {
    tell(true);
    const behind = map === 'later';
    for (const [name, size] of list) {
      while (!me.done.has(name)) {
        while (behind && [...coming.values()].some(q => !q.behind)) await new Promise(ok => setTimeout(ok, 500));      // the game's own files first
        if (street !== me) return;
        try { await fetched(name, behind, size); me.done.add(name); } catch (e) { if (!e.aside) throw e; }
      }
      if (street !== me) return; tell();
    }
    tell(true); await state.delete(key);
  })().catch(() => { me.run = null; });      // a line that broke: the next ask goes on where it stopped; the player is told only when the game itself needs the file
  return me.run;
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
  const buf = await pull(HOME + 'd/list.bin?' + Date.now()); street = null;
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
      buf = await fetched(name).catch(e => { e.gone = e.status === 404; throw e; });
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
  const type = TYPE[path.split('.').pop().toLowerCase()] || 'application/octet-stream';
  let b;
  try {      /* only asked whether it is there (sys/boss_body.js asks for every boss): the list knows, not a byte of the pack is fetched */
    if (req.method === 'HEAD') { const f = (await read()).list.files[path]; return new Response(null, { status: f ? 200 : 404, headers: f ? { 'Content-Type': type, 'Content-Length': f[2] } : {} }); }
    b = await file(path); } catch (e) { voice?.postMessage({ lost: path }); return new Response('not loaded: ' + e.message, { status: 503 }); }
  if (!b) return new Response('not here', { status: 404 });
  const head = { 'Content-Type': type, 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (m && (m[1] || m[2])) {
    const n = b.length, from = m[1] ? +m[1] : Math.max(0, n - +m[2]), to = m[1] && m[2] ? Math.min(+m[2], n - 1) : n - 1;
    if (from > to) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + n } });
    head['Content-Range'] = `bytes ${from}-${to}/${n}`; head['Content-Length'] = to - from + 1;
    return new Response(b.slice(from, to + 1), { status: 206, headers: head });
  }
  head['Content-Length'] = b.length;
  return new Response(b.slice(), { headers: head });
}
addEventListener('fetch', e => { if (e.request.url.startsWith(PLAY) && /^(GET|HEAD)$/.test(e.request.method)) e.respondWith(answer(e.request)); });
