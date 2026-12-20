/*
 * Knowledge Base matching.
 *
 *   const matcher = PM.kbCompile(entries);
 *   PM.kbFind(matcher, text) -> [{ kind: 'kb', offset, length, text, entry, ruleId }]
 *
 * Terms and aliases match as whole words (Unicode-aware), case-insensitively
 * unless the entry has matchCase. When terms overlap, the longest wins.
 */
(function (root) {
  const PM = (root.AthenaWriter = root.AthenaWriter || {});
  const MAX_MATCHES = 500;
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  PM.kbCompile = function (entries) {
    const variants = [];
    for (const entry of entries || []) {
      if (!entry || !entry.term) continue;
      for (const t of [entry.term, ...(entry.aliases || [])]) {
        const s = String(t || '').trim();
        if (s.length >= 2) variants.push({ s, entry });
      }
    }
    if (!variants.length) return null;
    variants.sort((a, b) => b.s.length - a.s.length);
    const lookup = new Map();
    for (const v of variants) {
      const key = v.s.toLowerCase();
      if (!lookup.has(key)) lookup.set(key, []);
      lookup.get(key).push(v);
    }
    const alternation = [...new Set(variants.map((v) => escapeRe(v.s)))].join('|');
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternation})(?![\\p{L}\\p{N}_])`, 'giu');
    return { re, lookup };
  };

  PM.kbFind = function (matcher, text) {
    if (!matcher || !text) return [];
    const out = [];
    const re = matcher.re;
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) && out.length < MAX_MATCHES) {
      if (!m[0]) { re.lastIndex++; continue; }
      const candidates = matcher.lookup.get(m[0].toLowerCase()) || [];
      const v = candidates.find((c) => !c.entry.matchCase || c.s === m[0]);
      if (v) {
        out.push({
          kind: 'kb', offset: m.index, length: m[0].length, text: m[0],
          entry: v.entry, ruleId: 'KB:' + v.entry.id,
        });
      }
    }
    return out;
  };

  // Lowercased set of every term and alias, so spelling checks can skip them.
  PM.kbWords = function (entries) {
    const set = new Set();
    for (const e of entries || []) {
      for (const t of [e.term, ...(e.aliases || [])]) {
        const s = String(t || '').trim().toLowerCase();
        if (s) set.add(s);
      }
    }
    return set;
  };
})(globalThis);
