/*
 * Google Docs: where the words are.
 *
 * This file runs in the page itself (not in the extension's own world), only on
 * Google Docs documents. Docs draws each line of a document on a canvas with the
 * browser's ordinary text-drawing call. This script notes what is drawn and
 * where, so the rest of Athena Writer can put an underline under the right
 * words. It changes nothing about what Docs draws, sends nothing anywhere, and
 * does not claim to be any other extension.
 *
 * It talks to the content script (src/content/gdocs.js) with two DOM events:
 *   athena-writer:docs-want  (in)   detail 'on' | 'off'
 *   athena-writer:docs-runs  (out)  detail = JSON {seq, tiles: [{i, cw, ch, runs}]}
 * where i is the canvas's index in document.querySelectorAll('canvas') at the
 * moment of the event, and each run is one drawn piece of text:
 *   {t: text, x, y: left end of the baseline in canvas pixels, w: width,
 *    s: scale, f: font, ls: letter spacing, ws: word spacing}
 */
(function () {
  'use strict';
  if (window.__athenaWriterDocsPage) return;
  window.__athenaWriterDocsPage = true;
  const C2D = window.CanvasRenderingContext2D;
  if (!C2D || !C2D.prototype) return;
  const P = C2D.prototype;
  const fillText = P.fillText;
  const clearRect = P.clearRect;
  if (typeof fillText !== 'function' || typeof clearRect !== 'function') return;

  const MAX_RUNS = 8000; // per canvas
  const HIDDEN = /[\u202a-\u202e\u200b-\u200d\u2060\ufeff]/g; // direction marks Docs wraps each piece in
  const store = new WeakMap(); // canvas -> {cw, ch, runs}
  let wanted = false;
  let timer = 0;
  let seq = 0;

  function listFor(canvas) {
    let rec = store.get(canvas);
    // Setting a canvas's size wipes it without any call we could see.
    if (!rec || rec.cw !== canvas.width || rec.ch !== canvas.height) {
      rec = { cw: canvas.width, ch: canvas.height, runs: [] };
      store.set(canvas, rec);
    }
    return rec;
  }

  function changed() {
    if (wanted && !timer) timer = setTimeout(emit, 90);
  }

  function emit() {
    timer = 0;
    if (!wanted) return;
    const tiles = [];
    const all = document.querySelectorAll('canvas');
    for (let i = 0; i < all.length; i++) {
      const rec = store.get(all[i]);
      if (!rec || !rec.runs.length || rec.cw !== all[i].width || rec.ch !== all[i].height) continue;
      tiles.push({ i, cw: rec.cw, ch: rec.ch, runs: rec.runs });
    }
    let detail;
    try {
      detail = JSON.stringify({ seq: ++seq, tiles });
    } catch (e) {
      return;
    }
    document.dispatchEvent(new CustomEvent('athena-writer:docs-runs', { detail }));
  }

  P.fillText = function (text, x, y) {
    try {
      const canvas = this.canvas;
      // Only canvases on the page; text turned on its side is not body text.
      if (canvas && typeof canvas.isConnected === 'boolean') {
        const t = String(text).replace(HIDDEN, '');
        if (t.trim()) {
          const m = this.getTransform();
          if (Math.abs(m.b) < 0.001 && Math.abs(m.c) < 0.001 && m.a > 0) {
            const rec = listFor(canvas);
            if (rec.runs.length < MAX_RUNS) {
              const w = this.measureText(text).width * m.a;
              let left = x * m.a + m.e;
              const align = this.textAlign;
              if (align === 'center') left -= w / 2;
              else if (align === 'right' || align === 'end') left -= w;
              rec.runs.push({
                t, x: Math.round(left * 100) / 100, y: Math.round((y * m.d + m.f) * 100) / 100, w: Math.round(w * 100) / 100,
                s: m.a, f: this.font, ls: this.letterSpacing || '', ws: this.wordSpacing || '',
              });
              changed();
            }
          }
        }
      }
    } catch (e) { /* never get in the way of the page's drawing */ }
    return fillText.apply(this, arguments);
  };

  P.clearRect = function (x, y, w, h) {
    try {
      const canvas = this.canvas;
      const rec = canvas && store.get(canvas);
      if (rec && rec.runs.length) {
        const m = this.getTransform();
        const x0 = x * m.a + m.e, y0 = y * m.d + m.f, x1 = x0 + w * m.a, y1 = y0 + h * m.d;
        if (x0 <= 0 && y0 <= 0 && x1 >= canvas.width && y1 >= canvas.height) {
          rec.runs = [];
        } else {
          // Part of the page is redrawn: forget the text whose baseline was in it.
          rec.runs = rec.runs.filter((r) => !(r.y >= y0 && r.y <= y1 && r.x < x1 && r.x + r.w > x0));
        }
        changed();
      }
    } catch (e) { /* as above */ }
    return clearRect.apply(this, arguments);
  };

  document.addEventListener('athena-writer:docs-want', (e) => {
    wanted = e.detail !== 'off';
    if (wanted) emit();
  });
})();
