/*
 * Reading mode: marks Knowledge Base terms in ordinary page text (not only in
 * fields you type in) and shows the term's card when the mouse rests on one.
 *
 *   PM.reading.refresh({ enabled, matcher })   // from content.js
 *   PM.reading.debug = { count(), scan() }      // for the test harness
 *
 * Marks use the CSS Custom Highlight API, so the page's DOM is never changed.
 * Scans run in small idle-time slices with hard budgets, rescan (debounced)
 * when the page adds text, and stop watching while the tab is hidden.
 */
(function () {
  const PM = globalThis.AthenaWriter;
  if (!PM || (PM.reading && PM.reading.debug)) return;

  const NAME = 'athena-writer-kb';
  const CSS_TEXT = `::highlight(${NAME}) { text-decoration: underline dotted #b27a22;
    text-decoration-thickness: 2px; text-underline-offset: 3px; }`;
  const SKIP =
    'script,style,noscript,textarea,input,select,option,button,code,pre,kbd,samp,svg,math,' +
    '[contenteditable],[data-athena-writer="false"],athena-writer-overlay';
  const MAX_NODES = 4000;
  const MAX_CHARS = 300000;
  const MAX_MARKS = 300;
  const SLICE_MS = 8;
  const RESCAN_MS = 1500;
  const RESCAN_MAX_WAIT_MS = 6000; // pages that never stop changing still get rescanned
  const HOVER_OPEN_MS = 250;
  const SLACK = 2;

  const supported = () =>
    typeof CSS !== 'undefined' && !!CSS.highlights && typeof Highlight === 'function';
  const ric = (fn) =>
    typeof requestIdleCallback === 'function'
      ? requestIdleCallback(fn, { timeout: 1000 })
      : setTimeout(() => fn(null), 16);
  const cancelRic = (id) =>
    typeof cancelIdleCallback === 'function' ? cancelIdleCallback(id) : clearTimeout(id);

  let enabled = false;
  let matcher = null;
  let marks = []; // [{ node, start, end, range, entry }]
  let byNode = new WeakMap(); // Text -> marks in that node
  let job = null; // the scan in progress
  let observer = null, observing = false;
  let rescanTimer = 0, firstDirtyAt = 0;
  let sheet = null, styleEl = null;
  let listening = false;
  let hover = null, openTimer = 0;
  let lastMove = null, moveRaf = 0;

  // ---------------------------------------------------------------------------
  // Style
  function addStyle() {
    if (sheet || styleEl) return;
    try {
      const s = new CSSStyleSheet();
      s.replaceSync(CSS_TEXT);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, s];
      sheet = s;
    } catch (e) {
      try {
        styleEl = document.createElement('style');
        styleEl.textContent = CSS_TEXT;
        (document.head || document.documentElement).appendChild(styleEl);
      } catch (e2) { styleEl = null; }
    }
  }

  function removeStyle() {
    try {
      if (sheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== sheet);
    } catch (e) { /* ignore */ }
    if (styleEl) styleEl.remove();
    sheet = null;
    styleEl = null;
  }

  // ---------------------------------------------------------------------------
  // Scanning
  function isSkipped(el) {
    try { return !!(el && el.closest && el.closest(SKIP)); } catch (e) { return true; }
  }

  function isRendered(el, cache) {
    if (cache.has(el)) return cache.get(el);
    let ok;
    try {
      ok = el.checkVisibility
        ? el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true })
        : el.getClientRects().length > 0;
    } catch (e) { ok = false; }
    cache.set(el, ok);
    return ok;
  }

  function newJob() {
    const body = document.body;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === 1) {
          try { return n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP; }
          catch (e) { return NodeFilter.FILTER_REJECT; }
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    return {
      walker, nodes: 0, chars: 0, done: false, handle: 0,
      marks: [], byNode: new WeakMap(), vis: new Map(), matcher,
    };
  }

  // Walk until the budget or the deadline runs out. Returns true when finished.
  function step(j, deadline) {
    let n;
    while ((n = j.walker.nextNode())) {
      const text = n.data;
      if (text.length < 2 || !/\S/.test(text)) continue;
      j.nodes++;
      j.chars += text.length;
      const found = PM.kbFind(j.matcher, text);
      if (found.length) {
        const parent = n.parentElement;
        if (parent && isRendered(parent, j.vis)) {
          const list = [];
          for (const f of found) {
            if (j.marks.length >= MAX_MARKS) break;
            try {
              const range = document.createRange();
              range.setStart(n, f.offset);
              range.setEnd(n, f.offset + f.length);
              const m = { node: n, start: f.offset, end: f.offset + f.length, range, entry: f.entry };
              list.push(m);
              j.marks.push(m);
            } catch (e) { /* node changed under us */ }
          }
          if (list.length) j.byNode.set(n, list);
        }
      }
      if (j.marks.length >= MAX_MARKS || j.nodes >= MAX_NODES || j.chars >= MAX_CHARS) return true;
      if (deadline && performance.now() >= deadline) return false;
    }
    return true;
  }

  function finish(j) {
    j.done = true;
    if (job === j) job = null;
    if (!enabled || j.matcher !== matcher) return;
    marks = j.marks;
    byNode = j.byNode;
    if (hover) {
      // Keep the term under the mouse "the same" so a rescan doesn't reopen its card.
      const h = hover;
      hover = (byNode.get(h.node) || []).find((m) => m.start === h.start && m.entry === h.entry) || null;
    }
    try {
      if (marks.length) CSS.highlights.set(NAME, new Highlight(...marks.map((m) => m.range)));
      else CSS.highlights.delete(NAME);
    } catch (e) { /* ignore */ }
  }

  function runSlice(j, idle) {
    j.handle = 0;
    if (job !== j) return;
    const start = performance.now();
    let budget = SLICE_MS;
    if (idle && typeof idle.timeRemaining === 'function' && !idle.didTimeout) {
      budget = Math.max(2, Math.min(SLICE_MS, idle.timeRemaining()));
    }
    let doneNow = false;
    try { doneNow = step(j, start + budget); } catch (e) { doneNow = true; }
    if (doneNow) finish(j);
    else j.handle = ric((d) => runSlice(j, d));
  }

  function cancelJob() {
    if (job && job.handle) cancelRic(job.handle);
    job = null;
  }

  function scheduleScan() {
    cancelJob();
    if (!enabled || !document.body) return;
    try {
      const j = (job = newJob());
      j.handle = ric((d) => runSlice(j, d));
    } catch (e) { job = null; }
  }

  function scanNow() {
    cancelJob();
    if (!enabled || !document.body) return marks.length;
    try {
      const j = (job = newJob());
      step(j, 0);
      finish(j);
    } catch (e) { job = null; }
    return marks.length;
  }

  function clearMarks() {
    marks = [];
    byNode = new WeakMap();
    hover = null;
    try { if (supported()) CSS.highlights.delete(NAME); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // Watching for new text
  function relevant(rec) {
    if (rec.type === 'characterData') {
      return !isSkipped(rec.target.parentElement);
    }
    if (rec.type === 'childList' && rec.addedNodes.length) {
      const t = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
      if (!t || isSkipped(t)) return false;
      for (const n of rec.addedNodes) {
        if (n.nodeType === 3 && /\S/.test(n.data)) return true;
        if (n.nodeType === 1) {
          try { if (!n.matches(SKIP) && /\S/.test(n.textContent || '')) return true; } catch (e) { /* ignore */ }
        }
      }
    }
    return false;
  }

  function onMutations(records) {
    if (!enabled) return;
    let any = false;
    for (const r of records) {
      if (relevant(r)) { any = true; break; }
    }
    if (!any) return;
    const now = Date.now();
    if (!rescanTimer) firstDirtyAt = now;
    clearTimeout(rescanTimer);
    const wait = Math.max(0, Math.min(RESCAN_MS, firstDirtyAt + RESCAN_MAX_WAIT_MS - now));
    rescanTimer = setTimeout(() => {
      rescanTimer = 0;
      scheduleScan();
    }, wait);
  }

  function observe() {
    if (observing || !enabled || !document.body || document.hidden) return;
    try {
      if (!observer) observer = new MutationObserver(onMutations);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      observing = true;
    } catch (e) { observing = false; }
  }

  function unobserve() {
    if (observer) observer.disconnect();
    observing = false;
    clearTimeout(rescanTimer);
    rescanTimer = 0;
  }

  function onVisibility() {
    if (!enabled) return;
    if (document.hidden) {
      unobserve();
      cancelJob();
    } else {
      observe();
      onMutationsForced();
    }
  }

  // The page may have changed while we weren't watching: rescan soon.
  function onMutationsForced() {
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => {
      rescanTimer = 0;
      scheduleScan();
    }, RESCAN_MS);
  }

  // ---------------------------------------------------------------------------
  // Hover
  function caretAt(x, y) {
    try {
      if (document.caretPositionFromPoint) {
        const p = document.caretPositionFromPoint(x, y);
        return p ? { node: p.offsetNode, offset: p.offset } : null;
      }
      if (document.caretRangeFromPoint) {
        const r = document.caretRangeFromPoint(x, y);
        return r ? { node: r.startContainer, offset: r.startOffset } : null;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function hitTest(x, y) {
    if (!marks.length) return null;
    const c = caretAt(x, y);
    if (!c || !c.node || c.node.nodeType !== 3) return null;
    const list = byNode.get(c.node);
    if (!list) return null;
    for (const m of list) {
      if (c.offset < m.start - 1 || c.offset > m.end + 1) continue;
      for (const r of m.range.getClientRects()) {
        if (x >= r.left - SLACK && x <= r.right + SLACK && y >= r.top - SLACK && y <= r.bottom + SLACK) {
          return { mark: m, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } };
        }
      }
    }
    return null;
  }

  function leave() {
    hover = null;
    clearTimeout(openTimer);
    openTimer = 0;
    if (PM.ui && PM.ui.isReadingCard()) PM.ui.hideCardSoon();
  }

  function onHoverFrame() {
    moveRaf = 0;
    const e = lastMove;
    lastMove = null;
    if (!e || !enabled) return;
    if (e.ours) {
      // On our card: keep it open, and let a return to the term count as new.
      hover = null;
      clearTimeout(openTimer);
      return;
    }
    let hit = null;
    try { hit = hitTest(e.x, e.y); } catch (err) { hit = null; }
    const m = hit ? hit.mark : null;
    if (m === hover) return;
    if (!m) return leave();
    hover = m;
    clearTimeout(openTimer);
    const ui = PM.ui;
    if (!ui || ui.isPinned()) return;
    const rect = hit.rect;
    openTimer = setTimeout(() => {
      openTimer = 0;
      if (hover !== m || !enabled || ui.isPinned()) return;
      // Reopen fresh so a close scheduled when the mouse briefly left is cancelled.
      if (ui.isReadingCard()) ui.hideCard();
      ui.showKbEntry(m.entry, rect);
    }, HOVER_OPEN_MS);
  }

  function onMouseMove(e) {
    if (!marks.length && !hover) return;
    let ours = false;
    try { ours = !!(PM.ui && PM.ui.isOurs(e.composedPath())); } catch (err) { ours = false; }
    lastMove = { x: e.clientX, y: e.clientY, ours };
    if (!moveRaf) moveRaf = requestAnimationFrame(onHoverFrame);
  }

  function onMouseLeaveDoc() {
    if (hover) leave();
  }

  function onScrollOrResize(e) {
    if (e && e.type === 'scroll') {
      try { if (PM.ui && PM.ui.isOurs(e.composedPath())) return; } catch (err) { /* ignore */ }
    }
    hover = null;
    clearTimeout(openTimer);
    openTimer = 0;
    if (PM.ui && PM.ui.isReadingCard()) PM.ui.hideCardSoon();
  }

  function listen(on) {
    if (on === listening) return;
    listening = on;
    const m = on ? 'addEventListener' : 'removeEventListener';
    document[m]('mousemove', onMouseMove, { capture: true, passive: true });
    document.documentElement[m]('mouseleave', onMouseLeaveDoc, { passive: true });
    window[m]('scroll', onScrollOrResize, { capture: true, passive: true });
    window[m]('resize', onScrollOrResize, { passive: true });
    document[m]('visibilitychange', onVisibility);
  }

  // ---------------------------------------------------------------------------
  function stop() {
    enabled = false;
    matcher = null;
    cancelJob();
    unobserve();
    listen(false);
    clearTimeout(openTimer);
    openTimer = 0;
    if (moveRaf) cancelAnimationFrame(moveRaf);
    moveRaf = 0;
    lastMove = null;
    clearMarks();
    removeStyle();
    try { if (PM.ui && PM.ui.isReadingCard()) PM.ui.hideCard(); } catch (e) { /* ignore */ }
  }

  function refresh(opts) {
    try {
      const want = !!(opts && opts.enabled && opts.matcher);
      if (!want || !supported() || !document.body || !document.documentElement) return stop();
      if (enabled && opts.matcher === matcher) return;
      enabled = true;
      matcher = opts.matcher;
      addStyle();
      listen(true);
      observe();
      scheduleScan(); // runs when the page is idle
    } catch (e) {
      try { stop(); } catch (e2) { /* ignore */ }
    }
  }

  PM.reading = {
    refresh,
    debug: {
      count: () => marks.length,
      scan: scanNow,
    },
  };
})();
