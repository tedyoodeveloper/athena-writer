/*
 * Notes: text you select on any page and save as a note or an action item.
 * Stored on this device only (chrome.storage.local, key "notes").
 *
 * Item: { id, kind: 'note'|'action', text, createdAt, url, title, site,
 *         done, doneAt }
 *
 * organizeNotes() does the automatic organizing used by the Notes page:
 * open actions first, then notes grouped by day and by the page they came
 * from, then finished actions.
 */
(function (root) {
  const PM = (root.AthenaWriter = root.AthenaWriter || {});
  if (PM.loadNotes) return;

  const MAX_TEXT = 10000;
  const MAX_ITEMS = 5000;

  PM.loadNotes = async function () {
    const { notes } = await chrome.storage.local.get('notes');
    return Array.isArray(notes) ? notes : [];
  };

  PM.saveNotes = function (notes) {
    return chrome.storage.local.set({ notes });
  };

  function siteOf(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.hostname.replace(/^www\./, '');
    } catch (e) {
      return '';
    }
  }
  PM.noteSite = siteOf;

  // Build a clean item from what a page or the context menu sent.
  PM.makeNote = function (input, now) {
    const kind = input && input.kind === 'action' ? 'action' : 'note';
    const text = String((input && input.text) || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, MAX_TEXT);
    if (!text) return null;
    const url = PM.safeUrl ? PM.safeUrl(input.url) : '';
    return {
      id: PM.newId(),
      kind,
      text,
      createdAt: now || Date.now(),
      url: url || '',
      title: String(input.title || '').trim().slice(0, 300),
      site: url ? siteOf(url) : '',
      // Optional due date for an action, as YYYY-MM-DD.
      due: kind === 'action' && /^\d{4}-\d{2}-\d{2}$/.test(String(input.due || '')) ? input.due : null,
      done: false,
      doneAt: null,
    };
  };

  // "Due Fri, Dec 25" (or "Due today" / "Overdue since …") for an action's due date.
  PM.dueLabel = function (due, now) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(due || ''));
    if (!m) return '';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const t = new Date(now || Date.now());
    const today = new Date(t.getFullYear(), t.getMonth(), t.getDate());
    const days = Math.round((d - today) / 86400000);
    const nice = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    if (days === 0) return 'Due today';
    if (days === 1) return 'Due tomorrow';
    return days < 0 ? `Was due ${nice}` : `Due ${nice}`;
  };

  // Newest first. Keeps the list under MAX_ITEMS by dropping the oldest
  // finished actions, then the oldest notes.
  PM.insertNote = function (notes, item) {
    const out = [item, ...notes.filter((n) => n.id !== item.id)];
    while (out.length > MAX_ITEMS) {
      let i = -1;
      for (let k = out.length - 1; k >= 0; k--) if (out[k].kind === 'action' && out[k].done) { i = k; break; }
      out.splice(i === -1 ? out.length - 1 : i, 1);
    }
    return out;
  };

  function dayKey(ts) {
    const d = new Date(ts);
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  }

  PM.dayLabel = function (ts, now) {
    const today = new Date(now || Date.now());
    const k = dayKey(ts);
    if (k === dayKey(today)) return 'Today';
    const y = new Date(today);
    y.setDate(y.getDate() - 1);
    if (k === dayKey(y)) return 'Yesterday';
    const d = new Date(ts);
    const opts = { weekday: 'long', month: 'long', day: 'numeric' };
    if (d.getFullYear() !== today.getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts);
  };

  PM.timeLabel = function (ts) {
    return new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  };

  PM.fullTimeLabel = function (ts) {
    return new Date(ts).toLocaleString(undefined, {
      weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });
  };

  /*
   * Returns {
   *   actions: [item]                 open actions, newest first
   *   days: [{ label, key, sources: [{ site, title, url, items: [item] }] }]
   *   done: [item]                    finished actions, most recently finished first
   * }
   * Within a day, notes from the same page sit together; the page that was
   * used most recently comes first.
   */
  PM.organizeNotes = function (notes, now) {
    const sorted = notes.slice().sort((a, b) => b.createdAt - a.createdAt);
    const actions = [];
    const done = [];
    const days = [];
    const dayMap = new Map();
    for (const n of sorted) {
      if (n.kind === 'action') {
        (n.done ? done : actions).push(n);
        continue;
      }
      const key = dayKey(n.createdAt);
      let day = dayMap.get(key);
      if (!day) {
        day = { key, label: PM.dayLabel(n.createdAt, now), sources: [], bySource: new Map() };
        dayMap.set(key, day);
        days.push(day);
      }
      const sk = n.url || n.site || '';
      let src = day.bySource.get(sk);
      if (!src) {
        src = { site: n.site || '', title: n.title || '', url: n.url || '', items: [] };
        day.bySource.set(sk, src);
        day.sources.push(src);
      }
      src.items.push(n);
    }
    for (const d of days) delete d.bySource;
    done.sort((a, b) => (b.doneAt || b.createdAt) - (a.doneAt || a.createdAt));
    return { actions, days, done };
  };

  PM.filterNotes = function (notes, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return notes;
    return notes.filter((n) =>
      [n.text, n.title, n.site].some((v) => String(v || '').toLowerCase().includes(q)));
  };

  // ---------------------------------------------------------------------------
  // Clio bridge helpers (used by the background and the Notes page).

  // True only when `given` is exactly the saved key. The loop always runs over
  // the whole saved key, so the time taken does not tell how much matched.
  // An empty saved key never matches.
  PM.clioKeyMatches = function (given, saved) {
    if (typeof given !== 'string' || typeof saved !== 'string' || !saved) return false;
    let diff = given.length ^ saved.length;
    for (let i = 0; i < saved.length; i++) diff |= saved.charCodeAt(i) ^ (given.charCodeAt(i) | 0);
    return diff === 0;
  };

  // The fields Clio receives, and nothing else.
  PM.clioNotes = function (notes) {
    const out = [];
    for (const n of Array.isArray(notes) ? notes : []) {
      if (!n || typeof n.id !== 'string' || typeof n.text !== 'string' || !n.text) continue;
      const action = n.kind === 'action';
      out.push({
        id: n.id,
        kind: action ? 'action' : 'note',
        text: n.text.slice(0, MAX_TEXT),
        createdAt: Number.isFinite(n.createdAt) ? n.createdAt : 0,
        url: typeof n.url === 'string' ? n.url : '',
        title: typeof n.title === 'string' ? n.title : '',
        site: typeof n.site === 'string' ? n.site : '',
        due: action && /^\d{4}-\d{2}-\d{2}$/.test(String(n.due || '')) ? n.due : null,
        done: action && !!n.done,
        doneAt: action && n.done && Number.isFinite(n.doneAt) ? n.doneAt : null,
      });
    }
    return out;
  };

  // What "Copy for Clio" puts on the clipboard.
  PM.clioExport = function (notes) {
    return JSON.stringify({ athenaWriterNotes: 1, notes: PM.clioNotes(notes) });
  };

  // Applies checks made in Clio: only `done`/`doneAt` of existing action items
  // change. Returns { notes, changed } (the same array when nothing changed).
  PM.clioApplyDone = function (notes, items, now) {
    const t = now || Date.now();
    const want = new Map();
    for (const it of Array.isArray(items) ? items.slice(0, 1000) : []) {
      if (it && typeof it.id === 'string' && typeof it.done === 'boolean') want.set(it.id, it);
    }
    let changed = 0;
    const next = notes.map((n) => {
      const it = n && n.kind === 'action' ? want.get(n.id) : null;
      if (!it || !!n.done === it.done) return n;
      changed++;
      const at = Number(it.doneAt);
      return { ...n, done: it.done, doneAt: it.done ? (Number.isFinite(at) && at > 0 && at <= t + 300000 ? Math.round(at) : t) : null };
    });
    return { notes: changed ? next : notes, changed };
  };

  function mdText(text) {
    return text.replace(/\n/g, '\n  ');
  }
  function mdSource(n) {
    if (!n.url) return '';
    const label = (n.title || n.site || n.url).replace(/[[\]]/g, '');
    return ` ([${label}](${n.url.replace(/[()\s]/g, encodeURIComponent)}))`;
  }

  PM.notesToMarkdown = function (notes, now) {
    const g = PM.organizeNotes(notes, now);
    const out = ['# Athena Writer notes', ''];
    if (g.actions.length) {
      out.push('## Actions', '');
      for (const n of g.actions) {
        const due = n.due ? ` (${PM.dueLabel(n.due, now).replace(/^D/, 'd').replace(/^W/, 'w')})` : '';
        out.push(`- [ ] ${mdText(n.text)}${due} — ${PM.fullTimeLabel(n.createdAt)}${mdSource(n)}`);
      }
      out.push('');
    }
    for (const d of g.days) {
      out.push(`## ${d.label}`, '');
      for (const s of d.sources) {
        for (const n of s.items) {
          out.push(`- ${PM.timeLabel(n.createdAt)} · ${mdText(n.text)}${mdSource(n)}`);
        }
      }
      out.push('');
    }
    if (g.done.length) {
      out.push('## Done', '');
      for (const n of g.done) {
        out.push(`- [x] ${mdText(n.text)} — done ${PM.fullTimeLabel(n.doneAt || n.createdAt)}${mdSource(n)}`);
      }
      out.push('');
    }
    return out.join('\n');
  };
})(globalThis);
