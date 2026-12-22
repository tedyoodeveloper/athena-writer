(async function () {
  const PM = globalThis.AthenaWriter;
  const $ = (id) => document.getElementById(id);
  let s = await PM.loadSettings();
  let kb = await PM.loadKB();
  let snippets = await PM.loadSnippets();
  let ai = PM.loadAI ? await PM.loadAI() : null;

  const lines = (v) => [...new Set(v.split('\n').map((x) => x.trim()).filter(Boolean))];
  const radio = (name) => document.querySelector(`input[name=${name}]:checked`).value;
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  function say(node, text, kind) {
    node.textContent = text;
    node.className = 'hint ' + (kind || '');
  }

  // ===========================================================================
  // Main settings (saved with the Save button)
  for (const [code, name] of PM.LANGUAGES) {
    const o = el('option', '', name);
    o.value = code;
    $('translateTo').append(o);
  }

  function fill() {
    document.querySelector(`input[name=engine][value="${s.engine}"]`).checked = true;
    $('ltServer').value = s.ltServer;
    $('language').value = s.language;
    $('ltUsername').value = s.ltUsername;
    $('ltApiKey').value = s.ltApiKey;
    $('dictionary').value = (s.ignoredWords || []).join('\n');
    $('sites').value = (s.disabledSites || []).join('\n');
    const engine = document.querySelector(`input[name=translateEngine][value="${s.translateEngine}"]`);
    (engine || document.querySelector('input[name=translateEngine]')).checked = true;
    $('libreServer').value = s.libreServer;
    $('libreApiKey').value = s.libreApiKey;
    $('translateTo').value = s.translateTo || PM.defaultTargetLanguage();
    $('kbEnabled').checked = s.kbEnabled;
    $('translateEnabled').checked = s.translateEnabled;
    $('instaFixBubble').checked = s.instaFixBubble !== false;
    $('notesEnabled').checked = s.notesEnabled !== false;
    for (const sw of autoSwitches) sw.checked = !!s[sw.dataset.setting];
    toggleNested();
    renderRules();
    renderHidden();
    renderPrefs();
    renderShortcuts();
    renderDictation();
  }

  function toggleNested() {
    $('ltSettings').hidden = radio('engine') !== 'languagetool';
    $('libreSettings').hidden = radio('translateEngine') !== 'libretranslate';
  }

  $('browserStatus').textContent = typeof Translator !== 'undefined'
    ? 'Available in this browser.'
    : 'Not available in this browser (needs Chrome 138 or later); choose another option.';

  function collect() {
    return {
      engine: radio('engine'),
      ltServer: ($('ltServer').value.trim() || PM.DEFAULTS.ltServer).replace(/\/+$/, ''),
      language: $('language').value,
      ltUsername: $('ltUsername').value.trim(),
      ltApiKey: $('ltApiKey').value.trim(),
      ignoredWords: lines($('dictionary').value).map((w) => w.toLowerCase()),
      disabledSites: lines($('sites').value).map((d) =>
        PM.siteKey(d.replace(/^[a-z]+:\/\//i, '').replace(/[/:].*$/, ''))),
      translateEngine: radio('translateEngine'),
      libreServer: ($('libreServer').value.trim() || PM.DEFAULTS.libreServer).replace(/\/+$/, ''),
      libreApiKey: $('libreApiKey').value.trim(),
      translateTo: $('translateTo').value,
    };
  }

  // Must be called straight from a click: permission prompts need a user gesture.
  async function save() {
    const next = collect();
    const origins = [];
    try {
      if (next.engine === 'languagetool') origins.push(new URL(next.ltServer).origin + '/*');
      if (next.translateEngine === 'libretranslate') origins.push(new URL(next.libreServer).origin + '/*');
    } catch (e) {
      say($('status'), 'A server address is not a valid URL.', 'err');
      return false;
    }
    if (origins.length) {
      const granted = await chrome.permissions.request({ origins });
      if (!granted) {
        say($('status'), 'Athena Writer needs permission to contact that server to use it.', 'err');
        return false;
      }
    }
    await PM.saveSettings(next);
    s = { ...s, ...next };
    fill();
    say($('status'), 'Saved.', 'ok');
    setTimeout(() => say($('status'), ''), 2500);
    return true;
  }

  function renderRules() {
    const ul = $('rules');
    ul.textContent = '';
    const ids = s.disabledRules || [];
    $('noRules').hidden = ids.length > 0;
    for (const id of ids) {
      const li = el('li');
      const text = el('span', 'label', (s.ruleLabels && s.ruleLabels[id]) || id);
      text.append(el('span', 'id', id));
      const btn = el('button', 'secondary small', 'Turn back on');
      btn.type = 'button';
      btn.addEventListener('click', async () => {
        const disabledRules = (s.disabledRules || []).filter((x) => x !== id);
        const ruleLabels = { ...(s.ruleLabels || {}) };
        delete ruleLabels[id];
        await PM.saveSettings({ disabledRules, ruleLabels });
        s = { ...s, disabledRules, ruleLabels };
        renderRules();
      });
      li.append(text, btn);
      ul.append(li);
    }
  }

  // ===========================================================================
  // Writing preferences, drawn from the catalog in src/shared/style.js. Each
  // control saves itself.
  function claudeChecking() {
    return !!s.claudeCheck && !!(ai && ai.apiKey);
  }
  async function savePref(id, value) {
    const pref = PM.stylePref(id);
    const writingPrefs = { ...(s.writingPrefs || {}) };
    if (value === pref.def) delete writingPrefs[id];
    else writingPrefs[id] = value;
    s = { ...s, writingPrefs };
    await PM.saveSettings({ writingPrefs });
  }
  function renderPrefs() {
    if (!PM.STYLE_PREFS) return;
    const form = $('prefFormality');
    if (!form.options.length) {
      for (const f of PM.STYLE_FORMALITY) {
        const o = el('option', '', f.label);
        o.value = f.value;
        form.append(o);
      }
    }
    form.value = PM.styleFormality(s);
    $('prefFormalityNote').textContent = (PM.STYLE_FORMALITY.find((f) => f.value === form.value) || {}).note || '';
    const values = PM.styleValues(s);
    const needClaude = PM.STYLE_PREFS.filter((p) => p.engine === 'claude').length;
    const note = $('prefClaudeNote');
    note.hidden = claudeChecking();
    note.textContent = '';
    if (!claudeChecking()) {
      note.append(`${needClaude} of these need a reader that understands the whole sentence, so they work only while `);
      const a = el('a', '', 'Check my writing with Claude');
      a.href = '#claude';
      note.append(a, ' is on. The rest are checked on your device, and Claude checks them more thoroughly when it is on.');
    }
    const list = $('prefList');
    list.textContent = '';
    list.classList.toggle('off', s.writingPrefsEnabled === false);
    for (const g of PM.STYLE_GROUPS) {
      const prefs = PM.STYLE_PREFS.filter((p) => p.group === g.id);
      if (!prefs.length) continue;
      list.append(el('h3', '', g.title));
      const rows = el('div', 'rows');
      for (const p of prefs) {
        const row = el('div', 'sc-row');
        const text = el('div');
        const title = el('b', '', p.title);
        text.append(title);
        if (p.engine === 'claude') text.append(el('em', 'tag' + (claudeChecking() ? '' : ' wait'), claudeChecking() ? 'Claude' : 'Needs Claude'));
        if (p.when && !p.when.includes(PM.styleFormality(s))) {
          text.append(el('em', 'tag wait', p.when.length === 1 ? 'Academic writing only' : 'Business and academic only'));
        }
        text.append(el('small', '', p.hint));
        let control;
        if (p.choices) {
          control = el('select');
          for (const c of p.choices) {
            const o = el('option', '', c.label);
            o.value = c.value;
            control.append(o);
          }
          control.value = values[p.id];
          control.addEventListener('change', () => savePref(p.id, control.value));
        } else {
          control = el('input', 'switch');
          control.type = 'checkbox';
          control.checked = !!values[p.id];
          control.addEventListener('change', () => savePref(p.id, control.checked));
        }
        control.setAttribute('aria-label', p.title);
        control.dataset.pref = p.id;
        row.append(text, control);
        rows.append(row);
      }
      list.append(rows);
    }
  }
  $('prefFormality').addEventListener('change', async () => {
    s = { ...s, writingFormality: $('prefFormality').value };
    await PM.saveSettings({ writingFormality: s.writingFormality });
    renderPrefs();
  });
  $('prefReset').addEventListener('click', async () => {
    if (!confirm('Put every writing preference back to its default?')) return;
    s = { ...s, writingPrefs: {}, writingFormality: 'business' };
    await PM.saveSettings({ writingPrefs: {}, writingFormality: 'business' });
    renderPrefs();
  });
  document.querySelector('input[data-setting="writingPrefsEnabled"]').addEventListener('change', () => renderPrefs());

  // Elements hidden with "Hide something here", by site.
  function renderHidden() {
    const ul = $('hiddenList');
    ul.textContent = '';
    const all = s.hiddenElements || {};
    const rows = [];
    for (const [site, list] of Object.entries(all)) {
      for (const item of list || []) if (item && item.selector) rows.push({ site, item });
    }
    $('noHidden').hidden = rows.length > 0;
    for (const { site, item } of rows) {
      const li = el('li');
      const text = el('span', 'label', `${item.label || 'Hidden item'} on ${site}`);
      text.append(el('span', 'id', item.selector));
      const btn = el('button', 'secondary small', 'Show again');
      btn.type = 'button';
      btn.addEventListener('click', async () => {
        const hiddenElements = { ...(s.hiddenElements || {}) };
        hiddenElements[site] = (hiddenElements[site] || []).filter((x) => x.selector !== item.selector);
        if (!hiddenElements[site].length) delete hiddenElements[site];
        await PM.saveSettings({ hiddenElements });
        s = { ...s, hiddenElements };
        renderHidden();
      });
      li.append(text, btn);
      ul.append(li);
    }
  }

  document.querySelectorAll('input[name=engine], input[name=translateEngine]')
    .forEach((r) => r.addEventListener('change', toggleNested));
  $('save').addEventListener('click', save);
  $('test').addEventListener('click', async () => {
    say($('testResult'), 'Checking…');
    if (!(await save())) {
      say($('testResult'), '');
      return;
    }
    try {
      const res = await chrome.runtime.sendMessage({ type: 'pm-lt-check', text: 'This are a test sentence with a eror.' });
      if (res && Array.isArray(res.issues)) {
        say($('testResult'), `Connected. Found ${res.issues.length} issue${res.issues.length === 1 ? '' : 's'} in a test sentence.`, 'ok');
      } else {
        say($('testResult'), `Could not check: ${(res && res.error) || 'no response'}.`, 'err');
      }
    } catch (e) {
      say($('testResult'), `Could not check: ${e.message}.`, 'err');
    }
  });

  // Toggles save immediately.
  $('kbEnabled').addEventListener('change', (e) => PM.saveSettings({ kbEnabled: e.target.checked }));
  $('translateEnabled').addEventListener('change', (e) => PM.saveSettings({ translateEnabled: e.target.checked }));
  $('instaFixBubble').addEventListener('change', (e) => PM.saveSettings({ instaFixBubble: e.target.checked }));
  $('notesEnabled').addEventListener('change', (e) => PM.saveSettings({ notesEnabled: e.target.checked }));
  // Every switch with data-setting saves itself.
  const autoSwitches = [...document.querySelectorAll('input[data-setting]')];
  for (const sw of autoSwitches) {
    sw.addEventListener('change', () => {
      s[sw.dataset.setting] = sw.checked;
      PM.saveSettings({ [sw.dataset.setting]: sw.checked });
    });
  }
  // ---- debug log
  function renderLogCount() {
    chrome.storage.local.get('debugLog', (got) => {
      const n = Array.isArray(got && got.debugLog) ? got.debugLog.length : 0;
      $('logCount').textContent = n === 0 ? 'Nothing in the log yet.' : n === 1 ? '1 entry' : n + ' entries';
    });
  }
  renderLogCount();
  $('openLog').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/log/log.html') });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.debugLog) renderLogCount();
  });

  $('openNotes').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/notes/notes.html') });
  });

  // ===========================================================================
  // Shortcuts (saved immediately): fix all, and dictation.
  const SHORTCUTS = {
    acceptAllShortcut: { name: 'Accept all suggestions', label: 'scLabel', change: 'scChange', off: 'scOff', reset: 'scReset', hint: 'scHint' },
    dictateShortcut: { name: 'Start and stop dictating', label: 'dkLabel', change: 'dkChange', off: 'dkOff', reset: 'dkReset', hint: 'dkHint' },
  };
  let recording = ''; // the setting whose shortcut is being recorded

  function renderShortcut(key) {
    const ids = SHORTCUTS[key];
    const on = recording === key;
    const label = $(ids.label);
    label.classList.toggle('recording', on);
    label.textContent = on ? 'Press keys…' : PM.shortcutLabel(s[key]);
    $(ids.change).textContent = on ? 'Cancel' : 'Change';
    $(ids.off).disabled = !s[key];
  }
  function renderShortcuts() {
    for (const key of Object.keys(SHORTCUTS)) renderShortcut(key);
  }

  async function setShortcut(key, sc, message) {
    s[key] = sc;
    await PM.saveSettings({ [key]: sc });
    renderShortcuts();
    say($(SHORTCUTS[key].hint), message, 'ok');
  }

  for (const [key, ids] of Object.entries(SHORTCUTS)) {
    $(ids.change).addEventListener('click', () => {
      const was = recording;
      recording = was === key ? '' : key;
      renderShortcuts();
      if (was && was !== key) say($(SHORTCUTS[was].hint), 'Saved automatically.');
      say($(ids.hint), recording ? 'Press the new shortcut, or Esc to cancel.' : 'Saved automatically.');
    });
    $(ids.off).addEventListener('click', () => setShortcut(key, null, 'Shortcut turned off.'));
    $(ids.reset).addEventListener('click', () => setShortcut(key, { ...PM.DEFAULTS[key] }, 'Shortcut reset.'));
  }

  window.addEventListener('keydown', (e) => {
    if (!recording) return;
    const key = recording;
    const hint = $(SHORTCUTS[key].hint);
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      recording = '';
      renderShortcuts();
      say(hint, 'Saved automatically.');
      return;
    }
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn'].includes(e.key)) return;
    if (!e.ctrlKey && !e.altKey && !e.metaKey) {
      say(hint, `Include ${PM.isMac ? 'Control, Option or Command' : 'Ctrl or Alt'} so the shortcut doesn’t clash with typing.`, 'err');
      return;
    }
    const sc = { code: e.code, altKey: e.altKey, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey };
    const clash = Object.keys(SHORTCUTS).find((k) => k !== key && s[k] && PM.shortcutLabel(s[k]) === PM.shortcutLabel(sc));
    if (clash) {
      say(hint, `${PM.shortcutLabel(sc)} is already the shortcut for “${SHORTCUTS[clash].name}”. Press a different one.`, 'err');
      return;
    }
    recording = '';
    setShortcut(key, sc, `Saved: ${PM.shortcutLabel(sc)}`);
  }, true);

  // ===========================================================================
  // Dictation (saved immediately)
  const DICTATION_LANGS = [
    ['', 'Same as my browser'], ['en-US', 'English (United States)'], ['en-GB', 'English (United Kingdom)'],
    ['en-CA', 'English (Canada)'], ['en-AU', 'English (Australia)'], ['en-IN', 'English (India)'],
    ['es-ES', 'Spanish (Spain)'], ['es-MX', 'Spanish (Mexico)'], ['es-US', 'Spanish (United States)'],
    ['fr-FR', 'French'], ['fr-CA', 'French (Canada)'], ['de-DE', 'German'], ['it-IT', 'Italian'],
    ['pt-BR', 'Portuguese (Brazil)'], ['pt-PT', 'Portuguese (Portugal)'], ['nl-NL', 'Dutch'],
    ['ko-KR', 'Korean'], ['ja-JP', 'Japanese'], ['zh-CN', 'Chinese (Mandarin, simplified)'],
    ['zh-TW', 'Chinese (Mandarin, traditional)'], ['hi-IN', 'Hindi'], ['ar-SA', 'Arabic'],
    ['tr-TR', 'Turkish'], ['pl-PL', 'Polish'], ['sv-SE', 'Swedish'], ['id-ID', 'Indonesian'], ['vi-VN', 'Vietnamese'],
  ];

  async function renderDictation() {
    const sel = $('dictationLang');
    if (!sel.options.length) {
      for (const [value, label] of DICTATION_LANGS) {
        const o = el('option', '', label);
        o.value = value;
        sel.append(o);
      }
    }
    sel.value = DICTATION_LANGS.some(([v]) => v === s.dictationLang) ? s.dictationLang : '';
    const can = !!(PM.dictation && PM.dictation.supported());
    const note = $('dkSupport');
    note.hidden = can;
    if (!can) note.textContent = 'This browser has no speech recognizer, so dictation is not available here. It works in Chrome and Edge.';
    const lang = s.dictationLang || navigator.language || 'en-US';
    let state = 'unsupported';
    try { state = can ? await PM.dictation.onDeviceState(lang) : 'unsupported'; } catch (e) { state = 'unsupported'; }
    $('dkDevice').textContent = {
      available: 'Ready on this computer.',
      downloadable: 'The language will download the first time you dictate.',
      downloading: 'The language is downloading.',
      unavailable: 'Not available for this language in this browser.',
      unsupported: 'Not available in this browser.',
    }[state] || '';
    const sw = document.querySelector('input[data-setting="dictationOnDevice"]');
    sw.disabled = !sw.checked && (state === 'unavailable' || state === 'unsupported');
  }
  $('dictationLang').addEventListener('change', async () => {
    s = { ...s, dictationLang: $('dictationLang').value };
    await PM.saveSettings({ dictationLang: s.dictationLang });
    say($('dkHint'), 'Saved.', 'ok');
    renderDictation();
  });
  document.querySelector('input[data-setting="dictationOnDevice"]').addEventListener('change', () => renderDictation());

  // ===========================================================================
  // Knowledge Base (saved immediately, in chrome.storage.local)
  let editingId = null;

  const splitAliases = (v) => [...new Set(v.split(',').map((x) => x.trim()).filter(Boolean))];

  function normalizeEntry(e) {
    if (!e || typeof e !== 'object') return null;
    const term = String(e.term || '').trim();
    if (!term) return null;
    const aliases = Array.isArray(e.aliases) ? e.aliases : splitAliases(String(e.aliases || ''));
    return {
      id: String(e.id || PM.newId()),
      term,
      aliases: aliases.map((a) => String(a).trim()).filter(Boolean),
      definition: String(e.definition || '').trim(),
      links: (Array.isArray(e.links) ? e.links : [])
        .map((l) => ({ title: String((l && l.title) || '').trim(), url: PM.safeUrl(l && l.url) }))
        .filter((l) => l.url),
      matchCase: !!e.matchCase,
      avoid: (Array.isArray(e.avoid) ? e.avoid : splitAliases(String(e.avoid || '')))
        .map((a) => String(a).trim()).filter(Boolean),
    };
  }

  async function storeKb(next, message) {
    kb = next;
    await PM.saveKB(kb);
    renderKb();
    if (message) say($('kbStatus'), message, 'ok');
  }

  function renderKb(flashId) {
    const q = $('kbSearch').value.trim().toLowerCase();
    const list = $('kbList');
    list.textContent = '';
    const sorted = kb.slice().sort((a, b) => a.term.localeCompare(b.term, undefined, { sensitivity: 'base' }));
    const shown = q
      ? sorted.filter((e) => [e.term, ...(e.aliases || []), ...(e.avoid || []), e.definition].join(' ').toLowerCase().includes(q))
      : sorted;
    $('kbEmpty').hidden = kb.length > 0;
    for (const e of shown) {
      const li = el('li');
      if (e.id === flashId) li.className = 'flash';
      const body = el('div');
      const head = el('div');
      head.append(el('span', 't', e.term));
      if (e.aliases && e.aliases.length) head.append(el('span', 'a', e.aliases.join(', ')));
      body.append(head);
      if (e.definition) body.append(el('div', 'd', e.definition));
      if (e.avoid && e.avoid.length) {
        const x = el('div', 'x', 'Instead of ');
        e.avoid.forEach((w, i) => { if (i) x.append(', '); x.append(el('s', '', w)); });
        body.append(x);
      }
      if (e.links && e.links.length) body.append(el('div', 'n', `${e.links.length} link${e.links.length === 1 ? '' : 's'}`));
      const btns = el('div', 'btns');
      const edit = el('button', 'secondary small', 'Edit');
      edit.type = 'button';
      edit.addEventListener('click', () => openForm(e));
      const del = el('button', 'danger small', 'Delete');
      del.type = 'button';
      del.addEventListener('click', () => removeEntry(e));
      btns.append(edit, del);
      li.append(body, btns);
      list.append(li);
    }
    if (q && !shown.length) list.append(el('li', 'hint', 'No matching terms.'));
  }

  function addLinkRow(link = {}) {
    const row = el('div', 'kb-link');
    const title = el('input');
    title.type = 'text';
    title.placeholder = 'Title (optional)';
    title.value = link.title || '';
    title.dataset.athenaWriter = 'false';
    const url = el('input');
    url.type = 'url';
    url.placeholder = 'https://…';
    url.value = link.url || '';
    url.dataset.athenaWriter = 'false';
    const rm = el('button', 'secondary small', '×');
    rm.type = 'button';
    rm.setAttribute('aria-label', 'Remove link');
    rm.addEventListener('click', () => row.remove());
    row.append(title, url, rm);
    $('kbLinks').append(row);
  }

  function openForm(entry, prefillTerm) {
    editingId = entry ? entry.id : null;
    $('kbFormTitle').textContent = entry ? 'Edit term' : 'Add term';
    $('kbTerm').value = entry ? entry.term : prefillTerm || '';
    $('kbAliases').value = entry ? (entry.aliases || []).join(', ') : '';
    $('kbDefinition').value = entry ? entry.definition || '' : '';
    $('kbAvoid').value = entry ? (entry.avoid || []).join(', ') : '';
    $('kbMatchCase').checked = !!(entry && entry.matchCase);
    $('kbLinks').textContent = '';
    (entry && entry.links && entry.links.length ? entry.links : [{}]).forEach((l) => addLinkRow(l));
    $('kbDelete').hidden = !entry;
    $('kbForm').hidden = false;
    say($('kbStatus'), '');
    $('kb').scrollIntoView({ block: 'start' });
    (entry || !prefillTerm ? $('kbTerm') : $('kbDefinition')).focus();
  }

  function closeForm() {
    editingId = null;
    $('kbForm').hidden = true;
  }

  async function removeEntry(e) {
    if (!confirm(`Delete “${e.term}” from the Knowledge Base?`)) return;
    if (editingId === e.id) closeForm();
    await storeKb(kb.filter((x) => x.id !== e.id), `Deleted “${e.term}”.`);
  }

  $('kbAdd').addEventListener('click', () => openForm(null));
  $('kbCancel').addEventListener('click', closeForm);
  $('kbAddLink').addEventListener('click', () => addLinkRow());
  $('kbDelete').addEventListener('click', () => {
    const e = kb.find((x) => x.id === editingId);
    if (e) removeEntry(e);
  });
  $('kbSearch').addEventListener('input', () => renderKb());

  $('kbForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const links = [];
    for (const row of $('kbLinks').querySelectorAll('.kb-link')) {
      const [title, url] = row.querySelectorAll('input');
      if (!url.value.trim() && !title.value.trim()) continue;
      const safe = PM.safeUrl(url.value);
      if (!safe) {
        say($('kbStatus'), `“${url.value || title.value}” isn’t a valid web link (it must start with http:// or https://).`, 'err');
        url.focus();
        return;
      }
      links.push({ title: title.value.trim(), url: safe });
    }
    const entry = normalizeEntry({
      id: editingId || PM.newId(),
      term: $('kbTerm').value,
      aliases: splitAliases($('kbAliases').value),
      definition: $('kbDefinition').value,
      avoid: splitAliases($('kbAvoid').value),
      links,
      matchCase: $('kbMatchCase').checked,
    });
    if (!entry) {
      say($('kbStatus'), 'Enter a term.', 'err');
      return;
    }
    const clash = kb.find((x) => x.id !== entry.id && x.term.toLowerCase() === entry.term.toLowerCase());
    if (clash) {
      say($('kbStatus'), `“${clash.term}” is already in the Knowledge Base. Edit that entry instead.`, 'err');
      return;
    }
    const isNew = !kb.some((x) => x.id === entry.id);
    const next = isNew ? [...kb, entry] : kb.map((x) => (x.id === entry.id ? entry : x));
    closeForm();
    await storeKb(next, `${isNew ? 'Added' : 'Updated'} “${entry.term}”.`);
    renderKb(entry.id);
  });

  // Import / export: { "athenaWriter": "knowledge-base", "version": 1, "terms": [...] },
  // or a plain array of terms. Imported terms replace existing ones with the same name.
  $('kbExport').addEventListener('click', () => {
    const data = { athenaWriter: 'knowledge-base', version: 1, terms: kb.map(({ id, ...rest }) => rest) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = el('a');
    a.href = url;
    a.download = 'athena-writer-knowledge-base.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say($('kbStatus'), `Exported ${kb.length} term${kb.length === 1 ? '' : 's'}.`, 'ok');
  });
  $('kbImport').addEventListener('click', () => $('kbFile').click());
  $('kbFile').addEventListener('change', async () => {
    const file = $('kbFile').files[0];
    $('kbFile').value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const incoming = (Array.isArray(data) ? data : data.terms || []).map(normalizeEntry).filter(Boolean);
      if (!incoming.length) throw new Error('no terms found');
      const byTerm = new Map(kb.map((e) => [e.term.toLowerCase(), e]));
      for (const e of incoming) {
        const old = byTerm.get(e.term.toLowerCase());
        byTerm.set(e.term.toLowerCase(), { ...e, id: old ? old.id : PM.newId() });
      }
      await storeKb([...byTerm.values()], `Imported ${incoming.length} term${incoming.length === 1 ? '' : 's'}.`);
    } catch (e) {
      say($('kbStatus'), `Couldn’t import that file (${e.message}).`, 'err');
    }
  });

  // Keep in sync with edits from other tabs or the right-click menu.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.kb) {
      kb = Array.isArray(changes.kb.newValue) ? changes.kb.newValue : [];
      renderKb();
    }
    if (area === 'sync' && changes.writingPrefs) {
      // Switched off from a suggestion card while this page is open.
      s = { ...s, writingPrefs: changes.writingPrefs.newValue || {} };
      renderPrefs();
    }
    if (area === 'sync' && changes.hiddenElements) {
      s = { ...s, hiddenElements: changes.hiddenElements.newValue || {} };
      renderHidden();
    }
    if (area === 'sync' && changes.claudeCheck) {
      // Turned on from the Athena mark's menu while this page is open.
      s = { ...s, claudeCheck: !!changes.claudeCheck.newValue };
      const sw = document.querySelector('input[data-setting="claudeCheck"]');
      if (sw) sw.checked = s.claudeCheck;
      renderCheckState();
    }
  });

  // ===========================================================================
  // Snippets (saved immediately, in chrome.storage.local)
  $('snipTokens').textContent = 'Write {date}, {time} or {day} in the text to fill in today’s values.';
  let snipTimer = 0;
  function saveSnippets() {
    clearTimeout(snipTimer);
    snipTimer = setTimeout(async () => {
      const rows = [...$('snipList').querySelectorAll('.snip')];
      const next = [];
      const seen = new Set();
      let problem = '';
      for (const row of rows) {
        const code = row.querySelector('input').value.trim();
        const text = row.querySelector('textarea').value;
        if (!code && !text.trim()) continue;
        if (!code || /\s/.test(code)) { problem = 'A code needs at least one character and no spaces.'; continue; }
        if (seen.has(code)) { problem = `“${code}” is used twice; only the first one is kept.`; continue; }
        if (!text.trim()) continue;
        seen.add(code);
        next.push({ id: row.dataset.id, code, text });
      }
      snippets = next;
      await PM.saveSnippets(next);
      say($('snipStatus'), problem || 'Saved.', problem ? 'err' : 'ok');
    }, 400);
  }
  function addSnippetRow(sn, focus) {
    const row = el('div', 'snip');
    row.dataset.id = (sn && sn.id) || PM.newId();
    const code = el('input');
    code.type = 'text';
    code.placeholder = ';code';
    code.maxLength = 24;
    code.spellcheck = false;
    code.setAttribute('aria-label', 'Code');
    code.dataset.athenaWriter = 'false';
    code.value = (sn && sn.code) || '';
    const text = el('textarea');
    text.rows = 2;
    text.placeholder = 'Text to insert';
    text.setAttribute('aria-label', 'Text to insert');
    text.dataset.athenaWriter = 'false';
    text.value = (sn && sn.text) || '';
    const rm = el('button', 'ghost small', 'Remove');
    rm.type = 'button';
    rm.addEventListener('click', () => { row.remove(); saveSnippets(); });
    code.addEventListener('input', saveSnippets);
    text.addEventListener('input', saveSnippets);
    row.append(code, text, rm);
    $('snipList').append(row);
    if (focus) code.focus();
  }
  function renderSnippets() {
    $('snipList').textContent = '';
    snippets.forEach((sn) => addSnippetRow(sn));
  }
  $('snipAdd').addEventListener('click', () => addSnippetRow(null, true));

  // ===========================================================================
  // Claude connection and plugins (saved in chrome.storage.local; the key never syncs)
  const modelName = (id) => ((PM.AI_MODELS || []).find((m) => m.id === id) || {}).label || id;
  const connected = () => !!(ai && ai.apiKey);

  function renderAI() {
    if (!ai) return;
    const sel = $('aiModel');
    if (!sel.options.length) {
      for (const m of PM.AI_MODELS) {
        const o = el('option', '', m.label);
        o.value = m.id;
        sel.append(o);
      }
      if (!PM.AI_MODELS.some((m) => m.id === ai.model)) {
        const o = el('option', '', ai.model);
        o.value = ai.model;
        sel.append(o);
      }
    }
    sel.value = ai.model;
    const chk = $('aiCheckModel');
    if (!chk.options.length) {
      const same = el('option', '', 'Same as rewrites');
      same.value = '';
      chk.append(same);
      for (const m of PM.AI_MODELS) {
        const o = el('option', '', m.label);
        o.value = m.id;
        chk.append(o);
      }
    }
    chk.value = PM.AI_MODELS.some((m) => m.id === ai.checkModel) ? ai.checkModel : '';
    renderCheckState();
    $('aiModelNote').textContent = ((PM.AI_MODELS.find((m) => m.id === sel.value) || {}).note) || '';
    $('aiBase').value = ai.baseUrl === PM.AI_DEFAULTS.baseUrl ? '' : ai.baseUrl;
    $('aiKey').value = '';
    $('aiKey').placeholder = connected() ? `Saved (ends in ${ai.apiKey.slice(-4)}). Paste a new key to replace it.` : 'sk-ant-…';
    $('aiState').textContent = connected() ? `Connected. Rewrites use ${modelName(ai.model)}.` : 'Not connected';
    $('aiState').className = 'conn' + (connected() ? ' on' : '');
    $('aiDisconnect').hidden = !connected();
    renderPlugins();
  }
  // One line under the switch that always says where the Claude check stands.
  function checkState(text, cls) {
    const n = $('aiCheckState');
    n.hidden = !text;
    n.textContent = text || '';
    n.className = cls || '';
  }
  function renderCheckState() {
    renderPrefs(); // rules that need Claude show whether it is reading
    if (s.claudeCheck && !connected()) checkState('Connect Claude above to use this.', 'err');
    else if (!s.claudeCheck && connected()) checkState('Off. Claude is connected, so you can turn this on.', '');
    else if (!s.claudeCheck) checkState('', '');
    else if (!$('aiCheckState').textContent || /^(Off|Connect)/.test($('aiCheckState').textContent)) checkState('On.', 'ok');
  }
  // Sends one short sample sentence, so a wrong key, model or account problem
  // shows up here and not as underlines that silently never appear.
  async function testCheck() {
    if (!s.claudeCheck || !connected()) return renderCheckState();
    checkState('Testing with a sample sentence…', '');
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: 'pm-ai-check', text: 'i nee help with this today' });
    } catch (e) {
      res = { error: 'Could not reach the extension. Reload this page and try again.' };
    }
    if (!s.claudeCheck) return renderCheckState();
    if (res && res.ok) {
      const fix = (res.issues || []).map((i) => (i.replacements || [])[0]).filter(Boolean)[0];
      checkState(fix ? `On and working. In the sample “i nee help with this today”, Claude suggested “${fix}”.`
        : 'On. Claude answered the test but suggested nothing for the sample sentence.', 'ok');
    } else {
      checkState(`On, but the test failed: ${(res && res.error) || 'no answer'}`, 'err');
    }
  }
  document.querySelector('input[data-setting="claudeCheck"]').addEventListener('change', testCheck);
  $('aiCheckModel').addEventListener('change', () => setTimeout(testCheck, 300));
  $('aiCheckModel').addEventListener('change', async () => {
    ai = await PM.saveAI({ checkModel: $('aiCheckModel').value }) || await PM.loadAI();
  });
  $('aiModel').addEventListener('change', () => {
    $('aiModelNote').textContent = ((PM.AI_MODELS.find((m) => m.id === $('aiModel').value) || {}).note) || '';
  });

  // Straight from a click, so the permission prompt for a custom address can show.
  $('aiSave').addEventListener('click', async () => {
    const key = $('aiKey').value.trim() || (ai && ai.apiKey) || '';
    if (!key) return say($('aiResult'), 'Paste your API key first.', 'err');
    let baseUrl = ($('aiBase').value.trim() || PM.AI_DEFAULTS.baseUrl).replace(/\/+$/, '');
    let origin;
    try {
      const u = new URL(baseUrl);
      if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') throw new Error('insecure');
      origin = u.origin;
    } catch (e) {
      return say($('aiResult'), 'The API address must be a full https:// address.', 'err');
    }
    if (baseUrl !== PM.AI_DEFAULTS.baseUrl) {
      const granted = await chrome.permissions.request({ origins: [origin + '/*'] });
      if (!granted) return say($('aiResult'), 'Athena Writer needs permission to contact that address.', 'err');
    }
    const previous = ai;
    ai = await PM.saveAI({ apiKey: key, model: $('aiModel').value, baseUrl }) || await PM.loadAI();
    say($('aiResult'), 'Testing…');
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: 'pm-ai-test' });
    } catch (e) {
      res = { error: 'Could not reach the extension. Reload this page and try again.' };
    }
    if (res && res.ok) {
      say($('aiResult'), s.claudeCheck ? 'Connected.' : 'Connected. Rewrite is ready. To have Claude check as you type, turn on the switch below.', 'ok');
      if (s.claudeCheck) testCheck();
    } else {
      // A key that fails the test is not kept, so "Connected" is always true.
      if (!previous.apiKey || $('aiKey').value.trim()) ai = await PM.saveAI({ apiKey: previous.apiKey || '' }) || await PM.loadAI();
      say($('aiResult'), (res && res.error) || 'The test failed.', 'err');
    }
    renderAI();
  });
  $('aiDisconnect').addEventListener('click', async () => {
    if (!confirm('Remove your API key from this device? Rewrite, the Claude check and plugins stop working until you connect again.')) return;
    ai = await PM.saveAI({ apiKey: '' }) || await PM.loadAI();
    say($('aiResult'), 'Disconnected. The key was removed from this device.', 'ok');
    renderAI();
  });

  function renderPlugins() {
    const list = $('plugList');
    list.textContent = '';
    $('plugLocked').hidden = connected();
    for (const p of PM.PLUGINS || []) {
      const cfg = (ai.plugins && ai.plugins[p.id]) || {};
      const box = el('div', 'plug' + (connected() ? '' : ' locked'));
      box.dataset.plugin = p.id;
      const row = el('div', 'sc-row');
      const text = el('div');
      text.append(el('b', '', p.name), el('small', '', p.description));
      const sw = el('input', 'switch');
      sw.type = 'checkbox';
      sw.checked = !!cfg.enabled;
      sw.disabled = !connected();
      sw.setAttribute('aria-label', p.name);
      row.append(text, sw);
      box.append(row, el('p', 'sends', p.sends));
      const fields = el('div', 'fields');
      fields.hidden = !cfg.enabled || !(p.fields && p.fields.length);
      const inputs = {};
      for (const f of p.fields || []) {
        const lab = el('label', 'field');
        const name = el('span', '', f.label + ' ');
        name.append(el('em', 'opt', 'optional'));
        const input = el('input');
        input.type = f.secret ? 'password' : f.type === 'url' ? 'url' : 'text';
        input.placeholder = f.placeholder || '';
        input.value = cfg[f.key] || '';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.disabled = !connected();
        inputs[f.key] = input;
        lab.append(name, input);
        if (f.help) lab.append(el('small', '', f.help.replace(/^Optional\.\s*/, '')));
        fields.append(lab);
      }
      const status = el('span', 'hint');
      status.setAttribute('role', 'status');
      if (p.fields && p.fields.length) {
        const saveBtn = el('button', 'secondary', 'Save');
        saveBtn.type = 'button';
        saveBtn.disabled = !connected();
        // Straight from a click: reading a calendar address needs permission for its site.
        saveBtn.addEventListener('click', async () => {
          const patch = {};
          const origins = [];
          for (const f of p.fields) {
            const v = inputs[f.key].value.trim();
            if (v && f.type === 'url') {
              const safe = PM.safeUrl(v.replace(/^webcal:/i, 'https:'));
              if (!safe || !/^https:/i.test(safe)) {
                say(status, `“${f.label}” must be an https:// address.`, 'err');
                inputs[f.key].focus();
                return;
              }
              patch[f.key] = safe;
              if (f.secret || f.fetch) origins.push(new URL(safe).origin + '/*');
            } else {
              patch[f.key] = v;
            }
          }
          if (origins.length) {
            const granted = await chrome.permissions.request({ origins });
            if (!granted) return say(status, 'Athena Writer needs permission to read that address.', 'err');
          }
          ai = await PM.saveAI({ plugins: { [p.id]: patch } }) || await PM.loadAI();
          for (const f of p.fields) inputs[f.key].value = (ai.plugins[p.id] || {})[f.key] || '';
          say(status, 'Saved.', 'ok');
        });
        fields.append(saveBtn, ' ', status);
      }
      sw.addEventListener('change', async () => {
        ai = await PM.saveAI({ plugins: { [p.id]: { enabled: sw.checked } } }) || await PM.loadAI();
        fields.hidden = !sw.checked || !(p.fields && p.fields.length);
      });
      box.append(fields);
      list.append(box);
    }
  }

  // ===========================================================================
  // Deep links: #kb-new=term, #kb-edit=id, #translation, #kb
  function route() {
    const hash = decodeURIComponent(location.hash.slice(1));
    if (hash.startsWith('kb-new=')) {
      const term = hash.slice(7).trim();
      const existing = kb.find((e) => e.term.toLowerCase() === term.toLowerCase());
      openForm(existing || null, term);
    } else if (hash.startsWith('kb-edit=')) {
      const e = kb.find((x) => x.id === hash.slice(8));
      if (e) openForm(e);
    } else if (hash && $(hash)) {
      $(hash).scrollIntoView({ block: 'start' });
    }
  }
  window.addEventListener('hashchange', route);

  // ===========================================================================
  // Clio bridge (chrome.storage.local only: the key never syncs)
  let clio = { clioKey: '', clioEnabled: false, clioLastPull: null };
  async function loadClio() {
    const got = await chrome.storage.local.get(['clioKey', 'clioEnabled', 'clioLastPull']);
    clio = {
      clioKey: typeof got.clioKey === 'string' ? got.clioKey : '',
      clioEnabled: !!got.clioEnabled,
      clioLastPull: got.clioLastPull && typeof got.clioLastPull === 'object' ? got.clioLastPull : null,
    };
    renderClio();
  }
  function renderClio() {
    const paired = !!clio.clioKey;
    const sw = $('clioEnabled');
    sw.disabled = !paired;
    sw.checked = paired && clio.clioEnabled;
    $('clioKey').value = '';
    $('clioKey').placeholder = paired ? `Saved (ends in ${clio.clioKey.slice(-4)}). Paste a new key to replace it.` : 'Paste the key from Clio';
    $('clioForget').hidden = !paired;
    const last = clio.clioLastPull;
    let text = 'Not paired. Paste the key from Clio to start.';
    if (paired && !clio.clioEnabled) text = 'Paired, but sending is off.';
    else if (paired && last && last.at) {
      text = `On. Last read ${new Date(last.at).toLocaleString(undefined,
        { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${last.host ? ' from ' + last.host : ''}.`;
    } else if (paired) text = 'On. Clio has not read your notes yet; open it in a tab.';
    $('clioState').textContent = text;
    $('clioState').className = 'conn' + (paired && clio.clioEnabled ? ' on' : '');
  }
  $('clioSave').addEventListener('click', async () => {
    const key = $('clioKey').value.trim();
    if (!key) return say($('clioResult'), 'Paste the key from Clio first.', 'err');
    if (key.length < 16 || key.length > 256 || /\s/.test(key)) {
      return say($('clioResult'), 'That does not look like an Clio key. Copy it again from Clio’s settings.', 'err');
    }
    await chrome.storage.local.set({ clioKey: key, clioEnabled: true });
    say($('clioResult'), 'Saved. Clio can now read your notes while it is open.', 'ok');
    loadClio();
  });
  $('clioEnabled').addEventListener('change', async (e) => {
    await chrome.storage.local.set({ clioEnabled: e.target.checked && !!clio.clioKey });
    loadClio();
  });
  $('clioForget').addEventListener('click', async () => {
    if (!confirm('Forget the Clio key? Clio stops receiving your notes until you paste a key again.')) return;
    await chrome.storage.local.remove(['clioKey', 'clioEnabled', 'clioLastPull']);
    say($('clioResult'), 'Forgotten. The key was removed from this device.', 'ok');
    loadClio();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.clioKey || changes.clioEnabled || changes.clioLastPull)) loadClio();
  });

  // Mark the section you are reading in the left rail.
  const tocLinks = [...document.querySelectorAll('.toc a')];
  const spy = () => {
    let current = tocLinks[0];
    for (const a of tocLinks) {
      const sec = $(a.getAttribute('href').slice(1));
      if (sec && sec.getBoundingClientRect().top <= 120) current = a;
    }
    for (const a of tocLinks) a.classList.toggle('on', a === current);
  };
  window.addEventListener('scroll', spy, { passive: true });
  window.addEventListener('resize', spy, { passive: true });

  fill();
  renderKb();
  renderSnippets();
  renderAI();
  loadClio();
  route();
  spy();
})();
