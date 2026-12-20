/*
 * Debug log: a local record of wrong suggestions, reported problems, errors
 * and other activity, so they can be looked at later (src/log/log.html).
 *
 * Off by default (setting debugLogEnabled). Stays on this computer in
 * chrome.storage.local under "debugLog" (an array, oldest first). Nothing is
 * sent anywhere. Text from pages goes through clip()/around(), which hide
 * private details before anything is saved.
 *
 * Loaded after settings.js in content scripts, the background service worker
 * and extension pages. No window or DOM is assumed.
 *
 * Entry: { id, t, kind, where, v, msg, data }
 *
 * Pages and content scripts buffer entries and send them to the background
 * with { type: 'pm-debug-log', entries }; the background (writer = true)
 * stores them with append().
 */
(function (root) {
  const PM = (root.AthenaWriter = root.AthenaWriter || {});
  if (PM.debug) return;

  const MAX_ENTRIES = 500;
  const MAX_MSG = 300;
  const MAX_JSON = 4000;
  const PREVIEW = 1500;
  const FLUSH_MS = 400;
  const FLUSH_COUNT = 20;
  const MAX_EARLY = 50;
  const KEY = 'debugLog';

  const chromeApi = typeof chrome !== 'undefined' && chrome ? chrome : null;
  const hasStorage = !!(chromeApi && chromeApi.storage && chromeApi.storage.local);

  let on = false;
  let loaded = false;
  let early = []; // entries logged before the setting was known
  let buffer = []; // entries waiting to be sent to the background
  let timer = 0;
  let counter = 0;
  let chain = Promise.resolve();
  let whereCache = null;
  let versionCache = null;
  let catching = false;

  function noop() {}

  function extBase() {
    try { return chromeApi && chromeApi.runtime && chromeApi.runtime.getURL ? chromeApi.runtime.getURL('') : ''; } catch (e) { return ''; }
  }

  function version() {
    if (versionCache != null) return versionCache;
    try { versionCache = String(chromeApi.runtime.getManifest().version || ''); } catch (e) { versionCache = ''; }
    return versionCache;
  }

  function where() {
    if (whereCache != null) return whereCache;
    let w = '';
    try {
      const loc = root.location;
      if (loc) {
        if (/^(chrome|moz)-extension:$/.test(loc.protocol)) {
          const file = String(loc.pathname || '').split('/').pop() || '';
          w = file.replace(/\.[^.]*$/, '');
        } else {
          w = loc.host || loc.protocol.replace(/:$/, '') || '';
        }
      }
    } catch (e) { w = ''; }
    whereCache = w;
    return w;
  }

  function newId(t) {
    counter = (counter + 1) % 1679616;
    return t.toString(36) + '-' + counter.toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  // A plain JSON-safe copy: functions and symbols dropped, Errors become
  // { message }, cycles become '[Circular]'.
  function safe(value, seen, depth) {
    if (value == null) return value === undefined ? undefined : null;
    const type = typeof value;
    if (type === 'string' || type === 'boolean') return value;
    if (type === 'number') return Number.isFinite(value) ? value : null;
    if (type === 'bigint') return String(value);
    if (type === 'function' || type === 'symbol') return undefined;
    if (value instanceof Error) return { message: String(value.message || value) };
    if (value instanceof Date) return isNaN(value) ? null : value.toISOString();
    if (typeof Node !== 'undefined' && value instanceof Node) return '[' + (value.nodeName || 'node') + ']';
    if (seen.has(value)) return '[Circular]';
    if (depth > 8) return '[Too deep]';
    seen.add(value);
    let out;
    if (Array.isArray(value)) {
      out = [];
      for (const v of value.slice(0, 200)) {
        const c = safe(v, seen, depth + 1);
        out.push(c === undefined ? null : c);
      }
    } else {
      out = {};
      for (const k of Object.keys(value).slice(0, 200)) {
        let v;
        try { v = value[k]; } catch (e) { continue; }
        const c = safe(v, seen, depth + 1);
        if (c !== undefined) out[k] = c;
      }
    }
    seen.delete(value);
    return out;
  }
  function safeCopy(value) {
    try {
      const c = safe(value, new Set(), 0);
      return c === undefined ? null : c;
    } catch (e) {
      return null;
    }
  }

  function trimStack(stack) {
    if (!stack) return '';
    const base = extBase();
    let s = String(stack).split('\n').slice(0, 6).join('\n');
    if (base) s = s.split(base).join('');
    return s.replace(/(chrome|moz)-extension:\/\/[^/\s]+\//g, '');
  }

  function makeEntry(kind, msg, data) {
    const t = Date.now();
    const entry = {
      id: newId(t),
      t,
      kind: String(kind || 'info').slice(0, 20),
      where: where(),
      v: version(),
      msg: String(msg == null ? '' : msg).slice(0, MAX_MSG),
      data: data === undefined ? null : safeCopy(data),
    };
    let json = '';
    try { json = JSON.stringify(entry); } catch (e) { json = ''; }
    if (json.length > MAX_JSON) {
      let dj = '';
      try { dj = JSON.stringify(entry.data); } catch (e) { dj = ''; }
      entry.data = { truncated: true, preview: dj.slice(0, PREVIEW) };
    }
    return entry;
  }

  // Private details (card numbers, keys, ...) replaced by • of the same length.
  function mask(text) {
    const s = String(text);
    if (typeof PM.aiMask !== 'function') return s;
    try {
      let spans = [];
      if (typeof PM.insightCheck === 'function') {
        try {
          const enabled = { sensitive: true, promise: false, term: false, date: false, relative: false, placeholder: false, plain: false };
          spans = (PM.insightCheck(s, { enabled }) || [])
            .filter((i) => i && i.type === 'sensitive')
            .map((i) => ({ offset: i.offset, length: i.length }));
        } catch (e) { spans = []; }
      }
      let r = PM.aiMask(s, spans);
      if (r && typeof r === 'object') r = r.text;
      return typeof r === 'string' ? r : s;
    } catch (e) {
      return s;
    }
  }

  function cut(s, max) {
    return s.length > max ? s.slice(0, Math.max(0, max - 1)) + '…' : s;
  }

  function clip(text, max) {
    const m = max == null ? 200 : Math.max(1, max | 0);
    const s = mask(String(text == null ? '' : text)).replace(/\s+/g, ' ');
    return cut(s, m);
  }

  // Context for an issue: the flagged part in ⟦ ⟧ with up to `pad` characters
  // each side, stopping at line breaks. … marks text cut off by the pad.
  function around(text, offset, length, pad) {
    const t = mask(String(text == null ? '' : text));
    const p = pad == null ? 80 : Math.max(0, pad | 0);
    const a = Math.min(t.length, Math.max(0, offset | 0));
    const b = Math.min(t.length, Math.max(a, a + (length | 0)));
    let start = Math.max(0, a - p);
    let leftMore = start > 0;
    const nlL = t.lastIndexOf('\n', a - 1);
    if (a > 0 && nlL !== -1 && nlL >= start) { start = nlL + 1; leftMore = false; }
    let end = Math.min(t.length, b + p);
    let rightMore = end < t.length;
    const nlR = t.indexOf('\n', b);
    if (nlR !== -1 && nlR < end) { end = nlR; rightMore = false; }
    const flat = (s) => s.replace(/\s+/g, ' ');
    return (leftMore ? '…' : '') + flat(t.slice(start, a)) + '⟦' + cut(flat(t.slice(a, b)), 200) + '⟧' +
      flat(t.slice(b, end)) + (rightMore ? '…' : '');
  }

  function send(entries) {
    try {
      const p = chromeApi.runtime.sendMessage({ type: 'pm-debug-log', entries });
      if (p && typeof p.catch === 'function') p.catch(noop);
    } catch (e) { /* the extension was reloaded under this page */ }
  }

  function flush() {
    clearTimeout(timer);
    timer = 0;
    if (debug.writer) return chain;
    if (!buffer.length) return Promise.resolve();
    const entries = buffer;
    buffer = [];
    send(entries);
    return Promise.resolve();
  }

  function dispatch(entry) {
    if (debug.writer) { append([entry]); return; }
    buffer.push(entry);
    if (buffer.length >= FLUSH_COUNT) flush();
    else if (!timer) timer = setTimeout(flush, FLUSH_MS);
  }

  function log(kind, msg, data) {
    try {
      if (!hasStorage) return;
      if (loaded && !on) return;
      const entry = makeEntry(kind, msg, data);
      if (!loaded) {
        if (early.length < MAX_EARLY) early.push(entry);
        return;
      }
      dispatch(entry);
    } catch (e) { /* never throw from log */ }
  }

  function error(where, err, data) {
    try {
      if (!hasStorage || (loaded && !on)) return;
      const message = err && typeof err === 'object' && err.message ? err.message : String(err);
      const d = data && typeof data === 'object' && !Array.isArray(data) ? { ...data } : data === undefined ? {} : { data };
      d.stack = trimStack(err && err.stack);
      log('error', `${where}: ${message}`, d);
    } catch (e) { /* never throw */ }
  }

  function isPlain(e) {
    return !!e && typeof e === 'object' && !Array.isArray(e) &&
      (Object.getPrototypeOf(e) === Object.prototype || Object.getPrototypeOf(e) === null) && typeof e.kind === 'string';
  }

  function append(entries) {
    if (!hasStorage) return Promise.resolve();
    const list = (Array.isArray(entries) ? entries : [entries]).filter(isPlain);
    chain = chain.then(async () => {
      if (!list.length) return;
      const got = await chromeApi.storage.local.get(KEY);
      const cur = got && Array.isArray(got[KEY]) ? got[KEY] : [];
      let next = cur.concat(list);
      if (next.length > MAX_ENTRIES) next = next.slice(next.length - MAX_ENTRIES);
      await chromeApi.storage.local.set({ [KEY]: next });
    }).catch(noop);
    return chain;
  }

  function read() {
    if (!hasStorage) return Promise.resolve([]);
    return Promise.resolve()
      .then(() => chromeApi.storage.local.get(KEY))
      .then((got) => (got && Array.isArray(got[KEY]) ? got[KEY] : []))
      .catch(() => []);
  }

  function clear() {
    if (!hasStorage) return Promise.resolve();
    buffer = [];
    chain = chain.then(() => chromeApi.storage.local.remove(KEY)).catch(noop);
    return chain;
  }

  function catchErrors() {
    if (catching || !hasStorage || typeof root.addEventListener !== 'function') return;
    catching = true;
    const fromUs = (...parts) => {
      const base = extBase();
      return !!base && parts.some((p) => p && String(p).includes(base));
    };
    root.addEventListener('error', (ev) => {
      try {
        const err = ev && ev.error;
        if (!fromUs(ev && ev.filename, err && err.stack)) return;
        const file = String((ev && ev.filename) || '').split(extBase()).join('');
        error('Uncaught error', err || (ev && ev.message) || 'unknown', { file, line: ev.lineno || 0, col: ev.colno || 0 });
      } catch (e) { /* ignore */ }
    });
    root.addEventListener('unhandledrejection', (ev) => {
      try {
        const reason = ev && ev.reason;
        if (!fromUs(reason && reason.stack)) return;
        error('Unhandled promise', reason || 'unknown');
      } catch (e) { /* ignore */ }
    });
  }

  function applySetting(value) {
    on = !!value;
    const wasLoaded = loaded;
    loaded = true;
    if (!wasLoaded) {
      const pending = early;
      early = [];
      if (on) pending.forEach(dispatch);
    }
    if (!on) {
      buffer = [];
      clearTimeout(timer);
      timer = 0;
    }
  }

  const debug = {
    enabled: () => on,
    log,
    error,
    catchErrors,
    clip,
    around,
    read,
    clear,
    append,
    flush,
    writer: false,
    MAX_ENTRIES,
  };
  PM.debug = debug;

  if (hasStorage) {
    try {
      if (chromeApi.storage.onChanged) {
        chromeApi.storage.onChanged.addListener((changes, area) => {
          if (area === 'sync' && changes && changes.debugLogEnabled) applySetting(changes.debugLogEnabled.newValue);
        });
      }
    } catch (e) { /* ignore */ }
    Promise.resolve()
      .then(() => (chromeApi.storage.sync ? chromeApi.storage.sync.get('debugLogEnabled') : {}))
      .then((got) => { if (!loaded) applySetting(got && got.debugLogEnabled); })
      .catch(() => { if (!loaded) applySetting(false); });
  }
})(globalThis);
