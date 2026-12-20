/*
 * Selection toolbar. Selecting text (in a field or anywhere on the page) shows
 * a small bar: Translate | Add note | Add action.
 *   Translate opens a card with the translation, a language picker, and
 *   Replace / Copy.
 *   Add note / Add action save the text, with the page and time, to the
 *   Notes document (see src/notes/).
 *
 * Engines: Chrome's built-in on-device Translator API (private, default), or
 * LibreTranslate / MyMemory through the background worker.
 */
(function () {
  const PM = globalThis.AthenaWriter;
  if (PM.translate) return;
  const ui = PM.ui;
  const T = (PM.translate = {});
  const MAX_CHARS = 5000;
  const MAX_NOTE_CHARS = 10000;
  const MAX_REWRITE_CHARS = 20000;
  const ENGINE_LABEL = { browser: 'On-device translation', libretranslate: 'LibreTranslate', mymemory: 'MyMemory' };

  let pill = null;
  let pillSel = null;
  let detector = null;
  const translators = new Map();
  const base = (code) => String(code || '').split('-')[0].toLowerCase();

  // ---------------------------------------------------------------------------
  // Selection
  function currentSelection(mouse) {
    const a = PM.deepActive ? PM.deepActive() : document.activeElement;
    if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT')) {
      if (a.tagName === 'INPUT' && a.type !== 'text') return null; // never passwords etc.
      const s = a.selectionStart, e = a.selectionEnd;
      if (s == null || s === e) return null;
      const fr = a.getBoundingClientRect();
      const rect = mouse
        ? { left: mouse.x, right: mouse.x, top: mouse.y - 10, bottom: mouse.y + 10 }
        : { left: fr.right - 40, right: fr.right - 40, top: fr.top, bottom: fr.top + 20 };
      return { text: a.value.slice(s, e), kind: 'field', el: a, start: s, end: e,
        editable: !a.readOnly && !a.disabled, rect };
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const rects = range.getClientRects();
    const last = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    if (!last || (!last.width && !last.height)) return null;
    const node = range.commonAncestorContainer;
    const el = node.nodeType === 1 ? node : node.parentElement;
    const root = el && el.isContentEditable && PM.editableFor ? PM.editableFor(el) : null;
    return { text: sel.toString(), kind: 'range', range: range.cloneRange(), root, editable: !!root,
      rect: { left: last.left, right: last.right, top: last.top, bottom: last.bottom } };
  }

  function usable(sel) {
    if (!sel) return false;
    const t = sel.text.trim();
    return t.length > 0 && t.length <= MAX_CHARS && /\p{L}/u.test(t);
  }

  function notable(sel) {
    if (!sel) return false;
    const t = sel.text.trim();
    return t.length > 0 && t.length <= MAX_NOTE_CHARS;
  }

  function active() {
    const s = PM.getSettings && PM.getSettings();
    return !!s && PM.isActiveHere && PM.isActiveHere() ? s : null;
  }
  const translateOn = () => { const s = active(); return !!s && s.translateEnabled; };
  const notesOn = () => { const s = active(); return !!s && s.notesEnabled !== false; };
  const rewriteOn = () => { const s = active(); return !!s && s.rewriteEnabled !== false; };
  const rewritable = (sel) => !!sel && sel.text.trim().length > 1 && sel.text.length <= MAX_REWRITE_CHARS && /\p{L}/u.test(sel.text);

  // ---------------------------------------------------------------------------
  // The floating selection toolbar
  function showPill(sel, mouse, parts) {
    hidePill();
    pillSel = sel;
    const h = ui.h;
    const bar = (pill = h('div', 'selbar'));
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Athena Writer');
    bar.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
    const button = (cls, icon, label, aria, fn) => {
      const b = h('button', 'pill ' + cls);
      b.type = 'button';
      b.setAttribute('aria-label', aria);
      b.append(ui.icon(icon), h('span', '', label));
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const s = pillSel;
        hidePill();
        if (s) fn(s);
      });
      if (bar.childNodes.length) bar.append(h('span', 'sep'));
      bar.append(b);
    };
    if (parts.rewrite) button('t-rewrite', 'rewrite', 'Rewrite', 'Rewrite selected text with Claude', (s) => T.rewrite(s));
    if (parts.translate) button('t-translate', 'translate', 'Translate', 'Translate selected text', (s) => T.open(s));
    if (parts.notes) {
      button('t-note', 'note', 'Add note', 'Add selected text to notes', (s) => addToNotes(s, 'note'));
      button('t-action', 'action', 'Add action', 'Add selected text as an action item', (s) => addToNotes(s, 'action'));
    }
    ui.mount(bar);
    const w = bar.offsetWidth, ht = bar.offsetHeight;
    const x = mouse ? mouse.x : sel.rect.right;
    let top = sel.rect.top - ht - 8;
    if (top < 8) top = sel.rect.bottom + 8;
    bar.style.left = Math.min(Math.max(8, x - w / 2), innerWidth - w - 8) + 'px';
    bar.style.top = top + 'px';
  }

  function hidePill() {
    if (pill) pill.remove();
    pill = null;
    pillSel = null;
  }

  function maybeShowPill(mouse) {
    const tOn = translateOn(), nOn = notesOn(), rOn = rewriteOn();
    if (!tOn && !nOn && !rOn) return hidePill();
    if (ui.isPinned() && !pill) return; // a card is open; don't stack UI
    const sel = currentSelection(mouse);
    const parts = { translate: tOn && usable(sel), notes: nOn && notable(sel), rewrite: rOn && rewritable(sel) };
    if (parts.translate || parts.notes || parts.rewrite) {
      ui.hideInstaFix();
      showPill(sel, mouse, parts);
    } else {
      hidePill();
    }
  }

  // ---------------------------------------------------------------------------
  // Notes
  function openNotes() {
    try { chrome.runtime.sendMessage({ type: 'pm-open-notes' }).catch(() => {}); } catch (e) { /* reloaded */ }
  }
  T.openNotes = openNotes;

  function noteAdded(kind, anchor) {
    ui.toast(kind === 'action' ? 'Added to your actions' : 'Added to your notes', anchor,
      { label: 'Open notes', onClick: openNotes });
  }

  async function addToNotes(sel, kind, extra) {
    let res = null;
    try {
      res = await chrome.runtime.sendMessage({
        type: 'pm-notes-add', kind, text: sel.text, url: location.href, title: document.title, ...(extra || {}),
      });
    } catch (e) {
      res = { error: 'Athena Writer was updated; reload the page' };
    }
    T.debug.lastNote = res;
    if (res && res.ok) noteAdded(kind, sel.rect);
    else ui.toast((res && res.error) || 'Could not save the note', sel.rect);
  }

  // Used by the promise card: save text as a note or action from anywhere.
  T.addNote = (kind, text, rect, extra) => addToNotes({ text, rect }, kind, extra);

  document.addEventListener('mouseup', (e) => {
    if (e.button !== 0 || ui.isOurs(e.composedPath())) return;
    const mouse = { x: e.clientX, y: e.clientY };
    setTimeout(() => maybeShowPill(mouse), 10);
  }, true);
  document.addEventListener('keyup', (e) => {
    if (e.shiftKey || ((e.metaKey || e.ctrlKey) && e.code === 'KeyA')) setTimeout(() => maybeShowPill(null), 10);
  }, true);
  document.addEventListener('mousedown', (e) => {
    if (!ui.isOurs(e.composedPath())) hidePill();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (pill && !['Shift', 'Meta', 'Control', 'Alt'].includes(e.key)) hidePill();
  }, true);
  window.addEventListener('scroll', hidePill, { capture: true, passive: true });

  // ---------------------------------------------------------------------------
  // Translation engines
  async function translate(text, to, onProgress) {
    const s = PM.getSettings();
    if (s.translateEngine !== 'browser') {
      const res = await chrome.runtime.sendMessage({ type: 'pm-translate', text, to });
      if (!res || res.error) throw new Error((res && res.error) || 'No response from Athena Writer.');
      return res;
    }
    if (typeof Translator === 'undefined') {
      throw new Error('This browser has no built-in translator. Choose LibreTranslate or MyMemory in Athena Writer settings.');
    }
    let from = null;
    if (typeof LanguageDetector !== 'undefined') {
      if (!detector) detector = await LanguageDetector.create();
      const top = (await detector.detect(text))[0];
      if (top && top.detectedLanguage && top.detectedLanguage !== 'und') from = top.detectedLanguage;
    }
    if (!from) throw new Error('Couldn’t detect the language of this text.');
    if (base(from) === base(to) && !to.includes('-')) return { text, from, to, same: true };
    const key = from + '>' + to;
    let tr = translators.get(key);
    if (!tr) {
      const availability = await Translator.availability({ sourceLanguage: from, targetLanguage: to });
      if (availability === 'unavailable') {
        throw new Error(`On-device translation from ${PM.languageName(from)} to ${PM.languageName(to)} isn’t available. ` +
          'Try LibreTranslate or MyMemory in Athena Writer settings.');
      }
      tr = await Translator.create({
        sourceLanguage: from,
        targetLanguage: to,
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => onProgress && onProgress(e.loaded));
        },
      });
      translators.set(key, tr);
    }
    return { text: await tr.translate(text), from, to };
  }

  // ---------------------------------------------------------------------------
  // Editing and clipboard
  function insertText(text) {
    try {
      return document.execCommand(text ? 'insertText' : 'delete', false, text);
    } catch (e) {
      return false;
    }
  }

  function replaceSelection(sel, text) {
    if (sel.kind === 'field') {
      const el = sel.el;
      if (el.value.slice(sel.start, sel.end) !== sel.text) return false;
      el.focus({ preventScroll: true });
      el.setSelectionRange(sel.start, sel.end);
      if (!insertText(text)) {
        el.setRangeText(text, sel.start, sel.end, 'end');
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
      }
      return true;
    }
    if (sel.kind !== 'range' || !sel.root || sel.range.toString() !== sel.text) return false;
    sel.root.focus({ preventScroll: true });
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(sel.range);
    if (!insertText(text)) {
      sel.range.deleteContents();
      sel.range.insertNode(document.createTextNode(text));
      sel.root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
    }
    return true;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
      document.documentElement.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  // ---------------------------------------------------------------------------
  // Rewrite card: sends the selected text to Claude, but only after you pick
  // what you want, so opening the card never costs anything.
  const REWRITE_PRESETS = [['improve', 'Improve'], ['shorter', 'Shorter'], ['friendlier', 'Friendlier'], ['formal', 'More formal']];

  async function ask(msg) {
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (e) {
      return { error: 'Athena Writer was updated; reload the page' };
    }
  }

  T.rewrite = async function (sel) {
    const h = ui.h;
    const c = h('div', 'card t-translate');
    c.setAttribute('role', 'dialog');
    c.setAttribute('aria-label', 'Rewrite with Claude');
    ui.keepFocus(c);
    ui.header(c, 'Rewrite with Claude');
    ui.showCard(c, sel.rect, { pinned: true });

    const status = await ask({ type: 'pm-ai-status' });
    T.debug.aiStatus = status;
    if (!c.isConnected) return;
    if (!status || !status.connected) {
      c.append(h('div', 'rw-connect', 'Connect your Claude account to rewrite text. Your text is only sent when you ask for a rewrite.'));
      const btns = h('div', 'tr-btns');
      const go = h('button', 'rep', 'Open settings');
      go.type = 'button';
      go.addEventListener('click', () => { ui.hideCard(); ui.openOptions('claude'); });
      btns.append(go);
      c.append(btns);
      ui.positionCard(sel.rect);
      return;
    }

    const chips = h('div', 'rw-chips');
    const askRow = h('form', 'rw-ask');
    const input = h('input');
    input.type = 'text';
    input.placeholder = 'Or say what to change';
    input.setAttribute('aria-label', 'What should change');
    input.maxLength = 500;
    const send = h('button', 'rep', 'Rewrite');
    send.type = 'submit';
    askRow.append(input, send);
    const out = h('div', 'tr-out');
    out.setAttribute('aria-live', 'polite');
    out.hidden = true;
    const used = h('div', 'rw-used');
    used.hidden = true;
    const btns = h('div', 'tr-btns');
    btns.hidden = true;
    const replaceBtn = h('button', 'rep', 'Replace');
    replaceBtn.type = 'button';
    const copyBtn = h('button', 'rep alt', 'Copy');
    copyBtn.type = 'button';
    if (sel.editable) btns.append(replaceBtn);
    btns.append(copyBtn);
    const plugins = (status.plugins || []).filter((p) => p.enabled && p.ready).map((p) => p.name);
    const foot = h('div', 'foot');
    foot.append(h('span', '', plugins.length ? `Claude, with ${plugins.join(' and ')}` : 'Claude'),
      ui.act('Settings', () => ui.openOptions('claude')));

    let result = null, run = 0;
    const go = async (preset, instruction, chip) => {
      const mine = ++run;
      result = null;
      for (const b of chips.children) b.classList.toggle('on', b === chip);
      out.hidden = false;
      out.className = 'tr-out busy';
      out.textContent = 'Rewriting…';
      used.hidden = true;
      btns.hidden = true;
      ui.positionCard(sel.rect);
      const res = await ask({
        type: 'pm-ai-rewrite', text: sel.text, preset: preset || '', instruction: instruction || '',
        page: { title: document.title, url: location.href },
      });
      if (mine !== run || !c.isConnected) return;
      T.debug.lastRewrite = res;
      if (res && res.ok) {
        result = res.text;
        out.className = 'tr-out';
        out.textContent = res.text;
        btns.hidden = false;
        if (res.tools && res.tools.length) {
          used.textContent = 'Used your connected plugins';
          used.hidden = false;
        }
      } else {
        out.className = 'tr-out err';
        out.textContent = (res && res.error) || 'No answer from Claude.';
      }
      ui.positionCard(sel.rect);
    };

    for (const [id, label] of REWRITE_PRESETS) {
      const b = h('button', 'rw-chip', label);
      b.type = 'button';
      b.addEventListener('click', () => go(id, input.value.trim(), b));
      chips.append(b);
    }
    askRow.addEventListener('submit', (e) => {
      e.preventDefault();
      if (input.value.trim()) go('', input.value.trim(), null);
    });
    input.addEventListener('keydown', (e) => e.stopPropagation());
    replaceBtn.addEventListener('click', () => {
      if (!result) return;
      ui.hideCard();
      if (replaceSelection(sel, result)) ui.toast(`Replaced with the rewrite. ${PM.isMac ? '⌘Z' : 'Ctrl+Z'} to undo`, sel.rect);
      else ui.toast('The text changed, so nothing was replaced', sel.rect);
    });
    copyBtn.addEventListener('click', async () => {
      if (!result) return;
      const ok = await copyText(result);
      copyBtn.textContent = ok ? 'Copied' : 'Copy failed';
      setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
    });
    c.append(chips, askRow, out, used, btns, foot);
    ui.positionCard(sel.rect);
    T.debug.rewriteCard = {
      pick: (id) => { const i = REWRITE_PRESETS.findIndex((p) => p[0] === id); if (i >= 0) chips.children[i].click(); },
      ask: (text) => { input.value = text; askRow.requestSubmit(); },
      text: () => out.textContent,
      replace: () => replaceBtn.click(),
    };
  };

  // ---------------------------------------------------------------------------
  // Translation card
  T.open = function (sel) {
    const h = ui.h;
    const settings = PM.getSettings();
    const c = h('div', 'card t-translate');
    c.setAttribute('role', 'dialog');
    c.setAttribute('aria-label', 'Translation');
    ui.keepFocus(c);
    ui.header(c, 'Translate');

    const row = h('div', 'tr-row');
    const from = h('span', '', 'Detecting language…');
    const select = h('select');
    select.setAttribute('aria-label', 'Translate to');
    for (const [code, name] of PM.LANGUAGES) {
      const o = h('option', '', name);
      o.value = code;
      select.append(o);
    }
    select.value = settings.translateTo || PM.defaultTargetLanguage();
    row.append(from, h('span', '', '→'), select);

    const out = h('div', 'tr-out busy', 'Translating…');
    out.setAttribute('aria-live', 'polite');
    const btns = h('div', 'tr-btns');
    let result = null;
    const replaceBtn = h('button', 'rep', 'Replace');
    replaceBtn.type = 'button';
    const copyBtn = h('button', 'rep alt', 'Copy');
    copyBtn.type = 'button';
    if (sel.editable) btns.append(replaceBtn);
    btns.append(copyBtn);

    replaceBtn.addEventListener('click', () => {
      if (!result) return;
      ui.hideCard();
      if (replaceSelection(sel, result)) ui.toast(`Replaced with translation. ${PM.isMac ? '⌘Z' : 'Ctrl+Z'} to undo`, sel.rect);
      else ui.toast('The text changed, so nothing was replaced', sel.rect);
    });
    copyBtn.addEventListener('click', async () => {
      if (!result) return;
      const ok = await copyText(result);
      copyBtn.textContent = ok ? 'Copied' : 'Copy failed';
      setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
    });

    const foot = h('div', 'foot');
    foot.append(h('span', '', ENGINE_LABEL[settings.translateEngine] || ''),
      ui.act('Settings', () => ui.openOptions('translation')));
    c.append(row, out, btns, foot);

    let run = 0;
    const go = async () => {
      const mine = ++run;
      result = null;
      replaceBtn.disabled = copyBtn.disabled = true;
      out.className = 'tr-out busy';
      out.textContent = 'Translating…';
      try {
        const r = await translate(sel.text, select.value, (p) => {
          if (mine === run) out.textContent = `Downloading language model… ${Math.round(p * 100)}%`;
        });
        if (mine !== run) return;
        result = r.text;
        out.className = 'tr-out';
        out.textContent = r.text;
        from.textContent = r.same ? `Already ${PM.languageName(r.to)}` : r.from ? PM.languageName(r.from) : 'Auto-detected';
        replaceBtn.disabled = copyBtn.disabled = false;
        T.debug.last = { result: r.text, from: r.from };
      } catch (e) {
        if (mine !== run) return;
        T.debug.last = { error: e.message || String(e) };
        out.className = 'tr-out err';
        out.textContent = e.message || String(e);
        from.textContent = '';
      }
      ui.positionCard(sel.rect);
    };
    select.addEventListener('change', () => {
      PM.saveSettings({ translateTo: select.value }).catch(() => {});
      go();
    });

    ui.showCard(c, sel.rect, { pinned: true });
    go();
  };

  // Right-click menu → "Translate with Athena Writer".
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'pm-note-added') {
        const sel = currentSelection(null);
        noteAdded(msg.kind, sel ? sel.rect : null);
        return;
      }
      if (!msg || msg.type !== 'pm-translate-selection') return;
      let sel = currentSelection(null);
      if (!usable(sel) && msg.text) {
        const r = { left: innerWidth / 2 - 160, right: innerWidth / 2, top: 80, bottom: 80 };
        sel = { text: String(msg.text), kind: 'none', editable: false, rect: r };
      }
      if (usable(sel)) T.open(sel);
    });
  } catch (e) { /* not running as an extension */ }

  T.debug = {
    currentSelection,
    replaceSelection,
    showPill: () => maybeShowPill(null),
    pillRect: () => (pill ? pill.getBoundingClientRect().toJSON() : null),
    pillButtons: () => (pill ? Array.from(pill.querySelectorAll('button'), (b) => b.textContent) : []),
    buttonRect: (label) => {
      const b = pill && Array.from(pill.querySelectorAll('button')).find((x) => x.textContent.includes(label));
      return b ? b.getBoundingClientRect().toJSON() : null;
    },
    clickPill: (label) => {
      const b = pill && Array.from(pill.querySelectorAll('button')).find((x) => x.textContent.includes(label));
      if (b) b.click();
      return !!b;
    },
    lastNote: null,
    last: null,
  };
})();
