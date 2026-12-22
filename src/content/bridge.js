/*
 * Clio bridge: lets an open Clio page (a docs app) read your notes and
 * action items, and tick actions off.
 *
 * Only listeners are registered here. Nothing happens on a page that never
 * sends an `clio:` event. The page and this script talk with CustomEvents on
 * `document` whose `detail` is a JSON string:
 *
 *   page  clio:ping {v:1}                    -> clio:pong {v:1, ext, version, paired}
 *   page  clio:pull {v:1, key}               -> clio:notes {v:1, ok:true, notes}
 *                                                or {v:1, ok:false, reason:"key"|"off"}
 *   page  clio:done {v:1, key, items:[{id, done, doneAt}]}
 *   ext   clio:changed {v:1}                 after the notes change (only in a frame
 *                                             that has pulled with the right key)
 *
 * The saved key never enters this script: the background checks it, so a page
 * gets notes only by presenting the key the user pasted into Settings → Clio.
 */
(function () {
  'use strict';
  const G = globalThis;
  if (G.__athenaClioBridge) return;
  G.__athenaClioBridge = true;
  if (typeof document === 'undefined' || typeof chrome === 'undefined' || !chrome.runtime) return;

  const MAX_SMALL = 2048; // ping and pull
  const MAX_DONE = 256 * 1024; // a batch of ticks
  const PULLS_PER_MINUTE = 20;
  const OTHERS_PER_MINUTE = 60;
  const recent = { pull: [], other: [] };
  let paired = false; // this frame pulled with the right key
  let watching = false;
  let changedTimer = 0;

  function allow(bucket, limit) {
    const now = Date.now();
    const times = recent[bucket];
    while (times.length && times[0] <= now - 60000) times.shift();
    if (times.length >= limit) return false;
    times.push(now);
    return true;
  }

  function read(e, max) {
    const d = e && e.detail;
    if (typeof d !== 'string' || !d || d.length > max) return null;
    try {
      const o = JSON.parse(d);
      return o && typeof o === 'object' && !Array.isArray(o) && o.v === 1 ? o : null;
    } catch (err) {
      return null;
    }
  }

  function send(type, obj) {
    document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(obj) }));
  }

  function ask(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          void chrome.runtime.lastError;
          resolve(res && typeof res === 'object' ? res : null);
        });
      } catch (err) {
        resolve(null); // extension reloaded or removed
      }
    });
  }

  function watch() {
    if (watching || !chrome.storage || !chrome.storage.onChanged) return;
    watching = true;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.notes || !paired) return;
      clearTimeout(changedTimer);
      changedTimer = setTimeout(() => { if (paired) send('clio:changed', { v: 1 }); }, 150);
    });
  }

  document.addEventListener('clio:ping', (e) => {
    if (!read(e, MAX_SMALL) || !allow('other', OTHERS_PER_MINUTE)) return;
    ask({ type: 'pm-clio-status' }).then((res) => {
      let version = '';
      try { version = chrome.runtime.getManifest().version; } catch (err) { /* reloaded */ }
      send('clio:pong', { v: 1, ext: 'Athena Writer', version, paired: !!(res && res.paired) });
    });
  });

  document.addEventListener('clio:pull', (e) => {
    const d = read(e, MAX_SMALL);
    if (!d || !allow('pull', PULLS_PER_MINUTE)) return;
    const key = typeof d.key === 'string' ? d.key : '';
    ask({ type: 'pm-clio-pull', key }).then((res) => {
      if (res && res.throttled) return;
      if (res && res.ok && Array.isArray(res.notes)) {
        paired = true;
        watch();
        send('clio:notes', { v: 1, ok: true, notes: res.notes });
      } else {
        paired = false;
        send('clio:notes', { v: 1, ok: false, reason: res && res.reason === 'key' ? 'key' : 'off' });
      }
    });
  });

  document.addEventListener('clio:done', (e) => {
    const d = read(e, MAX_DONE);
    if (!d || typeof d.key !== 'string' || !Array.isArray(d.items) || !allow('other', OTHERS_PER_MINUTE)) return;
    const items = [];
    for (const it of d.items.slice(0, 1000)) {
      if (!it || typeof it.id !== 'string' || it.id.length > 200 || typeof it.done !== 'boolean') continue;
      items.push({ id: it.id, done: it.done, doneAt: Number.isFinite(it.doneAt) ? it.doneAt : null });
    }
    if (items.length) ask({ type: 'pm-clio-done', key: d.key, items });
  });
})();
