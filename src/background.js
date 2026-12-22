/*
 * Background worker: sends text to LanguageTool or a translation service when
 * the user has chosen one (content scripts can't make cross-origin calls),
 * runs the right-click menu, and saves notes.
 * Chrome runs this as a service worker; Firefox loads it as a background script
 * after settings.js.
 */
if (typeof importScripts === 'function' && !(self.AthenaWriter && self.AthenaWriter.DEFAULTS)) {
  importScripts('shared/settings.js', 'shared/debuglog.js', 'shared/notes.js', 'shared/kb.js', 'shared/rules.js', 'shared/insights.js',
    'shared/style.js', 'shared/confidence.js', 'shared/spell.js', 'shared/claude.js', 'shared/plugins.js', 'shared/aicheck.js');
}

const PM = self.AthenaWriter;
// The debug log has one writer, this worker, so entries from many tabs never collide.
if (PM.debug) {
  PM.debug.writer = true;
  PM.debug.catchErrors();
}
const dlog = (kind, text, data) => {
  try { if (PM.debug) PM.debug.log(kind, text, data); } catch (e) { /* logging must never break a check */ }
};
const PUBLIC_SERVER = 'https://api.languagetool.org';
const PREMIUM_SERVER = 'https://api.languagetoolplus.com';
const CACHE_MAX = 200;
const cache = new Map();
let backoffUntil = 0;

chrome.runtime.onInstalled.addListener((details) => {
  setupMenus();
  // First run: show the settings page so people choose an engine knowingly.
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
});

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'pm-translate', title: 'Translate “%s”', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'pm-note-add', title: 'Add to notes', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'pm-action-add', title: 'Add as action', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'pm-kb-add', title: 'Add “%s” to Knowledge Base', contexts: ['selection'] });
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const text = String(info.selectionText || '').trim();
  if (info.menuItemId === 'pm-translate' && tab && tab.id != null) {
    chrome.tabs.sendMessage(tab.id, { type: 'pm-translate-selection', text }, { frameId: info.frameId || 0 })
      .catch(() => {});
  } else if (info.menuItemId === 'pm-kb-add') {
    openOptions('kb-new=' + encodeURIComponent(text.slice(0, 120)));
  } else if (info.menuItemId === 'pm-note-add' || info.menuItemId === 'pm-action-add') {
    const kind = info.menuItemId === 'pm-action-add' ? 'action' : 'note';
    addNote({ kind, text, url: (tab && tab.url) || info.pageUrl, title: (tab && tab.title) || '' }).then((item) => {
      if (item && tab && tab.id != null) {
        chrome.tabs.sendMessage(tab.id, { type: 'pm-note-added', kind }, { frameId: info.frameId || 0 })
          .catch(() => {});
      }
    });
  }
});

// Writes are queued so two quick saves never overwrite each other.
let notesQueue = Promise.resolve();
function addNote(input) {
  const run = notesQueue.then(async () => {
    const item = PM.makeNote(input);
    if (!item) return null;
    const notes = await PM.loadNotes();
    await PM.saveNotes(PM.insertNote(notes, item));
    return item;
  });
  notesQueue = run.catch(() => null);
  return run;
}

// ---------------------------------------------------------------------------
// Clio bridge (src/content/bridge.js asks; the key is checked only here).
// chrome.storage.local: clioKey, clioEnabled, clioLastPull {at, host}.
const CLIO_PULLS_PER_MINUTE = 120; // across all tabs; each frame is also limited to 20
const clioPullTimes = [];

async function clioAccess(key) {
  const got = await chrome.storage.local.get(['clioKey', 'clioEnabled']);
  const saved = typeof got.clioKey === 'string' ? got.clioKey : '';
  if (!saved || !got.clioEnabled) return 'off';
  return PM.clioKeyMatches(key, saved) ? 'ok' : 'key';
}

function hostOf(url) {
  try { return new URL(url).host; } catch (e) { return ''; }
}

async function clioPull(key, sender) {
  const now = Date.now();
  while (clioPullTimes.length && clioPullTimes[0] <= now - 60000) clioPullTimes.shift();
  if (clioPullTimes.length >= CLIO_PULLS_PER_MINUTE) return { ok: false, throttled: true };
  clioPullTimes.push(now);
  const access = await clioAccess(key);
  if (access !== 'ok') return { ok: false, reason: access };
  const notes = PM.clioNotes(await PM.loadNotes());
  // Remember when and from where, for the status line in Settings (not on every pull).
  const host = hostOf((sender && sender.url) || '');
  const { clioLastPull: last } = await chrome.storage.local.get('clioLastPull');
  if (!last || last.host !== host || now - (last.at || 0) > 60000) {
    await chrome.storage.local.set({ clioLastPull: { at: now, host } });
  }
  return { ok: true, notes };
}

function clioDone(key, items) {
  return clioAccess(key).then((access) => {
    if (access !== 'ok') return { ok: false, reason: access };
    const run = notesQueue.then(async () => {
      const notes = await PM.loadNotes();
      const res = PM.clioApplyDone(notes, items);
      if (res.changed) await PM.saveNotes(res.notes);
      return { ok: true, changed: res.changed };
    });
    notesQueue = run.catch(() => null);
    return run;
  });
}

// Side panel where the browser has one (Chrome), otherwise a tab.
async function openNotes(sender) {
  const url = chrome.runtime.getURL('src/notes/notes.html');
  try {
    if (chrome.sidePanel && sender && sender.tab && sender.tab.windowId != null) {
      await chrome.sidePanel.open({ windowId: sender.tab.windowId });
      return;
    }
  } catch (e) { /* needs a user gesture; fall back to a tab */ }
  try {
    if (typeof browser !== 'undefined' && browser.sidebarAction) {
      await browser.sidebarAction.open();
      return;
    }
  } catch (e) { /* fall back to a tab */ }
  const [existing] = await chrome.tabs.query({ url });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    if (existing.windowId != null) chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
  } else {
    await chrome.tabs.create({ url });
  }
}

function openOptions(hash) {
  if (!hash) return chrome.runtime.openOptionsPage();
  return chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html#' + hash) });
}

chrome.storage.onChanged.addListener(() => {
  cache.clear();
  if (typeof PM.aiCheckCacheClear === 'function') PM.aiCheckCacheClear();
});

// Check with Claude: at most 30 checks per rolling minute across all tabs.
const AI_CHECK_PER_MINUTE = 30;
const aiCheckTimes = [];
function aiCheck(text) {
  if (typeof PM.claudeCheck !== 'function') {
    return Promise.resolve({ error: 'Check with Claude is not available.', code: 'internal' });
  }
  const now = Date.now();
  while (aiCheckTimes.length && aiCheckTimes[0] <= now - 60000) aiCheckTimes.shift();
  if (aiCheckTimes.length >= AI_CHECK_PER_MINUTE) {
    return Promise.resolve({ error: 'Too many Claude checks in a minute. Athena Writer will try again shortly.', code: 'throttled' });
  }
  aiCheckTimes.push(now);
  return PM.claudeCheck({ text }).then((res) => {
    const ms = Date.now() - now;
    if (res && res.ok) {
      dlog('claude', `Claude read ${text.length} characters in ${ms} ms: ${res.issues.length} suggestion${res.issues.length === 1 ? '' : 's'}`,
        { model: res.model, partial: !!res.partial, checkedEnd: res.checkedEnd });
    } else {
      dlog('error', `Claude check failed: ${(res && res.error) || 'no answer'}`, { code: res && res.code, ms, characters: text.length });
    }
    return res;
  });
}

// The spelling dictionary (dict/words.txt) is read once, the first time a page asks.
let spellLoading = null;
function spellReady() {
  if (PM.spellReady && PM.spellReady()) return Promise.resolve(true);
  if (!spellLoading) {
    spellLoading = fetch(chrome.runtime.getURL('dict/words.txt'))
      .then((r) => r.text())
      .then((t) => PM.spellLoad(t) > 0)
      .catch((e) => {
        spellLoading = null;
        dlog('error', `The spelling dictionary could not be loaded: ${(e && e.message) || e}`, {});
        return false;
      });
  }
  return spellLoading;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'pm-spell') {
    spellReady().then((ok) => sendResponse(ok ? { ok: true, results: PM.spellLookup(msg.words) } : { ok: false }),
      () => sendResponse({ ok: false }));
    return true; // async response
  }
  if (msg.type === 'pm-lt-check') {
    checkWithLanguageTool(String(msg.text || '')).then((res) => {
      if (res && res.error) dlog('error', `LanguageTool check failed: ${res.error}`, { characters: String(msg.text || '').length });
      sendResponse(res);
    }, (err) => {
      dlog('error', `LanguageTool check failed: ${(err && err.message) || err}`, { characters: String(msg.text || '').length });
      sendResponse({ error: (err && err.message) || String(err) });
    });
    return true; // async response
  }
  if (msg.type === 'pm-translate') {
    translateRemote(String(msg.text || ''), String(msg.to || 'en')).then(sendResponse, (err) =>
      sendResponse({ error: (err && err.message) || String(err) }));
    return true;
  }
  if (msg.type === 'pm-notes-add') {
    const tab = _sender && _sender.tab;
    addNote({ kind: msg.kind, text: msg.text, url: msg.url || (tab && tab.url), title: msg.title || (tab && tab.title), due: msg.due })
      .then((item) => sendResponse(item ? { ok: true, id: item.id } : { error: 'Nothing to save.' }),
        (err) => sendResponse({ error: (err && err.message) || String(err) }));
    return true;
  }
  if (msg.type === 'pm-clio-status') {
    chrome.storage.local.get('clioKey').then((got) => sendResponse({ paired: !!(got && got.clioKey) }),
      () => sendResponse({ paired: false }));
    return true;
  }
  if (msg.type === 'pm-clio-pull') {
    clioPull(typeof msg.key === 'string' ? msg.key : '', _sender)
      .then(sendResponse, () => sendResponse({ ok: false, reason: 'off' }));
    return true;
  }
  if (msg.type === 'pm-clio-done') {
    clioDone(typeof msg.key === 'string' ? msg.key : '', Array.isArray(msg.items) ? msg.items : [])
      .then(sendResponse, () => sendResponse({ ok: false, reason: 'off' }));
    return true;
  }
  if (msg.type === 'pm-ai-status') {
    aiStatus().then(sendResponse, () => sendResponse({ connected: false, model: '', plugins: [] }));
    return true;
  }
  if (msg.type === 'pm-ai-rewrite') {
    const tab = _sender && _sender.tab;
    const page = msg.page && typeof msg.page === 'object' ? msg.page : { title: (tab && tab.title) || '', url: (tab && tab.url) || '' };
    PM.claudeRewrite({ text: msg.text, instruction: msg.instruction, preset: msg.preset, page })
      .then(sendResponse, (err) => sendResponse({ error: (err && err.message) || String(err), code: 'internal' }));
    return true;
  }
  if (msg.type === 'pm-ai-check') {
    aiCheck(String(msg.text == null ? '' : msg.text))
      .then(sendResponse, (err) => sendResponse({ error: (err && err.message) || String(err), code: 'internal' }));
    return true;
  }
  if (msg.type === 'pm-ai-test') {
    PM.claudeTest().then(sendResponse, (err) => sendResponse({ error: (err && err.message) || String(err), code: 'internal' }));
    return true;
  }
  if (msg.type === 'pm-open-notes') {
    openNotes(_sender).catch(() => {});
    return false;
  }
  if (msg.type === 'pm-debug-log') {
    if (PM.debug && Array.isArray(msg.entries)) PM.debug.append(msg.entries.slice(0, 100)).catch(() => {});
    return false;
  }
  if (msg.type === 'pm-open-log') {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/log/log.html') });
    return false;
  }
  if (msg.type === 'pm-open-options') {
    openOptions(typeof msg.hash === 'string' ? msg.hash : '');
  }
  return false;
});

async function checkWithLanguageTool(text) {
  const s = await PM.loadSettings();
  const premium = !!(s.ltUsername && s.ltApiKey);
  let server = String(s.ltServer || PUBLIC_SERVER).replace(/\/+$/, '');
  if (premium && server === PUBLIC_SERVER) server = PREMIUM_SERVER;
  const language = s.language || 'auto';

  const key = [server, language, premium ? s.ltUsername : '', text].join('\u0000');
  if (cache.has(key)) {
    const hit = cache.get(key);
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  if (Date.now() < backoffUntil) return { error: 'rate-limited' };

  const body = new URLSearchParams();
  body.set('text', text);
  body.set('language', language);
  if (language === 'auto') body.set('preferredVariants', 'en-US,de-DE,pt-BR,ca-ES');
  if (premium) {
    body.set('username', s.ltUsername);
    body.set('apiKey', s.ltApiKey);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let res;
  try {
    res = await fetch(server + '/v2/check', {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body,
      credentials: 'omit',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
  if (res.status === 429) {
    backoffUntil = Date.now() + 60000;
    return { error: 'rate-limited' };
  }
  if (!res.ok) return { error: `HTTP ${res.status}` };

  const data = await res.json();
  const issues = (data.matches || []).map(toIssue).filter(Boolean);
  const lang = data.language || {};
  const out = { issues, language: (lang.detectedLanguage && lang.detectedLanguage.code) || lang.code || '' };
  cache.set(key, out);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return out;
}

function toIssue(m) {
  if (!m || typeof m.offset !== 'number' || typeof m.length !== 'number') return null;
  const rule = m.rule || {};
  const kind = rule.issueType || '';
  let type = 'style';
  if (kind === 'misspelling') type = 'spelling';
  else if (kind === 'typographical' || kind === 'whitespace') type = 'punctuation';
  else if (['grammar', 'duplication', 'inconsistency', 'uncategorized', 'non-conformance'].includes(kind)) type = 'grammar';
  return {
    offset: m.offset,
    length: m.length,
    message: String(m.message || ''),
    shortMessage: String(m.shortMessage || (rule.category && rule.category.name) || ''),
    replacements: (m.replacements || []).slice(0, 5).map((r) => String(r.value)),
    type,
    ruleId: 'LT:' + (rule.id || 'UNKNOWN'),
    source: 'languagetool',
  };
}

// -----------------------------------------------------------------------------
// Translation through a server (the on-device engine runs in the content script).
async function translateRemote(text, to) {
  const s = await PM.loadSettings();
  if (!text.trim()) return { text: '', to };
  if (s.translateEngine === 'libretranslate') {
    const server = String(s.libreServer || '').replace(/\/+$/, '');
    const body = { q: text, source: 'auto', target: to === 'zh' ? 'zh-Hans' : to, format: 'text' };
    if (s.libreApiKey) body.api_key = s.libreApiKey;
    const res = await fetch(server + '/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: data.error || `LibreTranslate error ${res.status}` };
    const from = data.detectedLanguage && data.detectedLanguage.language;
    return { text: data.translatedText, from, to };
  }
  if (s.translateEngine === 'mymemory') {
    // MyMemory takes up to 500 bytes per request, so long text goes in pieces.
    const target = to === 'zh' ? 'zh-CN' : to === 'zh-Hant' ? 'zh-TW' : to;
    let out = '';
    let from = null;
    for (const piece of splitText(text, 400)) {
      const core = piece.trim();
      const trailing = piece.slice(piece.trimEnd().length);
      const leading = piece.slice(0, piece.length - piece.trimStart().length);
      if (!core) { out += piece; continue; }
      const url = 'https://api.mymemory.translated.net/get?' +
        new URLSearchParams({ q: core, langpair: 'autodetect|' + target });
      const res = await fetch(url, { credentials: 'omit' });
      if (!res.ok) return { error: `MyMemory error ${res.status}` };
      const d = await res.json();
      if (d.quotaFinished) return { error: 'MyMemory’s free daily limit is used up. Try again tomorrow or pick another service.' };
      if (String(d.responseStatus) !== '200') {
        if (/DISTINCT LANGUAGES/i.test(d.responseDetails || '')) return { text, from: to, to, same: true };
        return { error: d.responseDetails || 'MyMemory could not translate this text.' };
      }
      out += leading + d.responseData.translatedText + trailing;
      from = from || d.responseData.detectedLanguage || null;
    }
    return { text: out, from, to };
  }
  return { error: 'Choose a translation service in Athena Writer settings.' };
}

// Split text into pieces of at most `max` characters, at sentence ends when possible.
function splitText(text, max) {
  const sentences = text.match(/[^.!?\n]+[.!?\n]*\s*|[.!?\n]+\s*/g) || [text];
  const pieces = [];
  let cur = '';
  for (let sentence of sentences) {
    while (sentence.length > max) {
      if (cur) { pieces.push(cur); cur = ''; }
      pieces.push(sentence.slice(0, max));
      sentence = sentence.slice(max);
    }
    if (cur && (cur + sentence).length > max) { pieces.push(cur); cur = ''; }
    cur += sentence;
  }
  if (cur) pieces.push(cur);
  return pieces;
}

// -----------------------------------------------------------------------------
// Claude connection status for the page UI. Never includes the API key.
async function aiStatus() {
  const ai = await PM.loadAI();
  return {
    connected: !!String(ai.apiKey || '').trim(),
    model: ai.model,
    plugins: (PM.PLUGINS || []).map((p) => {
      const cfg = (ai.plugins || {})[p.id] || {};
      let ready = false;
      try { ready = !!cfg.enabled && (!p.ready || !!p.ready(cfg)); } catch (e) { ready = false; }
      return { id: p.id, name: p.name, enabled: !!cfg.enabled, ready };
    }),
  };
}
