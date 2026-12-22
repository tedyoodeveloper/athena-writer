/*
 * The Notes document. Lists what you saved with "Add note" / "Add action",
 * organized automatically:
 *   Actions  - open action items, newest first, with a checkbox
 *   Days     - notes grouped by day (Today, Yesterday, ...) and, within a day,
 *              by the page they came from
 *   Done     - finished actions, folded away
 * Updates live while it is open (side panel or tab).
 */
(async function () {
  const PM = globalThis.AthenaWriter;
  const $ = (id) => document.getElementById(id);
  const listEl = $('list');
  let notes = await PM.loadNotes();
  let show = 'all';
  let query = '';
  let editing = null; // id of the item being edited; re-renders wait for it

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // --- storage ---------------------------------------------------------------
  // Each change re-reads the list first, so items saved from a page meanwhile
  // are kept.
  async function mutate(fn) {
    const cur = await PM.loadNotes();
    const next = fn(cur);
    notes = next;
    await PM.saveNotes(next);
    render();
  }
  const patch = (id, changes) => mutate((list) => list.map((n) => (n.id === id ? { ...n, ...changes } : n)));

  // --- undo snackbar ---------------------------------------------------------
  let snackTimer = 0;
  let undoFn = null;
  function snack(text, undo) {
    $('snackText').textContent = text;
    $('snackUndo').hidden = !undo;
    undoFn = undo || null;
    $('snack').hidden = false;
    clearTimeout(snackTimer);
    snackTimer = setTimeout(() => { $('snack').hidden = true; undoFn = null; }, 5000);
  }
  $('snackUndo').addEventListener('click', () => {
    const fn = undoFn;
    $('snack').hidden = true;
    undoFn = null;
    if (fn) fn();
  });

  function remove(item) {
    mutate((list) => list.filter((n) => n.id !== item.id));
    snack(item.kind === 'action' ? 'Action deleted' : 'Note deleted', () => mutate((list) => PM.insertNote(list, item)));
  }

  // --- rendering -------------------------------------------------------------
  function sourceLink(n, short) {
    if (!n.url) return null;
    const a = el('a', '', short ? n.site || n.title : n.title || n.site);
    a.href = n.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.title = n.title ? `${n.title}\n${n.url}` : n.url;
    return a;
  }

  function startEdit(n, textEl) {
    if (editing) return;
    editing = n.id;
    try { textEl.contentEditable = 'plaintext-only'; } catch (e) { textEl.contentEditable = 'true'; }
    if (textEl.contentEditable !== 'plaintext-only') textEl.contentEditable = 'true';
    textEl.focus();
    const r = document.createRange();
    r.selectNodeContents(textEl);
    r.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    const done = (save) => {
      textEl.removeEventListener('blur', onBlur);
      textEl.removeEventListener('keydown', onKey);
      textEl.contentEditable = 'false';
      editing = null;
      const text = textEl.innerText.trim();
      if (save && text && text !== n.text) patch(n.id, { text });
      else render();
    };
    const onBlur = () => done(true);
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); textEl.blur(); }
    };
    textEl.addEventListener('blur', onBlur);
    textEl.addEventListener('keydown', onKey);
  }

  function itemRow(n, ctx) {
    const row = el('div', 'item' + (n.done ? ' done' : ''));
    row.dataset.id = n.id;
    if (n.kind === 'action') {
      const cb = el('input', 'check');
      cb.type = 'checkbox';
      cb.checked = !!n.done;
      cb.setAttribute('aria-label', n.done ? 'Mark as not done' : 'Mark as done');
      cb.addEventListener('change', () => patch(n.id, { done: cb.checked, doneAt: cb.checked ? Date.now() : null }));
      row.append(cb);
    } else {
      const when = el('div', 'when', PM.timeLabel(n.createdAt));
      when.title = PM.fullTimeLabel(n.createdAt);
      row.append(when);
    }

    const body = el('div', 'body');
    const text = el('div', 'text', n.text);
    text.title = 'Double-click to edit';
    text.addEventListener('dblclick', () => startEdit(n, text));
    body.append(text);

    if (n.kind === 'action') {
      const meta = el('div', 'meta');
      const t = el('span', '', n.done && n.doneAt
        ? `Done ${PM.dayLabel(n.doneAt).replace(/^(Today|Yesterday)$/, (m) => m.toLowerCase())} ${PM.timeLabel(n.doneAt)}`
        : `${PM.dayLabel(n.createdAt)} ${PM.timeLabel(n.createdAt)}`);
      t.title = 'Added ' + PM.fullTimeLabel(n.createdAt);
      if (n.due && !n.done) {
        const label = PM.dueLabel(n.due);
        if (label) meta.append(el('span', 'due' + (/^(Was due|Due today)/.test(label) ? ' late' : ''), label));
      }
      meta.append(t);
      const link = sourceLink(n, false);
      if (link) {
        if (n.site) meta.append(el('span', 'site', n.site));
        meta.append(link);
      }
      body.append(meta);
    } else if (ctx === 'search') {
      const meta = el('div', 'meta');
      meta.append(el('span', '', PM.dayLabel(n.createdAt)));
      const link = sourceLink(n, true);
      if (link) meta.append(link);
      body.append(meta);
    }
    row.append(body);

    const acts = el('div', 'acts');
    const btn = (label, title, fn, cls) => {
      const b = el('button', cls || '', label);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', fn);
      acts.append(b);
    };
    btn('Edit', 'Edit text', () => startEdit(n, text));
    btn('Copy', 'Copy text', () => {
      navigator.clipboard.writeText(n.text).then(() => snack('Copied'), () => snack('Could not copy'));
    });
    if (n.kind === 'note') btn('Make action', 'Turn into an action item', () => patch(n.id, { kind: 'action', done: false, doneAt: null }));
    else if (!n.done) btn('Make note', 'Turn into a note', () => patch(n.id, { kind: 'note', done: false, doneAt: null }));
    btn('Delete', 'Delete', () => remove(n), 'del');
    row.append(acts);
    return row;
  }

  function group(title, count, extra) {
    const g = el('section', 'group');
    const head = el('div', 'group-head');
    head.append(el('span', '', title));
    if (count != null) head.append(el('span', 'n', String(count)));
    if (extra) head.append(extra);
    g.append(head);
    return g;
  }

  function render() {
    if (editing) return;
    const visible = PM.filterNotes(notes, query).filter((n) => show === 'all' || n.kind === show);
    const openActions = notes.filter((n) => n.kind === 'action' && !n.done).length;
    const noteCount = notes.filter((n) => n.kind === 'note').length;
    $('count').textContent = notes.length
      ? `${noteCount} note${noteCount === 1 ? '' : 's'}, ${openActions} open action${openActions === 1 ? '' : 's'}`
      : '';
    $('empty').hidden = notes.length > 0;
    listEl.textContent = '';
    if (!notes.length) return;
    if (!visible.length) {
      listEl.append(el('p', 'nomatch', query ? `Nothing matches “${query}”.` : 'Nothing here yet.'));
      return;
    }

    const g = PM.organizeNotes(visible);
    if (g.actions.length) {
      const sec = group('Actions', g.actions.length);
      const box = el('div', 'box');
      for (const n of g.actions) box.append(itemRow(n, 'action'));
      sec.append(box);
      listEl.append(sec);
    }
    for (const d of g.days) {
      const count = d.sources.reduce((k, s) => k + s.items.length, 0);
      const sec = group(d.label, count);
      const box = el('div', 'box');
      for (const s of d.sources) {
        const src = el('div', 'source');
        if (s.url) {
          if (s.site && s.title && s.title !== s.site) src.append(el('span', 'site', s.site));
          src.append(sourceLink(s, false));
        } else {
          src.append(el('span', 'site', 'Written here'));
        }
        box.append(src);
        for (const n of s.items) box.append(itemRow(n, query ? 'search' : 'day'));
      }
      sec.append(box);
      listEl.append(sec);
    }
    if (g.done.length) {
      const det = el('details', 'group done-group');
      const sum = el('summary', 'group-head');
      sum.append(el('span', 'chev', '›'), el('span', '', 'Done'), el('span', 'n', String(g.done.length)));
      const clear = el('button', 'ghost', 'Clear done');
      clear.type = 'button';
      clear.addEventListener('click', (e) => {
        e.preventDefault();
        const removed = notes.filter((n) => n.kind === 'action' && n.done);
        mutate((list) => list.filter((n) => !(n.kind === 'action' && n.done)));
        snack(`Cleared ${removed.length} done action${removed.length === 1 ? '' : 's'}`, () =>
          mutate((list) => removed.reduce((acc, n) => PM.insertNote(acc, n), list)));
      });
      sum.append(clear);
      det.append(sum);
      const box = el('div', 'box');
      for (const n of g.done) box.append(itemRow(n, 'done'));
      det.append(box);
      listEl.append(det);
    }
  }

  // --- quick add -------------------------------------------------------------
  const addText = $('addText');
  const grow = () => {
    addText.style.height = 'auto';
    addText.style.height = Math.min(200, addText.scrollHeight) + 'px';
    $('addBtn').disabled = !addText.value.trim();
  };
  addText.addEventListener('input', grow);
  addText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('add').requestSubmit();
    }
  });
  $('add').addEventListener('submit', (e) => {
    e.preventDefault();
    const kind = new FormData($('add')).get('kind');
    const item = PM.makeNote({ kind, text: addText.value });
    if (!item) return;
    addText.value = '';
    grow();
    mutate((list) => PM.insertNote(list, item));
  });
  grow();

  // --- filters ---------------------------------------------------------------
  $('search').addEventListener('input', (e) => {
    query = e.target.value;
    render();
  });
  for (const chip of document.querySelectorAll('.chip')) {
    chip.addEventListener('click', () => {
      show = chip.dataset.show;
      for (const c of document.querySelectorAll('.chip')) c.classList.toggle('on', c === chip);
      render();
    });
  }

  // --- export ----------------------------------------------------------------
  $('copyMd').addEventListener('click', () => {
    navigator.clipboard.writeText(PM.notesToMarkdown(notes)).then(
      () => snack('Copied all notes as Markdown'), () => snack('Could not copy'));
  });
  // For Clio's Mac app, where the extension cannot reach the page: paste this into Clio.
  $('copyClio').addEventListener('click', () => {
    navigator.clipboard.writeText(PM.clioExport(notes)).then(
      () => snack('Copied for Clio. Paste it into Clio to bring your notes in.'), () => snack('Could not copy'));
  });
  $('exportMd').addEventListener('click', () => {
    const blob = new Blob([PM.notesToMarkdown(notes)], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const d = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    a.download = `athena-writer-notes-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // --- live updates ----------------------------------------------------------
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.notes) return;
    notes = Array.isArray(changes.notes.newValue) ? changes.notes.newValue : [];
    render();
  });
  // Day labels ("Today") roll over at midnight.
  setInterval(render, 60 * 1000);

  render();
})();
