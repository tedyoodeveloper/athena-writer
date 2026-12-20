/*
 * Quiet mode: hides other writing helpers (Gmail's Gemini "Help me write"
 * button and prompt bar) and any element the user picked, while Athena Writer
 * is active in a field.
 *
 *   PM.quiet.sync({ active, hideGemini, selectors, field })  // from content.js
 *   PM.quiet.findGemini(field) -> Element[]                  // pure
 *   PM.quiet.selectorFor(el) -> string
 *   PM.quiet.pick({ avoid }) -> Promise<{ selector, label } | null>
 *
 * Gmail's class names are obfuscated and change, so the Gemini heuristic only
 * reads accessible labels. Everything is hidden by one <style> element this
 * module owns; nothing inside the field (the email body) is ever touched.
 */
(function () {
  const PM = (globalThis.AthenaWriter = globalThis.AthenaWriter || {});
  if (PM.quiet) return;

  const ATTR = 'data-athena-writer-hidden';
  const REFRESH_MS = 1500; // Gmail adds the prompt bar late
  const MAX_BAR_HEIGHT = 110;
  const ANCESTORS = 10;
  const GEMINI = /help me write|gemini|proofread|polish|refine/i;
  const COMPOSE =
    /attach files|formatting options|discard draft|insert (link|emoji|photo|files)|more options|confidential|signature|^send\b.*(enter|⌘|ctrl)/i;
  const CONTROLS =
    'button, [role="button"], [role="textbox"], [role="combobox"], [role="link"], a, input, textarea, [contenteditable="true"]';
  const LABEL_ATTRS = ['aria-label', 'data-tooltip', 'title', 'placeholder', 'aria-placeholder'];
  const SELECTOR_ATTRS = [
    'aria-label', 'data-tooltip', 'placeholder', 'aria-placeholder', 'data-testid',
    'jsname', 'jscontroller', 'name', 'title',
  ];
  const OURS = 'athena-writer-overlay, athena-writer-picker';

  let styleEl = null;
  let styleText = '';
  let timer = 0;
  let geminiField = null;
  const marked = new Set();

  // ---------------------------------------------------------------------------
  // Gemini heuristic
  function scopeOf(field) {
    const dialog = field.closest('[role="dialog"]');
    if (dialog) return dialog;
    let root = field;
    for (let i = 0; i < ANCESTORS; i++) {
      const p = root.parentElement;
      if (!p || p === document.body || p === document.documentElement) break;
      root = p;
    }
    return root;
  }

  function labelOf(el) {
    for (const a of LABEL_ATTRS) {
      const v = el.getAttribute(a);
      if (v !== null) return v;
    }
    return null;
  }

  function matchesGemini(el) {
    const label = labelOf(el);
    if (label !== null) return GEMINI.test(label);
    const text = (el.textContent || '').trim();
    return text.length > 0 && text.length < 40 && GEMINI.test(text);
  }

  // Recipient chips (a contact called "Gemini …") live in listboxes or carry an email address.
  function inRecipients(el, root) {
    for (let n = el; n && n !== root; n = n.parentElement) {
      const role = n.getAttribute('role');
      if (role === 'listbox' || role === 'option') return true;
      const label = labelOf(n);
      if (label && label.includes('@')) return true;
    }
    return false;
  }

  function hasComposeControl(el) {
    const own = (n) => COMPOSE.test(n.getAttribute('aria-label') || '') || COMPOSE.test(n.getAttribute('data-tooltip') || '');
    if (own(el)) return true;
    for (const n of el.querySelectorAll('[aria-label], [data-tooltip]')) if (own(n)) return true;
    return false;
  }

  function tooTall(el) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height && !r.top && !r.left) return false; // not laid out
    return r.height > MAX_BAR_HEIGHT;
  }

  function widen(el, root, field) {
    let cur = el;
    for (;;) {
      const p = cur.parentElement;
      if (!p || p === root || p.contains(field) || tooTall(p) || hasComposeControl(p)) return cur;
      cur = p;
    }
  }

  function findGemini(field) {
    if (!field || !field.isConnected) return [];
    // Measure with our own hiding switched off, so already-hidden bars (0x0) do not widen further.
    const sheet = styleEl && styleEl.sheet;
    const wasDisabled = sheet ? sheet.disabled : true;
    if (sheet) sheet.disabled = true;
    try {
      const root = scopeOf(field);
      const found = [];
      for (const el of root.querySelectorAll(CONTROLS)) {
        if (el === field || field.contains(el) || el.contains(field)) continue;
        if (!matchesGemini(el) || inRecipients(el, root)) continue;
        const w = widen(el, root, field);
        if (!found.includes(w)) found.push(w);
      }
      return found.filter((el) => !found.some((o) => o !== el && o.contains(el)));
    } finally {
      if (sheet) sheet.disabled = wasDisabled;
    }
  }

  // ---------------------------------------------------------------------------
  // Hiding
  function validSelector(sel) {
    if (typeof sel !== 'string' || !sel.trim() || sel.includes('/*')) return false;
    try {
      document.querySelector(sel);
      return true;
    } catch (_) {
      return false;
    }
  }

  function writeStyle(selectors) {
    const rules = [`[${ATTR}] { display: none !important; }`];
    for (const sel of selectors || []) {
      if (validSelector(sel)) rules.push(`${sel} { display: none !important; }`);
    }
    const text = rules.join('\n');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.setAttribute('data-athena-writer', 'quiet');
    }
    if (text !== styleText) {
      styleEl.textContent = text;
      styleText = text;
    }
    if (!styleEl.isConnected) document.documentElement.append(styleEl);
  }

  function unmarkAll() {
    for (const el of marked) el.removeAttribute(ATTR);
    marked.clear();
  }

  function refreshGemini() {
    if (!geminiField || !geminiField.isConnected) {
      stopGemini();
      return;
    }
    const found = new Set(findGemini(geminiField));
    for (const el of marked) {
      if (!found.has(el)) {
        el.removeAttribute(ATTR);
        marked.delete(el);
      }
    }
    for (const el of found) {
      if (!marked.has(el)) {
        el.setAttribute(ATTR, '');
        marked.add(el);
      }
    }
  }

  function stopGemini() {
    clearInterval(timer);
    timer = 0;
    geminiField = null;
    unmarkAll();
  }

  function sync(opts) {
    const { active, hideGemini, selectors, field } = opts || {};
    if (!active) {
      stopGemini();
      if (styleEl) styleEl.remove();
      styleEl = null;
      styleText = '';
      return;
    }
    writeStyle(selectors);
    if (!hideGemini || !field || !field.isConnected) {
      stopGemini();
      return;
    }
    geminiField = field;
    refreshGemini();
    if (!timer) timer = setInterval(refreshGemini, REFRESH_MS);
  }

  // ---------------------------------------------------------------------------
  // Selectors that survive reloads: labels first, never generated ids
  const escapeValue = (v) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ').replace(/\r/g, '');

  function describe(el) {
    const tag = el.localName;
    for (const a of SELECTOR_ATTRS) {
      const v = el.getAttribute(a);
      if (v && v.length <= 80) return `${tag}[${a}="${escapeValue(v)}"]`;
    }
    const classes = [...el.classList].filter((c) => /^[\w-]+$/.test(c)).slice(0, 3);
    if (classes.length) return tag + classes.map((c) => '.' + CSS.escape(c)).join('');
    const role = el.getAttribute('role');
    if (role) return `${tag}[role="${escapeValue(role)}"]`;
    return tag;
  }

  function countOf(sel) {
    try {
      return document.querySelectorAll(sel).length;
    } catch (_) {
      return Infinity;
    }
  }

  const nthOfType = (el) => {
    let i = 1;
    for (let s = el.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === el.localName) i++;
    return `:nth-of-type(${i})`;
  };

  function selectorFor(el) {
    const chain = [el]; // el, then up to 4 parents
    for (let n = el.parentElement; n && chain.length < 5; n = n.parentElement) chain.push(n);
    const parts = chain.map(describe);
    const build = (depth) => parts.slice(0, depth + 1).reverse().join(' > ');
    let best = build(0);
    let bestCount = countOf(best);
    for (let d = 1; d < parts.length && bestCount !== 1; d++) {
      const sel = build(d);
      const n = countOf(sel);
      if (n >= 1 && n <= bestCount) {
        best = sel;
        bestCount = n;
      }
    }
    // Still ambiguous: a rule that matches several elements would hide all of
    // them, so pin positions, closest level first.
    for (let i = 0; i < parts.length && bestCount > 1; i++) {
      parts[i] += nthOfType(chain[i]);
      const sel = build(parts.length - 1);
      const n = countOf(sel);
      if (n >= 1 && n <= bestCount) {
        best = sel;
        bestCount = n;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------------
  // Picker
  const PICKER_CSS = `
    .catch { position: fixed; inset: 0; cursor: crosshair; background: transparent; }
    .box { position: fixed; pointer-events: none; box-sizing: border-box; border: 2px solid #3e63dd;
      border-radius: 6px; background: rgba(62, 99, 221, 0.12); display: none; }
    .box.no { border: 2px dashed #e5484d; background: rgba(229, 72, 77, 0.08); }
    .pill { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); pointer-events: none;
      font: 13px/1.4 system-ui, sans-serif; color: #fff; background: rgba(24, 25, 28, 0.92);
      padding: 6px 12px; border-radius: 999px; white-space: nowrap; box-shadow: 0 4px 16px rgba(0,0,0,.25); }`;

  let session = null;

  function shortLabel(el) {
    for (const a of ['aria-label', 'data-tooltip', 'placeholder', 'aria-placeholder']) {
      const v = (el.getAttribute(a) || '').trim();
      if (v) return v.slice(0, 80);
    }
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, 40) : el.localName;
  }

  function pick({ avoid } = {}) {
    if (session) session.finish(null);
    return new Promise((resolve) => {
      const host = document.createElement('athena-writer-picker');
      host.style.cssText = 'all: initial; display: block; position: fixed; inset: 0; z-index: 2147483647;';
      const shadow = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = PICKER_CSS;
      const catcher = document.createElement('div');
      catcher.className = 'catch';
      const box = document.createElement('div');
      box.className = 'box';
      const pill = document.createElement('div');
      pill.className = 'pill';
      pill.textContent = 'Click what you want to hide. ↑ wider · ↓ narrower · Esc to cancel';
      shadow.append(style, catcher, box, pill);
      document.documentElement.append(host);

      let base = null; // what the mouse is on
      let current = null; // base, or an ancestor after ArrowUp

      const pickable = (el) => {
        if (!el || !el.isConnected || el === document.documentElement || el === document.body) return false;
        if (avoid && (el.contains(avoid) || avoid.contains(el))) return false;
        const r = el.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
        const h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
        return w * h <= 0.6 * vw * vh;
      };

      const draw = () => {
        if (!current || !current.isConnected) {
          box.style.display = 'none';
          return;
        }
        const r = current.getBoundingClientRect();
        Object.assign(box.style, {
          display: 'block',
          left: r.left + 'px',
          top: r.top + 'px',
          width: r.width + 'px',
          height: r.height + 'px',
        });
        box.classList.toggle('no', !pickable(current));
      };

      const setHover = (el) => {
        if (el === base) return;
        base = current = el;
        draw();
      };

      const atPoint = (x, y) => {
        for (const el of document.elementsFromPoint(x, y)) {
          if (el === host || el.closest(OURS)) continue;
          return el;
        }
        return null;
      };

      const choose = () => {
        if (!current || !pickable(current)) return;
        finish({ selector: selectorFor(current), label: shortLabel(current) });
      };

      const onMove = (e) => setHover(atPoint(e.clientX, e.clientY));
      const swallow = (e) => {
        if (e.target !== host) return;
        e.preventDefault(); // keeps focus (and the field) where it was
        e.stopImmediatePropagation();
      };
      const onClick = (e) => {
        if (e.target !== host) return;
        swallow(e);
        const el = atPoint(e.clientX, e.clientY);
        if (el && el !== base) setHover(el);
        choose();
      };
      const onKey = (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.type !== 'keydown') return;
        if (e.key === 'Escape') finish(null);
        else if (e.key === 'Enter') choose();
        else if (e.key === 'ArrowUp' && current && current.parentElement) {
          current = current.parentElement;
          draw();
        } else if (e.key === 'ArrowDown' && current && base && current !== base) {
          let n = base;
          while (n.parentElement && n.parentElement !== current) n = n.parentElement;
          current = n.parentElement === current ? n : base;
          draw();
        }
      };
      const onScroll = () => draw();

      host.addEventListener('mousemove', onMove);
      window.addEventListener('click', onClick, true);
      for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'auxclick', 'contextmenu']) {
        window.addEventListener(t, swallow, true);
      }
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('keyup', onKey, true);
      window.addEventListener('scroll', onScroll, true);

      function finish(result) {
        if (session !== me) return;
        session = null;
        host.removeEventListener('mousemove', onMove);
        window.removeEventListener('click', onClick, true);
        for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'auxclick', 'contextmenu']) {
          window.removeEventListener(t, swallow, true);
        }
        window.removeEventListener('keydown', onKey, true);
        window.removeEventListener('keyup', onKey, true);
        window.removeEventListener('scroll', onScroll, true);
        host.remove();
        resolve(result);
      }

      const me = {
        finish,
        hover: (el) => {
          base = null;
          setHover(el);
        },
        choose,
        current: () => current,
      };
      session = me;
    });
  }

  PM.quiet = {
    sync,
    findGemini,
    selectorFor,
    pick,
    debug: {
      picking: () => !!session,
      hover: (el) => session && session.hover(el),
      choose: () => session && session.choose(),
      cancel: () => session && session.finish(null),
      current: () => (session ? session.current() : null),
      marked: () => [...marked],
    },
  };
})();
