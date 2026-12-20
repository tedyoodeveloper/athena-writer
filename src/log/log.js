/*
 * The Debug log page. Lists what src/shared/debuglog.js saved, newest first,
 * with filters, search, copy and download. Updates live while it is open.
 * Every row is built with textContent: the log holds text from web pages.
 */
(async function () {
  const PM = globalThis.AthenaWriter || {};
  const $ = (id) => document.getElementById(id);
  const hasChrome = typeof chrome !== 'undefined' && !!(chrome && chrome.storage && chrome.storage.local);
  const PAGE = 200;

  const GROUPS = {
    all: () => true,
    wrong: (e) => e.kind === 'wrong',
    report: (e) => e.kind === 'report',
    error: (e) => e.kind === 'error',
    activity: (e) => e.kind !== 'wrong' && e.kind !== 'report' && e.kind !== 'error',
  };

  let entries = [];
  let enabled = false;
  let show = 'all';
  let query = '';
  let limit = PAGE;
  const open = new Set();

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  let snackTimer = 0;
  function snack(text) {
    $('snack').textContent = text;
    $('snack').hidden = false;
    clearTimeout(snackTimer);
    snackTimer = setTimeout(() => { $('snack').hidden = true; }, 1800);
  }

  function dataJson(e) {
    try { return JSON.stringify(e.data == null ? null : e.data, null, 2); } catch (err) { return 'null'; }
  }

  function matches(e) {
    if (!query) return true;
    let data = '';
    try { data = JSON.stringify(e.data); } catch (err) { data = ''; }
    return [e.msg, e.where, data].some((v) => String(v || '').toLowerCase().includes(query));
  }

  function filtered() {
    return entries.filter((e) => GROUPS[show](e) && matches(e)).reverse();
  }

  function when(t) {
    const d = new Date(t);
    if (isNaN(d)) return '';
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
  }

  const LABELS = {
    error: 'Error', wrong: 'Wrong', report: 'Report', fix: 'Fix', check: 'Check',
    claude: 'Claude', dictation: 'Dictation', docs: 'Docs', info: 'Info',
  };

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      snack('Copied');
    } catch (err) {
      snack('Could not copy');
    }
  }

  function row(e) {
    const wrap = el('div', 'entry');
    const btn = el('button', 'row');
    btn.type = 'button';
    const isOpen = open.has(e.id);
    btn.setAttribute('aria-expanded', String(isOpen));
    const kind = String(e.kind || 'info');
    btn.append(
      el('span', 'when', when(e.t)),
      el('span', 'kind k-' + kind.replace(/[^a-z]/gi, ''), LABELS[kind] || kind),
      el('span', 'where', String(e.where || '')),
      el('span', 'msg', String(e.msg || '')),
    );
    const detailId = 'd-' + String(e.id || '').replace(/[^\w-]/g, '');
    btn.setAttribute('aria-controls', detailId);
    wrap.append(btn);
    const detail = el('div', 'detail');
    detail.id = detailId;
    detail.hidden = !isOpen;
    if (isOpen) fillDetail(detail, e);
    btn.addEventListener('click', () => {
      const now = !open.has(e.id);
      if (now) open.add(e.id); else open.delete(e.id);
      btn.setAttribute('aria-expanded', String(now));
      detail.hidden = !now;
      if (now && !detail.firstChild) fillDetail(detail, e);
    });
    wrap.append(detail);
    return wrap;
  }

  function fillDetail(detail, e) {
    detail.append(el('pre', '', dataJson(e)));
    const c = el('button', 'secondary small', 'Copy');
    c.type = 'button';
    c.title = 'Copy this entry as JSON';
    c.addEventListener('click', () => copy(JSON.stringify(e, null, 2)));
    detail.append(c);
  }

  function render() {
    for (const chip of document.querySelectorAll('.chip')) {
      const key = chip.dataset.show;
      const on = key === show;
      chip.classList.toggle('on', on);
      chip.setAttribute('aria-pressed', String(on));
      const n = entries.filter(GROUPS[key]).length;
      chip.querySelector('.n').textContent = n ? String(n) : '';
    }
    $('count').textContent = entries.length ? `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}` : '';
    $('enabled').checked = enabled;

    const list = filtered();
    const frag = document.createDocumentFragment();
    for (const e of list.slice(0, limit)) frag.append(row(e));
    $('list').replaceChildren(frag);
    $('more').hidden = list.length <= limit;

    const empty = $('empty');
    if (!entries.length) {
      empty.textContent = enabled
        ? 'Nothing logged yet.'
        : 'The debug log is off. Turn it on, then use Athena Writer as usual.';
      empty.hidden = false;
    } else if (!list.length) {
      empty.textContent = 'Nothing matches.';
      empty.hidden = false;
    } else {
      empty.hidden = true;
    }
    const none = !list.length;
    $('copyAll').disabled = none;
    $('download').disabled = none;
    $('clear').disabled = !entries.length;
  }

  // --- events ------------------------------------------------------------------
  for (const chip of document.querySelectorAll('.chip')) {
    chip.addEventListener('click', () => { show = chip.dataset.show; limit = PAGE; render(); });
  }
  $('search').addEventListener('input', (ev) => {
    query = ev.target.value.trim().toLowerCase();
    limit = PAGE;
    render();
  });
  $('more').addEventListener('click', () => { limit += PAGE; render(); });
  $('copyAll').addEventListener('click', () => copy(JSON.stringify(filtered(), null, 2)));
  $('download').addEventListener('click', () => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `athena-writer-debug-log-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
    const blob = new Blob([JSON.stringify(filtered(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = el('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $('clear').addEventListener('click', async () => {
    if (!confirm('Delete every entry in the debug log?')) return;
    if (PM.debug) await PM.debug.clear();
    entries = [];
    open.clear();
    render();
  });
  $('enabled').addEventListener('change', (ev) => {
    enabled = ev.target.checked;
    if (hasChrome && PM.saveSettings) {
      Promise.resolve(PM.saveSettings({ debugLogEnabled: enabled })).catch(() => {});
    }
    render();
  });

  // --- load ----------------------------------------------------------------------
  if (!hasChrome) {
    $('enabled').disabled = true;
    render();
    return;
  }

  try {
    const s = PM.loadSettings ? await PM.loadSettings() : await chrome.storage.sync.get('debugLogEnabled');
    enabled = !!(s && s.debugLogEnabled);
  } catch (err) { enabled = false; }
  try { entries = PM.debug ? await PM.debug.read() : []; } catch (err) { entries = []; }
  render();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.debugLog) {
      const v = changes.debugLog.newValue;
      entries = Array.isArray(v) ? v : [];
      render();
    }
    if (area === 'sync' && changes.debugLogEnabled) {
      enabled = !!changes.debugLogEnabled.newValue;
      render();
    }
  });
})();
