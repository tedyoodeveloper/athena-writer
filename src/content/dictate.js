/*
 * Voice dictation: turns speech into text at the caret.
 *
 *   PM.dictationFormat(raw, left, opts) -> string   // pure, no DOM
 *   PM.dictationLiteralBefore                       // words that keep "period", "comma", "colon" literal
 *   PM.dictation.start(opts) / stop(reason) / active() / supported()
 *   PM.dictation.onDeviceState(lang) -> Promise<string>
 *   PM.dictation.messageFor(code) -> string
 *
 * The controller wraps the browser's SpeechRecognition. It keeps a continuous
 * session alive across Chrome's silence timeouts, stops after a stretch with
 * no speech, and never falls back to the cloud service when on-device
 * recognition was asked for. It inserts nothing itself: the caller gets
 * formatted final text through onFinal and live text through onInterim.
 */
(function () {
  const PM = (globalThis.AthenaWriter = globalThis.AthenaWriter || {});
  if (PM.dictation) return;

  // ---------------------------------------------------------------------------
  // Part A: formatting

  // Spoken commands, longest first so "question mark" wins over shorter words.
  const COMMANDS = [
    [['new', 'paragraph'], '\n\n', 'nl'],
    [['new', 'line'], '\n', 'nl'],
    [['newline'], '\n', 'nl'],
    [['full', 'stop'], '.', 'close'],
    [['question', 'mark'], '?', 'close'],
    [['exclamation', 'point'], '!', 'close'],
    [['exclamation', 'mark'], '!', 'close'],
    [['semi', 'colon'], ';', 'close'],
    [['open', 'quote'], '“', 'open'],
    [['open', 'quotes'], '“', 'open'],
    [['close', 'quote'], '”', 'close'],
    [['close', 'quotes'], '”', 'close'],
    [['end', 'quote'], '”', 'close'],
    [['open', 'parenthesis'], '(', 'open'],
    [['open', 'paren'], '(', 'open'],
    [['close', 'parenthesis'], ')', 'close'],
    [['close', 'paren'], ')', 'close'],
    [['em', 'dash'], '—', 'join'],
    [['period'], '.', 'close'],
    [['comma'], ',', 'close'],
    [['colon'], ':', 'close'],
    [['semicolon'], ';', 'close'],
    [['unquote'], '”', 'close'],
    [['hyphen'], '-', 'join'],
  ].sort((a, b) => b[0].length - a[0].length);

  // Commands that are sometimes meant as plain words.
  const MAYBE_LITERAL = new Set(['period', 'comma', 'colon']);

  // A command word stays a word when the word before it is one of these.
  // Exported so callers can extend it.
  PM.dictationLiteralBefore = [
    'a', 'an', 'the', 'this', 'that', 'each', 'every', 'any', 'one', 'per', 'same',
    'long', 'short', 'time', 'trial', 'grace', 'notice', 'waiting', 'pay', 'billing', 'class',
  ];

  const FUNCTION_WORDS = new Set([
    'The', 'A', 'An', 'And', 'But', 'So', 'Or', 'We', 'It', 'This', 'That', 'They', 'He', 'She',
    'You', 'If', 'In', 'On', 'At', 'To', 'For', 'With', 'Of', 'Is', 'Are', 'Was',
  ]);

  const norm = (w) => String(w || '').toLowerCase().replace(/[.,?!]+$/, '');
  const bare = (w) => String(w || '').toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

  function lastWordOf(text) {
    const m = /([\p{L}\p{N}'’]+)[ \t]*$/u.exec(text || '');
    return m ? m[1].toLowerCase() : null;
  }

  function endsWithOpener(left) {
    if (/[(\[{“‘]$/.test(left)) return true;
    // A straight quote opens when it follows a space, a line start or another opener.
    return /(^|[\s(\[{“‘])["']$/.test(left);
  }

  function tokenize(words, left, punctuation) {
    const pieces = [];
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      if (punctuation) {
        let hit = null;
        for (const cmd of COMMANDS) {
          const seq = cmd[0];
          if (i + seq.length > words.length) continue;
          let ok = true;
          for (let j = 0; j < seq.length && ok; j++) ok = norm(words[i + j]) === seq[j];
          if (ok) { hit = cmd; break; }
        }
        if (hit && hit[0].length === 1 && MAYBE_LITERAL.has(hit[0][0])) {
          const before = pieces.length
            ? (pieces[pieces.length - 1].kind === 'word' ? bare(pieces[pieces.length - 1].text) : null)
            : lastWordOf(left);
          const after = i + 1 < words.length ? bare(words[i + 1]) : null;
          const literal = PM.dictationLiteralBefore.map((w) => String(w).toLowerCase());
          if (after === 'of' || (before && literal.includes(before))) hit = null;
        }
        if (hit) {
          pieces.push({ kind: hit[2], text: hit[1] });
          i += hit[0].length - 1;
          continue;
        }
      }
      if (/^[,.?!:;)”]+$/.test(word)) pieces.push({ kind: 'close', text: word });
      else if (/^[(“]+$/.test(word)) pieces.push({ kind: 'open', text: word });
      else if (word === '—' || word === '-') pieces.push({ kind: 'join', text: word });
      else pieces.push({ kind: 'word', text: word });
    }
    return pieces;
  }

  function assemble(pieces) {
    let out = '';
    let glue = false; // no space before the next piece
    for (const p of pieces) {
      if (p.kind === 'nl') {
        out = out.replace(/[ \t]+$/, '') + p.text;
        glue = true;
      } else if (p.kind === 'close' || p.kind === 'join') {
        out = out.replace(/[ \t]+$/, '') + p.text;
        glue = p.kind === 'join';
      } else {
        if (out && !glue && !out.endsWith('\n')) out += ' ';
        out += p.text;
        glue = p.kind === 'open';
      }
    }
    return out.replace(/[ \t]+$/, '');
  }

  const upper = (_, pre, ch) => pre + ch.toUpperCase();

  function capitalize(out, left) {
    const startsSentence = /(^|\n)[ \t]*$/.test(left) || /[.?!][”")\]’']*[ \t]*$/.test(left);
    if (!startsSentence && !endsWithOpener(left)) {
      const m = /^([\p{L}]+)(?![\p{L}\p{N}])/u.exec(out);
      if (m && FUNCTION_WORDS.has(m[1])) out = out[0].toLowerCase() + out.slice(1);
    }
    if (startsSentence) out = out.replace(/^([\s“"‘'(\-—]*)(\p{Ll})/u, upper);
    out = out.replace(/([.?!][”)"’']*[ \t]+[“"(‘]*)(\p{Ll})/gu, upper);
    out = out.replace(/(\n[ \t“"(‘]*)(\p{Ll})/gu, upper);
    out = out.replace(/(?<![\p{L}\p{N}'’\-])i(?=['’](?:m|ll|ve|d)(?![\p{L}\p{N}])|(?![\p{L}\p{N}'’\-])(?!\.\p{L}))/gu, 'I');
    return out;
  }

  PM.dictationFormat = function dictationFormat(raw, left, opts) {
    const o = opts || {};
    const text = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
    if (!text) return '';
    const before = String(left == null ? '' : left);
    let out = assemble(tokenize(text.split(' '), before, o.punctuation !== false));
    if (!out) return '';
    if (o.capitalize !== false) out = capitalize(out, before);
    const needsSpace =
      before !== '' &&
      !/\s$/.test(before) &&
      !endsWithOpener(before) &&
      !/[—]$/.test(before) &&
      !/^[,.?!:;)\]}”’\n—\-]/.test(out);
    return needsSpace ? ' ' + out : out;
  };

  // ---------------------------------------------------------------------------
  // Part B: the recognizer controller

  const RESTART_DELAY = 150;
  const STOP_GRACE = 1500;
  const LOOP_WINDOW = 3000;
  const LOOP_MAX = 5;
  const NOT_FATAL = new Set(['no-speech', 'aborted']);
  const ON_DEVICE_STATES = new Set(['available', 'downloadable', 'downloading', 'unavailable']);

  const MESSAGES = {
    'not-allowed': 'The microphone is blocked for this site. Click the icon at the left of the address bar to allow it.',
    'service-not-allowed': 'The microphone is blocked for this site. Click the icon at the left of the address bar to allow it.',
    'audio-capture': 'No microphone was found.',
    network: 'Dictation could not reach the speech service. Check your connection.',
    'language-not-supported': 'Dictation is not available for this language.',
    'on-device-unavailable': 'On-device dictation is not available in this browser for this language.',
    unsupported: 'This browser does not support dictation.',
  };
  const DEFAULT_MESSAGE = 'Dictation stopped unexpectedly.';

  let override; // undefined = native; null resets; false = pretend unsupported
  let cur = null; // the live session
  let lastRec = null;

  function Recognizer() {
    if (override === false) return null;
    if (override) return override;
    return self.SpeechRecognition || self.webkitSpeechRecognition || null;
  }

  function call(fn, ...args) {
    if (typeof fn !== 'function') return undefined;
    try {
      return fn(...args);
    } catch (err) {
      return undefined;
    }
  }

  function messageFor(code) {
    return MESSAGES[code] || DEFAULT_MESSAGE;
  }

  function report(s, state, detail) {
    if (state === 'listening' && s.state === 'listening') return;
    s.state = state;
    call(s.opts.onState, state, detail);
  }

  function clearTimers(s) {
    clearTimeout(s.idleTimer);
    clearTimeout(s.stopTimer);
    clearTimeout(s.restartTimer);
    s.idleTimer = s.stopTimer = s.restartTimer = 0;
  }

  function finish(s, reason) {
    if (s.done) return;
    s.done = true;
    s.wanted = false;
    clearTimers(s);
    if (cur === s) cur = null;
    report(s, 'stopped', reason);
  }

  function fail(s, code) {
    if (s.done || s.fatal) return;
    s.fatal = code;
    s.wanted = false;
    clearTimers(s);
    if (s.running) {
      try { s.rec.abort(); } catch (err) { /* already ended */ }
    }
    call(s.opts.onError, { code, message: messageFor(code) });
    finish(s, 'error');
  }

  function armIdle(s) {
    clearTimeout(s.idleTimer);
    s.idleTimer = 0;
    if (!s.wanted || !(s.idleMs > 0)) return;
    s.idleTimer = setTimeout(() => {
      if (cur === s && s.wanted) stopSession(s, 'idle');
    }, s.idleMs);
  }

  function launch(s) {
    if (s.done) return;
    if (!s.wanted) return finish(s, s.reason);
    try {
      s.rec.start();
    } catch (err) {
      return fail(s, 'start-failed');
    }
    s.running = true;
    armIdle(s);
  }

  function stopSession(s, reason) {
    if (s.done || !s.wanted) return;
    s.wanted = false;
    s.reason = reason;
    clearTimeout(s.idleTimer);
    clearTimeout(s.restartTimer);
    s.idleTimer = s.restartTimer = 0;
    if (!s.running) return finish(s, reason);
    try { s.rec.stop(); } catch (err) { /* ignore */ }
    s.stopTimer = setTimeout(() => {
      if (s.done) return;
      try { s.rec.abort(); } catch (err) { /* ignore */ }
      finish(s, reason);
    }, STOP_GRACE);
  }

  function onResult(s, event) {
    if (s.done) return;
    s.restarts = [];
    armIdle(s);
    const results = (event && event.results) || [];
    const from = Math.max(0, (event && event.resultIndex) || 0);
    const interim = [];
    for (let i = from; i < results.length; i++) {
      const r = results[i];
      const alt = r && r[0];
      const transcript = alt && typeof alt.transcript === 'string' ? alt.transcript : '';
      if (r && r.isFinal) {
        const left = s.opts.context ? call(s.opts.context) : '';
        const text = PM.dictationFormat(transcript, typeof left === 'string' ? left : '', {
          punctuation: s.opts.punctuation !== false,
        });
        if (text) call(s.opts.onFinal, text);
      } else if (transcript) {
        interim.push(transcript);
      }
    }
    call(s.opts.onInterim, interim.join(' ').replace(/\s+/g, ' ').trim());
  }

  function onError(s, event) {
    if (s.done) return;
    const code = (event && event.error) || 'unknown';
    if (NOT_FATAL.has(code)) return;
    if (code === 'phrases-not-supported' && !s.phrasesRetried) {
      s.phrasesRetried = true;
      s.retry = true;
      try { s.rec.phrases = []; } catch (err) { /* ignore */ }
      return;
    }
    fail(s, code);
  }

  function onEnd(s) {
    if (s.done) return;
    s.running = false;
    if (!s.wanted) return finish(s, s.reason);
    const now = Date.now();
    if (s.retry) {
      s.retry = false;
    } else {
      s.restarts = s.restarts.filter((t) => now - t < LOOP_WINDOW);
      s.restarts.push(now);
      if (s.restarts.length > LOOP_MAX) return fail(s, 'restart-loop');
    }
    clearTimeout(s.idleTimer);
    s.idleTimer = 0;
    s.restartTimer = setTimeout(() => {
      s.restartTimer = 0;
      launch(s);
    }, RESTART_DELAY);
  }

  async function prepareOnDevice(s, C) {
    const langs = [s.lang];
    let state;
    try {
      if (typeof C.available !== 'function') throw new Error('no on-device API');
      state = await C.available({ langs, processLocally: true });
    } catch (err) {
      return fail(s, 'on-device-unavailable');
    }
    if (s.done) return;
    if (state === 'downloadable' || state === 'downloading') {
      report(s, 'starting', 'download');
      let ok = false;
      try {
        if (typeof C.install !== 'function') throw new Error('no install API');
        ok = await C.install({ langs, processLocally: true });
      } catch (err) {
        ok = false;
      }
      if (s.done) return;
      if (ok !== true) return fail(s, 'on-device-unavailable');
    } else if (state !== 'available') {
      return fail(s, 'on-device-unavailable');
    }
    try {
      s.rec.processLocally = true;
    } catch (err) {
      return fail(s, 'on-device-unavailable');
    }
    const phrases = Array.isArray(s.opts.phrases)
      ? s.opts.phrases.filter((p) => typeof p === 'string' && p.trim())
      : [];
    if (phrases.length && typeof self.SpeechRecognitionPhrase === 'function') {
      try {
        s.rec.phrases = phrases.slice(0, 100).map((p) => new self.SpeechRecognitionPhrase(p, 3.0));
      } catch (err) { /* phrases are optional */ }
    }
    launch(s);
  }

  function start(opts) {
    const o = opts || {};
    const C = Recognizer();
    if (cur || !C) return false;
    let rec;
    try {
      rec = new C();
    } catch (err) {
      return false;
    }
    lastRec = rec;
    const s = {
      opts: o,
      rec,
      lang: o.lang || 'en-US',
      idleMs: o.idleMs == null ? 20000 : Number(o.idleMs),
      wanted: true,
      running: false,
      done: false,
      fatal: null,
      reason: 'user',
      state: '',
      restarts: [],
      retry: false,
      phrasesRetried: false,
      idleTimer: 0,
      stopTimer: 0,
      restartTimer: 0,
    };
    cur = s;
    try {
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = s.lang;
      rec.maxAlternatives = 1;
    } catch (err) { /* keep the defaults */ }
    rec.onstart = () => { if (!s.done) report(s, 'listening', ''); };
    rec.onresult = (e) => onResult(s, e);
    rec.onerror = (e) => onError(s, e);
    rec.onend = () => onEnd(s);
    report(s, 'starting', '');
    if (s.done) return true; // a callback stopped it
    if (o.onDevice) prepareOnDevice(s, C);
    else launch(s);
    return true;
  }

  function stop(reason) {
    if (cur) stopSession(cur, reason == null ? 'user' : String(reason));
  }

  async function onDeviceState(lang) {
    const C = Recognizer();
    if (!C || typeof C.available !== 'function') return 'unsupported';
    try {
      const state = await C.available({ langs: [lang || 'en-US'], processLocally: true });
      return ON_DEVICE_STATES.has(state) ? state : 'unavailable';
    } catch (err) {
      return 'unavailable';
    }
  }

  PM.dictation = {
    supported: () => !!Recognizer(),
    onDeviceState,
    active: () => cur !== null,
    start,
    stop,
    messageFor,
    debug: {
      // Pass a class to use it, null for the browser's own, false to act as if there is none.
      use(Ctor) { override = Ctor === null ? undefined : Ctor; },
      recognizer: () => (cur ? cur.rec : lastRec),
    },
  };
})();
