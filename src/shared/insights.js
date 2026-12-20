/*
 * On-device insights: things worth a second look that are not grammar.
 *
 *   PM.insightCheck(text, { now, kb, enabled }) -> issue[] (sorted, no overlaps)
 *
 * Detectors (each can be switched off through opts.enabled):
 *   promise      "I'll send the plan by Friday"  -> offers an action item with a due date
 *   term         KB entries with `avoid` forms    -> your team's preferred word
 *   sensitive    secret keys, private keys, card numbers, SSNs, passwords -> mask it
 *   date         "Friday, December 19" when Dec 19 is a Saturday
 *   relative     "tomorrow" -> "tomorrow (Sat, Dec 19)"   (off by default)
 *   placeholder  [first name], {{company}}, TODO, lorem ipsum
 *   plain        very long sentences and stacked hedges        (off by default)
 *
 * Also: PM.resolveDate, PM.formatDue, PM.snippetAt, PM.expandSnippet.
 *
 * Pure functions: no DOM, no chrome.*, no network. Runs in pages, service
 * workers and JavaScriptCore. Offsets are UTF-16 code units, like String#slice.
 * Precision over recall: when in doubt, a detector stays quiet.
 */
(function (root) {
  const PM = (root.AthenaWriter = root.AthenaWriter || {});

  const DEFAULT_ENABLED = {
    promise: true, term: true, sensitive: true, date: true, placeholder: true,
    relative: false, plain: false,
  };
  const PRIORITY = { sensitive: 0, date: 1, term: 2, placeholder: 3, promise: 4, style: 5 };
  const MAX_PER_DETECTOR = 200;
  const MAX_TEXT = 200000;

  // Masking (same idea as rules.js): URLs, emails, @mentions, #tags and `code`
  // become a private-use character of the same length, so offsets stay valid.
  // The email part only starts at a word start, so long runs of letters stay linear.
  const MASK_CHAR = '\uE000';
  const MASK_RE =
    /```[\s\S]*?```|`[^`\n]*`|\b(?:https?:\/\/|www\.)[^\s<>"'`]+|(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?<=^|\s)[@#][\w.-]+/g;
  const mask = (text) => text.replace(MASK_RE, (m) => MASK_CHAR.repeat(m.length));

  function eachMatch(re, s, fn) {
    re.lastIndex = 0;
    let m;
    let n = 0;
    while ((m = re.exec(s)) && n < 5000) {
      n++;
      if (m[0].length === 0) { re.lastIndex++; continue; }
      if (fn(m) === false) break;
    }
  }

  function mk(type, ruleId, offset, text, shortMessage, message, replacements, autoFix, extra) {
    const it = {
      offset, length: text.length, text, type, ruleId, shortMessage, message,
      replacements: replacements || [], source: 'insight', autoFix: !!autoFix,
    };
    return extra ? Object.assign(it, extra) : it;
  }

  // ---------------------------------------------------------------------------
  // Dates.
  const WD_T = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MON_T = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December'];
  const WD_L = WD_T.map((s) => s.toLowerCase());
  const MON_L = MON_T.map((s) => s.toLowerCase());
  const NUM_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
    eight: 8, nine: 9, ten: 10, 'a couple of': 2, couple: 2 };

  const WD_FULL = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday';
  const WD_ABBR = 'tues|tue|thurs|thur|thu|mon|wed|fri|sat|sun';
  const MON_ALT = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';

  function prefixIndex(list, tok) {
    const t = String(tok || '').toLowerCase().replace(/\.$/, '');
    if (t.length < 3) return -1;
    for (let i = 0; i < list.length; i++) if (list[i] === t || list[i].startsWith(t)) return i;
    return -1;
  }
  const wdIndex = (tok) => prefixIndex(WD_L, tok);
  const monIndex = (tok) => prefixIndex(MON_L, tok);

  const toDate = (x) => {
    const d = x == null ? new Date() : new Date(x instanceof Date ? x.getTime() : x);
    return isNaN(d) ? new Date() : d;
  };
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const validYMD = (y, m, d) => {
    if (!(d >= 1 && d <= 31 && m >= 0 && m <= 11)) return false;
    const x = new Date(y, m, d);
    return x.getMonth() === m && x.getDate() === d;
  };
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

  // The occurrence of month/day nearest to `today` going forward, allowing up
  // to 7 days in the past.
  function nearestDate(m, d, today) {
    const cutoff = addDays(today, -7);
    for (let y = today.getFullYear() - 1; y <= today.getFullYear() + 8; y++) {
      if (!validYMD(y, m, d)) continue;
      const x = new Date(y, m, d);
      if (x >= cutoff) return x;
    }
    return null;
  }
  const fullYear = (ys) => (ys.length === 2 ? 2000 + +ys : +ys);
  function dateFrom(m, d, yearText, today) {
    if (yearText) {
      const y = fullYear(yearText);
      return validYMD(y, m, d) ? new Date(y, m, d) : null;
    }
    return nearestDate(m, d, today);
  }
  const daysToNextMonday = (dow) => ((8 - dow) % 7) || 7;

  PM.formatDue = function (date) {
    if (!(date instanceof Date) || isNaN(date)) return '';
    return `${WD_T[date.getDay()].slice(0, 3)}, ${MON_T[date.getMonth()].slice(0, 3)} ${date.getDate()}`;
  };

  PM.resolveDate = function (phrase, now) {
    const today = midnight(toDate(now));
    const dow = today.getDay();
    let p = String(phrase || '').toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ').trim()
      .replace(/[.,!;:]+$/, '');
    p = p.replace(/^(?:by|on|before|until|till|due|for|no later than|sometime|first thing)\s+/, '');
    p = p.replace(/^(?:the )?(?:end|close) of (?:the )?(?:business )?day$/, 'eod');
    p = p.replace(/^close of business$/, 'eod');
    p = p.replace(/^(?:the )?end of (?:the )?week$/, 'eow');
    let m;
    if (/^(?:today|tonight|eod|cob|this (?:morning|afternoon|evening))$/.test(p)) return today;
    if (/^(?:tomorrow|tmrw|tmr)(?: (?:morning|afternoon|evening|night|eod))?$/.test(p)) return addDays(today, 1);
    if (/^(?:eow|this week)$/.test(p)) return addDays(today, (5 - dow + 7) % 7);
    if (p === 'next week') return addDays(today, daysToNextMonday(dow));
    if ((m = /^(?:(next|this|coming|the coming) )?([a-z]+)\.?(?: (?:morning|afternoon|evening|night|eod))?$/.exec(p))) {
      const w = new RegExp(`^(?:${WD_FULL}|${WD_ABBR})$`).test(m[2]) ? wdIndex(m[2]) : -1;
      if (w >= 0) {
        const diff = (w - dow + 7) % 7;
        if (m[1] === 'next') return addDays(today, daysToNextMonday(dow) + ((w + 6) % 7));
        if (m[1] === 'this') return addDays(today, diff);
        return addDays(today, diff || 7);
      }
    }
    const monRe = `(${MON_ALT})\\.?`;
    if ((m = new RegExp(`^${monRe} (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?$`).exec(p))) {
      return dateFrom(monIndex(m[1]), +m[2], m[3], today);
    }
    if ((m = new RegExp(`^(?:the )?(\\d{1,2})(?:st|nd|rd|th)? (?:of )?${monRe}(?:,? (\\d{4}))?$`).exec(p))) {
      return dateFrom(monIndex(m[2]), +m[1], m[3], today);
    }
    if ((m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?$/.exec(p))) {
      return dateFrom(+m[1] - 1, +m[2], m[3], today);
    }
    if ((m = /^(?:in|within) (\d{1,2}|a couple of|an|a|one|two|three|four|five|six|seven|eight|nine|ten) (days?|weeks?)$/.exec(p))) {
      const n = /\d/.test(m[1]) ? +m[1] : NUM_WORDS[m[1]];
      if (!n) return null;
      return addDays(today, m[2].startsWith('week') ? n * 7 : n);
    }
    return null;
  };

  // ---------------------------------------------------------------------------
  // Sentences. Splits on . ! ? and line breaks, skipping common abbreviations,
  // initials and decimals. Works on masked text so URLs never split.
  const ABBREV = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'e.g',
    'i.e', 'eg', 'ie', 'approx', 'inc', 'ltd', 'co', 'corp', 'fig', 'dept', 'al', 'a.m', 'p.m']);
  // Month and weekday abbreviations only hold a sentence together before a
  // number or a lowercase word ("by Dec. 22", but "We sat in the sun. I left").
  const DATE_ABBREV = new Set(['jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept',
    'oct', 'nov', 'dec', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun', 'no']);
  function splitSentences(s) {
    const out = [];
    const push = (a, b) => {
      while (a < b && /\s/.test(s[a])) a++;
      let e = b;
      while (e > a && /\s/.test(s[e - 1])) e--;
      if (e > a) out.push({ start: a, end: e });
    };
    let start = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\n') { push(start, i); start = i + 1; continue; }
      if (c !== '.' && c !== '!' && c !== '?') continue;
      let j = i + 1;
      while (j < s.length && /[.!?"'”’)\]]/.test(s[j])) j++;
      if (j < s.length && !/\s/.test(s[j])) { i = j - 1; continue; }
      if (c === '.' && j === i + 1) {
        const wm = /([A-Za-z.]+)$/.exec(s.slice(Math.max(0, i - 8), i));
        if (wm) {
          const w = wm[1].toLowerCase();
          if ((w.length === 1 && /[A-Z]/.test(wm[1])) || ABBREV.has(w)) { continue; }
          if (DATE_ABBREV.has(w) && /^\s+[a-z0-9]/.test(s.slice(j, j + 3))) { continue; }
        }
      }
      push(start, j);
      start = j;
      i = j - 1;
    }
    push(start, s.length);
    return out;
  }

  function atSentenceStart(t, i) {
    let j = i - 1;
    while (j >= 0 && /[ \t"“'‘(\[]/.test(t[j])) j--;
    return j < 0 || /[.!?\n\r]/.test(t[j]);
  }

  // ---------------------------------------------------------------------------
  // 1. Promises.
  const PROMISE_VERBS = [
    'send', 'share', 'get back', 'follow up', 'follow-up', 'check', 'double-check', 'review', 'look into',
    'take a look', 'look at', 'look over', 'update', 'call', 'email', 'text', 'schedule',
    'reschedule', 'book', 'fix', 'finish', 'deliver', 'prepare', 'draft', 'confirm',
    'let you know', 'let them know', 'let everyone know',
    'circle back', 'write up', 'write', 'forward', 'submit', 'upload', 'ping', 'loop in',
    'set up', 'reach out', 'put together', 'sort out', 'investigate', 'sync', 'touch base',
    'post', 'publish', 'pay', 'reply', 'respond', 'sign', 'approve', 'test', 'ship', 'compile',
    'organize', 'arrange', 'coordinate', 'find out', 'dig into', 'handle', 'take care of',
    'complete', 'wrap up', 'file', 'order', 'invite', 'add', 'create', 'clean up', 'merge',
    'deploy', 'release', 'pick up', 'drop off', 'bring', 'get you', 'have it', 'make sure', 'ask', 'escalate', 'flag', 'resend',
  ];
  const LETME_VERBS = ['check', 'double-check', 'look into', 'look at', 'take a look', 'follow up',
    'get back', 'confirm', 'review', 'find out', 'ask', 'send', 'share', 'dig into',
    'circle back', 'verify', 'loop in', 'reach out', 'see what I can do', 'pull', 'forward', 'set up',
    'schedule', 'investigate'];
  const vAlt = (list) => list.slice().sort((a, b) => b.length - a.length)
    .map((v) => v.replace(/ /g, '\\s+')).join('|');
  const ADVERBS = '(?:(?:also|just|definitely|quickly|then|still|personally|first|gladly|happily|' +
    'try\\s+to|make\\s+sure\\s+to|be\\s+sure\\s+to|go\\s+ahead\\s+and|aim\\s+to)\\s+){0,2}';
  const PROMISE_RE = new RegExp(
    `(?<![\\p{L}\\p{N}_'’])(?:` +
      `(?:I['’]ll|I\\s+will|I['’]m\\s+going\\s+to|I\\s+am\\s+going\\s+to|I['’]m\\s+gonna|` +
      `we['’]ll|we\\s+will|we['’]re\\s+going\\s+to|we\\s+are\\s+going\\s+to)\\s+${ADVERBS}(?:${vAlt(PROMISE_VERBS)})` +
      `|let\\s+me\\s+${ADVERBS}(?:${vAlt(LETME_VERBS)})` +
    `)(?![\\p{L}\\p{N}_])`, 'giu');
  const COND_SENTENCE = /\b(?:if|unless|whether|in case)\b/i;
  // Predictions, wishes and doubts in the same clause: "I think we will order online".
  const COND_CLAUSE = /\b(?:hope|hoping|maybe|perhaps|wonder|wondering|not sure|doubt|wish|do you want|want me to|might|think|believe|guess|suppose|expect|predict|imagine|probably|likely|future)\b/i;
  // The word right before the trigger: subordinate or relative clauses, reported speech.
  const PREV_WORD_DENY = /(?:^|[^\p{L}])(?:that|which|who|whom|whose|what|when|whenever|where|wherever|how|why|until|till|because|since|as|than|though|although|while|whereas|sure|say|said|says|told|promised|claimed|know|knew|feel|felt|bet|person|people|thing|things)\s+$/iu;
  // Essay narration: "In this article I am going to write about".
  const NARRATION = /\b(?:in|for) (?:this|the following|the next|my) (?:essay|article|post|section|letter|report|paper|chapter|composition|story|review|text|thread|video)\b/i;
  const DUE_RE = new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:` +
      `(?:by|before|until|till|on|due)\\s+(?:(?:next|this|the\\s+coming|coming)\\s+)?(?:${WD_FULL}|${WD_ABBR})\\.?` +
      `|(?:next|this|coming)\\s+(?:${WD_FULL})` +
      `|(?:${WD_FULL})(?=\\s+(?:morning|afternoon|evening|night|eod)\\b|\\s*[.!]*$)` +
      `|(?:(?:the\\s+)?(?:end|close)\\s+of\\s+(?:the\\s+)?(?:business\\s+)?(?:day|week)|close\\s+of\\s+business|eod|eow|cob)` +
      `|today|tonight|tomorrow|tmrw|next\\s+week|this\\s+week` +
      `|(?:${MON_ALT})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+(?:19|20)\\d{2})?` +
      `|(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MON_ALT})(?:,?\\s+(?:19|20)\\d{2})?` +
      `|\\d{1,2}\\/\\d{1,2}(?:\\/(?:\\d{4}|\\d{2}))?` +
      `|(?:in|within)\\s+(?:\\d{1,2}|a\\s+couple\\s+of|an|a|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(?:days?|weeks?)` +
    `)(?![\\p{L}\\p{N}_]|\\/\\d|['’]s(?![\\p{L}]))`, 'giu');

  function findDue(sentence, from, now) {
    // The first date phrase after the promise wins, unless a later one is a
    // deadline ("I'll review it tonight and get back to you by Thursday").
    const tryFrom = (s) => {
      let first = null;
      let deadline = null;
      eachMatch(DUE_RE, s, (m) => {
        const d = PM.resolveDate(m[0], now);
        if (!d) return;
        if (!first) first = d;
        if (/^(?:by|before|until|till|due|no later)\b/i.test(m[0])) { deadline = d; return false; }
      });
      return deadline || first;
    };
    return tryFrom(sentence.slice(from)) || tryFrom(sentence.slice(0, from));
  }

  function quotedRanges(s) {
    const out = [];
    eachMatch(/"[^"\n]{0,600}"|“[^”\n]{0,600}”/g, s, (m) => { out.push([m.index, m.index + m[0].length]); });
    return out;
  }

  function detectPromises(raw, masked, sentences, now, out) {
    const quotes = quotedRanges(masked); // across sentences: quoted dialogue is not yours
    for (const sen of sentences) {
      if (out.length >= MAX_PER_DETECTOR) break;
      const ms = masked.slice(sen.start, sen.end);
      if (!/(?:\bI|\bwe|\blet)/i.test(ms)) continue;
      if (/\?["'”’)\]]*\s*$/.test(ms)) continue; // a question
      if (/^\s*>/.test(ms)) continue; // quoted reply line
      if (/^\s*(?:\/\/|\/\*|\*|#|<!--|--\s)/.test(lineAt(raw, sen.start))) continue; // code comment
      if (NARRATION.test(ms)) continue;
      eachMatch(PROMISE_RE, ms, (m) => {
        const at = m.index;
        const abs = sen.start + at;
        if (quotes.some(([a, b]) => abs > a && abs < b)) return;
        const before = ms.slice(0, at);
        if (COND_SENTENCE.test(before)) return;
        if (COND_CLAUSE.test(before.slice(Math.max(before.lastIndexOf(','), before.lastIndexOf(';'), before.lastIndexOf(':')) + 1))) return;
        if (PREV_WORD_DENY.test(before)) return;
        if (/\bwrite$/i.test(m[0]) && /^\s+about\b/i.test(ms.slice(at + m[0].length))) return;
        // One promise per sentence: the first.
        const rawSentence = raw.slice(sen.start, sen.end);
        const due = findDue(rawSentence, at + m[0].length, now);
        const text = raw.substr(sen.start + at, m[0].length);
        out.push(mk('promise', 'PM_PROMISE', sen.start + at, text, 'Promise',
          "Sounds like something you'll need to do.", [], false, {
            action: {
              kind: 'add-action',
              text: rawSentence.trim().slice(0, 300).trim(),
              due: due ? ymd(due) : null,
              dueLabel: due ? PM.formatDue(due) : null,
            },
          }));
        return false;
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Team style (KB entries with `avoid`).
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const termCache = { key: null, compiled: null };
  function compileTerms(kb) {
    const key = JSON.stringify((kb || []).map((e) => e && [e.id, e.term, e.avoid]));
    if (termCache.key === key) return termCache.compiled;
    const forms = [];
    for (const e of kb || []) {
      if (!e || !e.term || !Array.isArray(e.avoid)) continue;
      for (const a of e.avoid) {
        const s = String(a || '').trim();
        if (s.length >= 2) forms.push({ s, entry: e });
      }
    }
    let compiled = null;
    if (forms.length) {
      forms.sort((a, b) => b.s.length - a.s.length);
      const lookup = new Map();
      for (const f of forms) {
        const k = f.s.toLowerCase().replace(/\s+/g, ' ');
        if (!lookup.has(k)) lookup.set(k, f.entry);
      }
      const alt = [...new Set(forms.map((f) => escapeRe(f.s).replace(/\s+/g, '\\s+')))].join('|');
      compiled = {
        re: new RegExp(`(?<![\\p{L}\\p{N}_./@\\\\-])(?:${alt})(?![\\p{L}\\p{N}_@\\\\]|\\.[\\p{L}\\p{N}]|[/-][\\p{L}\\p{N}])`, 'giu'),
        lookup,
      };
    }
    termCache.key = key;
    termCache.compiled = compiled;
    return compiled;
  }

  function detectTerms(masked, kb, out) {
    const c = compileTerms(kb);
    if (!c) return;
    eachMatch(c.re, masked, (m) => {
      if (out.length >= MAX_PER_DETECTOR) return false;
      const entry = c.lookup.get(m[0].toLowerCase().replace(/\s+/g, ' '));
      if (!entry || m[0] === entry.term) return;
      let rep = entry.term;
      if (rep === rep.toLowerCase() && atSentenceStart(masked, m.index)) {
        rep = rep[0].toUpperCase() + rep.slice(1);
        if (m[0] === rep) return;
      }
      out.push(mk('term', 'PM_TERM:' + entry.id, m.index, m[0], 'Team style',
        `Your team writes “${entry.term}”.`, [rep], true));
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Sensitive data. Runs on the raw text: a key inside a URL is still a leak.
  const B = '(?<![A-Za-z0-9_-])';
  const E = '(?![A-Za-z0-9_-])';
  const KEY_SHAPES = [
    [/sk-ant-[A-Za-z0-9_-]{30,}/, 'sk-ant-'],
    [/sk-proj-[A-Za-z0-9_-]{30,}/, 'sk-proj-'],
    [/sk-[A-Za-z0-9]{20,}(?:T3BlbkFJ[A-Za-z0-9]{20,})?/, 'sk-'],
    [/(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/, null],
    [/gh[pousr]_[A-Za-z0-9]{36,}/, null],
    [/github_pat_[A-Za-z0-9_]{50,}/, 'github_pat_'],
    [/(?:AKIA|ASIA)[0-9A-Z]{16}/, null],
    [/xox[bpaors]-[A-Za-z0-9-]{20,}/, null],
    [/AIza[0-9A-Za-z_-]{35}/, 'AIza'],
    [/glpat-[A-Za-z0-9_-]{20,}/, 'glpat-'],
    [/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}/, 'eyJ'],
  ];
  const KEY_RE = new RegExp(B + '(?:' + KEY_SHAPES.map(([re]) => re.source).join('|') + ')' + E, 'g');
  function keyPrefix(k) {
    let m;
    if ((m = /^(?:sk|rk|pk)_(?:live|test)_/.exec(k))) return m[0];
    if ((m = /^gh[pousr]_/.exec(k))) return m[0];
    if ((m = /^(?:AKIA|ASIA)/.exec(k))) return m[0];
    if ((m = /^xox[a-z]-/.exec(k))) return m[0];
    for (const [, p] of KEY_SHAPES) if (p && k.startsWith(p)) return p;
    return k.slice(0, 3);
  }
  const DOTS = '••••';

  function luhn(d) {
    let sum = 0;
    for (let i = 0; i < d.length; i++) {
      let n = +d[d.length - 1 - i];
      if (i % 2) { n *= 2; if (n > 9) n -= 9; }
      sum += n;
    }
    return sum % 10 === 0;
  }
  function cardBrand(d) {
    const L = d.length;
    const p2 = +d.slice(0, 2), p3 = +d.slice(0, 3), p4 = +d.slice(0, 4), p6 = +d.slice(0, 6);
    if (d[0] === '4' && (L === 13 || L === 16 || L === 19)) return 'Visa';
    if (L === 16 && ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720))) return 'Mastercard';
    if (L === 15 && (p2 === 34 || p2 === 37)) return 'American Express';
    if (L >= 16 && L <= 19 && (p4 === 6011 || p2 === 65 || (p3 >= 644 && p3 <= 649) || (p6 >= 622126 && p6 <= 622925))) return 'Discover';
    if (L >= 16 && L <= 19 && p4 >= 3528 && p4 <= 3589) return 'JCB';
    if (L === 14 && ((p3 >= 300 && p3 <= 305) || p2 === 36 || p2 === 38)) return 'Diners Club';
    if (L >= 16 && L <= 19 && p2 === 62) return 'UnionPay';
    return null;
  }
  function cardGroupsOk(s) {
    const groups = s.split(/[ -]/);
    if (groups.length === 1) return true;
    const seps = s.match(/[ -]/g);
    if (new Set(seps).size > 1) return false;
    const lens = groups.map((g) => g.length).join(',');
    if (lens === '4,6,5' || lens === '4,6,4') return true;
    for (let i = 0; i < groups.length - 1; i++) if (groups[i].length !== 4) return false;
    const last = groups[groups.length - 1].length;
    return last >= 1 && last <= 4;
  }

  const PASSWORD_RE =
    /(?<![\p{L}\p{N}_])(?:password|passwd|pwd|passcode|pw)(?:[ \t]*[:=][ \t]*|[ \t]+is[ \t]*:?[ \t]+)["'“‘]?([^\s"'“”‘’]{6,})/giu;
  const PASSWORD_PLACEHOLDER = /^(?:[*•x.#_-]+|<.*>|\[.*\]|\{.*\}|\(.*\)|password\d*|your.*|redacted|hidden|changeme|required|incorrect|invalid|expired|reset|wrong|correct|weak|strong)$/i;

  function detectSensitive(raw, out) {
    const push = (ruleId, offset, text, message, masked) => {
      if (out.length < MAX_PER_DETECTOR) {
        out.push(mk('sensitive', ruleId, offset, text, 'Sensitive', message, [masked], false,
          { labels: ['Mask it'] }));
      }
    };
    eachMatch(KEY_RE, raw, (m) => {
      const k = m[0];
      // A real key mixes letters and digits.
      if (!/\d/.test(k) || !/[A-Za-z]/.test(k.slice(4))) return;
      push('PM_SECRET_KEY', m.index, k,
        'This looks like a secret key. Anyone who sees this message could use it.',
        keyPrefix(k) + DOTS + k.slice(-4));
    });
    eachMatch(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]{0,12000}?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----)?/g, raw, (m) => {
      push('PM_PRIVATE_KEY', m.index, m[0],
        'This looks like a private key. Anyone who sees it could sign in or read data as you.',
        '[private key removed]');
    });
    eachMatch(/(?<![\d.,/-]|\d[ -])\d(?:[ -]?\d){12,18}(?![\d]|[ -]\d|[.,/]\d)/g, raw, (m) => {
      const s = m[0];
      const d = s.replace(/\D/g, '');
      if (d.length < 13 || d.length > 19 || !cardGroupsOk(s) || !luhn(d) || !cardBrand(d)) return;
      if (/^(\d)\1+$/.test(d)) return;
      push('PM_CARD_NUMBER', m.index, s,
        'This looks like a credit card number. Anyone who sees this message could use the card.',
        '•••• •••• •••• ' + d.slice(-4));
    });
    eachMatch(/(?<![\d-])(\d{3})-(\d{2})-(\d{4})(?![\d-])/g, raw, (m) => {
      const area = +m[1];
      if (area === 0 || area === 666 || area >= 900 || m[2] === '00' || m[3] === '0000') return;
      push('PM_SSN', m.index, m[0],
        'This looks like a Social Security number. Sharing it in writing puts someone at risk of identity theft.',
        '•••-••-' + m[3]);
    });
    eachMatch(PASSWORD_RE, raw, (m) => {
      const v = m[1].replace(/[.,;:)]+$/, '');
      if (v.length < 6) return;
      if (PASSWORD_PLACEHOLDER.test(v)) return;
      if (/^[a-z]+$/.test(v) || /^[A-Z][a-z]+$/.test(v)) return; // an ordinary word, not a secret
      if (/\uE000/.test(v)) return;
      const offset = m.index + m[0].length - m[1].length;
      push('PM_PASSWORD', offset, v,
        'This looks like a password. Anyone who sees this message could use it to sign in.',
        '••••••••');
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Dates: a weekday next to a date that falls on a different weekday.
  const MON_FULL = 'january|february|march|april|may|june|july|august|september|october|november|december';
  const MON_ABBR = 'jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';
  const WD_TOK = `(?:${WD_FULL}|(?:${WD_ABBR})\\.?)`;
  const MON_TOK = `(?:${MON_FULL}|(?:${MON_ABBR})\\.?)`;
  const SEP = '(?:,[ \\t]*|[ \\t]+)';
  const YEAR = '(?:(?<ys>,?[ \\t]+)(?<year>(?:19|20)\\d{2}))?';
  const NB = '(?<![\\p{L}\\p{N}_])';
  const NA = '(?![\\p{L}\\p{N}_])';
  const DATE_FORMS = [
    // Friday, December 19 / Fri Dec. 19th, 2026
    ['A', new RegExp(`${NB}(?<wd>${WD_TOK})(?<s1>${SEP})(?<mon>${MON_TOK})(?<s2>[ \\t]+)(?<day>\\d{1,2})(?<suf>st|nd|rd|th)?${YEAR}${NA}(?![:/]\\d)`, 'giu')],
    // Friday 19 December / Friday the 19th of December
    ['B', new RegExp(`${NB}(?<wd>${WD_TOK})(?<s1>${SEP})(?<the>the[ \\t]+)?(?<day>\\d{1,2})(?<suf>st|nd|rd|th)?(?<s2>[ \\t]+)(?<of>of[ \\t]+)?(?<mon>${MON_TOK})${YEAR}${NA}`, 'giu')],
    // Friday 12/19 / Fri 12/19/26
    ['D', new RegExp(`${NB}(?<wd>${WD_TOK})(?<s1>${SEP})(?<m>\\d{1,2})\\/(?<d>\\d{1,2})(?:\\/(?<y>\\d{4}|\\d{2}))?(?![\\p{N}/])`, 'giu')],
  ];

  function styleLike(orig, word) {
    if (orig.length > 1 && orig === orig.toUpperCase() && orig !== orig.toLowerCase()) return word.toUpperCase();
    if (orig[0] === orig[0].toLowerCase()) return word.toLowerCase();
    return word;
  }
  function fmtWeekday(orig, idx) {
    const dot = orig.endsWith('.') ? '.' : '';
    const bare = dot ? orig.slice(0, -1) : orig;
    const full = WD_L.includes(bare.toLowerCase());
    let w = WD_T[idx];
    if (!full) w = (bare.length >= 4 && (idx === 2 || idx === 4)) ? (idx === 2 ? 'Tues' : 'Thurs') : w.slice(0, 3);
    return styleLike(bare, w) + dot;
  }
  function fmtMonth(orig, idx) {
    const dot = orig.endsWith('.') ? '.' : '';
    const bare = dot ? orig.slice(0, -1) : orig;
    const full = MON_L.includes(bare.toLowerCase());
    let w = MON_T[idx];
    if (!full) w = idx === 8 && bare.length === 4 ? 'Sept' : w.slice(0, 3);
    return styleLike(bare, w) + dot;
  }
  function ordinal(n) {
    if (n % 100 >= 11 && n % 100 <= 13) return 'th';
    return ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  }
  function fmtDayNum(orig, n) { return orig.length === 2 && n < 10 ? '0' + n : String(n); }
  function fmtYear(orig, y) { return orig.length === 2 ? pad2(y % 100) : String(y); }

  function renderDate(form, g, date, wdIdx) {
    const wd = fmtWeekday(g.wd, wdIdx);
    if (form === 'D') {
      return `${wd}${g.s1}${fmtDayNum(g.m, date.getMonth() + 1)}/${fmtDayNum(g.d, date.getDate())}` +
        (g.y ? '/' + fmtYear(g.y, date.getFullYear()) : '');
    }
    const day = fmtDayNum(g.day, date.getDate()) + (g.suf ? styleLike(g.suf, ordinal(date.getDate())) : '');
    const mon = fmtMonth(g.mon, date.getMonth());
    const yr = g.year ? g.ys + fmtYear(g.year, date.getFullYear()) : '';
    if (form === 'A') return `${wd}${g.s1}${mon}${g.s2}${day}${yr}`;
    return `${wd}${g.s1}${g.the || ''}${day}${g.s2}${g.of || ''}${mon}${yr}`;
  }

  function detectDates(masked, now, out) {
    const today = midnight(now);
    const taken = [];
    for (const [form, re] of DATE_FORMS) {
      eachMatch(re, masked, (m) => {
        if (out.length >= MAX_PER_DETECTOR) return false;
        const g = m.groups;
        const bareWd = g.wd.replace(/\.$/, '');
        if (!WD_L.includes(bareWd.toLowerCase()) && bareWd[0] === bareWd[0].toLowerCase()) return;
        const wdIdx = wdIndex(bareWd);
        let mon, day, yearText;
        if (form === 'D') {
          mon = +g.m - 1; day = +g.d; yearText = g.y;
        } else {
          const bareMon = g.mon.replace(/\.$/, '');
          if (!MON_L.includes(bareMon.toLowerCase()) && bareMon[0] === bareMon[0].toLowerCase()) return;
          if (bareMon.toLowerCase() === 'may' && bareMon[0] === 'm') return;
          mon = monIndex(bareMon); day = +g.day; yearText = g.year;
          if (g.suf && g.suf.toLowerCase() !== ordinal(day)) return;
        }
        if (wdIdx < 0 || mon < 0 || mon > 11) return;
        const date = dateFrom(mon, day, yearText, today);
        if (!date || date.getDay() === wdIdx) return;
        if (!yearText) {
          // Writing about a recent past date ("the offsite was on Friday, October 9")
          // is fine when the weekday matched that date.
          const past = new Date(date.getFullYear() - 1, mon, day);
          if (validYMD(past.getFullYear(), mon, day) && today - past < 120 * 864e5 && past.getDay() === wdIdx) return;
        }
        const a = m.index, b = m.index + m[0].length;
        if (taken.some(([x, y]) => a < y && b > x)) return;
        taken.push([a, b]);
        let k = 0;
        for (let i = -3; i <= 3; i++) if ((date.getDay() + i + 7) % 7 === wdIdx) k = i;
        const near = addDays(date, k);
        const reps = [renderDate(form, g, near, wdIdx), renderDate(form, g, date, date.getDay())];
        out.push(mk('date', 'PM_DATE_WEEKDAY', a, m[0], 'Date',
          `${MON_T[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} is a ${WD_T[date.getDay()]}.`,
          reps, false));
      });
    }
  }

  const RELATIVE_RE = new RegExp(
    `${NB}(?:today|tomorrow|(?:next|this)[ \\t]+(?:${WD_FULL}))(?!['’]s)${NA}` +
    `(?![ \\t]*\\(|,?[ \\t]+(?:the[ \\t]+)?\\d|,?[ \\t]+(?:${MON_ALT})\\.?[ \\t]+\\d)`, 'giu');
  function detectRelative(masked, now, out) {
    eachMatch(RELATIVE_RE, masked, (m) => {
      if (out.length >= MAX_PER_DETECTOR) return false;
      const d = PM.resolveDate(m[0], now);
      if (!d) return;
      out.push(mk('date', 'PM_DATE_RELATIVE', m.index, m[0], 'Date',
        'Readers in other time zones or reading this later may not know which day this is.',
        [`${m[0]} (${PM.formatDue(d)})`], false));
    });
  }

  // ---------------------------------------------------------------------------
  // 5. Placeholders.
  const PH_WORDS = new Set([
    'name', 'first name', 'firstname', 'last name', 'lastname', 'full name', 'your name', 'their name',
    'recipient', 'recipient name', 'client', 'client name', 'customer', 'customer name', 'company',
    'company name', 'organization', 'org', 'org name', 'link', 'url', 'date', 'time', 'day', 'title',
    'job title', 'role', 'position', 'phone', 'phone number', 'email', 'email address', 'address',
    'amount', 'price', 'number', 'product', 'product name', 'team', 'team name', 'location', 'city',
    'signature', 'manager', 'manager name', 'contact', 'contact name', 'topic', 'meeting link',
    'deadline', 'placeholder', 'tbd', 'todo', 'name here', 'link here', 'date here', 'school',
    'university', 'event', 'event name', 'hiring manager', 'project', 'project name', 'person',
  ]);
  const PH_PREFIX = /^(?:insert|enter|add|your|recipient['’]s|client['’]s|company['’]s)\s+\S/;
  const HTML_TAGS = new Set(['link', 'title', 'address', 'time', 'select', 'input', 'label', 'option', 'button']);
  const normPh = (s) => s.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const isPhInner = (s) => { const n = normPh(s); return PH_WORDS.has(n) || PH_PREFIX.test(n); };
  const CODE_LINE = /^\s*["']?[\w.-]+["']?\s*[:=]\s*["'{\[]|\bmsg(?:id|str)\b|@(?:param|type|returns?|typedef)\b|=>|[;{]\s*$|\b(?:function|const|let|var|return|def|import|class|print|console\.\w+)\b|\$\{|\bf["']|\.format\(|%\(|==|!=|\w\(\)|<\/?\w+[^>]*>.*<\/\w+>/;

  function lineAt(s, i) {
    const a = s.lastIndexOf('\n', i - 1) + 1;
    let b = s.indexOf('\n', i);
    if (b < 0) b = s.length;
    return s.slice(a, b);
  }

  const PH_PATTERNS = [
    // [first name] but not [text](url), [text][ref], [1], [ ], [x]
    [/(?<![\w\])])\[([^\[\]\n]{1,40})\](?![(\[:])/g, (m) => isPhInner(m[1]), false],
    // {{first_name}} as a word of its own (not in a path like /docs/{{version}}/)
    [/(?<![^\s(\["'“‘])\{\{\s*([A-Za-z_][\w -]{0,38}?)\s*\}\}(?![^\s.,;:!?)\]"'”’])/g,
      (m) => !/^(?:end|else|if|each|with|range)$/i.test(m[1]), true],
    // {name}
    [/(?<![\w{$%\\])\{([A-Za-z][\w -]{0,30})\}(?!\})/g, (m, s, line) => isPhInner(m[1]) && !/["`]/.test(line), true],
    // <insert link>, <first name>
    [/<([A-Za-z][^<>\n]{0,40})>/g, (m) => {
      const n = normPh(m[1]);
      if (HTML_TAGS.has(n) || /[=\/"']/.test(m[1])) return false;
      return /^(?:insert|enter|add|your)\s/.test(n) || (PH_WORDS.has(n) && (n.includes(' ') || !/^[a-z]+$/.test(m[1])));
    }, true],
    // <<name>>
    // <<First Name>>, but not AsciiDoc cross references like <<install_guide>>
    [/(?<!<)<<\s*([A-Za-z][\w .-]{0,38}?)\s*>>(?!>)/g, (m) => isPhInner(m[1]) || /[A-Z ]/.test(m[1]), true],
    // TODO, TBD, TBC, FIXME, XXX
    [/(?<![\p{L}\p{N}_\-./])(?:TODO|TBD|TBC|FIXME|XXX)(?![\p{L}\p{N}_\-/]|\.\p{L})/gu, (m, s) => {
      const before = s.slice(Math.max(0, m.index - 12), m.index);
      if (m[0] === 'XXX' && /\b(?:Bowl|Chapter|Part|Vol\.?|Volume|Book|Act|Article|Section|Year|No\.)\s+$/.test(before)) return false;
      // "The date is TBD" is a deliberate status, not a gap.
      if (/^TB[DC]$/.test(m[0]) && /\b(?:is|are|was|were|be|been|still|remains?|currently)\s+$/i.test(before)) return false;
      const line = lineAt(s, m.index);
      return !/^\s*(?:\/\/|\/\*|\*|#(?!\s*\d)|--\s|\.\.\s)/.test(line) && !/\/\/\s*$/.test(before);
    }, false],
    [/(?<![\p{L}])lorem ipsum(?![\p{L}])/giu, () => true, false],
    [/(?<![\p{L}])(?:insert|add|put)[ \t]+(?:the[ \t]+|a[ \t]+|your[ \t]+)?(?:link|url|name|date|text|image|logo|number|details|address|email|photo|picture|signature|title|company)[ \t]+here(?![\p{L}])/giu, () => true, false],
  ];

  function detectPlaceholders(raw, masked, out) {
    for (const [re, ok, codeSensitive] of PH_PATTERNS) {
      eachMatch(re, masked, (m) => {
        if (out.length >= MAX_PER_DETECTOR) return false;
        if (m[0].includes(MASK_CHAR)) return;
        const line = lineAt(raw, m.index);
        if (!ok(m, masked, line)) return;
        if (codeSensitive && CODE_LINE.test(line)) return;
        out.push(mk('placeholder', 'PM_PLACEHOLDER', m.index, m[0], 'Placeholder',
          'This looks like a placeholder that was never filled in.', [], false));
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Plain language (opt in).
  const HEDGE_RE = /(?<![\p{L}'’])(?:I think|maybe|just|sort of|kind of|perhaps|possibly|I feel like|a bit|somewhat)(?![\p{L}'’])/giu;
  function detectPlain(masked, sentences, out) {
    for (const sen of sentences) {
      if (out.length >= MAX_PER_DETECTOR) break;
      const s = masked.slice(sen.start, sen.end);
      const words = [];
      eachMatch(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu, s, (m) => { words.push(m); });
      if (words.length > 40) {
        const a = words[0].index, b = words[2].index + words[2][0].length;
        out.push(mk('style', 'PM_LONG_SENTENCE', sen.start + a, s.slice(a, b), 'Clarity',
          `This sentence has ${words.length} words. Splitting it up can make it easier to read.`, [], false));
        continue;
      }
      const hedges = [];
      eachMatch(HEDGE_RE, s, (m) => { hedges.push(m); });
      if (hedges.length >= 3) {
        out.push(mk('style', 'PM_HEDGES', sen.start + hedges[0].index, hedges[0][0], 'Clarity',
          'Several hedging words in one sentence can make you sound unsure. Try keeping just one.', [], false));
      }
    }
  }

  // ---------------------------------------------------------------------------
  function resolveOverlaps(list) {
    list.sort((a, b) => (PRIORITY[a.type] - PRIORITY[b.type]) || a.offset - b.offset || b.length - a.length);
    const kept = [];
    for (const it of list) {
      const a = it.offset, b = it.offset + it.length;
      if (!kept.some((k) => a < k.offset + k.length && b > k.offset)) kept.push(it);
    }
    return kept.sort((a, b) => a.offset - b.offset);
  }

  PM.insightCheck = function (text, opts) {
    opts = opts || {};
    const raw = String(text || '').slice(0, MAX_TEXT);
    if (!raw.trim()) return [];
    const now = toDate(opts.now);
    const en = Object.assign({}, DEFAULT_ENABLED, opts.enabled || {});
    const masked = mask(raw);
    const sentences = (en.promise || en.plain) ? splitSentences(masked) : [];
    const all = [];
    const run = (fn) => {
      const out = [];
      try { fn(out); } catch (e) { /* a broken detector must never break typing */ }
      for (const it of out) all.push(it);
    };
    if (en.sensitive) run((out) => detectSensitive(raw, out));
    if (en.date) run((out) => detectDates(masked, now, out));
    if (en.relative) run((out) => detectRelative(masked, now, out));
    if (en.term) run((out) => detectTerms(masked, opts.kb, out));
    if (en.placeholder) run((out) => detectPlaceholders(raw, masked, out));
    if (en.promise) run((out) => detectPromises(raw, masked, sentences, now, out));
    if (en.plain) run((out) => detectPlain(masked, sentences, out));
    return resolveOverlaps(all);
  };

  // ---------------------------------------------------------------------------
  // Snippets: type a short code, press the trigger, get the text.
  PM.snippetAt = function (text, caret, snippets) {
    const t = String(text || '');
    if (!Array.isArray(snippets) || !snippets.length) return null;
    if (!(caret >= 0 && caret <= t.length)) return null;
    if (caret < t.length && !/\s/.test(t[caret])) return null;
    let start = caret;
    while (start > 0 && !/\s/.test(t[start - 1])) start--;
    const run = t.slice(start, caret);
    if (run.length < 2) return null;
    const key = run.toLowerCase();
    for (const s of snippets) {
      const code = String((s && s.code) || '').trim();
      if (code.length < 2 || /\s/.test(code)) continue;
      if (code.toLowerCase() === key) return { start, end: caret, snippet: s };
    }
    return null;
  };

  PM.expandSnippet = function (snippet, now) {
    const d = toDate(now);
    const h = d.getHours();
    const time = `${h % 12 || 12}:${pad2(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
    const date = `${MON_T[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
    return String((snippet && snippet.text) || '')
      .replace(/\{date\}/g, date).replace(/\{time\}/g, time).replace(/\{day\}/g, WD_T[d.getDay()]);
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
