/*
 * Google Docs.
 *
 * Google Docs draws a document as a picture on a canvas, so there is no text on
 * the page to underline and no box to attach to. Google lets a short list of
 * approved extensions ask for an "annotated" canvas; Athena Writer is not on
 * that list and does not pretend to be an extension that is. It does three
 * things of its own instead:
 *
 *  1. Reads the text. The page asks Google for the plain "mobilebasic" view of
 *     the same document, with the person's own sign-in, the way opening that
 *     view in a tab would, and the usual checks run on it.
 *  2. Finds the words. src/content/gdocs-page.js notes each piece of text Docs
 *     draws and where. A suggestion is matched to the drawn text by the words
 *     around it, and underlined there with the same marks and cards as anywhere.
 *  3. Makes a fix the way a person would: it selects the words in the document
 *     (a click, then a shift-click), reads the selection back to be sure it is
 *     exactly the flagged words, and only then puts the fix in. If any step does
 *     not check out, nothing is changed and the fix is copied instead.
 *  4. Keeps up with the writing: after a pause in typing the InstaFix bubble
 *     offers every sure fix at once (Tab, or the accept-all shortcut), and the
 *     dictation shortcut types what you say where the caret is. Both use the
 *     same careful steps as a single fix.
 *
 * A panel beside the document lists every suggestion, including the ones on
 * pages that are not drawn yet. Nothing here needs a permission beyond running
 * on the page.
 */
(function () {
  'use strict';
  const PM = globalThis.AthenaWriter;
  if (!PM || !PM.ui || !PM.checkPlainText || window !== window.top) return;
  const ui = PM.ui;

  const MAX_CHARS = 60000;
  const RECHECK_MS = 3000;
  const TYPING_MS = 2200; // pause after typing before the document is read again
  const QUIET_MS = 1200; // no key for this long before the InstaFix bubble may show
  const MODIFIER_KEYS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'CapsLock', 'Fn']);
  const dlog = (kind, text, data) => {
    try { if (PM.debug) PM.debug.log(kind, text, data); } catch (e) { /* ignore */ }
  };
  const clip = (s, n) => (PM.debug ? PM.debug.clip(s, n || 80) : '');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const isDocs = () => location.hostname === 'docs.google.com' && /^\/document\//.test(location.pathname);
  // "/document/d/<id>" or "/document/u/1/d/<id>", whatever comes after it.
  function docPath() {
    const m = /^(\/document(?:\/u\/\d+)?\/d\/[^/]+)/.exec(location.pathname);
    return m ? m[1] : null;
  }

  // ---------------------------------------------------------------------------
  // 1. The text

  // The plain view's HTML as text: one paragraph per block, list items as lines.
  function textFromHtml(html) {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    doc.querySelectorAll('script, style, noscript, nav, header, footer, .doc-header, #header, #footer, #banners').forEach((n) => n.remove());
    const picks = ['.doc-content', '.doc', '#contents', 'body'];
    let root = null, picked = '';
    for (const sel of picks) {
      root = doc.querySelector(sel);
      if (root) { picked = sel; break; }
    }
    if (!root) return { text: '', blocks: 0, root: '' };
    // Comments are other people's notes, not the document: drop each comment box and the
    // "[a]" marker that points at it. Footnotes are part of the document, so only their
    // "[1]" markers go.
    root.querySelectorAll('a[id^="cmnt"]:not([id^="cmnt_ref"])').forEach((mark) => {
      const box = mark.closest('div');
      (box && box !== root && root.contains(box) ? box : mark.closest('p') || mark).remove();
    });
    root.querySelectorAll('a[id^="cmnt_ref"], a[id^="ftnt_ref"], a[id^="ftnt"]').forEach((mark) => {
      const sup = mark.closest('sup');
      (sup || mark).remove();
    });
    const BLOCK = 'p, h1, h2, h3, h4, h5, h6, li';
    const out = [];
    let blocks = 0;
    for (const b of root.querySelectorAll(BLOCK)) {
      if (b.querySelector(BLOCK)) continue; // the inner block carries the text
      // Docs writes a space it must keep as a no-break space (two spaces are a no-break space and
      // a plain one), so those stay: a double space in the document is checked like anywhere else.
      const t = (b.textContent || '').replace(/[ \t\r\n]+/g, ' ').replace(/\u00a0/g, ' ').replace(/^ +| +$/g, '');
      if (!t) continue;
      blocks++;
      const item = b.tagName === 'LI' || !!b.closest('li');
      out.push({ t: item ? '\u2022 ' + t : t, item });
    }
    let text = '';
    out.forEach((b, i) => {
      if (i) text += b.item && out[i - 1].item ? '\n' : '\n\n';
      text += b.t;
    });
    if (!text) text = (root.textContent || '').replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trim();
    return { text, blocks, root: picked };
  }

  async function readDocument(url) {
    let res;
    try {
      res = await fetch(url, { credentials: 'include', cache: 'no-store' });
    } catch (e) {
      throw Object.assign(new Error('Google did not return the document. Reload the page and try again.'), { code: 'fetch', detail: String((e && e.message) || e) });
    }
    if (!res.ok) {
      const gone = res.status === 401 || res.status === 403 || res.status === 404;
      throw Object.assign(new Error(gone ? 'This document could not be read with your sign-in.' : `Google returned an error (${res.status}). Try again in a moment.`),
        { code: 'http', detail: String(res.status) });
    }
    const html = await res.text();
    const got = textFromHtml(html);
    if (!got.text) {
      throw Object.assign(new Error('The document came back with no text Athena Writer could read.'), { code: 'empty', detail: `${html.length} characters of HTML` });
    }
    return { ...got, htmlLength: html.length };
  }

  // The plain view of the tab being looked at (documents can have several tabs).
  function plainViewUrl() {
    const path = docPath();
    if (!path) return null;
    const tab = new URLSearchParams(location.search).get('tab');
    return path + '/mobilebasic' + (tab && /^[\w.-]+$/.test(tab) ? '?tab=' + tab : '');
  }

  // ---------------------------------------------------------------------------
  // State

  let on = false; // the mark is showing
  let custom = null; // stand-in addresses (tests): {url} or {from: selector of a link}
  let st = { state: 'idle', open: false, issues: [], text: '', words: 0, message: '', note: '' };
  let seq = 0;
  let started = false; // the first check has been asked for
  let inDoc = false; // the page script is telling us where the words are
  let recheckTimer = 0;
  let lastFetch = '';
  const ignored = new Set();
  let typedSince = false; // something was typed since the InstaFix bubble last showed
  let lastKeyAt = 0;
  let fixingAll = false;

  const sourceUrl = () => {
    if (custom && custom.from) {
      const a = document.querySelector(custom.from);
      return a ? a.href : null;
    }
    return (custom && custom.url) || plainViewUrl();
  };

  // ---------------------------------------------------------------------------
  // 2. Where the words are

  const HIDDEN = /[\u202a-\u202e\u200b-\u200d\u2060\ufeff\u00ad]/g;
  const SPACE = /[\s\u00a0]/;
  const squeeze = (s) => String(s || '').replace(HIDDEN, '').replace(/[\s\u00a0]+/g, '');
  const BULLET = /^[\u2022\u25cf\u25cb\u25a0\u25a1\u25aa\u25ab\u25c6\u25c7\u2756\u27a2\u2794\u2023\u2043]$/;

  let tiles = []; // [{canvas, cw, ch, runs}]
  let version = 0; // goes up each time Docs draws
  let stream = null; // the drawn text as one string without spaces, with where each character is
  let placed = new Map(); // issue -> {start, end, segs} | null, for this version
  let rectCache = new Map();
  let mctx = null;

  const frame = () => document.querySelector('.docs-texteventtarget-iframe');
  const editorEl = () => document.querySelector('.kix-appview-editor') || document.documentElement;
  function inputBox() {
    try {
      const f = frame();
      const d = f && f.contentDocument;
      return d ? d.querySelector('[contenteditable="true"]') : null;
    } catch (e) {
      return null;
    }
  }

  function onRuns(e) {
    let data;
    try { data = JSON.parse(e.detail); } catch (err) { return; }
    const all = document.querySelectorAll('canvas');
    tiles = (data.tiles || []).map((t) => ({ canvas: all[t.i], cw: t.cw, ch: t.ch, runs: t.runs || [] })).filter((t) => t.canvas);
    version++;
    stream = null;
    placed = new Map();
    const had = inDoc;
    inDoc = inDoc || tiles.length > 0;
    hookTyping();
    if (inDoc && !had) {
      claim();
      show();
    }
    ui.scheduleRender();
    maybeFirstCheck();
  }

  function buildStream() {
    const runs = [];
    const ordered = tiles
      .filter((t) => t.canvas.isConnected && t.canvas.width === t.cw)
      .map((t) => ({ t, r: t.canvas.getBoundingClientRect() }))
      .filter((o) => o.r.width > 0)
      .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left);
    ordered.forEach((o, i) => { o.t.ord = i; });
    for (const { t } of ordered) {
      const seen = new Set();
      const rs = t.runs.filter((r) => {
        const k = r.t + '|' + r.x + '|' + r.y;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }).sort((a, b) => a.y - b.y || a.x - b.x);
      let line = [];
      const flush = () => {
        line.sort((a, b) => a.x - b.x);
        for (const r of line) runs.push({ tile: t, t: r.t, x: r.x, y: r.y, w: r.w, s: r.s || 1, f: r.f, ls: r.ls, ws: r.ws });
        line = [];
      };
      for (const r of rs) {
        if (line.length && Math.abs(r.y - line[0].y) > 3 * (r.s || 1)) flush();
        line.push(r);
      }
      flush();
    }
    let s = '';
    const runOf = [], chOf = [];
    runs.forEach((r, ri) => {
      if (BULLET.test(r.t.trim())) return; // list bullets are not in the document's text
      for (let j = 0; j < r.t.length; j++) {
        const c = r.t[j];
        if (SPACE.test(c)) continue;
        s += c;
        runOf.push(ri);
        chOf.push(j);
      }
    });
    return { s, runOf, chOf, runs };
  }

  function widthOf(r, str) {
    if (!str) return 0;
    if (!mctx) mctx = document.createElement('canvas').getContext('2d');
    mctx.font = r.f;
    try {
      mctx.letterSpacing = r.ls || '0px';
      mctx.wordSpacing = r.ws || '0px';
    } catch (e) { /* older browsers */ }
    return mctx.measureText(str).width;
  }
  // Left and right edge, in canvas pixels, of characters c0..c1 of a drawn piece.
  function spanX(r, c0, c1) {
    const full = widthOf(r, r.t) || 1;
    const k = r.w / full;
    return [r.x + widthOf(r, r.t.slice(0, c0)) * k, r.x + widthOf(r, r.t.slice(0, c1)) * k];
  }
  const fontPx = (r) => {
    const m = /(\d+(?:\.\d+)?)px/.exec(r.f || '');
    return (m ? parseFloat(m[1]) : 14) * (r.s || 1);
  };

  // The drawn text is compared without its spaces, so "info" would also be found inside
  // "informative". Where the flagged text starts or ends a word in the document, the drawn
  // piece must start or end a word there too.
  const WORDY = /[\p{L}\p{N}]/u;
  function wholeWords(sm, start, end, text, off, len) {
    if (start >= end || !len) return true;
    if (WORDY.test(text[off]) && !(off > 0 && WORDY.test(text[off - 1]))) {
      const r = sm.runs[sm.runOf[start]], j = sm.chOf[start];
      if (j > 0 && WORDY.test(r.t[j - 1])) return false;
    }
    const last = off + len - 1;
    if (WORDY.test(text[last]) && !(last + 1 < text.length && WORDY.test(text[last + 1]))) {
      const r = sm.runs[sm.runOf[end - 1]], j = sm.chOf[end - 1];
      if (j + 1 < r.t.length && WORDY.test(r.t[j + 1])) return false;
    }
    return true;
  }

  // Finds a suggestion in the drawn text by the words around it.
  function locate(issue) {
    if (placed.has(issue)) return placed.get(issue);
    let hit = null;
    const sm = stream || (stream = buildStream());
    if (sm.s) {
      const text = st.text;
      const off = issue.offset, len = issue.length;
      const flag = squeeze(text.slice(off, off + len));
      const B = squeeze(text.slice(Math.max(0, off - 90), off).replace(/\u2022/g, ''));
      const A = squeeze(text.slice(off + len, off + len + 90).replace(/\u2022/g, ''));
      outer:
      for (const L of [24, 12, 6, 3, 0]) {
        const b = L ? B.slice(-L) : '', a = L ? A.slice(0, L) : '';
        const tries = L ? [[b, a], ['', a], [b, '']] : [['', '']];
        for (const [bb, aa] of tries) {
          const needle = bb + flag + aa;
          if (!needle) continue;
          const around = bb.length + aa.length;
          // A short word with almost nothing around it could be anywhere: leave it unplaced.
          if (around < 6 && flag.length < 8 && B.length + A.length >= 6) continue;
          // The first place where the words match and are whole words, as in the document.
          const whole = (at) => wholeWords(sm, at + bb.length, at + bb.length + flag.length, text, off, len);
          let i = sm.s.indexOf(needle);
          while (i >= 0 && !whole(i)) i = sm.s.indexOf(needle, i + 1);
          if (i < 0) continue;
          // With little around it to go on, a second match means we cannot tell which.
          if (around < 10) {
            let j = sm.s.indexOf(needle, i + 1);
            while (j >= 0 && !whole(j)) j = sm.s.indexOf(needle, j + 1);
            if (j >= 0) continue;
          }
          hit = { start: i + bb.length, end: i + bb.length + flag.length };
          break outer;
        }
      }
      if (hit) {
        // Only spaces were flagged: mark the characters on either side.
        let a = hit.start, b = hit.end;
        if (a === b) {
          a = Math.max(0, a - 1);
          b = Math.min(sm.s.length, b + 1);
        }
        const segs = [];
        let i = a;
        while (i < b) {
          const ri = sm.runOf[i];
          let j = i;
          while (j + 1 < b && sm.runOf[j + 1] === ri) j++;
          const r = sm.runs[ri];
          const [xa, xb] = spanX(r, sm.chOf[i], sm.chOf[j] + 1);
          segs.push({ tile: r.tile, xa, xb, y: r.y, fs: fontPx(r) });
          i = j + 1;
        }
        hit.segs = segs;
      }
    }
    placed.set(issue, hit);
    return hit;
  }

  function tileRect(tile) {
    let r = rectCache.get(tile.canvas);
    if (!r) {
      r = tile.canvas.getBoundingClientRect();
      rectCache.set(tile.canvas, r);
    }
    return r;
  }
  // A point of a drawn piece, in the window.
  function toClient(tile, x, y) {
    if (!tile.canvas.isConnected || tile.canvas.width !== tile.cw) return null;
    const r = tileRect(tile);
    if (!r.width) return null;
    const q = r.width / tile.cw;
    return { x: r.left + x * q, y: r.top + y * q, q };
  }

  // The person's own caret in the document. Other people's carets are drawn the same way,
  // so the choice goes by what sets one's own apart: it blinks, it is black, and its tag is
  // empty or says what you are doing ("You're suggesting") instead of a name.
  function caretRect() {
    let best = null, top = -1, seen = 0;
    for (const el of document.querySelectorAll('.kix-cursor-caret')) {
      const r = el.getBoundingClientRect();
      if (r.height <= 2) continue;
      seen++;
      const wrap = el.closest('.kix-cursor');
      const name = wrap && wrap.querySelector('.kix-cursor-name');
      let score = 0;
      if (wrap && /cursor-blink/.test(wrap.className)) score += 4;
      if (!name || !name.textContent.trim()) score += 2;
      try {
        if (/^rgba?\(0, 0, 0(, 1)?\)$/.test(getComputedStyle(el).borderLeftColor)) score += 1;
      } catch (e) { /* no style to read */ }
      if (score > top) {
        top = score;
        best = r;
      }
    }
    // Several carets and nothing to tell them apart: better none than someone else's.
    return best && (seen === 1 || top > 0) ? best : null;
  }
  // The caret among the drawn pieces: its tile, and its place in that tile's pixels.
  function caretSpot() {
    const c = caretRect();
    if (!c) return null;
    const sm = stream || (stream = buildStream());
    rectCache = new Map();
    const cx = c.left + Math.min(c.width, 3) / 2, cy = (c.top + c.bottom) / 2;
    for (const t of tiles) {
      if (!t.canvas.isConnected || t.canvas.width !== t.cw) continue;
      const r = tileRect(t);
      if (!r.width || cy < r.top || cy > r.bottom || cx < r.left - 2 || cx > r.right + 2) continue;
      const q = r.width / t.cw;
      const top = (c.top - r.top) / q, bottom = (c.bottom - r.top) / q;
      return { sm, tile: t, x: (cx - r.left) / q, top, bottom, mid: (top + bottom) / 2 };
    }
    return null;
  }
  const onCaretLine = (sp, r) => r.tile === sp.tile && r.y >= sp.top - 1 && r.y <= sp.bottom + 1;
  // How many drawn characters come before the caret, reading down the page.
  function caretIndex(sp) {
    const sm = sp.sm;
    let k = 0;
    for (; k < sm.s.length; k++) {
      const r = sm.runs[sm.runOf[k]];
      if (r.tile !== sp.tile) {
        if ((r.tile.ord || 0) < (sp.tile.ord || 0)) continue;
        break;
      }
      if (r.y < sp.top - 1) continue;
      if (r.y > sp.bottom + 1) break;
      const [xa, xb] = spanX(r, sm.chOf[k], sm.chOf[k] + 1);
      if ((xa + xb) / 2 > sp.x) break;
    }
    return k;
  }
  // The caret as "this far from that character", so it can be put back after the
  // words around it have changed.
  function caretAnchor() {
    const sp = caretSpot();
    if (!sp || !sp.sm.s.length) return null;
    const sm = sp.sm;
    const k = caretIndex(sp);
    const ai = k > 0 ? k - 1 : 0;
    const r = sm.runs[sm.runOf[ai]];
    if (r.tile !== sp.tile) return null;
    const [xa, xb] = spanX(r, sm.chOf[ai], sm.chOf[ai] + 1);
    return { k, dx: sp.x - (k > 0 ? xb : xa), dy: sp.mid - r.y };
  }
  function restoreCaret(home) {
    if (!home) return false;
    const sm = stream || (stream = buildStream());
    const ai = home.k > 0 ? home.k - 1 : 0;
    if (ai >= sm.s.length) return false;
    const r = sm.runs[sm.runOf[ai]];
    const [xa, xb] = spanX(r, sm.chOf[ai], sm.chOf[ai] + 1);
    rectCache = new Map();
    const p = toClient(r.tile, (home.k > 0 ? xb : xa) + home.dx, r.y + home.dy);
    const c = adapter.getClip();
    if (!p || p.x < c.left || p.x > c.right || p.y < Math.max(c.top, 0) + 2 || p.y > Math.min(c.bottom, innerHeight) - 2) return false;
    const el = targetAt(p.x, p.y);
    if (!el) return false;
    mouse(el, 'mousedown', p);
    mouse(el, 'mouseup', p);
    return true;
  }

  // The words just left of the caret, so dictated words can be spaced and capitalized.
  function leftText() {
    const sp = caretSpot();
    const sm = sp ? sp.sm : stream || (stream = buildStream());
    // Caret not found: assume the middle of a sentence (a space too many is easy to fix).
    if (!sp) return sm.s ? 'a' : '';
    const line = sm.runs.filter((r) => onCaretLine(sp, r) && !BULLET.test(r.t.trim())).sort((a, b) => a.x - b.x);
    if (!line.length) return ''; // an empty line
    let out = '', right = null, fs = 14;
    for (const r of line) {
      if (r.x >= sp.x - 0.5) break;
      let n = r.t.length;
      if (r.x + r.w > sp.x + 0.5) {
        n = 0;
        while (n < r.t.length) {
          const [xa, xb] = spanX(r, n, n + 1);
          if ((xa + xb) / 2 > sp.x) break;
          n++;
        }
      }
      fs = fontPx(r);
      if (out && right != null && r.x - right > fs * 0.18 && !/\s$/.test(out)) out += ' ';
      out += r.t.slice(0, n);
      right = n === r.t.length ? r.x + r.w : spanX(r, 0, n)[1];
    }
    if (out) {
      // A space typed at the end of a line is not always drawn.
      if (right != null && sp.x - right > fs * 0.15 && !/\s$/.test(out)) out += ' ';
      return out;
    }
    // The caret is at the start of a line. A wrapped line carries on a sentence; the first
    // line of a paragraph starts one. The text read from the document knows which.
    const k = caretIndex(sp);
    const after = sm.s.slice(k, k + 18);
    if (after.length < 6 || !st.text) return '';
    const map = [];
    let flat = '';
    for (let i = 0; i < st.text.length; i++) {
      const ch = st.text[i];
      if (SPACE.test(ch) || ch === '\u2022') continue;
      flat += ch;
      map.push(i);
    }
    const at = flat.indexOf(after);
    if (at < 0 || flat.indexOf(after, at + 1) >= 0) return '';
    const off = map[at];
    const before = st.text.slice(Math.max(0, off - 80), off);
    return /\n[\u2022 ]*$/.test(before) || !before.trim() ? '' : before;
  }

  const adapter = {
    getClip() {
      rectCache = new Map();
      const r = editorEl().getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    },
    getRects(issue) {
      const hit = locate(issue);
      if (!hit) return [];
      const out = [];
      for (const g of hit.segs) {
        const p = toClient(g.tile, g.xa, g.y);
        if (!p) continue;
        const fs = Math.max(8, g.fs * p.q);
        out.push({ left: p.x, top: p.y - fs * 0.95, width: Math.max(2, (g.xb - g.xa) * p.q), height: fs * 0.95 + Math.max(2.5, fs * 0.16) });
      }
      return out;
    },
    // The InstaFix bubble sits on the caret's line, past the last word of that line so it
    // covers nothing that is written.
    pointRect() {
      const c = caretRect();
      if (!c) return null;
      let right = c.left + Math.min(c.width, 3);
      const sp = caretSpot();
      if (sp) {
        for (const r of sp.sm.runs) {
          if (!onCaretLine(sp, r)) continue;
          const p = toClient(r.tile, r.x + r.w, r.y);
          if (p && p.x > right) right = p.x;
        }
      }
      return { left: c.left, right, top: c.top, bottom: c.bottom };
    },
    invalidateLayout() {},
  };

  // What the overlay draws from when no text box is active: the same marks and
  // cards as in a box, placed over the document.
  const docsSession = {
    get el() { return editorEl(); },
    get text() { return st.text; },
    adapter,
    items: () => (on && inDoc ? st.issues : []),
    indicator: () => null, // the mark for a document is the one in the corner
    fixableCount: () => sureFixes().length,
    destroyed: false,
    pageWide: true,
    // Dictation: the words go in where the caret is, while the document is the place being written in.
    alive: () => on && inDoc && (!ui.currentSession || ui.currentSession() === docsSession),
    leftText,
    insertDictated: (text) => insertDictated(text),
    handleAction(kind, item, value) {
      ui.hideCard();
      if (kind === 'replace') {
        applyFix(item, value);
        return;
      }
      if (kind === 'acceptAll') {
        fixAll();
        return;
      }
      if (kind === 'dictate') {
        toggleDictate();
        return;
      }
      if (kind === 'ignore') {
        dlog('info', `Ignored ${item.ruleId} on “${clip(item.text)}” in Google Docs`, PM.describeIssue(item, st.text));
        drop(item);
      } else if (kind === 'wrong') {
        reportWrong(item);
        ui.toast('Saved to the debug log', null, { label: 'Open log', onClick: () => chrome.runtime.sendMessage({ type: 'pm-open-log' }) });
        drop(item);
      } else if (kind === 'dict' || kind === 'rule') {
        if (PM.settingsAction && PM.settingsAction(kind, item, st.text)) drop(item); // the settings change runs the checks again
      } else if (kind === 'addAction') {
        const a = item.action || {};
        if (PM.translate && PM.translate.addNote) PM.translate.addNote('action', a.text || item.text, adapter.getClip(), { due: a.due || null });
        drop(item);
      }
      ui.scheduleRender();
    },
  };
  PM.idleSession = () => (on && inDoc ? docsSession : null);
  function claim() {
    const cur = ui.currentSession ? ui.currentSession() : null;
    if (on && inDoc) {
      if (!cur && !(PM.hasFieldSession && PM.hasFieldSession())) ui.setSession(docsSession);
    } else if (cur === docsSession) {
      ui.setSession(null);
    }
  }

  const keyOf = (i, text) => i.ruleId + '|' + text.slice(i.offset, i.offset + i.length) + '|' + squeeze(text.slice(Math.max(0, i.offset - 40), i.offset)).slice(-12);
  function drop(issue) {
    ignored.add(keyOf(issue, st.text));
    st.issues = st.issues.filter((i) => i !== issue);
    show();
    ui.scheduleRender();
  }
  function reportWrong(issue) {
    dlog('wrong', `Wrong suggestion reported in Google Docs: ${issue.ruleId} on “${clip(issue.text)}”`,
      { ...PM.describeIssue(issue, st.text), box: 'Google Docs', ...PM.engineState() });
  }

  // ---------------------------------------------------------------------------
  // 3. Making a fix in the document

  const tidy = (s) => String(s == null ? '' : s).replace(HIDDEN, '').replace(/\u00a0/g, ' ').replace(/\r?\n$/, '');

  // What is selected in the document, as Docs itself reports it for a copy.
  // The clipboard is not touched: the copy goes to an object made here.
  function readSelection() {
    const box = inputBox();
    if (!box) return null;
    try {
      const dt = new DataTransfer();
      const ev = new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true });
      box.dispatchEvent(ev);
      const t = dt.getData('text/plain');
      if (t || ev.defaultPrevented) return t;
    } catch (e) { /* fall through to the mirror */ }
    return box.textContent || '';
  }

  function targetAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (!ui.isOurs([el])) return el;
    }
    return null;
  }
  function mouse(el, type, p, shift) {
    el.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, composed: true, view: window, detail: 1,
      clientX: p.x, clientY: p.y, screenX: p.x, screenY: p.y, button: 0, buttons: type === 'mouseup' ? 0 : 1, shiftKey: !!shift,
    }));
  }
  // A click where the words start, then a shift-click where they end.
  async function selectBetween(p0, p1) {
    const a = targetAt(p0.x, p0.y), b = targetAt(p1.x, p1.y);
    if (!a || !b) return null;
    mouse(a, 'mousedown', p0);
    mouse(a, 'mouseup', p0);
    await sleep(30);
    mouse(b, 'mousedown', p1, true);
    mouse(b, 'mouseup', p1, true);
    await sleep(140);
    return readSelection();
  }

  // Where to click for a suggestion: just inside its first and last character,
  // or just past the neighbouring words when the flagged text starts or ends
  // with a space.
  function clickPoints(hit, lead, trail) {
    const sm = stream;
    if (!sm) return null;
    const edge = (i, side) => {
      if (i < 0 || i >= sm.s.length) return null;
      const r = sm.runs[sm.runOf[i]];
      const [xa, xb] = spanX(r, sm.chOf[i], sm.chOf[i] + 1);
      return { r, x: side === 'left' ? xa : xb, w: xb - xa };
    };
    const first = edge(hit.start, 'left'), last = edge(hit.end - 1, 'right');
    const e0 = lead ? edge(hit.start - 1, 'right') : first;
    const e1 = trail ? edge(hit.end, 'left') : last;
    if (!first || !last || !e0 || !e1) return null;
    // A space that wraps to another line has no place to click.
    if (Math.abs(e0.r.y - first.r.y) > 3 || Math.abs(e1.r.y - last.r.y) > 3) return null;
    rectCache = new Map();
    const mid = (r) => r.y - fontPx(r) * 0.3;
    const p0 = toClient(e0.r.tile, e0.x, mid(e0.r)), p1 = toClient(e1.r.tile, e1.x, mid(e1.r));
    if (!p0 || !p1) return null;
    // Just inside the letters, but never past the middle of a thin one like "i".
    p0.x += Math.min(1, e0.w * p0.q * 0.25);
    p1.x -= Math.min(1, e1.w * p1.q * 0.25);
    const c = adapter.getClip();
    const inside = (p) => p.x > c.left && p.x < c.right && p.y > c.top + 2 && p.y < c.bottom - 2 && p.y > 0 && p.y < innerHeight;
    const pts = [p0, p1];
    pts.visible = inside(p0) && inside(p1);
    pts.dy = (p0.y + p1.y) / 2 - (Math.max(c.top, 0) + Math.min(c.bottom, innerHeight)) / 2;
    return pts;
  }

  // Puts text in place of the selection, the ways Docs takes text from outside:
  // a paste, typed input, then key presses. Each is tried only while the selection is still
  // exactly the flagged words, so nothing can be put in twice.
  async function replaceSelection(text, want) {
    const box = inputBox();
    if (!box) return '';
    const still = () => tidy(readSelection()) === want;
    // Gone as soon as the selection is no longer the flagged words.
    const taken = async (ms) => {
      for (let t = 0; t < ms; t += 50) {
        await sleep(50);
        if (!still()) return true;
      }
      return false;
    };
    if (text === '') {
      pressKey(box, 'Backspace', 8);
      return (await taken(350)) ? 'key' : '';
    }
    sendPaste(box, text);
    if (await taken(400)) return 'paste';
    sendTyped(box, text);
    if (await taken(400)) return 'typed';
    sendKeys(box, text);
    return (await taken(400)) ? 'keys' : '';
  }

  // The ways Docs takes text from outside: a paste, typed input, and key presses.
  function sendPaste(box, text) {
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch (e) { /* the next way is tried */ }
  }
  function sendTyped(box, text) {
    try {
      box.focus();
      box.ownerDocument.execCommand('insertText', false, text);
    } catch (e) { /* the next way is tried */ }
  }
  function sendKeys(box, text) {
    for (const ch of text) {
      const code = ch.codePointAt(0);
      box.dispatchEvent(new KeyboardEvent('keypress', { key: ch, charCode: code, keyCode: code, which: code, bubbles: true, cancelable: true }));
    }
  }
  function pressKey(box, key, code) {
    for (const type of ['keydown', 'keyup']) {
      box.dispatchEvent(new KeyboardEvent(type, { key, code: key, keyCode: code, which: code, bubbles: true, cancelable: true }));
    }
  }

  let fixing = false;
  async function applyFix(issue, value, opts) {
    const dry = !!(opts && opts.dry);
    const batch = !!(opts && opts.batch); // one of several: the caller reports and reads the document again
    const flagged = st.text.slice(issue.offset, issue.offset + issue.length);
    const fail = async (say, code, extra) => {
      dlog('docs', `Fix not made in the document (${code}): “${clip(flagged)}” to “${clip(value)}”`, { code, ...(extra || {}) });
      if (dry || batch) return { ok: false, code, ...(extra || {}) };
      const copied = await ui.copyText(String(value));
      ui.toast(copied ? `${say} The fix is copied: paste it over the words.` : say);
      return { ok: false, code };
    };
    if (fixing) return { ok: false, code: 'busy' };
    fixing = true;
    try {
      const hit = on && inDoc ? locate(issue) : null;
      if (!hit) return await fail('Scroll to this suggestion in the document to fix it there.', 'not on screen');
      // Spaces that the flagged words and the fix share stay where they are.
      let a = flagged, b = String(value);
      const lw = /^[\s\u00a0]+/.exec(a);
      if (lw && b.startsWith(lw[0])) {
        a = a.slice(lw[0].length);
        b = b.slice(lw[0].length);
      }
      const tw = /[\s\u00a0]+$/.exec(a);
      if (tw && b.endsWith(tw[0]) && a.length > tw[0].length) {
        a = a.slice(0, -tw[0].length);
        b = b.slice(0, -tw[0].length);
      }
      let span = hit;
      if (!a.trim()) {
        // Only spaces change (a double space): select them with the letter on each side,
        // and put the same letters back around the fixed spaces.
        const before = st.text[issue.offset - 1], after = st.text[issue.offset + issue.length];
        if (a !== flagged || !before || !after || SPACE.test(before) || SPACE.test(after) || hit.start !== hit.end || hit.start < 1) {
          return await fail('This one has to be fixed by hand.', 'only spaces');
        }
        a = before + a + after;
        b = before + b + after;
        span = { start: hit.start - 1, end: hit.start + 1 };
      } else if (hit.start === hit.end) {
        return await fail('This one has to be fixed by hand.', 'only spaces');
      }
      const lead = SPACE.test(a[0]), trail = SPACE.test(a[a.length - 1]);
      let pts = clickPoints(span, lead, trail);
      if (pts && !pts.visible) {
        // Drawn but out of sight: bring it to the middle of the window first.
        editorEl().scrollBy(0, pts.dy);
        await sleep(450);
        const again = locate(issue);
        const sp2 = again && span !== hit ? { start: again.start - 1, end: again.start + 1 } : again;
        pts = sp2 ? clickPoints(sp2, lead, trail) : null;
      }
      if (!pts || !pts.visible) return await fail('Scroll to this suggestion in the document to fix it there.', 'no place to click');
      const want = tidy(a);
      let got = tidy(await selectBetween(pts[0], pts[1]));
      if (got !== want) {
        await sleep(120);
        got = tidy(await selectBetween(pts[0], pts[1]));
      }
      if (got !== want) return await fail('Athena Writer could not select those words in the document.', 'selection did not match', { wanted: clip(want), selected: clip(got) });
      if (dry) return { ok: true, selected: got };
      const before = version;
      const how = await replaceSelection(b, want);
      if (!how) return await fail('Google Docs did not take the change (the document may be view only).', 'not accepted');
      // The page draws the line again with the new words.
      const seen = squeeze(b);
      let drawn = false;
      for (let i = 0; i < 12 && !drawn; i++) {
        await sleep(120);
        if (version !== before) {
          const sm = stream || (stream = buildStream());
          drawn = !seen || sm.s.includes(seen);
        }
      }
      dlog('fix', `Fixed in Google Docs: “${clip(want)}” to “${clip(b)}”`, { rule: issue.ruleId, how, drawn });
      // Keep our copy of the text in step, so the next suggestion is still found by its neighbours.
      const from = issue.offset, to = issue.offset + issue.length, grew = String(value).length - issue.length;
      st.text = st.text.slice(0, from) + String(value) + st.text.slice(to);
      st.issues = st.issues.filter((i) => i !== issue && (i.offset >= to || i.offset + i.length <= from));
      for (const i of st.issues) if (i.offset >= to) i.offset += grew;
      placed = new Map();
      if (!batch) {
        show();
        ui.scheduleRender();
        scheduleRecheck(RECHECK_MS);
      }
      return { ok: true, how, drawn, at: hit.start, end: hit.end, grew: squeeze(value).length - (hit.end - hit.start) };
    } finally {
      fixing = false;
    }
  }

  // ---------------------------------------------------------------------------
  // 4. InstaFix and dictation

  const undoKeys = () => (PM.isMac ? '\u2318Z' : 'Ctrl+Z');
  const fixable = (i) => (PM.isFixable ? PM.isFixable(i) : !!(i.replacements && i.replacements.length && i.autoFix !== false));
  // Sure fixes on the part of the document that is drawn.
  const sureFixes = () => (on && inDoc && st.state === 'done' ? st.issues.filter((i) => fixable(i) && locate(i)) : []);
  const docFocused = () => {
    const f = frame();
    return !!f && document.activeElement === f;
  };

  // "Fix all N issues?  Tab", beside the caret, once the typing has paused and the
  // document has been read again.
  let whyNot = ''; // the last reason the bubble did not show, logged once
  let caretTries = 0;
  function maybeInstaFix() {
    const s = PM.getSettings ? PM.getSettings() : {};
    if (!typedSince || !on || !inDoc || st.state !== 'done' || fixing || fixingAll) return false;
    const skip = (why) => {
      if (why !== whyNot) dlog('docs', `InstaFix bubble not shown: ${why}`, { suggestions: st.issues.length, sure: sureFixes().length });
      whyNot = why;
      return false;
    };
    if (!s.instaFixBubble) return skip('the InstaFix bubble is turned off in Settings');
    if (Date.now() - lastKeyAt < QUIET_MS) return false; // still typing; the next read will ask again
    if (!docFocused()) return skip('the document did not have the keyboard');
    if (ui.currentSession && ui.currentSession() !== docsSession) return skip('a text box on the page was active');
    if (ui.isCardOpen && ui.isCardOpen()) return skip('a suggestion card was open');
    const count = sureFixes().length;
    if (!count) return skip(st.issues.length ? 'no sure fixes on screen' : 'no suggestions');
    if (!caretRect()) {
      // The caret blinks and is redrawn: look again a few times before giving up.
      if (caretTries++ < 6) {
        setTimeout(maybeInstaFix, 250);
        return false;
      }
      caretTries = 0;
      return skip('the caret could not be found in the document');
    }
    caretTries = 0;
    typedSince = false;
    whyNot = '';
    const total = st.issues.length;
    const shown = ui.showInstaFix({
      offset: 0,
      count,
      label: total > count ? `Fix ${count} of ${total} issues?` : '',
      onAccept: () => fixAll(),
    });
    if (!shown) dlog('docs', 'InstaFix bubble not shown: no room for it beside the caret', { sure: count });
    return shown;
  }

  // Every sure fix on screen, one after another, each with the same select, check
  // and replace as a single fix. The caret goes back to where the writing was.
  async function fixAll() {
    ui.hideCard();
    ui.hideInstaFix();
    if (fixingAll || fixing) return 0;
    let todo = sureFixes();
    if (!todo.length) {
      ui.toast(st.issues.length ? 'No sure fixes on screen. Hover an underline to choose one' : 'No suggestions to accept');
      return 0;
    }
    fixingAll = true;
    seq++; // a read that is under way would bring back the words as they were
    clearTimeout(recheckTimer);
    const home = caretAnchor();
    const top0 = editorEl().scrollTop;
    const total = todo.length;
    let done = 0, how = '';
    const codes = [];
    try {
      const tried = new Set();
      while (todo.length) {
        const issue = todo[0];
        tried.add(issue);
        const res = await applyFix(issue, issue.replacements[0], { batch: true });
        if (res && res.ok) {
          done++;
          how = res.how;
          if (home && res.end <= home.k) home.k += res.grew;
          else if (home && res.at < home.k) home.k = Math.max(res.at, home.k + res.grew);
        } else {
          codes.push((res && res.code) || 'unknown');
          if (res && res.code === 'not accepted') break; // a document that takes no changes: stop asking
        }
        todo = sureFixes().filter((i) => !tried.has(i));
      }
      if (done) {
        if (Math.abs(editorEl().scrollTop - top0) > 1) editorEl().scrollTop = top0;
        // Let Docs finish drawing, then put the caret back.
        let seen = -1;
        for (let i = 0; i < 8 && seen !== version; i++) {
          seen = version;
          await sleep(130);
        }
        stream = null;
        restoreCaret(home);
      }
    } finally {
      fixingAll = false;
    }
    const left = st.issues.length;
    dlog('fix', `Fix all in Google Docs made ${done} of ${total} sure fixes; ${left} suggestion${left === 1 ? '' : 's'} left`, { how, notMade: codes });
    if (done) {
      ui.toast(`Fixed ${done}. ${left ? `${left} more need${left === 1 ? 's' : ''} a look. ` : ''}${undoKeys()} undoes one fix at a time`);
    } else {
      ui.toast(codes.includes('not accepted') ? 'Google Docs did not take the fixes (the document may be view only).'
        : 'Athena Writer could not make these fixes in the document. Click one to try it on its own.');
    }
    show();
    ui.scheduleRender();
    scheduleRecheck(RECHECK_MS);
    return done;
  }

  // Dictated words, typed where the caret is. A paste is tried first; if the page
  // does not draw the new words, typed input and then key presses are tried.
  let typing = Promise.resolve();
  let lastWay = '';
  function insertDictated(text) {
    typing = typing.then(() => putText(String(text || ''))).catch(() => '');
    return typing;
  }
  const count = (hay, needle) => (needle ? hay.split(needle).length - 1 : 0);
  async function putText(text) {
    const box = inputBox();
    if (!box || !text || !on) return '';
    for (let i = 0; i < 60 && (fixing || fixingAll); i++) await sleep(100);
    const drawn = () => (stream || (stream = buildStream())).s;
    // Accepted when the page draws more characters, or the words themselves, than before.
    const landed = async (part, ms) => {
      const needle = squeeze(part);
      const before = drawn();
      const had = count(before, needle);
      return async () => {
        for (let t = 0; t < ms; t += 60) {
          await sleep(60);
          const now = drawn();
          if (now.length - before.length >= Math.ceil(needle.length * 0.6) || count(now, needle) > had) return true;
        }
        return false;
      };
    };
    let way = '';
    if (squeeze(text)) {
      const ok = await landed(text, 700);
      sendPaste(box, text);
      if (await ok()) way = 'paste';
    } else if (lastWay === 'paste') {
      sendPaste(box, text); // only spaces or a new line: nothing to see, so it is sent once, the way that worked
      way = 'paste';
    }
    if (!way) {
      // Piece by piece: a new line is the Enter key, the words are typed.
      const parts = text.split('\n');
      for (let i = 0; i < parts.length; i++) {
        if (i) {
          pressKey(box, 'Enter', 13);
          await sleep(60);
        }
        const part = parts[i];
        if (!part) continue;
        if (!squeeze(part)) {
          if (lastWay === 'keys') sendKeys(box, part);
          else sendTyped(box, part);
          continue;
        }
        let got = '';
        if (lastWay !== 'keys') {
          const ok = await landed(part, 500);
          sendTyped(box, part);
          if (await ok()) got = 'typed';
        }
        if (!got) {
          const ok = await landed(part, 500);
          sendKeys(box, part);
          if (await ok()) got = 'keys';
        }
        if (!got) {
          way = '';
          break;
        }
        way = got;
      }
      if (!squeeze(text) && !way) way = lastWay || 'typed';
    }
    if (!way) {
      dlog('docs', 'Dictated words were not taken by the document', { characters: text.length });
      ui.toast('Google Docs did not take the dictated words (the document may be view only).');
      if (PM.stopDictation) PM.stopDictation('user');
      return '';
    }
    lastWay = way;
    typedSince = true;
    lastKeyAt = Date.now();
    scheduleRecheck(TYPING_MS);
    return way;
  }

  function toggleDictate() {
    if (!PM.toggleDictation) return;
    // A box that was left (a comment, say) gives way to the document.
    if (PM.hasFieldSession && PM.hasFieldSession()) {
      const active = PM.deepActive ? PM.deepActive() : document.activeElement;
      if (active === frame() || !(PM.editableFor && PM.editableFor(active))) PM.endFieldSession();
    }
    claim();
    if (!(PM.isDictating && PM.isDictating()) && PM.canDictate && !PM.canDictate()) {
      ui.toast('Dictation is off or not supported in this browser');
      return;
    }
    PM.toggleDictation(docsSession);
  }
  PM.onDictationChange = () => { if (on && st.open) show(); };

  // Keys typed in a document go to Docs' own hidden frame. Listening on that frame's
  // window, before Docs does, lets Tab accept the bubble and the shortcuts work there.
  function onDocKey(e) {
    if (!on || !inDoc || !e.isTrusted) return;
    const s = PM.getSettings ? PM.getSettings() : {};
    const take = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (ui.isInstaFixOpen() && !e.isComposing && !MODIFIER_KEYS.has(e.key)) {
      const plainTab = e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
      if (plainTab && (!ui.currentSession || ui.currentSession() === docsSession)) {
        take();
        ui.acceptInstaFix();
        return;
      }
      ui.hideInstaFix(); // any other key: the writing goes on
    }
    const dictating = !!(PM.isDictating && PM.isDictating());
    if (dictating && e.key === 'Escape' && !e.isComposing) {
      take();
      PM.stopDictation('user');
      return;
    }
    if (s.dictationEnabled !== false && PM.matchesShortcut(e, s.dictateShortcut)) {
      take();
      if (!e.repeat) toggleDictate();
      return;
    }
    if (PM.matchesShortcut(e, s.acceptAllShortcut)) {
      take();
      if (!e.repeat) fixAll();
    }
  }

  // ---------------------------------------------------------------------------
  // The mark, the panel and the checks

  function show() {
    if (!on) {
      ui.setDocs(null);
      return;
    }
    ui.setDocs({
      ...st,
      inDoc,
      debug: !!(PM.debug && PM.debug.enabled()),
      onToggle: () => {
        st.open = !st.open;
        show();
        if (st.open && st.state === 'idle') {
          started = true;
          check();
        }
      },
      onCheck: () => check(),
      fixable: inDoc ? sureFixes().length : 0,
      onFixAll: inDoc ? () => fixAll() : null,
      dictating: !!(PM.isDictating && PM.isDictating()),
      onDictate: inDoc && PM.canDictate && PM.canDictate() ? () => toggleDictate() : null,
      onFix: inDoc ? (issue, rep) => applyFix(issue, rep) : null,
      // Scrolls to the words and selects them; false when they are on a page not drawn yet.
      onFind: inDoc ? async (issue) => {
        const res = await applyFix(issue, st.text.slice(issue.offset, issue.offset + issue.length), { dry: true });
        return !!(res && res.ok);
      } : null,
      onDrop: (issue, wrong) => {
        if (wrong) reportWrong(issue);
        drop(issue);
      },
    });
  }

  // opts.quiet: a re-check while the list is showing keeps the list up.
  // opts.local: the settings changed, so check the text we already have again.
  async function check(opts) {
    const o = opts || {};
    const source = sourceUrl();
    if (!source) return;
    if (fixingAll) {
      scheduleRecheck(RECHECK_MS); // not while fixes are going in
      return;
    }
    const mine = ++seq;
    clearTimeout(recheckTimer);
    started = true;
    const quiet = !!o.quiet && st.state === 'done';
    if (!quiet) {
      st = { ...st, state: 'busy', message: '', note: '' };
      show();
    }
    const t0 = Date.now();
    try {
      let text = st.text, got = null, note = '';
      if (!(o.local && text)) {
        got = await readDocument(source);
        if (mine !== seq) return;
        text = got.text;
        if (text.length > MAX_CHARS) {
          text = text.slice(0, text.lastIndexOf('\n', MAX_CHARS) > 0 ? text.lastIndexOf('\n', MAX_CHARS) : MAX_CHARS);
          note = 'This is a long document, so only the first part was checked.';
        }
        // Docs had not saved the last edit yet: look once more shortly.
        if (quiet && text === lastFetch) {
          if (o.again) scheduleRecheck(RECHECK_MS + 1000, false);
          else maybeInstaFix(); // nothing new saved yet; what was found still stands
          return;
        }
        lastFetch = text;
      }
      const res = await PM.checkPlainText(text);
      if (mine !== seq) return;
      const words = (text.match(/\S+/g) || []).length;
      const issues = res.issues.filter((i) => !ignored.has(keyOf(i, text)));
      st = { ...st, state: 'done', text, words, issues, message: '', note: [note || (o.local ? st.note : ''), res.status].filter(Boolean).join(' ') };
      placed = new Map();
      dlog('docs', `Google Docs check: read ${text.length} characters, ${issues.length} suggestion${issues.length === 1 ? '' : 's'}`, {
        ms: Date.now() - t0, blocks: got ? got.blocks : undefined, root: got ? got.root : undefined, htmlLength: got ? got.htmlLength : undefined,
        words, status: res.status || '', inDocument: inDoc, underlined: inDoc ? issues.filter((i) => locate(i)).length : 0,
        rules: issues.slice(0, 40).map((i) => i.ruleId),
      });
    } catch (e) {
      if (mine !== seq) return;
      if (quiet) return; // keep what is showing; the next edit tries again
      st = { ...st, state: 'error', issues: [], message: (e && e.message) || 'Something went wrong reading the document.' };
      dlog('error', `Google Docs review failed: ${st.message}`, { code: e && e.code, detail: e && e.detail, path: docPath() ? 'document' : 'unknown' });
    }
    show();
    ui.scheduleRender();
    if (st.state === 'done') maybeInstaFix();
  }

  function scheduleRecheck(ms, again) {
    clearTimeout(recheckTimer);
    if (!on || !started) return;
    recheckTimer = setTimeout(() => check({ quiet: true, again: again !== false }), ms);
  }

  // The document is checked when you are in it, like any box you click into.
  // When nothing leaves this device it is checked as soon as it opens.
  function maybeFirstCheck() {
    if (!on || started || st.state !== 'idle') return;
    const f = frame();
    if ((PM.staysOnDevice && PM.staysOnDevice()) || (f && document.activeElement === f)) {
      started = true;
      check();
    }
  }

  let hooked = null;
  function hookTyping() {
    let d = null;
    try {
      const f = frame();
      d = f && f.contentDocument;
    } catch (e) { /* not ours to read */ }
    if (!d || d === hooked) return;
    hooked = d;
    const kick = () => {
      if (!on) return;
      typedSince = true;
      lastKeyAt = Date.now();
      maybeFirstCheck();
      scheduleRecheck(TYPING_MS);
    };
    try {
      (d.defaultView || d).addEventListener('keydown', onDocKey, true);
    } catch (e) {
      d.addEventListener('keydown', onDocKey, true);
    }
    d.addEventListener('keydown', (e) => {
      const edits = e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter';
      if (!e.isTrusted || !edits) return;
      if ((e.metaKey || e.ctrlKey) && !/^[vxzy]$/i.test(e.key)) return;
      kick();
    }, true);
    d.addEventListener('paste', (e) => { if (e.isTrusted) kick(); }, true);
    d.addEventListener('cut', (e) => { if (e.isTrusted) kick(); }, true);
  }

  function start(opts) {
    const o = opts || {};
    custom = o.url ? { url: o.url } : o.from ? { from: o.from } : null;
    on = !!sourceUrl();
    st = { state: 'idle', open: false, issues: [], text: '', words: 0, message: '', note: '' };
    started = false;
    lastFetch = '';
    ignored.clear();
    show();
    if (on) {
      dlog('docs', 'Google Docs review is available on this page', {});
      document.dispatchEvent(new CustomEvent('athena-writer:docs-want', { detail: 'on' }));
      claim();
      maybeFirstCheck();
    }
    return on;
  }
  function stop() {
    on = false;
    seq++;
    clearTimeout(recheckTimer);
    ui.hideInstaFix();
    if (PM.isDictating && PM.isDictating(docsSession)) PM.stopDictation('user');
    document.dispatchEvent(new CustomEvent('athena-writer:docs-want', { detail: 'off' }));
    claim();
    show();
    ui.scheduleRender();
  }

  function sync() {
    const want = isDocs() && PM.pageActive();
    if (want && !on) start();
    else if (!want && on && !PM.gdocs.forced) stop();
  }

  document.addEventListener('athena-writer:docs-runs', onRuns);
  // A text box on the page (a comment, the title) is checked while you are in it.
  // Going back to the document hands the underlines back to the document.
  function backToDocument() {
    if (!on || !inDoc || !PM.hasFieldSession || !PM.hasFieldSession()) return;
    const active = PM.deepActive ? PM.deepActive() : document.activeElement;
    if (active === frame() || !(PM.editableFor && PM.editableFor(active))) PM.endFieldSession();
  }
  document.addEventListener('focusin', () => {
    maybeFirstCheck();
    backToDocument();
  }, true);
  document.addEventListener('mousedown', (e) => {
    if (!on || !e.isTrusted || ui.isOurs(e.composedPath())) return;
    setTimeout(maybeFirstCheck, 60);
    if (e.composedPath().includes(editorEl())) setTimeout(backToDocument, 90);
  }, true);

  PM.gdocs = {
    textFromHtml,
    forced: false,
    debug: {
      start: (opts) => { PM.gdocs.forced = true; return start(opts); },
      stop: () => { PM.gdocs.forced = false; stop(); },
      state: () => ({
        on, inDoc, started, version, ...st,
        issues: st.issues.map((i) => ({ rule: i.ruleId, text: i.text, fix: (i.replacements || [])[0] || '', placed: !!locate(i) })),
      }),
      check,
      stream: () => (stream || (stream = buildStream())).s,
      rects: (index) => (st.issues[index] ? adapter.getRects(st.issues[index]) : null),
      fix: (index, rep, opts) => {
        const i = st.issues[index];
        return i ? applyFix(i, rep == null ? (i.replacements || [])[0] : rep, opts) : Promise.resolve({ ok: false, code: 'no such suggestion' });
      },
      selection: () => readSelection(),
      caret: () => { const c = caretRect(); return c ? c.toJSON() : null; },
      left: () => leftText(),
      sure: () => sureFixes().map((i) => i.text),
      fixAll: () => fixAll(),
      type: (text) => insertDictated(text),
      instaFix: (force) => {
        if (force) { // as if typing had just paused
          typedSince = true;
          lastKeyAt = 0;
        }
        return maybeInstaFix();
      },
    },
  };

  PM.whenReady(() => sync());
  try {
    let settle = 0;
    chrome.storage.onChanged.addListener((changes, area) => {
      setTimeout(sync, 50);
      if (area !== 'sync' || !on || st.state !== 'done') return;
      // A rule, the dictionary or a preference changed: check the same text again.
      clearTimeout(settle);
      settle = setTimeout(() => { if (on && st.state === 'done') check({ quiet: true, local: true }); }, 350);
    });
  } catch (e) { /* storage unavailable */ }
})();
