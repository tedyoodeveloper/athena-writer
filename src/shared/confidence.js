/*
 * Fix confidence: decides which suggestions are safe to apply without asking.
 *
 *   PM.editCost(from, to)          -> weighted Damerau-Levenshtein distance
 *   PM.rankFixes(issue)            -> { replacements, confident }
 *   PM.mergeLocal(primary, local)  -> primary + non-overlapping local issues
 *
 * Built-in (PM_*) rules are curated and always confident. Engine suggestions
 * (LanguageTool) are ranked by how cheap a typo they would be, and are only
 * confident when the best one is close to what was typed and clearly ahead of
 * the runner-up. Everything else stays underlined for the person to choose.
 */
(function (root) {
  const PM = (root.AthenaWriter = root.AthenaWriter || {});

  const MAX_RANKED = 8;
  const MIN_GAP = 0.15;
  const COST = {
    edit: 1, // insert, delete, substitute
    transpose: 0.8, // adjacent swap (teh -> the)
    apostrophe: 0.2, // dont -> don't
    doubled: 0.6, // begining -> beginning
    nonAscii: 1, // nee -> née: added once when an ASCII word gains an accent
    sameLetters: 0.2, // only spacing / punctuation around the same words changes
  };

  const APOS = new Set(["'", '\u2019', '\u2018']);
  const isLetter = (c) => /\p{L}/u.test(c);
  const lowerChars = (s) => Array.from(String(s == null ? '' : s)).map((c) => c.toLowerCase());

  // Words (letters/digits, apostrophes dropped) in order. Two strings with the
  // same list differ only in spacing or punctuation around the same words.
  const wordList = (s) =>
    String(s == null ? '' : s)
      .toLowerCase()
      .replace(/['\u2019\u2018]/g, '')
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
      .join(' ');

  const hasNonAsciiLetter = (s) => Array.from(s).some((c) => c.charCodeAt(0) > 127 && isLetter(c));
  const isAscii = (s) => !/[^\x00-\x7F]/.test(s);

  // Cost of inserting (or deleting) chars[k] within its own string.
  function gapCost(chars, k) {
    const c = chars[k];
    if (APOS.has(c)) return COST.apostrophe;
    if (isLetter(c) && (chars[k - 1] === c || chars[k + 1] === c)) return COST.doubled;
    return COST.edit;
  }

  function subCost(a, b) {
    if (a === b) return 0;
    if (APOS.has(a) && APOS.has(b)) return COST.apostrophe;
    return COST.edit;
  }

  PM.editCost = function (from, to) {
    const src = String(from == null ? '' : from);
    const dst = String(to == null ? '' : to);
    const a = lowerChars(src);
    const b = lowerChars(dst);
    const n = a.length;
    const m = b.length;
    // Optimal string alignment (restricted Damerau-Levenshtein) with weights.
    const d = [];
    for (let i = 0; i <= n; i++) d.push(new Array(m + 1).fill(0));
    for (let i = 1; i <= n; i++) d[i][0] = d[i - 1][0] + gapCost(a, i - 1);
    for (let j = 1; j <= m; j++) d[0][j] = d[0][j - 1] + gapCost(b, j - 1);
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        let v = Math.min(
          d[i - 1][j] + gapCost(a, i - 1),
          d[i][j - 1] + gapCost(b, j - 1),
          d[i - 1][j - 1] + subCost(a[i - 1], b[j - 1])
        );
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] && a[i - 1] !== a[i - 2]) {
          v = Math.min(v, d[i - 2][j - 2] + COST.transpose);
        }
        d[i][j] = v;
      }
    }
    let cost = d[n][m];
    if (wordList(src) === wordList(dst)) cost = Math.min(cost, COST.sameLetters);
    if (isAscii(src) && hasNonAsciiLetter(dst)) cost += COST.nonAscii;
    return Math.round(cost * 1000) / 1000;
  };

  const isSpelling = (type) => type === 'spelling' || type === 'misspelling';

  PM.rankFixes = function (issue) {
    const list = issue && Array.isArray(issue.replacements) ? issue.replacements.slice() : [];
    if (!list.length) return { replacements: [], confident: false };
    if (issue.autoFix === false) return { replacements: list, confident: false };
    if (issue.source === 'insight') return { replacements: list, confident: issue.autoFix === true };
    if (issue.source === 'claude') return { replacements: list, confident: true };
    if (issue.source === 'style') return { replacements: list, confident: issue.autoFix === true };
    if (typeof issue.ruleId === 'string' && issue.ruleId.startsWith('PM_')) {
      return { replacements: list, confident: true };
    }

    const orig = String(issue.text == null ? '' : issue.text);
    const ranked = list.slice(0, MAX_RANKED).map((r, i) => ({ r, i, cost: PM.editCost(orig, r) }));
    const rest = list.slice(MAX_RANKED);
    const singleWord = orig.trim() !== '' && !/\s/.test(orig);
    if (singleWord) ranked.sort((x, y) => x.cost - y.cost || x.i - y.i);
    const replacements = ranked.map((x) => x.r).concat(rest);

    // A lowercase word "fixed" to the same letters in capitals is an acronym guess
    // ("im" -> "IM" when "I'm" was meant): never sure.
    const top = String(replacements[0]);
    if (singleWord && /^\p{Ll}+$/u.test(orig) && top.length > 1 && top === top.toUpperCase() && top.toLowerCase() === orig) {
      return { replacements, confident: false };
    }
    const limit = Array.from(orig).length >= 8 ? 1.3 : 1;
    if (list.length === 1) {
      const confident = isSpelling(issue.type) ? ranked[0].cost <= limit : true;
      return { replacements, confident };
    }
    const costs = ranked.map((x) => x.cost).sort((x, y) => x - y);
    const best = costs[0];
    const second = costs[1];
    // The fix that would be applied (the first) must itself be the best one;
    // for multi-word text, which is never reordered, it may not be.
    const confident = ranked[0].cost === best && best <= limit && second - best >= MIN_GAP;
    return { replacements, confident };
  };

  PM.mergeLocal = function (primary, local) {
    const prim = Array.isArray(primary) ? primary.slice() : [];
    const spans = prim.map((p) => [p.offset, p.offset + p.length]);
    const keep = (Array.isArray(local) ? local : []).filter((l) => {
      const s = l.offset;
      const e = l.offset + l.length;
      // Overlapping or sharing a boundary with any primary issue drops it.
      return !spans.some(([ps, pe]) => s <= pe && e >= ps);
    });
    return prim.concat(keep).sort((x, y) => x.offset - y.offset);
  };
})(globalThis);
