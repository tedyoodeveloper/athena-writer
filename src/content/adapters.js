/*
 * Field adapters: one for <textarea>/<input>, one for contenteditable.
 * Each adapter can
 *   readText()               -> current plain text of the field
 *   getRects(item)           -> viewport rects covering an issue / KB match
 *   getClip()                -> visible area of the field (viewport coords)
 *   replace(start, end, str) -> edit the field the way a user would (undoable)
 */
(function () {
  const PM = globalThis.AthenaWriter;
  if (PM.TextFieldAdapter) return;

  const px = (v) => parseFloat(v) || 0;

  // Join rects that sit side by side on the same line.
  function mergeRects(rects) {
    const out = [];
    for (const r of rects) {
      const last = out[out.length - 1];
      if (last && Math.abs(last.top - r.top) < 1 && Math.abs(last.left + last.width - r.left) < 1.5) {
        last.width = r.left + r.width - last.left;
      } else {
        out.push({ ...r });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // <textarea> and <input>: text inside them cannot be measured directly, so we
  // lay the same text out in a hidden "mirror" div with identical typography
  // and measure spans there.
  const COPY_PROPS = [
    'direction', 'fontFamily', 'fontSize', 'fontStyle', 'fontVariant', 'fontWeight',
    'fontStretch', 'fontKerning', 'fontFeatureSettings', 'fontVariationSettings',
    'lineHeight', 'letterSpacing', 'wordSpacing', 'textAlign', 'textIndent',
    'textTransform', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom',
    'paddingLeft', 'wordBreak', 'overflowWrap', 'hyphens', 'textRendering',
  ];

  class TextFieldAdapter {
    constructor(el) {
      this.el = el;
      this.isInput = el.tagName === 'INPUT';
      this.mirror = null;
      this.local = new Map();
      this.layoutFor = null;
    }

    readText() {
      return this.el.value || '';
    }

    invalidateLayout() {
      this.layoutFor = null;
      this.box = null;
    }

    // Give the hidden mirror the field's typography and wrapping width.
    styleMirror() {
      const el = this.el;
      const cs = getComputedStyle(el);
      let m = this.mirror;
      if (!m || !m.isConnected) {
        m = this.mirror = document.createElement('div');
        m.setAttribute('aria-hidden', 'true');
        m.setAttribute('data-athena-writer-mirror', '');
        (document.body || document.documentElement).appendChild(m);
      }
      const st = m.style;
      st.cssText = '';
      for (const p of COPY_PROPS) st[p] = cs[p];
      Object.assign(st, {
        position: 'absolute', top: '0', left: '-100000px', visibility: 'hidden',
        pointerEvents: 'none', display: 'block', boxSizing: 'content-box', border: '0',
        margin: '0', overflow: 'hidden', minWidth: '0', maxWidth: 'none', minHeight: '0',
        maxHeight: 'none', transform: 'none',
      });
      // Chrome reports clientLeft/clientWidth of an <input> as its content box,
      // so inputs are measured from computed borders instead.
      this.box = this.inputBox(cs);
      if (this.isInput) {
        // Inputs are one line, vertically centred in the content box.
        const h = Math.max(0, this.box.height - px(cs.paddingTop) - px(cs.paddingBottom));
        Object.assign(st, { whiteSpace: 'pre', width: 'auto', height: h + 'px', lineHeight: h + 'px' });
      } else {
        const w = Math.max(0, this.box.width - px(cs.paddingLeft) - px(cs.paddingRight));
        const nowrap = cs.whiteSpace === 'pre' || cs.whiteSpace === 'nowrap';
        Object.assign(st, { whiteSpace: nowrap ? 'pre' : 'pre-wrap', width: w + 'px', height: 'auto' });
      }
      return m;
    }

    caretOffset() {
      const el = this.el;
      return el.selectionStart === el.selectionEnd ? el.selectionEnd : null;
    }

    // Viewport rect of the text line at `offset`, with left/right at that point.
    pointRect(offset) {
      const text = this.readText();
      const m = this.styleMirror();
      m.textContent = '';
      const before = offset > 0 && text[offset - 1] !== '\n';
      const sp = document.createElement('span');
      sp.textContent = before ? text[offset - 1] : '\u200b';
      m.append(text.slice(0, before ? offset - 1 : offset), sp, text.slice(offset) + '\u200b');
      const origin = m.getBoundingClientRect();
      const rects = sp.getClientRects();
      const r = rects[rects.length - 1];
      m.textContent = '';
      if (!r) return null;
      const el = this.el;
      const fr = el.getBoundingClientRect();
      const x = fr.left + this.box.left - el.scrollLeft + (before ? r.right : r.left) - origin.left;
      const y = fr.top + this.box.top - el.scrollTop + r.top - origin.top;
      return { left: x, right: x, top: y, bottom: y + r.height };
    }

    // `items` are issues and Knowledge Base matches; they may overlap, so the
    // text is cut at every item boundary and each piece is measured once.
    prepare(items, text) {
      if (this.layoutFor && this.layoutFor.items === items && this.layoutFor.text === text) return;
      this.layoutFor = { items, text };
      this.local.clear();
      if (!items.length) return;

      const m = this.styleMirror();

      const cuts = new Set();
      for (const it of items) {
        cuts.add(Math.max(0, it.offset));
        cuts.add(Math.min(text.length, it.offset + it.length));
      }
      const pts = [...cuts].sort((a, b) => a - b);
      m.textContent = '';
      const frag = document.createDocumentFragment();
      frag.append(text.slice(0, pts[0]));
      const pieces = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const sp = document.createElement('span');
        sp.textContent = text.slice(pts[i], pts[i + 1]);
        frag.append(sp);
        pieces.push({ a: pts[i], b: pts[i + 1], sp, rects: null });
      }
      frag.append(text.slice(pts[pts.length - 1]) + (this.isInput ? '' : '\u200b'));
      m.append(frag);

      const origin = m.getBoundingClientRect();
      const measure = (pc) => {
        if (!pc.rects) {
          pc.rects = Array.from(pc.sp.getClientRects(), (r) => ({
            left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height,
          }));
        }
        return pc.rects;
      };
      for (const it of items) {
        const end = it.offset + it.length;
        const rects = [];
        for (const pc of pieces) {
          if (pc.a >= it.offset && pc.b <= end) rects.push(...measure(pc));
        }
        this.local.set(it, mergeRects(rects));
      }
      m.textContent = '';
    }

    // Padding-box origin and size, relative to the border box.
    inputBox(cs) {
      const el = this.el;
      if (!this.isInput) {
        return { left: el.clientLeft, top: el.clientTop, width: el.clientWidth, height: el.clientHeight };
      }
      const bl = px(cs.borderLeftWidth), bt = px(cs.borderTopWidth);
      return {
        left: bl,
        top: bt,
        width: el.offsetWidth - bl - px(cs.borderRightWidth),
        height: el.offsetHeight - bt - px(cs.borderBottomWidth),
      };
    }

    getRects(issue) {
      const el = this.el;
      const r = el.getBoundingClientRect();
      const box = this.box || this.inputBox(getComputedStyle(el));
      const ox = r.left + box.left - el.scrollLeft;
      const oy = r.top + box.top - el.scrollTop;
      return (this.local.get(issue) || []).map((l) => ({
        left: ox + l.left, top: oy + l.top, width: l.width, height: l.height,
      }));
    }

    getClip() {
      const el = this.el;
      const r = el.getBoundingClientRect();
      const box = this.box || this.inputBox(getComputedStyle(el));
      const left = r.left + box.left;
      const top = r.top + box.top;
      return { left, top, right: left + box.width, bottom: top + box.height };
    }

    replace(start, end, text) {
      const el = this.el;
      el.focus({ preventScroll: true });
      el.setSelectionRange(start, end);
      let ok = false;
      try {
        // execCommand keeps the browser's undo stack and fires the input
        // events that frameworks like React listen for.
        ok = document.execCommand(text ? 'insertText' : 'delete', false, text);
      } catch (e) { ok = false; }
      if (!ok) {
        el.setRangeText(text, start, end, 'end');
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
      }
    }

    destroy() {
      if (this.mirror) this.mirror.remove();
      this.mirror = null;
      this.local.clear();
    }
  }

  // ---------------------------------------------------------------------------
  // contenteditable: walk the text nodes, remember where each one starts in the
  // flattened text, and turn offsets back into DOM Ranges for measuring.
  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIELDSET',
    'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
    'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT',
    'TH', 'THEAD', 'TR', 'UL',
  ]);
  // Not prose: replaced by a placeholder so words on either side never merge.
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CODE', 'PRE', 'KBD', 'SAMP', 'SVG', 'MATH',
    'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'IFRAME', 'OBJECT', 'BUTTON', 'SELECT', 'TEXTAREA', 'INPUT',
  ]);
  const PLACEHOLDER = '\uFFFC';

  class CEAdapter {
    constructor(el) {
      this.el = el;
      this.segs = [];
    }

    readText() {
      const segs = [];
      let out = '';
      const newline = () => {
        if (out.length && out[out.length - 1] !== '\n') out += '\n';
      };
      const walk = (node) => {
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if (child.nodeType === 3) {
            const v = child.nodeValue;
            if (v) {
              segs.push({ node: child, start: out.length, len: v.length });
              out += v.replace(/\u00A0/g, ' ');
            }
          } else if (child.nodeType === 1) {
            const tag = child.tagName;
            if (tag === 'BR') { out += '\n'; continue; }
            const block = BLOCK_TAGS.has(tag);
            if (SKIP_TAGS.has(tag) || child.getAttribute('contenteditable') === 'false') {
              if (block) newline();
              out += PLACEHOLDER;
              if (block) newline();
              continue;
            }
            if (block) newline();
            walk(child);
            if (block) newline();
          }
        }
      };
      walk(this.el);
      this.segs = segs;
      return out;
    }

    invalidateLayout() {}

    locate(off, isEnd) {
      const segs = this.segs;
      if (!segs.length) return null;
      let lo = 0, hi = segs.length - 1, idx = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (isEnd ? segs[mid].start < off : segs[mid].start <= off) { idx = mid; lo = mid + 1; } else hi = mid - 1;
      }
      if (idx === -1) return isEnd ? null : { node: segs[0].node, offset: 0 };
      const s = segs[idx];
      const local = off - s.start;
      if (local <= s.len) return { node: s.node, offset: local };
      if (isEnd) return { node: s.node, offset: s.len };
      const n = segs[idx + 1];
      return n ? { node: n.node, offset: 0 } : { node: s.node, offset: s.len };
    }

    rangeFor(start, end) {
      const a = this.locate(start, false);
      const b = this.locate(end, true);
      if (!a || !b || !a.node.isConnected || !b.node.isConnected) return null;
      try {
        const r = document.createRange();
        r.setStart(a.node, a.offset);
        r.setEnd(b.node, b.offset);
        return r;
      } catch (e) {
        return null;
      }
    }

    getRects(issue) {
      const r = this.rangeFor(issue.offset, issue.offset + issue.length);
      if (!r) return [];
      return Array.from(r.getClientRects()).map((x) => ({ left: x.left, top: x.top, width: x.width, height: x.height }));
    }

    getClip() {
      const r = this.el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }

    caretOffset() {
      const sel = window.getSelection();
      if (!sel || !sel.isCollapsed || !sel.focusNode || !this.el.contains(sel.focusNode)) return null;
      let node = sel.focusNode;
      let off = sel.focusOffset;
      if (node.nodeType === 1) {
        // Caret between elements: use the end of the text just before it.
        const prev = off > 0 ? node.childNodes[off - 1] : null;
        const walker = (root, last) => {
          const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          let n = null, t;
          while ((t = w.nextNode())) { n = t; if (!last) break; }
          return n;
        };
        const t = prev ? (prev.nodeType === 3 ? prev : walker(prev, true)) : null;
        if (t) { node = t; off = t.length; }
        else {
          const next = node.childNodes[off];
          const t2 = next ? (next.nodeType === 3 ? next : walker(next, false)) : null;
          if (!t2) return null;
          node = t2;
          off = 0;
        }
      }
      const seg = this.segs.find((s) => s.node === node);
      return seg ? seg.start + Math.min(off, seg.len) : null;
    }

    pointRect(offset) {
      const r = offset > 0 ? this.rangeFor(offset - 1, offset) : this.rangeFor(offset, offset + 1);
      if (!r) return null;
      const rects = r.getClientRects();
      const x = rects[rects.length - 1];
      if (!x) return null;
      const left = offset > 0 ? x.right : x.left;
      return { left, right: left, top: x.top, bottom: x.bottom };
    }

    replace(start, end, text) {
      const r = this.rangeFor(start, end);
      if (!r) return;
      this.el.focus({ preventScroll: true });
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      let ok = false;
      try {
        ok = document.execCommand(text ? 'insertText' : 'delete', false, text);
      } catch (e) { ok = false; }
      if (!ok) {
        r.deleteContents();
        if (text) r.insertNode(document.createTextNode(text));
        this.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
      }
    }

    destroy() {
      this.segs = [];
    }
  }

  PM.TextFieldAdapter = TextFieldAdapter;
  PM.CEAdapter = CEAdapter;
})();
