/*
 * Dictionary spelling for the built-in engine.
 *
 * The word list (dict/words.txt, from SCOWL; see dict/COPYRIGHT) is loaded only in the
 * background worker, never into web pages. The page sends the words it does not
 * already know; the worker answers with whether each is a word and, if not, the
 * closest words.
 *
 * Page side:   PM.withDictionary(text, issues) -> Promise<issues>
 * Worker side: PM.spellLoad(fileText), PM.spellLookup(words) -> { word: result }
 *   result = { known: true } | { known: false, reps: [string], sure: boolean }
 */
(function (root) {
  const PM = (root.AthenaWriter = root.AthenaWriter || {});

  // ---------------------------------------------------------------------------
  // Worker side

  let dict = null; // Map: word -> level (10 is the most common, 60 the rarest)
  let byStart = null; // Map: first two letters (lowercase) -> [words]

  PM.spellLoad = function (fileText) {
    dict = new Map();
    byStart = new Map();
    let level = 60;
    for (const line of String(fileText || '').split('\n')) {
      if (!line) continue;
      if (line[0] === '#') continue;
      if (line[0] === '@') {
        level = parseInt(line.slice(1), 10) || 60;
        continue;
      }
      if (!dict.has(line)) dict.set(line, level);
      const k = line.slice(0, 2).toLowerCase();
      if (!byStart.has(k)) byStart.set(k, []);
      byStart.get(k).push(line);
    }
    return dict.size;
  };
  PM.spellReady = () => !!dict;

  const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

  // The level of a word as written, or of its lowercase form (a word that starts a sentence).
  function levelOf(w) {
    if (dict.has(w)) return dict.get(w);
    const lower = w.toLowerCase();
    if (lower !== w && dict.has(lower)) return dict.get(lower);
    return 0;
  }
  function known(w) {
    if (levelOf(w)) return true;
    const plain = w.replace(/\u2019/g, "'");
    if (plain !== w && levelOf(plain)) return true;
    // Possessives and plural possessives: "Sam's", "teams'".
    const m = /^(.+?)(?:'s|s')$/i.exec(plain);
    if (m && levelOf(m[1])) return true;
    // Hyphenated words: each part is a word.
    if (plain.includes('-')) return plain.split('-').every((p) => p && (levelOf(p) || /^\d+$/.test(p)));
    return false;
  }

  function edits1(w) {
    const out = new Set();
    for (let i = 0; i <= w.length; i++) {
      const a = w.slice(0, i), b = w.slice(i);
      if (b) out.add(a + b.slice(1)); // delete
      if (b.length > 1) out.add(a + b[1] + b[0] + b.slice(2)); // swap
      for (const c of LETTERS) {
        if (b) out.add(a + c + b.slice(1)); // replace
        out.add(a + c + b); // insert
      }
    }
    out.delete(w);
    return out;
  }

  const cost = (a, b) => (PM.editCost ? PM.editCost(a, b) : Math.abs(a.length - b.length) + 1);

  function suggest(word) {
    const lower = word.toLowerCase().replace(/\u2019/g, "'");
    const found = new Map(); // candidate -> score
    const add = (c, extra) => {
      const lv = dict.get(c);
      if (!lv) return;
      // Closer spellings first; among equals, the more common word.
      const k = cost(lower, c);
      const score = k + (lv - 10) / 50 + (extra || 0);
      if (!found.has(c) || found.get(c).score > score) found.set(c, { score, k, lv });
    };
    // Stretched words: "hiii" -> "hi", "sooo" -> "so", "pleaseee" -> "please".
    if (/(\p{L})\1\1/u.test(lower)) {
      for (const n of [1, 2]) add(lower.replace(/(\p{L})\1{2,}/gu, (m, c) => c.repeat(n)), -1);
      if (found.size) return finish(word, found, true);
    }
    const e1 = edits1(lower);
    for (const c of e1) add(c);
    // Two words run together: "inwant" -> "in want".
    for (let i = 1; i < lower.length; i++) {
      const a = lower.slice(0, i), b = lower.slice(i);
      const la = dict.get(a), lb = dict.get(b);
      if (la && lb && la <= 35 && lb <= 35 && (a.length > 1 || a === 'a' || a === 'i')) {
        const both = a + ' ' + b;
        const score = 1 + (Math.max(la, lb) - 10) / 50;
        if (!found.has(both)) found.set(both, { score, k: 1, lv: Math.max(la, lb) });
      }
    }
    if (!found.size && lower.length >= 4 && lower.length <= 14) {
      for (const c of e1) for (const d of edits1(c)) add(d, 0.2);
    }
    if (found.size < 3 && lower.length >= 4) {
      // Further off: words that start the same way and are about as long.
      for (const c of byStart.get(lower.slice(0, 2)) || []) {
        if (c !== c.toLowerCase() || Math.abs(c.length - lower.length) > 3 || dict.get(c) > 50) continue;
        const k = cost(lower, c);
        if (k <= Math.max(2.5, lower.length * 0.45)) add(c, 0.4);
      }
    }
    return finish(word, found, false);
  }

  function finish(word, found, stretched) {
    const ranked = [...found.entries()].sort((a, b) => a[1].score - b[1].score);
    const reps = ranked.slice(0, 4).map(([c]) => (PM.matchCase ? PM.matchCase(word, c) : c));
    // Sure only when one spelling is clearly the best: a stretched word, or about one edit
    // away with every other candidate clearly further off or much rarer.
    const best = ranked[0], second = ranked[1];
    // The fix must also be a common word: a rare word one letter away ("somethings" for
    // "somwethings", when "sometimes" was meant) is a guess.
    const sure = !!best && (stretched || (best[1].k <= 1.05 && best[1].lv <= 20 && (!second || second[1].score - best[1].score >= 0.35)));
    return { known: false, reps, sure };
  }

  PM.spellLookup = function (words) {
    const out = {};
    if (!dict) return out;
    for (const w of (Array.isArray(words) ? words : []).slice(0, 300)) {
      if (typeof w !== 'string' || !w || w.length > 40) continue;
      try {
        out[w] = known(w) ? { known: true } : suggest(w);
      } catch (e) {
        out[w] = { known: true }; // when in doubt, say nothing
      }
    }
    return out;
  };

  // ---------------------------------------------------------------------------
  // Page side

  const cache = new Map(); // word -> result
  const WORD_RE = /[\p{L}][\p{L}'\u2019-]*[\p{L}]|[\p{L}]/gu;

  // Words worth looking up: not names, acronyms or mixed-case product names, not next to
  // digits or inside addresses and code, and not the word still being typed at the end.
  function candidates(text) {
    const t = PM.maskText ? PM.maskText(text) : text;
    const out = [];
    WORD_RE.lastIndex = 0;
    let m;
    while ((m = WORD_RE.exec(t))) {
      const w = m[0].replace(/['\u2019-]+$/, '');
      const at = m.index, end = at + w.length;
      if (w.length < 2 || w.length > 30) continue;
      const before = t[at - 1] || '', after = t[end] || '';
      if (/[\d_\uE000/\\@#]/.test(before)) continue;
      if (/[\d_\uE000/\\@]/.test(after) || (after === '.' && /\p{L}/u.test(t[end + 1] || ''))) continue;
      if (end >= t.length) continue; // still being typed
      if (w === w.toUpperCase()) continue; // acronyms
      if (/\p{Lu}/u.test(w.slice(1))) continue; // iPhone, McDonald
      if (/^\p{Lu}/u.test(w)) {
        // Capitalized: check it only at the start of a sentence (elsewhere it may be a name).
        const lead = t.slice(Math.max(0, at - 3), at);
        if (at > 0 && !/(?:^|[.!?]["'\u201d)]?\s+|\n\s*)$/.test(lead) && !/^\s*$/.test(t.slice(0, at))) continue;
      }
      out.push({ w, at, end });
    }
    return out;
  }

  const overlaps = (a, b) => a.offset < b.at + (b.end - b.at) && b.at < a.offset + a.length;
  const capsOnly = (i, word) => (i.replacements || []).length === 1 && i.replacements[0].toLowerCase() === word.toLowerCase();

  PM.withDictionary = async function (text, issues, opts) {
    const list = Array.isArray(issues) ? issues.slice() : [];
    try {
      const o = opts || {};
      const ignored = new Set((o.ignoredWords || []).map((x) => String(x).toLowerCase()));
      // Words of the Knowledge Base (terms, other names, wording to avoid) belong to it.
      for (const k of o.kb || []) {
        for (const phrase of [k && k.term, ...((k && k.aliases) || []), ...((k && k.avoid) || [])]) {
          for (const w of String(phrase || '').toLowerCase().match(/[\p{L}][\p{L}'\u2019-]*/gu) || []) ignored.add(w);
        }
      }
      const words = candidates(String(text || '')).filter((c) => !ignored.has(c.w.toLowerCase()));
      if (!words.length) return list;
      const ask = [...new Set(words.map((c) => c.w))].filter((w) => !cache.has(w));
      if (ask.length) {
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return list;
        const res = await chrome.runtime.sendMessage({ type: 'pm-spell', words: ask });
        if (!res || !res.ok) return list;
        for (const w of ask) if (res.results[w]) cache.set(w, res.results[w]);
        if (cache.size > 5000) cache.clear();
      }
      for (const c of words) {
        const r = cache.get(c.w);
        if (!r || r.known) continue;
        let reps = r.reps || [];
        let sure = !!r.sure;
        // An unknown capitalized word that starts a sentence is often a name ("Priya said..."):
        // only a clear misspelling ("Thnaks") is pointed out there.
        if ((/^\p{Lu}/u.test(c.w) || o.upgradeOnly) && !sure) continue;
        // A capital-letter fix on the same word ("hiii" -> "Hiii") becomes part of this one ("Hi"),
        // and another engine's unsure guess on exactly this word gives way to a sure fix.
        const capAt = list.findIndex((i) => i.offset === c.at && i.length === c.w.length && capsOnly(i, c.w));
        const guessAt = list.findIndex((i) => i.offset === c.at && i.length === c.w.length && i.type === 'spelling' &&
          !String(i.ruleId || '').startsWith('PM_') && !(PM.rankFixes && PM.rankFixes(i).confident));
        const replaced = [capAt, sure && reps.length ? guessAt : -1].filter((x) => x >= 0);
        if (o.upgradeOnly && !(sure && guessAt >= 0)) continue;
        const rest = list.filter((_, x) => !replaced.includes(x));
        if (rest.some((i) => overlaps(i, c))) continue; // something else already covers it
        if (capAt >= 0) {
          const cap = list[capAt].replacements[0];
          reps = reps.map((x) => (PM.matchCase ? PM.matchCase(cap, x) : x));
        }
        list.length = 0;
        list.push(...rest);
        list.push({
          offset: c.at, length: c.w.length,
          message: reps.length ? `\u201c${c.w}\u201d is not in the dictionary.` : `\u201c${c.w}\u201d is not in the dictionary. Add it if it is spelled the way you want.`,
          shortMessage: 'Spelling', replacements: reps, type: 'spelling', ruleId: 'PM_SPELL_DICT', source: 'local',
          autoFix: sure && reps.length > 0,
        });
      }
      list.sort((a, b) => a.offset - b.offset);
    } catch (e) { /* the dictionary must never break a check */ }
    return list;
  };
  PM.spellCandidates = candidates;
})(globalThis);
