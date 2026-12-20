/*
 * Overlay UI: underlines, Knowledge Base highlights, the hover/click card, the
 * toast, and shared helpers used by translate.js. Everything lives in one
 * closed shadow root so page styles can't break it and it can't break the page.
 */
(function () {
  const PM = globalThis.AthenaWriter;
  if (PM.ui) return;
  const ui = (PM.ui = {});

  const TYPE_LABEL = {
    spelling: 'Spelling', grammar: 'Grammar', punctuation: 'Punctuation', style: 'Style',
    promise: 'Promise', term: 'Team style', sensitive: 'Sensitive', date: 'Date', placeholder: 'Placeholder',
  };
  const HOVER_OPEN_MS = 250; // pause on an underline before its card opens
  const HOVER_HIDE_MS = 300; // grace period to move the mouse from underline to card

  // The look, in one place. Marks are a plain 2px line under the text, colored
  // by kind: red for spelling and grammar, amber for punctuation, blue for
  // style and other suggestions, and bronze dots for Knowledge Base terms.
  // Cards, the toolbar, the InstaFix bubble and the Athena mark are glass.
  const CSS = `
    :host { all: initial; }
    /* Material: quiet glass. Surfaces are mostly paper with a little of the page
       showing through a blur, a bright top edge and a soft drop shadow. No
       refraction and no tint, so text keeps full contrast on any page. */
    .layer { position: absolute; left: 0; top: 0; width: 0; height: 0;
      --ink: #131722; --ink2: #434a5c; --soft: #6a7183; --paper: #fff; --panel: #f4f5f7;
      --line: rgba(19,23,34,.1); --line2: rgba(19,23,34,.2);
      --bar: #131722; --bar-ink: #fff; --gold: #e7be7a; --focus: #9a6516; --bronze: #b27a22;
      --glass: rgba(255,255,255,.76); --glass-bar: rgba(19,23,34,.78);
      --edge: rgba(255,255,255,.7); --hi: rgba(255,255,255,.8); --sheen: rgba(255,255,255,.38);
      --well: rgba(19,23,34,.06); --well2: rgba(19,23,34,.1);
      --blur: blur(22px) saturate(1.8);
      --shadow: 0 0 0 .5px rgba(19,23,34,.16), 0 2px 6px rgba(19,23,34,.06), 0 20px 44px -16px rgba(19,23,34,.38);
      --shadow-s: 0 0 0 .5px rgba(19,23,34,.16), 0 1px 3px rgba(19,23,34,.08), 0 8px 20px -10px rgba(19,23,34,.32);
      --font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      --serif: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif; }
    .t-spelling, .t-grammar, .t-sensitive { --c: #e5484d; }
    .t-punctuation, .t-date, .t-placeholder { --c: #d98a00; }
    .t-style, .t-promise, .t-term { --c: #3e63dd; }
    .t-kb, .t-menu { --c: var(--bronze); }
    .t-translate { --c: var(--ink2); }

    .mark { position: absolute; display: none; box-sizing: border-box; pointer-events: none;
      border-bottom: 2px solid var(--c); border-radius: 1px; }
    .mark.kb { border-bottom: 2px dotted var(--c); border-radius: 2px; }
    .mark.kb { background: color-mix(in srgb, var(--c) 8%, transparent); }
    .mark.active { background: color-mix(in srgb, var(--c) 14%, transparent); }
    .mark.kb.active { background: color-mix(in srgb, var(--c) 20%, transparent); }

    .card, .qf, .ind, .dict, .docs { background: linear-gradient(180deg, var(--sheen), transparent 48%), var(--glass);
      -webkit-backdrop-filter: var(--blur); backdrop-filter: var(--blur);
      border: 1px solid var(--edge); }

    .card { position: absolute; pointer-events: auto; box-sizing: border-box; width: 316px;
      max-width: calc(100vw - 16px); padding: 12px 14px 10px; border-radius: 16px;
      color: var(--ink); text-align: left; cursor: default;
      box-shadow: inset 0 1px 0 var(--hi), var(--shadow);
      font: 13px/1.45 var(--font); user-select: none; -webkit-user-select: none;
      transform-origin: 24px 0; animation: pop .14s ease-out; }
    .card.menu { width: 252px; }
    @keyframes pop { from { opacity: 0; transform: translateY(3px) scale(.985); } }
    .head { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; color: var(--ink2); }
    .glyph { flex: none; width: 12px; height: 0; border-bottom: 2px solid var(--c); border-radius: 1px; }
    .t-kb > .head .glyph { border-bottom-style: dotted; }
    .x { border: 0; background: none; font: inherit; font-size: 16px; width: 22px; height: 22px;
      line-height: 1; color: var(--soft); cursor: pointer; padding: 0; border-radius: 50%; }
    .head .x:first-of-type { margin-left: auto; }
    .x + .x { margin-left: -4px; }
    .x.more { font-size: 15px; letter-spacing: .5px; padding-bottom: 6px; }
    .x:hover, .x[aria-expanded="true"] { background: var(--well); color: var(--ink); }
    .msg { margin: 6px 0 10px; font-size: 13.5px; }
    .fix { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 9px 0 10px; }
    .fix.lead { font-size: 14.5px; margin: 10px 0 7px; }
    .fix.lead + .msg { margin: 0 0 10px; font-size: 12.5px; color: var(--ink2); }
    .orig { text-decoration: line-through; text-decoration-color: var(--c); text-decoration-thickness: 1.5px;
      color: var(--soft); white-space: pre; }
    .arrow { color: var(--soft); }
    .rep { font: inherit; font-weight: 600; border: 1px solid var(--ink); border-radius: 999px; padding: 4px 13px;
      background: var(--ink); color: var(--paper); cursor: pointer; white-space: pre;
      box-shadow: inset 0 1px 0 rgba(255,255,255,.18), 0 1px 2px rgba(19,23,34,.2); }
    .rep:hover { opacity: .86; }
    .rep.alt { background: var(--well); color: var(--ink); border-color: transparent; font-weight: 500; box-shadow: none; }
    .rep.alt:hover { background: var(--well2); opacity: 1; }
    .rep:focus-visible, .act:focus-visible, .x:focus-visible, a:focus-visible, select:focus-visible,
    .pill:focus-visible, .qf:focus-visible, .ind:focus-visible, .rw-chip:focus-visible {
      outline: 2px solid var(--focus); outline-offset: 1px; }
    .actions { display: flex; flex-wrap: wrap; gap: 2px; margin: 0 -7px;
      border-top: 1px solid var(--line); padding-top: 6px; }
    .actions[hidden] { display: none; }
    .act { font: inherit; font-size: 12px; border: 0; background: none; color: var(--ink2);
      padding: 4px 8px; border-radius: 999px; cursor: pointer; }
    .act:hover { background: var(--well); color: var(--ink); }
    .act.strong { color: var(--ink); font-weight: 600; }
    kbd { font: 500 10.5px/1.5 var(--font); padding: 0 5px; margin-left: 6px; color: var(--ink2);
      background: var(--well); border: 1px solid var(--line2); border-bottom-width: 2px; border-radius: 4px; }
    .foot { display: flex; gap: 8px; justify-content: space-between; margin-top: 4px;
      font-size: 11px; color: var(--soft); }
    .foot .act { font-size: 11px; padding: 2px 6px; margin-left: auto; color: var(--soft); }
    .extra[hidden] { display: none; }
    .extra .foot { margin: 4px 0 0; }

    .term { font: 600 17px/1.25 var(--serif); margin: 8px 0 0; }
    .aka { font-size: 12px; font-style: italic; color: var(--soft); }
    .def { margin: 6px 0 8px; white-space: pre-wrap; user-select: text; -webkit-user-select: text; }
    .def.empty { color: var(--soft); font-style: italic; }
    .links { list-style: none; margin: 0 0 8px; padding: 0; }
    .links li { margin: 2px 0; }
    .links a { color: var(--ink); font-weight: 500; text-decoration: underline;
      text-decoration-color: var(--c); text-underline-offset: 2px; }
    .links a:hover { text-decoration-thickness: 2px; }
    .links .host { color: var(--soft); font-size: 11px; margin-left: 6px; }

    .tr-row { display: flex; align-items: center; gap: 6px; margin: 8px 0; font-size: 12px; color: var(--ink2); }
    .tr-row select { font: inherit; font-size: 12px; color: var(--ink); background: var(--well);
      border: 1px solid transparent; border-radius: 999px; padding: 2px 6px; }
    .tr-out { max-height: 220px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; padding: 9px 11px;
      border-radius: 10px; background: var(--well);
      font-size: 13.5px; margin-bottom: 10px; user-select: text; -webkit-user-select: text; }
    .tr-out.busy { color: var(--soft); }
    .tr-out.err { background: color-mix(in srgb, #d9422f 10%, transparent); color: #c0331f; }
    .tr-btns { display: flex; gap: 6px; margin-bottom: 8px; }

    .rw-chips { display: flex; flex-wrap: wrap; gap: 5px; margin: 9px 0; }
    .rw-chip { font: inherit; font-size: 12px; font-weight: 500; padding: 4px 11px; border-radius: 999px; cursor: pointer;
      border: 1px solid transparent; background: var(--well); color: var(--ink); }
    .rw-chip:hover { background: var(--well2); }
    .rw-chip.on { background: var(--ink); color: var(--paper); }
    .rw-ask { display: flex; gap: 6px; margin-bottom: 10px; }
    .rw-ask input { flex: 1; min-width: 0; font: inherit; font-size: 13px; padding: 5px 12px; color: var(--ink);
      background: var(--well); border: 1px solid transparent; border-radius: 999px; }
    .rw-ask input::placeholder { color: var(--soft); }
    .rw-ask input:focus-visible { outline: 2px solid var(--focus); outline-offset: -1px; }
    .rw-used { margin: -4px 0 8px; font-size: 11px; color: var(--soft); }
    .rw-connect { margin: 8px 0 10px; font-size: 13.5px; }

    .selbar { position: absolute; pointer-events: auto; display: flex; align-items: stretch;
      width: max-content; padding: 4px; border-radius: 999px; color: var(--bar-ink);
      background: var(--glass-bar); -webkit-backdrop-filter: var(--blur); backdrop-filter: var(--blur);
      border: 1px solid rgba(255,255,255,.14);
      box-shadow: inset 0 1px 0 rgba(255,255,255,.16), 0 1px 2px rgba(19,23,34,.2), 0 12px 28px -10px rgba(19,23,34,.55); }
    .pill { display: flex; align-items: center; gap: 6px; white-space: nowrap; padding: 5px 11px 5px 9px;
      border: 0; border-radius: 999px; cursor: pointer; background: transparent; color: inherit;
      font: 500 12.5px/1.3 var(--font); }
    .pill:hover { background: color-mix(in srgb, var(--bar-ink) 16%, transparent); }
    .pill svg { width: 15px; height: 15px; flex: none; opacity: .8; }
    .selbar .sep { width: 1px; margin: 6px 1px; background: color-mix(in srgb, var(--bar-ink) 18%, transparent); }

    .qf { position: absolute; pointer-events: auto; display: flex; align-items: center; gap: 7px;
      width: max-content; white-space: nowrap; box-sizing: border-box;
      padding: 3px 4px 3px 10px; border-radius: 999px;
      color: var(--ink); cursor: pointer; font: 500 12px/1.4 var(--font);
      box-shadow: inset 0 1px 0 var(--hi), var(--shadow-s);
      opacity: 0; transform: translateY(3px);
      transition: opacity .18s ease, transform .18s ease; }
    .qf.show { opacity: 1; transform: none; }
    .qf:hover { box-shadow: inset 0 1px 0 var(--hi), 0 0 0 1px var(--ink), var(--shadow-s); }
    .qf .glyph { --c: #e5484d; }
    .qf kbd { margin: 0; padding: 1px 8px; font-weight: 600; color: var(--paper); border-radius: 999px;
      background: var(--ink); border-color: var(--ink); border-bottom-width: 1px; }

    /* Google Docs review: the mark floats at the edge of the window (a document
       drawn on a canvas has no box to sit in) and opens a list of suggestions. */
    .ind.docs-btn { position: fixed; right: 76px; bottom: 22px; }
    .docs { position: fixed; right: 20px; bottom: 62px; pointer-events: auto; box-sizing: border-box;
      display: flex; flex-direction: column; width: 372px; max-width: calc(100vw - 24px);
      max-height: min(72vh, 660px); padding: 12px 0 0; border-radius: 16px;
      box-shadow: inset 0 1px 0 var(--hi), var(--shadow);
      font: 13px/1.45 var(--font); color: var(--ink); text-align: left; }
    .docs > .head, .docs > .msg, .docs > .sub, .docs > .fix { margin-left: 14px; margin-right: 14px; }
    .docs > .sub { margin-top: 0; margin-bottom: 8px; font-size: 12px; color: var(--ink2); }
    .docs > .fix { margin-bottom: 10px; }
    .docs-list { flex: 1; min-height: 0; overflow-y: auto; margin: 0; padding: 0 0 6px; list-style: none;
      border-top: 1px solid var(--line); }
    .docs-item { padding: 10px 14px 8px; border-bottom: 1px solid var(--line); }
    .docs-item:last-child { border-bottom: 0; }
    .docs-item .head { margin-bottom: 4px; }
    .docs-item .ctx { margin: 0 0 6px; color: var(--ink2); overflow-wrap: anywhere; }
    .docs-item .ctx mark { background: color-mix(in srgb, var(--c) 16%, transparent); color: var(--ink);
      border-bottom: 2px solid var(--c); border-radius: 2px; padding: 0 1px; }
    .docs-item .to { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 4px; }
    .docs-item .to .arrow { color: var(--soft); }
    .docs-item .why { margin: 0 0 4px; font-size: 12px; color: var(--ink2); }
    .docs-item .actions { margin: 2px -6px 0; padding: 0; border: 0; }

    /* Dictation: a pill beside the mark while the microphone is on. The dot is
       gray while it starts and red while it listens; the words appear as heard. */
    .dict { position: absolute; pointer-events: auto; display: flex; align-items: center; gap: 7px;
      max-width: min(340px, calc(100vw - 16px)); box-sizing: border-box; white-space: nowrap;
      padding: 3px 4px 3px 10px; border-radius: 999px;
      color: var(--ink2); cursor: pointer; font: 500 12px/1.4 var(--font);
      box-shadow: inset 0 1px 0 var(--hi), var(--shadow-s); }
    .dict:hover { box-shadow: inset 0 1px 0 var(--hi), 0 0 0 1px var(--ink), var(--shadow-s); }
    .dict .mic { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--soft); }
    .dict.on .mic { background: #e5484d; animation: mic 1.5s ease-out infinite; }
    .dict .say { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .dict.live .say { color: var(--ink); }
    .dict kbd { flex: none; margin: 0; padding: 1px 8px; font-weight: 600; color: var(--paper); border-radius: 999px;
      background: var(--ink); border-color: var(--ink); border-bottom-width: 1px; }
    @keyframes mic { from { box-shadow: 0 0 0 0 rgba(229,72,77,.55); } to { box-shadow: 0 0 0 7px rgba(229,72,77,0); } }

    /* The Athena mark: sits in the corner of the box you are writing in. Its
       underline is the status: bronze when all is well, the color of the most
       serious issue otherwise, sweeping while a check is running. */
    .ind { position: absolute; pointer-events: auto; display: none; align-items: center; gap: 6px;
      box-sizing: border-box; height: 26px; padding: 0 10px 0 8px; border-radius: 999px; margin: 0;
      color: var(--ink); cursor: pointer; font: 600 12px/1 var(--font); font-variant-numeric: tabular-nums;
      box-shadow: inset 0 1px 0 var(--hi), var(--shadow-s);
      transition: opacity .2s ease; }
    .ind.on { display: flex; }
    .ind.clear { padding: 0 8px; }
    .ind.dim { opacity: .16; pointer-events: none; }
    .ind:hover, .ind[aria-expanded="true"] { box-shadow: inset 0 1px 0 var(--hi), 0 0 0 1px var(--line2), var(--shadow-s); }
    .ind .am { display: block; width: 14px; }
    .ind .am svg { display: block; width: 14px; height: 10px; }
    .ind .am i { display: block; height: 2px; margin-top: 2px; border-radius: 1px; background: var(--c, var(--bronze)); }
    .ind.busy .am i { animation: sweep 1.1s ease-in-out infinite; }
    .ind.off .am i { background: var(--soft); }
    /* With the portrait, the status is a ring around it instead of the underline. */
    .ind.pic { height: 30px; padding: 0 11px 0 5px; gap: 8px; }
    .ind.pic.clear { padding: 0 5px; }
    .ind.pic .am { width: 20px; height: 20px; border-radius: 50%; box-shadow: 0 0 0 1.5px var(--paper), 0 0 0 3.5px var(--c, var(--bronze)); }
    .ind.pic .am canvas { display: block; width: 20px; height: 20px; border-radius: 50%; }
    .ind.pic .am svg, .ind.pic .am i { display: none; }
    .ind.pic.busy .am { animation: ring 1.1s ease-in-out infinite; }
    .ind.pic.off .am { box-shadow: 0 0 0 1.5px var(--paper), 0 0 0 3.5px var(--soft); }
    @keyframes ring { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }
    @keyframes sweep { 0%, 100% { transform: scaleX(.3); opacity: .5; } 50% { transform: scaleX(1); opacity: 1; } }
    .menu .msg { margin: 8px 0 4px; }
    .menu .sub { margin: 0 0 10px; font-size: 12px; color: var(--ink2); }
    .menu .fix { margin: 8px 0 10px; }

    .toast { position: absolute; pointer-events: none; padding: 7px 14px; border-radius: 14px;
      width: max-content; max-width: min(420px, calc(100vw - 16px));
      color: var(--bar-ink); font: 12.5px/1.4 var(--font);
      background: var(--glass-bar); -webkit-backdrop-filter: var(--blur); backdrop-filter: var(--blur);
      border: 1px solid rgba(255,255,255,.14);
      box-shadow: inset 0 1px 0 rgba(255,255,255,.16), 0 1px 2px rgba(19,23,34,.2), 0 12px 28px -10px rgba(19,23,34,.55);
      opacity: 0; transition: opacity .15s; }
    .toast.show { opacity: 1; }
    .toast.has-act { pointer-events: auto; display: flex; align-items: center; gap: 12px; }
    .toast .toast-act { font: inherit; font-weight: 600; border: 0; background: none; color: var(--gold);
      cursor: pointer; padding: 0; }
    .toast .toast-act:hover { text-decoration: underline; }

    @media (prefers-color-scheme: dark) {
      .layer { --ink: #eceef3; --ink2: #c3c8d4; --soft: #979eae; --paper: #1a1e28; --panel: #262c3a;
        --line: rgba(255,255,255,.1); --line2: rgba(255,255,255,.22);
        --bar: #eceef3; --bar-ink: #131722; --gold: #8a5a12; --focus: #e0b062; --bronze: #e0b062;
        --glass: rgba(28,32,43,.8); --glass-bar: rgba(236,238,243,.84);
        --edge: rgba(255,255,255,.14); --hi: rgba(255,255,255,.14); --sheen: rgba(255,255,255,.07);
        --well: rgba(255,255,255,.09); --well2: rgba(255,255,255,.15);
        --shadow: 0 0 0 .5px rgba(0,0,0,.5), 0 2px 6px rgba(0,0,0,.25), 0 20px 44px -16px rgba(0,0,0,.75);
        --shadow-s: 0 0 0 .5px rgba(0,0,0,.5), 0 1px 3px rgba(0,0,0,.3), 0 8px 20px -10px rgba(0,0,0,.7); }
      .card.t-spelling, .card.t-grammar, .card.t-sensitive { --c: #ff7767; }
      .card.t-punctuation, .card.t-date, .card.t-placeholder { --c: #f0b040; }
      .card.t-style, .card.t-promise, .card.t-term { --c: #86a8ff; }
      .card.t-kb, .card.t-menu { --c: #e0b062; }
      .selbar, .toast { border-color: rgba(19,23,34,.12); }
      .tr-out.err { color: #ff8f82; }
    }
    /* Where blur is missing or unwanted, the same surfaces are simply solid. */
    @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
      .layer { --glass: var(--paper); --glass-bar: var(--bar); --sheen: transparent; }
    }
    @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
      .layer { --glass: var(--paper); --glass-bar: var(--bar); --sheen: transparent; --blur: none; }
    }
    @media (prefers-reduced-motion: reduce) {
      .qf, .toast, .ind { transition: none; }
      .card, .ind.busy .am i, .ind.pic.busy .am, .dict.on .mic { animation: none; }
    }
  `;

  let host = null, shadow = null, layer = null;
  let card = null, cardItem = null, pinned = false, overCard = false;
  let ind = null, indMenu = null; // the Athena mark and its menu
  let session = null, raf = 0;
  let marks = [], geoms = [];
  let hoverItem = null, openTimer = 0, hideTimer = 0;

  function ensureHost() {
    if (host && host.isConnected) return;
    host = document.createElement('athena-writer-overlay');
    host.style.cssText =
      'all:initial;position:fixed;top:0;left:0;width:0;height:0;overflow:visible;z-index:2147483647;pointer-events:none;';
    shadow = host.attachShadow({ mode: 'closed' });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      shadow.adoptedStyleSheets = [sheet];
    } catch (e) {
      const style = document.createElement('style');
      style.textContent = CSS;
      shadow.appendChild(style);
    }
    layer = document.createElement('div');
    layer.className = 'layer';
    shadow.appendChild(layer);
    marks = [];
    card = null;
    ind = null;
    indMenu = null;
    document.documentElement.appendChild(host);
  }

  // ---------------------------------------------------------------------------
  // Shared helpers (also used by translate.js)
  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  ui.h = h;

  function act(label, fn, cls) {
    const b = h('button', 'act' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      fn();
    });
    return b;
  }
  ui.act = act;

  // Small line icons, drawn on a 16px grid in the current text color.
  const ICONS = {
    translate: 'M2 13.5l3-7 3 7M3 11.3h4M8.5 4h6M11.5 2.5V4M13.3 4c-.4 2.2-1.7 3.9-3.6 4.9M10 5.8c.7 1.4 1.9 2.4 3.6 3',
    note: 'M3.5 2.5h6l3 3v8h-9zM9.5 2.5v3h3M5.8 8.4h4.4M5.8 10.8h4.4',
    rewrite: 'M10.9 2.6l2.5 2.5-7.6 7.6-3.1.6.6-3.1zM9.4 4.1l2.5 2.5M9.5 13.4h4',
    action: 'M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM5.2 8.2l2 2 3.6-4',
  };
  ui.icon = function (name) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.4');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', ICONS[name] || '');
    svg.append(path);
    return svg;
  };

  ui.mount = function (el) {
    ensureHost();
    layer.appendChild(el);
    return el;
  };

  ui.isOurs = (path) => !!host && path.includes(host);

  ui.openOptions = function (hash) {
    try {
      if (chrome.runtime && chrome.runtime.id) {
        chrome.runtime.sendMessage({ type: 'pm-open-options', hash: hash || '' }).catch(() => {});
      }
    } catch (e) { /* extension reloaded */ }
  };

  // Make spaces visible when they are the point of the suggestion.
  function showSpaces(str) {
    return /^\s|\s$|\s{2}/.test(str) ? str.replace(/ /g, '␣').replace(/\t/g, '⇥') : str;
  }

  // ---------------------------------------------------------------------------
  // Underlines
  function makeMark() {
    const m = document.createElement('div');
    layer.appendChild(m);
    return m;
  }

  function hideMarks(from) {
    for (let i = from; i < marks.length; i++) marks[i].style.display = 'none';
  }

  function render() {
    raf = 0;
    if (!session) {
      hideMarks(0);
      geoms = [];
      if (cardItem && !cardItem.reading) ui.hideCard();
      if (indMenu && indMenu === card) ui.hideCard();
      if (ind) ind.classList.remove('on');
      if (dict) dict.style.visibility = 'hidden';
      return;
    }
    ensureHost();
    const ad = session.adapter;
    const items = session.items();
    if (ad.prepare) ad.prepare(items, session.text);
    const c = ad.getClip();
    const clip = {
      left: Math.max(c.left, 0), top: Math.max(c.top, 0),
      right: Math.min(c.right, innerWidth), bottom: Math.min(c.bottom, innerHeight),
    };
    let n = 0;
    geoms = [];
    if (clip.right > clip.left && clip.bottom > clip.top) {
      for (const it of items) {
        const vis = [];
        for (const r of ad.getRects(it)) {
          const left = Math.max(r.left, clip.left);
          const right = Math.min(r.left + r.width, clip.right);
          const bottom = r.top + r.height;
          if (right - left < 1 || bottom < clip.top + 2 || bottom > clip.bottom + 1) continue;
          const g = { left, right, top: Math.max(r.top, clip.top), bottom };
          vis.push(g);
          const mk = marks[n] || (marks[n] = makeMark());
          n++;
          const active = it === cardItem || it === hoverItem ? ' active' : '';
          mk.className = it.kind === 'kb' ? 'mark kb t-kb' + active : 'mark t-' + it.type + active;
          const s = mk.style;
          s.display = 'block';
          s.left = g.left + 'px';
          s.top = g.top + 'px';
          s.width = g.right - g.left + 'px';
          s.height = g.bottom - g.top + 'px';
        }
        if (vis.length) geoms.push({ item: it, issue: it, rects: vis });
      }
    }
    hideMarks(n);
    // A reading card belongs to the page, not to a field underline, so it stays.
    if (card && cardItem && !cardItem.reading) {
      const g = geoms.find((x) => x.item === cardItem);
      if (g) positionCard(g.rects[0]);
      else ui.hideCard();
    }
    if (qf) positionInstaFix();
    renderIndicator(clip);
    positionDictation(clip);
  }

  // ---------------------------------------------------------------------------
  // The Athena mark: shows that this box is being checked, and how it stands.
  const SEVERITY = [['spelling', 'grammar', 'sensitive'], ['punctuation', 'date', 'placeholder'], ['style', 'promise', 'term']];
  const SEVERITY_COLOR = ['#e5484d', '#d98a00', '#3e63dd'];

  // The portrait is decoded from bytes and drawn on a canvas, so a page's rules
  // about which images may load cannot block it. Until it is ready, or if it
  // fails, the mark shows the drawn letter.
  let portrait = null;
  function drawPortrait(am) {
    if (!PM.MARK_ICON || typeof createImageBitmap !== 'function') return;
    if (!portrait) {
      portrait = (async () => {
        const bin = atob(PM.MARK_ICON);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      })();
      portrait.catch(() => {});
    }
    portrait.then((bmp) => {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 48;
      cv.getContext('2d').drawImage(bmp, 0, 0, 48, 48);
      am.prepend(cv);
      am.parentNode.classList.add('pic');
      hasPortrait = true;
      ui.scheduleRender();
    }, () => {});
  }
  let hasPortrait = false;

  function makeIndicator() {
    const b = h('button', 'ind');
    b.type = 'button';
    const am = h('span', 'am');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 14 10');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M2.2 9 7 1.3 11.8 9');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2.3');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    am.append(svg, h('i'));
    b.append(am, h('span', 'n'));
    drawPortrait(am);
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the field
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (indMenu && indMenu === card) ui.hideCard();
      else openIndicatorMenu();
    });
    return b;
  }

  function renderIndicator(clip) {
    const st = session && session.indicator ? session.indicator() : null;
    const roomy = clip.right - clip.left >= 170 && clip.bottom - clip.top >= 44;
    if (!st || !roomy) {
      if (ind) ind.classList.remove('on');
      if (indMenu && indMenu === card) ui.hideCard();
      return;
    }
    if (!ind || !ind.isConnected) ind = layer.appendChild(makeIndicator());
    const n = st.count;
    let level = -1;
    if (n) level = SEVERITY.findIndex((types) => st.types.some((t) => types.includes(t)));
    if (n && level < 0) level = 2;
    ind.style.setProperty('--c', level < 0 ? '' : SEVERITY_COLOR[level]);
    if (level < 0) ind.style.removeProperty('--c');
    ind.lastChild.textContent = n ? String(n) : '';
    const label = st.checking ? 'checking' : n ? `${n} suggestion${n === 1 ? '' : 's'}` : 'no issues';
    ind.title = `Athena Writer is on in this box: ${label}`;
    ind.setAttribute('aria-label', ind.title);
    ind.setAttribute('aria-expanded', String(!!(indMenu && indMenu === card)));
    const menuOpen = !!(indMenu && indMenu === card);
    ind.className = 'ind on' + (hasPortrait ? ' pic' : '') + (n ? '' : ' clear') + (st.checking ? ' busy' : '') + (st.problem ? ' off' : '');
    const w = ind.offsetWidth, ht = ind.offsetHeight;
    const left = clip.right - w - 8, top = clip.bottom - ht - 8;
    ind.style.left = left + 'px';
    ind.style.top = top + 'px';
    // Step aside when the caret is typing right underneath.
    let under = false;
    if (!menuOpen && st.caret != null) {
      const p = session.adapter.pointRect(st.caret);
      under = !!p && p.right > left - 10 && p.left < left + w + 10 && p.bottom > top - 4 && p.top < top + ht + 4;
    }
    if (under) ind.classList.add('dim');
    if (menuOpen) positionMenu();
  }

  // The menu opens above the mark, lined up with its right edge.
  function positionMenu() {
    if (!card || !ind) return;
    const r = ind.getBoundingClientRect();
    const cw = card.offsetWidth, ch = card.offsetHeight;
    let top = r.top - ch - 6;
    if (top < 8) top = Math.min(r.bottom + 6, innerHeight - ch - 8);
    card.style.left = Math.max(8, Math.min(r.right - cw, innerWidth - cw - 8)) + 'px';
    card.style.top = Math.max(8, top) + 'px';
    card.style.transformOrigin = 'calc(100% - 24px) 100%';
  }

  function openIndicatorMenu() {
    const s = session;
    const st = s && s.indicator && s.indicator();
    if (!st || !ind) return;
    const c = h('div', 'card menu t-menu');
    c.setAttribute('role', 'dialog');
    c.setAttribute('aria-label', 'Athena Writer in this box');
    keepFocus(c);
    header(c, 'Athena Writer');
    const n = st.count;
    c.append(h('div', 'msg', st.checking ? 'Checking…' : n ? `${n} suggestion${n === 1 ? '' : 's'} in this box.` : 'No issues in this box.'));
    const review = n - st.fixable;
    if (n && !st.checking) {
      const sub = st.fixable && review ? `${st.fixable} sure fix${st.fixable === 1 ? '' : 'es'}. ${review} need${review === 1 ? 's' : ''} your choice.`
        : !st.fixable ? 'Hover an underline to choose a fix.' : '';
      if (sub) c.append(h('div', 'sub', sub));
    }
    if (st.problem) c.append(h('div', 'sub', st.problem));
    if (st.claude === 'ready') {
      // Connected, but the as-you-type check is a separate switch that starts off.
      const row = h('div', 'fix');
      const b = h('button', 'rep alt', 'Turn on Claude check');
      b.type = 'button';
      b.addEventListener('click', () => s.handleAction('claudeOn'));
      row.append(b);
      c.append(h('div', 'sub', 'Claude is connected but is not checking as you type.'), row);
    }
    if (st.fixable && !st.checking) {
      const fix = h('div', 'fix');
      const b = h('button', 'rep', `Fix ${st.fixable} now`);
      b.type = 'button';
      b.addEventListener('click', () => s.handleAction('acceptAll'));
      fix.append(b);
      c.append(fix);
    }
    const actions = h('div', 'actions');
    if (st.canDictate) {
      const d = act(st.dictating ? 'Stop dictating' : 'Dictate', () => s.handleAction('dictate'));
      if (st.dictateKey) d.append(h('kbd', '', st.dictateKey));
      actions.append(d);
    }
    actions.append(act('Pause on this site', () => s.handleAction('pauseSite')));
    if (PM.quiet && PM.quiet.pick) actions.append(act('Hide something here', () => s.handleAction('hidePick')));
    if (st.debug) actions.append(act('Report a problem here', () => s.handleAction('reportBox')));
    actions.append(act('Settings', () => ui.openOptions()));
    c.append(actions);
    const foot = h('div', 'foot');
    foot.append(h('span', '', st.engine));
    c.append(foot);
    ui.showCard(c, ind.getBoundingClientRect(), { pinned: true });
    indMenu = c;
    positionMenu();
    ind.setAttribute('aria-expanded', 'true');
  }

  // ---------------------------------------------------------------------------
  // Google Docs review: a floating mark and a panel that lists what was found.
  let docsBtn = null, docsPanel = null, docsView = null;

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      try {
        const t = document.createElement('textarea');
        t.value = text;
        t.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
        document.documentElement.appendChild(t);
        t.select();
        const ok = document.execCommand('copy');
        t.remove();
        return ok;
      } catch (err) {
        return false;
      }
    }
  }

  function docsItem(issue, view) {
    const li = h('li', 'docs-item t-' + issue.type);
    const head = h('div', 'head');
    head.append(h('span', 'glyph'), h('span', '', issue.shortMessage || 'Suggestion'));
    li.append(head);
    // The words around the mistake, cut at the line it is on.
    const text = view.text || '';
    let a = Math.max(text.lastIndexOf('\n', issue.offset - 1) + 1, issue.offset - 70);
    let b = text.indexOf('\n', issue.offset + issue.length);
    if (b < 0) b = text.length;
    b = Math.min(b, issue.offset + issue.length + 70);
    const ctx = h('p', 'ctx');
    const flagged = h('mark', '', text.slice(issue.offset, issue.offset + issue.length));
    ctx.append((a > 0 && text[a - 1] !== '\n' ? '…' : '') + text.slice(a, issue.offset), flagged,
      text.slice(issue.offset + issue.length, b) + (b < text.length && text[b] !== '\n' ? '…' : ''));
    li.append(ctx);
    const reps = (issue.replacements || []).slice(0, 3);
    if (reps.length) {
      const to = h('div', 'to');
      to.append(h('span', 'arrow', '→'));
      for (const r of reps) {
        const rb = h('button', 'rep alt', r === '' ? '(remove)' : r);
        rb.type = 'button';
        rb.title = view.onFix ? 'Make this fix in the document' : 'Copy this fix';
        rb.addEventListener('click', async () => {
          if (view.onFix) { view.onFix(issue, r); return; }
          ui.toast((await copyText(r)) ? 'Fix copied. Paste it over the marked words in the document' : 'Could not copy');
        });
        to.append(rb);
      }
      li.append(to);
    }
    if (issue.message) li.append(h('p', 'why', issue.message));
    const actions = h('div', 'actions');
    actions.append(act(view.onFind ? 'Show in document' : 'Find in document', async () => {
      if (view.onFind && (await view.onFind(issue))) return;
      const ok = await copyText(text.slice(issue.offset, issue.offset + issue.length));
      ui.toast(ok ? `Copied. Press ${PM.isMac ? '⌘F' : 'Ctrl+F'} in the document and paste to find it` : 'Could not copy');
    }));
    actions.append(act('Done', () => view.onDrop(issue, false)));
    if (view.debug) actions.append(act('Report as wrong', () => view.onDrop(issue, true)));
    li.append(actions);
    return li;
  }

  ui.setDocs = function (view) {
    docsView = view || null;
    if (!view) {
      if (docsBtn) docsBtn.remove();
      if (docsPanel) docsPanel.remove();
      docsBtn = docsPanel = null;
      return;
    }
    ensureHost();
    if (!docsBtn || !docsBtn.isConnected) {
      docsBtn = h('button', 'ind on docs-btn');
      docsBtn.type = 'button';
      const am = h('span', 'am');
      am.append(h('i'));
      docsBtn.append(am, h('span', 'n'));
      layer.appendChild(docsBtn);
      drawPortrait(am);
      docsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (docsView) docsView.onToggle();
      });
    }
    const n = view.issues.length;
    const done = view.state === 'done';
    let level = -1;
    if (done && n) level = SEVERITY.findIndex((types) => view.issues.some((i) => types.includes(i.type)));
    if (done && n && level < 0) level = 2;
    if (level < 0) docsBtn.style.removeProperty('--c');
    else docsBtn.style.setProperty('--c', SEVERITY_COLOR[level]);
    docsBtn.lastChild.textContent = done && n ? String(n) : '';
    docsBtn.className = 'ind on docs-btn' + (hasPortrait ? ' pic' : '') + (done && n ? '' : ' clear') + (view.state === 'busy' ? ' busy' : '');
    docsBtn.title = 'Athena Writer: review this document';
    docsBtn.setAttribute('aria-label', docsBtn.title);
    docsBtn.setAttribute('aria-expanded', String(!!view.open));

    if (!view.open) {
      if (docsPanel) docsPanel.remove();
      docsPanel = null;
      return;
    }
    const keep = docsPanel && docsPanel.isConnected ? docsPanel.querySelector('.docs-list') : null;
    const scroll = keep ? keep.scrollTop : 0;
    if (docsPanel) docsPanel.remove();
    const c = h('div', 'docs t-menu');
    c.setAttribute('role', 'dialog');
    c.setAttribute('aria-label', 'Athena Writer: review this document');
    const head = h('div', 'head');
    head.append(h('span', 'glyph'), h('span', '', 'Review this document'));
    const x = h('button', 'x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', () => view.onToggle());
    head.append(x);
    c.append(head);
    const again = (label) => {
      const row = h('div', 'fix');
      const b = h('button', 'rep alt', label);
      b.type = 'button';
      b.addEventListener('click', () => view.onCheck());
      row.append(b);
      return row;
    };
    if (view.state === 'busy' || view.state === 'idle') {
      c.append(h('div', 'msg', 'Reading the document…'));
    } else if (view.state === 'error') {
      c.append(h('div', 'msg', view.message), again('Try again'));
    } else {
      const w = view.words.toLocaleString();
      c.append(h('div', 'msg', n ? `${n} suggestion${n === 1 ? '' : 's'} in ${w} words.` : `No suggestions in ${w} words.`));
      c.append(h('div', 'sub', view.inDoc
        ? 'Suggestions on the part of the document you can see are underlined there. Click a fix to make it; for text that is off screen the fix is copied for you to paste. After you stop typing, press Tab to make every sure fix.'
        : 'Google Docs draws its text as a picture, so Athena Writer cannot underline or change it there. Make these fixes in the document.'));
      if (view.note) c.append(h('div', 'sub', view.note));
      const row = again('Check again');
      const more = (label, title, fn) => {
        const b = h('button', 'rep alt', label);
        b.type = 'button';
        b.title = title;
        b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the caret in the document
        b.addEventListener('click', fn);
        row.append(b);
      };
      if (view.onFixAll && view.fixable) {
        more(`Fix all ${view.fixable}`, 'Make every sure fix that is on screen', () => view.onFixAll());
      }
      if (view.onDictate) {
        more(view.dictating ? 'Stop dictating' : 'Dictate', 'Speak, and the words are typed where the caret is', () => view.onDictate());
      }
      c.append(row);
      if (n) {
        const list = h('ul', 'docs-list');
        for (const issue of view.issues.slice(0, 200)) list.append(docsItem(issue, view));
        c.append(list);
      }
    }
    layer.appendChild(c);
    docsPanel = c;
    const list = c.querySelector('.docs-list');
    if (list) list.scrollTop = scroll;
  };

  // ---------------------------------------------------------------------------
  // Dictation pill: shows that the microphone is on and the words as they are
  // heard. It sits beside the mark, and below the box when the caret is under it.
  let dict = null;
  ui.setDictation = function (view) {
    if (!view) {
      if (dict) dict.remove();
      dict = null;
      return;
    }
    ensureHost();
    if (!dict || !dict.isConnected) {
      dict = h('button', 'dict');
      dict.type = 'button';
      const say = h('span', 'say');
      say.setAttribute('aria-live', 'polite');
      dict.append(h('span', 'mic'), say, h('kbd', '', 'Esc'));
      dict.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the field
      dict.addEventListener('click', (e) => {
        e.stopPropagation();
        if (session) session.handleAction('dictate');
      });
      layer.appendChild(dict);
    }
    const listening = view.state === 'listening';
    const words = listening && view.interim ? String(view.interim) : '';
    const tail = words.length > 46 ? '…' + words.slice(-45) : words;
    dict.children[1].textContent = tail || (listening ? 'Listening'
      : view.detail === 'download' ? 'Getting speech ready…' : 'Starting the microphone…');
    dict.className = 'dict' + (listening ? ' on' : '') + (tail ? ' live' : '');
    dict.title = 'Stop dictating (Esc' + (view.key ? ' or ' + view.key : '') + ')';
    ui.scheduleRender();
  };

  function positionDictation(clip) {
    if (!dict) return;
    dict.style.visibility = '';
    const w = dict.offsetWidth, ht = dict.offsetHeight;
    if (session && session.pageWide && docsBtn && docsBtn.isConnected) {
      // A whole document: the pill sits beside the document's mark in the corner.
      const m = docsBtn.getBoundingClientRect();
      dict.style.left = Math.max(8, m.left - w - 8) + 'px';
      dict.style.top = Math.max(4, m.top + (m.height - ht) / 2) + 'px';
      return;
    }
    const markOn = !!(ind && ind.classList.contains('on'));
    let right = markOn ? parseFloat(ind.style.left) - 6 : clip.right - 8;
    let top = clip.bottom - ht - 8;
    let below = clip.bottom - clip.top < 44 || right - w < clip.left + 4; // a one-line or narrow box
    if (!below) {
      // Step out of the way of the words being written.
      const st = session.indicator ? session.indicator() : null;
      const p = st && st.caret != null ? session.adapter.pointRect(st.caret) : null;
      below = !!p && p.right > right - w - 12 && p.bottom > top - 4 && p.top < top + ht + 4;
    }
    if (below) {
      right = clip.right;
      top = clip.bottom + 6;
    }
    dict.style.left = Math.max(8, Math.min(right - w, innerWidth - w - 8)) + 'px';
    dict.style.top = Math.max(4, Math.min(top, innerHeight - ht - 4)) + 'px';
  }

  ui.scheduleRender = function () {
    if (!raf) raf = requestAnimationFrame(render);
  };

  function flush() {
    if (raf) {
      cancelAnimationFrame(raf);
      render();
    }
  }

  ui.copyText = (text) => copyText(text);
  ui.currentSession = () => session;
  ui.setSession = function (s) {
    session = s;
    hoverItem = null;
    if (cardItem && !cardItem.reading) ui.hideCard();
    ui.scheduleRender();
  };

  // Grammar issues win over Knowledge Base highlights at the same spot.
  function hitTest(x, y) {
    let kb = null;
    for (const g of geoms) {
      for (const r of g.rects) {
        if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 2 && y <= r.bottom + 3) {
          if (g.item.kind !== 'kb') return { g, r };
          if (!kb) kb = { g, r };
        }
      }
    }
    return kb;
  }

  // ---------------------------------------------------------------------------
  // Card (one at a time: suggestion, Knowledge Base, or translation)
  ui.showCard = function (c, rect, opts = {}) {
    ensureHost();
    ui.hideCard();
    ui.hideInstaFix();
    card = c;
    cardItem = opts.item || null;
    pinned = !!opts.pinned;
    overCard = false;
    clearTimeout(openTimer);
    clearTimeout(hideTimer);
    c.addEventListener('mouseenter', () => {
      overCard = true;
      clearTimeout(hideTimer);
    });
    c.addEventListener('mouseleave', () => {
      overCard = false;
      if (!pinned) scheduleHide();
    });
    layer.appendChild(c);
    positionCard(rect);
    ui.scheduleRender();
  };

  // Clicking inside a card should not move focus out of the text field,
  // except for controls that need focus (like a language picker).
  function keepFocus(c) {
    c.addEventListener('mousedown', (e) => {
      const t = e.composedPath()[0];
      if (!(t && t.closest && t.closest('select, input, .def, .tr-out'))) e.preventDefault();
    });
  }
  ui.keepFocus = keepFocus;

  function header(c, label, more) {
    const head = h('div', 'head');
    head.append(h('span', 'glyph'), h('span', '', label));
    if (more) {
      const m = h('button', 'x more', '…');
      m.type = 'button';
      m.setAttribute('aria-label', 'More options');
      m.setAttribute('aria-expanded', 'false');
      m.addEventListener('click', (e) => {
        e.stopPropagation();
        m.setAttribute('aria-expanded', String(more()));
      });
      head.append(m);
    }
    const x = h('button', 'x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', () => ui.hideCard());
    head.append(x);
    c.append(head);
  }
  ui.header = header;

  function openCard(item, rect, isPinned) {
    if (item.kind === 'kb') return openKbCard(item, rect, isPinned);
    const issue = item;
    const s = session;
    const c = h('div', 'card t-' + issue.type);
    c.setAttribute('role', 'dialog');
    c.setAttribute('aria-label', 'Writing suggestion');
    keepFocus(c);
    // Rarely used choices sit behind "…" so the fix is what you see first.
    const extra = h('div', 'extra');
    extra.hidden = true;
    header(c, issue.shortMessage || TYPE_LABEL[issue.type] || 'Suggestion', () => {
      extra.hidden = !extra.hidden;
      positionCard(rect);
      return !extra.hidden;
    });
    const msg = h('div', 'msg', issue.message);

    const reps = (issue.replacements || []).slice(0, 5);
    const labels = issue.labels || [];
    if (issue.action && issue.action.kind === 'add-action') {
      // A promise: offer to save it as an action item, with the date worked out.
      const fix = h('div', 'fix');
      const add = h('button', 'rep', issue.action.dueLabel ? `Add action for ${issue.action.dueLabel}` : 'Add action');
      add.type = 'button';
      add.addEventListener('click', () => s.handleAction('addAction', issue));
      const no = h('button', 'rep alt', 'Not a promise');
      no.type = 'button';
      no.addEventListener('click', () => s.handleAction('ignore', issue));
      fix.append(add, no);
      c.append(msg, fix);
    } else if (reps.length && labels.length) {
      // Fixes that need a name, like "Mask it" for a secret.
      const fix = h('div', 'fix');
      reps.forEach((rep, i) => {
        const b = h('button', i === 0 ? 'rep' : 'rep alt', labels[i] || showSpaces(rep));
        b.type = 'button';
        b.title = 'Replace with “' + rep + '”';
        b.addEventListener('click', () => s.handleAction('replace', issue, rep));
        fix.append(b);
      });
      c.append(msg, fix);
    } else if (reps.length) {
      if (reps.length === 1 && reps[0] === '') {
        const fix = h('div', 'fix');
        const b = h('button', 'rep', 'Remove “' + issue.text.trim() + '”');
        b.type = 'button';
        b.addEventListener('click', () => s.handleAction('replace', issue, ''));
        fix.append(b);
        c.append(msg, fix);
      } else {
        // The fix leads; the explanation follows in a quieter line. When the
        // first guess is not a sure one, no single answer is pushed forward.
        const fix = h('div', 'fix lead');
        const sure = issue.autoFix !== false || reps.length === 1;
        fix.append(h('span', 'orig', showSpaces(issue.text)), h('span', 'arrow', '→'));
        reps.forEach((rep, i) => {
          const b = h('button', i === 0 && sure ? 'rep' : 'rep alt', showSpaces(rep));
          b.type = 'button';
          b.title = 'Replace with “' + rep + '”';
          b.addEventListener('click', () => s.handleAction('replace', issue, rep));
          fix.append(b);
        });
        c.append(fix, msg);
      }
    } else {
      c.append(msg);
    }

    const actions = h('div', 'actions');
    if (!issue.action) actions.append(act('Ignore', () => s.handleAction('ignore', issue)));
    if (issue.type === 'spelling') actions.append(act('Add to dictionary', () => s.handleAction('dict', issue)));
    // Only while the debug log is on: one click to say "this suggestion is wrong".
    if (PM.debug && PM.debug.enabled()) actions.append(act('Report as wrong', () => s.handleAction('wrong', issue)));
    if (actions.childNodes.length) c.append(actions);

    const more = h('div', 'actions');
    const fixable = s.fixableCount();
    if (fixable > 1) {
      const b = act(`Fix all ${fixable}`, () => s.handleAction('acceptAll', issue), 'strong');
      const sc = PM.getSettings().acceptAllShortcut;
      if (sc) b.append(h('kbd', '', PM.shortcutLabel(sc)));
      more.append(b);
    }
    more.append(act(issue.pref ? 'Turn off this preference' : issue.source === 'insight' ? 'Turn off this check' : 'Turn off this rule', () => s.handleAction('rule', issue)));
    more.append(act('Settings', () => ui.openOptions()));
    const foot = h('div', 'foot');
    const from = issue.source === 'insight'
      ? (issue.type === 'term' ? 'From your Knowledge Base' : 'Checked on your device')
      : issue.source === 'claude' ? (issue.pref ? 'Your writing preferences, checked by Claude' : 'Checked by Claude')
      : issue.source === 'style' ? 'Your writing preferences, checked on your device'
      : s.status || (issue.source === 'languagetool' ? 'Checked by LanguageTool' : 'Athena Writer built-in rules');
    foot.append(h('span', '', from));
    extra.append(more, foot);
    c.append(extra);

    ui.showCard(c, rect, { item: issue, pinned: isPinned });
  }

  function openKbCard(item, rect, isPinned) {
    const e = item.entry;
    const s = session;
    const c = h('div', 'card t-kb');
    c.setAttribute('role', 'dialog');
    c.setAttribute('aria-label', 'Knowledge Base: ' + e.term);
    keepFocus(c);
    header(c, 'Knowledge Base');
    c.append(h('div', 'term', e.term));
    const aliases = (e.aliases || []).filter(Boolean);
    if (aliases.length) c.append(h('div', 'aka', 'Also: ' + aliases.join(', ')));
    const def = String(e.definition || '').trim();
    c.append(h('div', def ? 'def' : 'def empty', def || 'No definition yet.'));

    const links = (e.links || []).map((l) => ({ ...l, url: PM.safeUrl(l.url) })).filter((l) => l.url);
    if (links.length) {
      const ul = h('ul', 'links');
      for (const l of links) {
        const li = h('li');
        const a = h('a', '', (l.title || new URL(l.url).hostname) + ' ↗');
        a.href = l.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        li.append(a);
        if (l.title) li.append(h('span', 'host', new URL(l.url).hostname.replace(/^www\./, '')));
        ul.append(li);
      }
      c.append(ul);
    }

    const actions = h('div', 'actions');
    actions.append(act('Edit in Knowledge Base', () => {
      ui.hideCard();
      ui.openOptions('kb-edit=' + encodeURIComponent(e.id));
    }));
    if (!item.reading && s) actions.append(act('Hide here', () => s.handleAction('hideKb', item)));
    c.append(actions);

    ui.showCard(c, rect, { item, pinned: isPinned });
  }

  // Reading mode (src/content/reading.js): show a term's card while the mouse
  // rests on it in page text, and close it a moment after the mouse leaves.
  ui.showKbEntry = function (entry, rect) {
    if (card && pinned) return false;
    if (card && cardItem && cardItem.reading && cardItem.entry === entry) return true;
    openKbCard({ kind: 'kb', entry, reading: true }, rect, false);
    return true;
  };
  ui.hideCardSoon = () => scheduleHide();
  ui.isReadingCard = () => !!(card && cardItem && cardItem.reading);

  function positionCard(r) {
    if (!card) return;
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    let top = r.bottom + 6;
    if (top + ch > innerHeight - 8 && r.top - ch - 6 > 8) top = r.top - ch - 6;
    // No room above or below (a tall card near the page end): keep it on screen anyway.
    if (top + ch > innerHeight - 8) top = Math.max(8, innerHeight - ch - 8);
    const left = Math.min(Math.max(8, r.left), innerWidth - cw - 8);
    card.style.left = left + 'px';
    card.style.top = Math.max(8, top) + 'px';
  }
  ui.positionCard = positionCard;

  ui.hideCard = function () {
    clearTimeout(hideTimer);
    if (card) {
      card.remove();
      card = null;
      cardItem = null;
      pinned = false;
      overCard = false;
      ui.scheduleRender();
    }
  };

  ui.isCardOpen = () => !!card;
  ui.isPinned = () => !!card && pinned;

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (card && !pinned && !overCard && hoverItem !== cardItem) ui.hideCard();
    }, HOVER_HIDE_MS);
  }

  // ---------------------------------------------------------------------------
  // Toast
  let toastEl = null, toastTimer = 0;
  ui.toast = function (text, anchor, action) {
    ensureHost();
    if (!toastEl || !toastEl.isConnected) toastEl = layer.appendChild(h('div', 'toast'));
    toastEl.textContent = '';
    toastEl.append(h('span', '', text));
    toastEl.classList.toggle('has-act', !!action);
    if (action) {
      const b = h('button', 'toast-act', action.label);
      b.type = 'button';
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        toastEl.classList.remove('show');
        action.onClick();
      });
      toastEl.append(b);
    }
    const a = anchor || (session ? session.adapter.getClip() : null);
    toastEl.style.left = '0px';
    toastEl.style.top = '0px';
    const w = toastEl.offsetWidth, ht = toastEl.offsetHeight;
    let left = a ? a.left : (innerWidth - w) / 2;
    let top = a ? a.bottom + 8 : innerHeight - ht - 24;
    if (top + ht > innerHeight - 8) top = a ? Math.max(8, a.top - ht - 8) : innerHeight - ht - 24;
    left = Math.min(Math.max(8, left), innerWidth - w - 8);
    toastEl.style.left = left + 'px';
    toastEl.style.top = top + 'px';
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl && toastEl.classList.remove('show'), action ? 4000 : 2600);
  };

  // ---------------------------------------------------------------------------
  // InstaFix bubble: a small "Fix all N?  Tab" bubble at the end of the
  // sentence you just finished typing. It follows the text when the page or
  // field scrolls, and disappears on the next key press or click elsewhere.
  let qf = null; // { el, offset, onAccept }
  ui.showInstaFix = function (opts) {
    ensureHost();
    ui.hideInstaFix();
    const b = h('button', 'qf');
    b.type = 'button';
    b.title = 'Accept all suggestions (Tab)';
    const n = opts.count;
    if (opts.kind === 'snippet') {
      b.title = 'Insert this snippet (Tab)';
      b.append(h('span', '', opts.label), h('kbd', '', 'Tab'));
    } else {
      b.append(h('span', 'glyph'), h('span', '', opts.label || `Fix all ${n} issue${n === 1 ? '' : 's'}?`), h('kbd', '', 'Tab'));
    }
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the field
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const fn = qf && qf.onAccept;
      ui.hideInstaFix();
      if (fn) fn();
    });
    layer.appendChild(b);
    qf = { el: b, offset: opts.offset, onAccept: opts.onAccept };
    if (!positionInstaFix()) {
      ui.hideInstaFix();
      return false;
    }
    b.getBoundingClientRect(); // start the fade-in from the hidden state
    b.classList.add('show');
    return true;
  };

  function positionInstaFix() {
    if (!qf || !session) return false;
    const p = session.adapter.pointRect(qf.offset);
    const clip = session.adapter.getClip();
    if (!p || p.bottom < clip.top || p.top > clip.bottom || p.right < clip.left - 1 || p.left > clip.right + 1) {
      qf.el.style.visibility = 'hidden';
      return !!p;
    }
    qf.el.style.visibility = '';
    const w = qf.el.offsetWidth, ht = qf.el.offsetHeight;
    let left = p.right + 8;
    let top = (p.top + p.bottom) / 2 - ht / 2;
    if (left + w > Math.min(innerWidth - 8, clip.right + w + 16)) {
      // No room after the text: sit just below the line instead.
      left = Math.max(8, Math.min(p.right - w, innerWidth - w - 8));
      top = p.bottom + 4;
    }
    qf.el.style.left = left + 'px';
    qf.el.style.top = Math.max(4, Math.min(top, innerHeight - ht - 4)) + 'px';
    return true;
  }

  ui.hideInstaFix = function () {
    if (qf) qf.el.remove();
    qf = null;
  };
  ui.isInstaFixOpen = () => !!qf;
  ui.acceptInstaFix = function () {
    const fn = qf && qf.onAccept;
    ui.hideInstaFix();
    if (fn) fn();
    return !!fn;
  };

  // For the test harness.
  ui.debug = {
    geoms: () => geoms,
    render,
    instaFix: () => (qf ? { text: qf.el.textContent, rect: qf.el.getBoundingClientRect().toJSON(), offset: qf.offset } : null),
    toast: () => (toastEl && toastEl.classList.contains('show') ? toastEl.textContent : ''),
    open: (i) => geoms[i] && openCard(geoms[i].item, geoms[i].rects[0], true),
    indicator: () => (ind && ind.classList.contains('on')
      ? { text: ind.textContent, cls: ind.className, rect: ind.getBoundingClientRect().toJSON(), menu: !!(indMenu && indMenu === card) } : null),
    clickIndicator: () => { if (ind) ind.click(); return !!ind; },
    docs: () => (docsBtn ? {
      button: docsBtn.textContent, cls: docsBtn.className, open: !!docsPanel,
      text: docsPanel ? docsPanel.textContent : '',
      items: docsPanel ? Array.from(docsPanel.querySelectorAll('.docs-item'), (li) => ({
        title: li.querySelector('.head').textContent, flagged: li.querySelector('mark').textContent,
        context: li.querySelector('.ctx').textContent, fixes: Array.from(li.querySelectorAll('.to .rep'), (b) => b.textContent),
        buttons: Array.from(li.querySelectorAll('.actions button'), (b) => b.textContent),
      })) : [],
      rect: docsPanel ? docsPanel.getBoundingClientRect().toJSON() : null,
    } : null),
    clickDocs: (label, index) => {
      if (label === 'mark') { docsBtn.click(); return true; }
      const scope = index == null ? docsPanel : docsPanel && docsPanel.querySelectorAll('.docs-item')[index];
      const b = scope && Array.from(scope.querySelectorAll('button')).find((x) => x.textContent.includes(label));
      if (b) b.click();
      return !!b;
    },
    dictation: () => (dict ? { text: dict.children[1].textContent, cls: dict.className, rect: dict.getBoundingClientRect().toJSON(),
      hidden: dict.style.visibility === 'hidden' } : null),
    card: () => (card ? { text: card.textContent, buttons: Array.from(card.querySelectorAll('button'), (b) => b.textContent) } : null),
    clickCard: (label) => {
      const b = card && Array.from(card.querySelectorAll('button')).find((x) => x.textContent.includes(label));
      if (b) b.click();
      return !!b;
    },
    apply: (i, r = 0) => geoms[i] && session.handleAction('replace', geoms[i].item, geoms[i].item.replacements[r]),
  };

  // ---------------------------------------------------------------------------
  // Global listeners
  window.addEventListener('scroll', () => ui.scheduleRender(), { capture: true, passive: true });
  window.addEventListener('resize', () => {
    if (session) session.adapter.invalidateLayout();
    ui.scheduleRender();
  }, { passive: true });

  document.addEventListener('mousedown', (e) => {
    if (qf && !ui.isOurs(e.composedPath())) ui.hideInstaFix();
  }, true);

  document.addEventListener('click', (e) => {
    const path = e.composedPath();
    if (ui.isOurs(path)) return;
    if (!session || !path.includes(session.el)) {
      ui.hideCard();
      return;
    }
    flush();
    const hit = hitTest(e.clientX, e.clientY);
    if (hit) openCard(hit.g.item, hit.r, true);
    else ui.hideCard();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && card) ui.hideCard();
  }, true);

  // Hover: highlight the underline under the mouse, and open its card after a
  // short pause. A hover card closes when the mouse leaves both underline and
  // card; a clicked (pinned) card stays until you click elsewhere.
  let lastMouse = null, hoverRaf = 0;
  document.addEventListener('mousemove', (e) => {
    if (ui.isOurs(e.composedPath())) return;
    if (!session || (!geoms.length && !hoverItem)) return;
    lastMouse = e;
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      const hit = lastMouse && hitTest(lastMouse.clientX, lastMouse.clientY);
      const item = hit ? hit.g.item : null;
      if (item !== hoverItem) {
        hoverItem = item;
        clearTimeout(openTimer);
        ui.scheduleRender();
        if (item && item !== cardItem && !(card && pinned)) {
          const rect = hit.r;
          openTimer = setTimeout(() => {
            if (hoverItem === item && !(card && pinned)) openCard(item, rect, false);
          }, HOVER_OPEN_MS);
        }
      }
      if (item) clearTimeout(hideTimer);
      else if (card && cardItem && !cardItem.reading && !pinned && !overCard) scheduleHide();
    });
  }, { capture: true, passive: true });
})();
