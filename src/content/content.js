/*
 * Content script entry point: finds the text field you're typing in, checks
 * its text (debounced), finds Knowledge Base terms, keeps the overlay in sync,
 * and handles "accept all": the keyboard shortcut and the InstaFix bubble
 * (pause typing, then press Tab).
 */
(function () {
  const PM = globalThis.AthenaWriter;
  if (!PM || PM.contentLoaded) return;
  PM.contentLoaded = true;
  // Google Docs keeps a hidden box in a tiny frame to take the keys typed in a
  // document. It mirrors whatever is selected, so it is not a box to check: the
  // document itself is handled from the page above (gdocs.js).
  try {
    if (window !== window.top && window.frameElement && window.frameElement.classList.contains('docs-texteventtarget-iframe')) return;
  } catch (e) { /* a frame from elsewhere: carry on as usual */ }
  const ui = PM.ui;

  // Fields that opt out the same way they opt out of other writing assistants.
  const OPT_OUT =
    '[data-athena-writer="false"],[data-gramm="false"],[data-gramm_editor="false"],[data-enable-grammarly="false"]';
  const CODE_EDITORS = '.cm-editor,.CodeMirror,.monaco-editor,.ace_editor';
  const SKIP_AUTOCOMPLETE =
    /(user|mail|cc-|one-time|tel|postal|address|name|bday|country|url|password)/i;
  const LT_MAX_CHARS = 20000;
  const QUICK_FIX_IDLE_MS = 1500; // pause after typing before the InstaFix bubble appears
  const MODIFIER_KEYS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'CapsLock', 'Fn']);
  const CLAUDE_IDLE_MS = 500; // after the quick check lands, before the text goes to Claude
  const CLAUDE_RETRY_MS = 60000; // wait after a failed Claude check
  // Failures that only a change in settings can fix: stop asking until then.
  const CLAUDE_STOP_CODES = new Set(['not-connected', 'auth', 'billing', 'permission', 'bad-url', 'not-found']);

  // The debug log (off unless switched on in Settings). Logging must never break a check.
  const dlog = (kind, text, data) => {
    try { if (PM.debug) PM.debug.log(kind, text, data); } catch (e) { /* ignore */ }
  };
  const debugOn = () => !!(PM.debug && PM.debug.enabled());
  try { if (PM.debug) PM.debug.catchErrors(); } catch (e) { /* ignore */ }
  // One suggestion, as the log records it: what was flagged, why, and the words around it.
  function describeIssue(i, text) {
    const flagged = i.text != null ? i.text : String(text || '').substr(i.offset, i.length);
    const clip = (v, n) => (PM.debug ? PM.debug.clip(v, n) : String(v).slice(0, n));
    return {
      rule: i.ruleId, type: i.type, source: i.source || (String(i.ruleId || '').startsWith('LT:') ? 'languagetool' : 'built-in'),
      title: i.shortMessage || '', message: clip(i.message || '', 200),
      flagged: clip(flagged, 120), suggestions: (i.replacements || []).slice(0, 3).map((r) => clip(r, 120)),
      sureFix: fixable(i),
      context: PM.debug && text ? PM.debug.around(text, i.offset, i.length) : '',
    };
  }
  const engineState = () => ({
    engine: settings.engine, claudeCheck: !!settings.claudeCheck, claudeConnected: !!claude.connected, claudeProblem: claude.problem || '',
    writingPrefs: settings.writingPrefsEnabled !== false, formality: settings.writingFormality, prefsChanged: settings.writingPrefs || {},
  });

  let settings = { ...PM.DEFAULTS };
  let ready = false;
  let session = null;
  let kbEntries = [];
  let kbMatcher = null;
  let kbWordSet = new Set();
  let snippets = [];
  const siteHost = location.hostname;
  // The Claude check: a slower second pass that reads whole sentences. State for
  // the connection is shared by every box on the page.
  const claude = { until: 0, problem: '', connected: false };
  const askClaudeStatus = () => {
    try {
      chrome.runtime.sendMessage({ type: 'pm-ai-status' }).then((r) => {
        claude.connected = !!(r && r.connected);
        ui.scheduleRender();
      }, () => {});
    } catch (e) { /* extension reloaded */ }
  };
  // Other writing help on the page (Gemini in Gmail, anything the person picked)
  // is hidden only while Athena Writer is on for this site.
  const syncQuiet = () => {
    if (!PM.quiet || !PM.quiet.sync) return;
    const picked = ((settings.hiddenElements || {})[PM.siteKey(siteHost)] || []).map((x) => x && x.selector).filter(Boolean);
    PM.quiet.sync({
      active: ready && isActive(),
      hideGemini: !!settings.hideGemini && /(^|\.)mail\.google\.com$/.test(siteHost),
      selectors: picked,
      field: session ? session.el : null,
    });
  };
  const claudeOn = () => !!settings.claudeCheck;
  const claudeReset = () => { claude.until = 0; claude.problem = ''; };

  PM.getSettings = () => settings;
  const isActive = () => settings.enabled && !PM.isSiteDisabled(settings, siteHost);
  PM.isActiveHere = isActive;
  const alive = () => {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  };
  const issueKey = (i) => i.ruleId + '|' + (i.action && i.action.text ? i.action.text : i.text);
  // Only fixes that are safe to apply without looking go into "fix all".
  const fixable = (i) => !!(i.replacements && i.replacements.length && i.autoFix !== false);
  const overlaps = (a, b) => a.offset < b.offset + b.length && b.offset < a.offset + a.length;
  const undoKeys = () => (PM.isMac ? '⌘Z' : 'Ctrl+Z');

  // End of the sentence the caret is in: the next . ! ? (plus closing quotes)
  // or line break, else the end of the text; trailing spaces don't count.
  function sentenceEnd(text, caret) {
    const re = /[.!?…]+["'”’)\]]*(?=\s|$)|\n/g;
    re.lastIndex = Math.max(0, caret);
    const m = re.exec(text);
    let end = m ? (m[0] === '\n' ? m.index : m.index + m[0].length) : text.length;
    while (end > 0 && /\s/.test(text[end - 1])) end--;
    return end;
  }
  PM.sentenceEnd = sentenceEnd;

  // Keep underlines in place while typing: drop issues touched by the edit and
  // shift the ones after it, until the next check comes back.
  function shiftIssues(issues, before, after) {
    if (!issues.length) return issues;
    const min = Math.min(before.length, after.length);
    let p = 0;
    while (p < min && before.charCodeAt(p) === after.charCodeAt(p)) p++;
    let s = 0;
    while (s < min - p && before.charCodeAt(before.length - 1 - s) === after.charCodeAt(after.length - 1 - s)) s++;
    const oldEnd = before.length - s;
    const delta = after.length - before.length;
    const out = [];
    for (const i of issues) {
      if (i.offset + i.length < p) out.push(i);
      else if (i.offset > oldEnd) out.push({ ...i, offset: i.offset + delta });
    }
    return out;
  }

  function setKnowledgeBase(entries) {
    kbEntries = Array.isArray(entries) ? entries : [];
    kbMatcher = PM.kbCompile(kbEntries);
    kbWordSet = PM.kbWords(kbEntries);
    syncReading();
  }

  // The on-device checks beyond grammar: promises, team style, sensitive
  // information, dates and placeholders (src/shared/insights.js).
  function insightOptions() {
    return {
      kb: settings.checkTeamStyle ? kbEntries : [],
      enabled: {
        promise: !!settings.checkPromises && settings.notesEnabled !== false,
        term: !!settings.checkTeamStyle,
        sensitive: !!settings.checkSensitive,
        date: !!settings.checkDates,
        relative: !!settings.checkRelativeDates,
        placeholder: !!settings.checkPlaceholders,
        plain: !!settings.checkPlainLanguage,
      },
    };
  }

  // Writing preferences checked on this device. A grammar or spelling issue on the
  // same words wins, and a preference that is switched off silences the matching
  // built-in rule too.
  function withStyle(raw, text, claudeRead) {
    if (!PM.styleCheck || !PM.styleOn) return raw;
    let base = raw;
    if (settings.writingPrefsEnabled !== false && !PM.styleOn('capSentences', settings)) {
      base = base.filter((r) => r.ruleId !== 'PM_SENTENCE_CAPITAL' && r.ruleId !== 'LT:UPPERCASE_SENTENCE_START');
    }
    let extra = [];
    try {
      extra = PM.styleCheck(text, settings);
    } catch (e) {
      extra = [];
    }
    // Once Claude has read the text, a pattern's guess it did not confirm is dropped.
    if (claudeRead) extra = extra.filter((i) => !i.heuristic);
    if (!extra.length) return base;
    // A capital-letter fix on a word that is also misspelled ("hiii" -> "Hiii") joins the
    // spelling fix ("Hi") instead of being dropped.
    base = base.map((r) => {
      if (r.type !== 'spelling' || !(r.replacements || []).length || !PM.matchCase) return r;
      const cap = extra.find((i) => i.offset === r.offset && i.length === r.length && (i.replacements || []).length === 1 &&
        i.replacements[0] !== text.substr(r.offset, r.length) && i.replacements[0].toLowerCase() === text.substr(r.offset, r.length).toLowerCase());
      return cap ? { ...r, replacements: r.replacements.map((x) => PM.matchCase(cap.replacements[0], x)) } : r;
    });
    return base.concat(extra.filter((i) => !base.some((r) => overlaps(r, i))));
  }

  // Grammar issues win where they overlap an insight, except that nothing may
  // sit on top of a secret (a "misspelled" API key is noise).
  function withInsights(raw, text) {
    let extra = [];
    try {
      extra = PM.insightCheck ? PM.insightCheck(text, insightOptions()) : [];
    } catch (e) {
      extra = [];
    }
    if (!extra.length) return raw;
    const secrets = extra.filter((i) => i.type === 'sensitive');
    const base = raw.filter((r) => !secrets.some((x) => overlaps(r, x)));
    return base.concat(extra.filter((i) => i.type === 'sensitive' || !base.some((r) => overlaps(r, i))));
  }

  // Reading mode marks Knowledge Base terms in page text you are reading.
  function syncReading() {
    if (!PM.reading) return;
    const on = !!(settings.enabled && settings.kbEnabled && settings.kbReading && kbMatcher && isActive());
    PM.reading.refresh({ enabled: on, matcher: on ? kbMatcher : null });
  }

  class FieldSession {
    constructor(el) {
      this.el = el;
      this.isCE = el.tagName !== 'TEXTAREA' && el.tagName !== 'INPUT';
      this.adapter = this.isCE ? new PM.CEAdapter(el) : new PM.TextFieldAdapter(el);
      this.text = '';
      this.issues = [];
      this.kbMatches = [];
      this.hiddenKb = new Set();
      this.itemsCache = null;
      this.raw = null;
      this.rawText = null;
      this.ignored = new Set();
      this.seq = 0;
      this.timer = 0;
      this.status = '';
      this.base = null; // engine issues before Claude's are merged in
      this.ai = []; // Claude's issues, kept in place while typing
      this.aiText = null; // the text Claude last read in full
      this.aiEnd = 0;
      this.aiTimer = 0;
      this.aiSeq = 0;
      this.aiPending = false;
      this.geomKey = '';
      this.qfTimer = 0;
      this.qfWanted = false;
      this.applying = false;
      this.onInput = () => {
        this.update();
        if (!this.applying) this.typed();
      };
      this.onBlur = (e) => {
        clearTimeout(this.qfTimer);
        this.qfWanted = false;
        ui.hideInstaFix();
        // Focus moved to something else on the page: stop listening. (A window
        // losing focus, such as the microphone prompt, has no relatedTarget.)
        if (e && e.relatedTarget && dictating && dictating.session === this) stopDictation('blur');
      };
      el.addEventListener('focusout', this.onBlur);
      this.onScroll = () => ui.scheduleRender();
      el.addEventListener('input', this.onInput);
      el.addEventListener('scroll', this.onScroll, { passive: true });
      if (typeof ResizeObserver === 'function') {
        this.ro = new ResizeObserver(() => {
          this.adapter.invalidateLayout();
          ui.scheduleRender();
        });
        this.ro.observe(el);
      }
      // Catches programmatic edits and layout moves that fire no events.
      this.poll = setInterval(() => this.tick(), 700);
      ui.setSession(this);
      this.update(true);
    }

    // Everything the overlay draws: grammar issues plus Knowledge Base matches.
    items() {
      const c = this.itemsCache;
      if (c && c.issues === this.issues && c.kb === this.kbMatches) return c.items;
      const items = this.kbMatches.length ? this.issues.concat(this.kbMatches) : this.issues;
      this.itemsCache = { issues: this.issues, kb: this.kbMatches, items };
      return items;
    }

    refreshKb() {
      this.kbMatches = settings.kbEnabled
        ? PM.kbFind(kbMatcher, this.text).filter((m) => !this.hiddenKb.has(m.entry.id))
        : [];
    }

    update(immediate) {
      if (this.destroyed) return false;
      const next = this.adapter.readText();
      if (next === this.text) return false;
      this.issues = shiftIssues(this.issues, this.text, next);
      if (this.ai.length) this.ai = shiftIssues(this.ai, this.text, next);
      this.text = next;
      this.refreshKb(); // cheap, so it runs on every keystroke
      this.adapter.invalidateLayout();
      ui.hideCard();
      ui.hideInstaFix();
      ui.scheduleRender();
      this.scheduleCheck(immediate ? 0 : undefined);
      return true;
    }

    // The user typed: (re)start the pause timer for the InstaFix bubble.
    typed() {
      clearTimeout(this.qfTimer);
      this.qfWanted = false;
      if (this.maybeSnippet()) return;
      if (!settings.instaFixBubble) return;
      this.qfTimer = setTimeout(() => this.maybeInstaFix(), QUICK_FIX_IDLE_MS);
    }

    // A snippet code was just typed: offer to expand it with Tab.
    maybeSnippet() {
      if (!settings.snippetsEnabled || !snippets.length || !PM.snippetAt) return false;
      this.adapter.readText();
      const caret = this.adapter.caretOffset();
      if (caret == null) return false;
      const hit = PM.snippetAt(this.text, caret, snippets);
      if (!hit) return false;
      return ui.showInstaFix({
        offset: caret,
        label: `Insert “${hit.snippet.code}”`,
        kind: 'snippet',
        onAccept: () => this.insertSnippet(hit),
      });
    }

    insertSnippet(hit) {
      const text = this.adapter.readText();
      if (text.slice(hit.start, hit.end).toLowerCase() !== String(hit.snippet.code).toLowerCase()) return;
      this.applying = true;
      try {
        this.adapter.replace(hit.start, hit.end, PM.expandSnippet(hit.snippet, new Date()));
      } finally {
        this.applying = false;
      }
      this.update();
    }

    // Show the bubble if there is something to fix and nothing else is open.
    maybeInstaFix() {
      this.qfWanted = false;
      if (this.destroyed || !settings.instaFixBubble || !isActive()) return false;
      if (this.rawText !== this.text || this.aiPending) {
        this.qfWanted = true; // check still running; try again when it lands
        return false;
      }
      const a = deepActive();
      if (!a || (a !== this.el && !this.el.contains(a))) return false;
      if (ui.isCardOpen()) return false;
      const count = this.fixableCount();
      if (!count) return false;
      this.adapter.readText(); // fresh text-node map for rich editors
      const caret = this.adapter.caretOffset();
      if (caret == null) return false; // text selected: leave the selection tools alone
      const total = count + this.reviewCount();
      return ui.showInstaFix({
        offset: sentenceEnd(this.text, caret),
        count,
        label: total > count ? `Fix ${count} of ${total} issues?` : '',
        onAccept: () => this.acceptAll(),
      });
    }

    tick() {
      if (this.destroyed) return;
      if (!this.el.isConnected) {
        endSession();
        return;
      }
      this.update();
      const r = this.el.getBoundingClientRect();
      const key = [r.left, r.top, r.width, r.height, this.el.scrollTop, this.el.scrollLeft].join(',');
      if (key !== this.geomKey || this.isCE) {
        this.geomKey = key;
        ui.scheduleRender();
      }
    }

    scheduleCheck(delay) {
      clearTimeout(this.timer);
      if (delay === undefined) delay = settings.engine === 'languagetool' ? 1000 : 300;
      this.timer = setTimeout(() => this.runCheck(), delay);
    }

    async runCheck() {
      if (this.destroyed) return;
      const text = this.text;
      const seq = ++this.seq;
      let raw = null;
      let status = '';
      if (!text.trim()) {
        raw = [];
      } else if (settings.engine === 'languagetool') {
        if (text.length > LT_MAX_CHARS) {
          status = 'Text too long for LanguageTool; using built-in rules';
        } else if (!alive()) {
          status = 'Athena Writer was updated; reload the page';
        } else {
          try {
            const res = await chrome.runtime.sendMessage({ type: 'pm-lt-check', text });
            if (res && Array.isArray(res.issues)) {
              raw = res.issues;
              // LanguageTool misses a few basics (a lowercase "i", for one) that the
              // built-in English rules catch, so those fill the gaps.
              if (PM.mergeLocal && (!res.language || /^en/i.test(res.language))) {
                raw = PM.mergeLocal(raw, PM.localCheck(text));
                raw = await withDictionary(text, raw, true);
              }
            }
            else if (res && res.error === 'rate-limited') status = 'LanguageTool limit reached; using built-in rules';
            else status = 'LanguageTool unavailable; using built-in rules';
          } catch (e) {
            status = 'LanguageTool unavailable; using built-in rules';
          }
        }
      }
      if (raw === null) raw = await withDictionary(text, PM.localCheck(text));
      if (this.destroyed || seq !== this.seq || text !== this.text) return;
      this.status = status;
      this.base = raw;
      this.raw = this.compose(raw, text);
      this.rawText = text;
      this.issues = this.filter(this.raw, text);
      this.scheduleClaude();
      ui.scheduleRender();
      if (this.qfWanted) this.maybeInstaFix();
      this.logSoon();
    }

    // One log line for each settled state of the box, not one for every keystroke.
    logSoon() {
      if (!debugOn()) return;
      clearTimeout(this.logTimer);
      this.logTimer = setTimeout(() => {
        if (this.destroyed || !debugOn() || this.rawText !== this.text) return;
        const sig = this.text.length + '|' + this.issues.map((i) => i.ruleId + '@' + i.offset).join(',');
        if (sig === this.logSig) return;
        this.logSig = sig;
        const n = this.issues.length;
        dlog('check', `Checked ${this.text.length} characters: ${n} suggestion${n === 1 ? '' : 's'}`, {
          box: this.isCE ? 'rich text' : this.el.tagName.toLowerCase(), status: this.status || '',
          claudeRead: claudeOn() && this.aiText === this.text,
          issues: this.issues.slice(0, 20).map((i) => {
            const d = describeIssue(i, this.text);
            return { rule: d.rule, source: d.source, flagged: d.flagged, suggestions: d.suggestions, sureFix: d.sureFix };
          }),
        });
      }, 2500);
    }

    // Engine issues, with Claude's on top where it has read the text, then the
    // on-device checks (promises, dates, sensitive information).
    compose(base, text) {
      let raw = base;
      if (claudeOn()) {
        const live = this.ai.filter((i) => text.substr(i.offset, i.length) === i.before);
        if (this.aiText === text && PM.mergeClaudeIssues) {
          raw = PM.mergeClaudeIssues(base, live, text, { checkedEnd: this.aiEnd });
        } else if (live.length) {
          // Claude has not read this exact text yet: keep what it found in the
          // parts that have not changed, until its next answer.
          raw = live.concat(base.filter((b) => !live.some((c) => overlaps(b, c))));
        }
      }
      raw = withStyle(raw, text, claudeOn() && this.aiText === text && text.length <= (this.aiEnd || 0));
      return withInsights(raw, text);
    }

    recompose() {
      if (!this.base || this.rawText !== this.text) return;
      this.raw = this.compose(this.base, this.text);
      this.issues = this.filter(this.raw, this.text);
      ui.scheduleRender();
    }

    // Single-line boxes (search, names) are left to the quick engine.
    claudeWanted() {
      return claudeOn() && !this.destroyed && this.el.tagName !== 'INPUT' && !!this.text.trim() &&
        this.aiText !== this.text && Date.now() >= claude.until && alive();
    }

    scheduleClaude() {
      clearTimeout(this.aiTimer);
      this.aiPending = this.claudeWanted();
      if (this.aiPending) this.aiTimer = setTimeout(() => this.runClaude(), CLAUDE_IDLE_MS);
    }

    async runClaude() {
      if (!this.claudeWanted()) {
        this.aiPending = false;
        return;
      }
      const text = this.text;
      const seq = ++this.aiSeq;
      let res;
      try {
        res = await chrome.runtime.sendMessage({ type: 'pm-ai-check', text });
      } catch (e) {
        res = { error: 'Claude check unavailable; showing other suggestions', code: 'internal' };
      }
      // Text changed while Claude was reading: the next check is already on its way.
      if (this.destroyed || seq !== this.aiSeq || text !== this.text) return;
      this.aiPending = false;
      if (res && res.ok && Array.isArray(res.issues)) {
        this.ai = res.issues;
        this.aiText = text;
        // Very long text is read only up to a budget; past this point Claude saw nothing.
        this.aiEnd = res.partial && res.checkedEnd != null ? res.checkedEnd : text.length;
        claudeReset();
      } else {
        const code = (res && res.code) || 'internal';
        claude.until = CLAUDE_STOP_CODES.has(code) ? Infinity : Date.now() + CLAUDE_RETRY_MS;
        // A refusal is about this text, not the connection: nothing to report.
        claude.problem = code === 'refusal' ? '' : ((res && res.error) || 'Claude check unavailable; showing other suggestions');
      }
      this.recompose();
      if (this.qfWanted) this.maybeInstaFix();
      this.logSoon();
    }

    filter(raw, text) {
      const rules = new Set(settings.disabledRules || []);
      const words = new Set((settings.ignoredWords || []).map((w) => String(w).toLowerCase()));
      const out = [];
      for (const r of raw) {
        if (!(r.length > 0) || r.offset < 0 || r.offset + r.length > text.length) continue;
        const i = { ...r, text: text.substr(r.offset, r.length) };
        if (rules.has(i.ruleId)) continue;
        if (i.type === 'spelling') {
          const w = i.text.trim().toLowerCase();
          // Personal dictionary and Knowledge Base terms are never "misspelled".
          if (words.has(w) || kbWordSet.has(w)) continue;
        }
        if (this.ignored.has(issueKey(i))) continue;
        if (PM.rankFixes) {
          // Best guess first, and only sure fixes are applied by InstaFix and Fix all.
          const ranked = PM.rankFixes(i);
          i.replacements = ranked.replacements;
          i.autoFix = ranked.confident;
        }
        out.push(i);
      }
      return PM.dedupeIssues(out);
    }

    refilter() {
      if (this.raw && this.rawText === this.text) {
        this.issues = this.filter(this.raw, this.text);
        ui.scheduleRender();
      } else {
        this.scheduleCheck(0);
      }
    }

    fixableCount() {
      return this.issues.filter(fixable).length;
    }

    // Issues that have suggestions, but none sure enough to apply unasked.
    reviewCount() {
      return this.issues.filter((i) => i.replacements && i.replacements.length && !fixable(i) && !(i.labels && i.labels.length)).length;
    }

    // What the Athena mark in the corner of the box shows; null hides it.
    indicator() {
      if (this.destroyed || settings.showIndicator === false || this.el.tagName === 'INPUT') return null;
      const focused = deepActive();
      return {
        count: this.issues.length,
        fixable: this.fixableCount(),
        types: [...new Set(this.issues.map((i) => i.type))],
        checking: this.rawText !== this.text || this.aiPending,
        problem: this.status || (claudeOn() ? claude.problem : '') || '',
        // 'ready' = connected but the as-you-type check is switched off.
        claude: claudeOn() ? 'on' : claude.connected ? 'ready' : 'none',
        engine: claudeOn() && this.aiText === this.text && this.aiText !== null ? 'Checked by Claude'
          : settings.engine === 'languagetool' && !this.status ? 'Checked by LanguageTool' : 'Checked on your device',
        caret: focused && (focused === this.el || this.el.contains(focused)) ? this.adapter.caretOffset() : null,
        // '' | 'starting' | 'listening', and whether this box can be dictated into at all.
        dictating: dictating && dictating.session === this ? dictating.state : '',
        canDictate: settings.dictationEnabled !== false && !!(PM.dictation && PM.dictation.supported()),
        dictateKey: settings.dictateShortcut ? PM.shortcutLabel(settings.dictateShortcut) : '',
        debug: debugOn(),
      };
    }

    apply(issue, replacement) {
      const current = this.adapter.readText();
      if (current.substr(issue.offset, issue.length) !== issue.text) {
        // Text moved since the check; re-check instead of editing the wrong spot.
        dlog('info', `Did not apply a fix for ${issue.ruleId}: the text had changed since the check`, { rule: issue.ruleId });
        this.update();
        this.scheduleCheck(0);
        return;
      }
      const logged = debugOn() ? describeIssue(issue, current) : null;
      this.applying = true;
      try {
        this.adapter.replace(issue.offset, issue.offset + issue.length, replacement);
      } finally {
        this.applying = false;
      }
      this.update();
      if (logged) {
        // If the box does not hold the new words afterward, the editor refused the edit.
        const after = this.text.substr(issue.offset, String(replacement).length);
        const took = after === replacement;
        dlog(took ? 'fix' : 'error', took ? `Applied ${issue.ruleId}: “${logged.flagged}” to “${PM.debug.clip(replacement, 120)}”`
          : `A fix for ${issue.ruleId} did not land in the box`, { ...logged, applied: PM.debug.clip(replacement, 120), box: this.isCE ? 'rich text' : this.el.tagName.toLowerCase() });
      }
    }

    // Apply the first suggestion of every issue. In plain text fields this is a
    // single edit, so one undo reverts all of it.
    async acceptAll() {
      if (this.rawText !== this.text) {
        clearTimeout(this.timer);
        await this.runCheck();
      }
      ui.hideCard();
      ui.hideInstaFix();
      clearTimeout(this.qfTimer);
      const text = this.adapter.readText();
      const list = this.issues
        .filter((i) => fixable(i) && text.substr(i.offset, i.length) === i.text)
        .sort((a, b) => a.offset - b.offset);
      if (!list.length) {
        ui.toast(this.reviewCount() ? 'No sure fixes here. Hover an underline to choose one' : 'No suggestions to accept');
        return 0;
      }
      let applied = 0;
      this.applying = true;
      try {
        if (!this.isCE) {
          const start = list[0].offset;
          const last = list[list.length - 1];
          const end = last.offset + last.length;
          let out = '';
          let pos = start;
          for (const i of list) {
            out += text.slice(pos, i.offset) + i.replacements[0];
            pos = i.offset + i.length;
          }
          out += text.slice(pos, end);
          this.adapter.replace(start, end, out);
          applied = list.length;
        } else {
          // Rich editors: one fix at a time, right to left, so formatting survives
          // and earlier offsets stay valid.
          for (const i of list.slice().reverse()) {
            if (this.adapter.readText().substr(i.offset, i.length) !== i.text) continue;
            this.adapter.replace(i.offset, i.offset + i.length, i.replacements[0]);
            applied++;
          }
        }
      } finally {
        this.applying = false;
      }
      this.update();
      const left = this.reviewCount();
      dlog('fix', `Fix all applied ${applied} of ${list.length} sure fixes; ${left} left for a choice`,
        { fixes: list.slice(0, 30).map((i) => ({ rule: i.ruleId, flagged: PM.debug ? PM.debug.clip(i.text, 80) : '', to: PM.debug ? PM.debug.clip(i.replacements[0], 80) : '' })) });
      ui.toast(`Fixed ${applied}. ${left ? `${left} more need${left === 1 ? 's' : ''} your choice. ` : ''}${undoKeys()} to undo`);
      return applied;
    }

    handleAction(kind, item, value) {
      ui.hideCard();
      if (kind === 'replace') {
        this.apply(item, value);
      } else if (kind === 'acceptAll') {
        this.acceptAll();
      } else if (kind === 'dictate') {
        toggleDictation(this);
      } else if (kind === 'wrong') {
        // "Report as wrong": a false positive goes in the debug log and off the page.
        dlog('wrong', `Wrong suggestion reported: ${item.ruleId} on “${PM.debug ? PM.debug.clip(item.text, 80) : ''}”`,
          { ...describeIssue(item, this.text), box: this.isCE ? 'rich text' : this.el.tagName.toLowerCase(), ...engineState() });
        const key = issueKey(item);
        this.ignored.add(key);
        this.issues = this.issues.filter((i) => issueKey(i) !== key);
        ui.toast('Saved to the debug log', null, { label: 'Open log', onClick: () => chrome.runtime.sendMessage({ type: 'pm-open-log' }) });
      } else if (kind === 'reportBox') {
        // "Report a problem here": a snapshot of this box for a missed mistake or odd behavior.
        const n = this.issues.length;
        dlog('report', `Problem reported in a box with ${this.text.length} characters and ${n} suggestion${n === 1 ? '' : 's'}`, {
          text: PM.debug ? PM.debug.clip(this.text, 1500) : '', box: this.isCE ? 'rich text' : this.el.tagName.toLowerCase(),
          status: this.status || '', claudeRead: claudeOn() && this.aiText === this.text,
          issues: this.issues.slice(0, 20).map((i) => describeIssue(i, this.text)), ...engineState(),
        });
        ui.toast('Saved to the debug log', null, { label: 'Open log', onClick: () => chrome.runtime.sendMessage({ type: 'pm-open-log' }) });
      } else if (kind === 'ignore') {
        dlog('info', `Ignored ${item.ruleId} on “${PM.debug ? PM.debug.clip(item.text, 80) : ''}”`, describeIssue(item, this.text));
        const key = issueKey(item);
        this.ignored.add(key);
        this.issues = this.issues.filter((i) => issueKey(i) !== key);
      } else if (kind === 'dict') {
        dlog('info', `Added “${PM.debug ? PM.debug.clip(item.text, 80) : ''}” to the dictionary`, describeIssue(item, this.text));
        const word = item.text.trim().toLowerCase();
        const list = settings.ignoredWords || [];
        if (!list.includes(word)) save({ ignoredWords: [...list, word] });
        this.issues = this.issues.filter((i) => !(i.type === 'spelling' && i.text.trim().toLowerCase() === word));
      } else if (kind === 'rule' && item.pref && PM.stylePref && PM.stylePref(item.pref)) {
        // A writing preference: switch it off where the person will find it again.
        const pref = PM.stylePref(item.pref);
        dlog('info', `Turned off the preference “${pref.title}”`, describeIssue(item, this.text));
        save({ writingPrefs: { ...(settings.writingPrefs || {}), [pref.id]: pref.choices ? 'off' : false } });
        this.issues = this.issues.filter((i) => i.pref !== pref.id);
        ui.toast('Turned off. Writing preferences are in Settings');
      } else if (kind === 'rule') {
        dlog('info', `Turned off the rule ${item.ruleId}`, describeIssue(item, this.text));
        const list = settings.disabledRules || [];
        if (!list.includes(item.ruleId)) {
          const labels = { ...(settings.ruleLabels || {}) };
          labels[item.ruleId] = item.shortMessage ? `${item.shortMessage}: ${item.message}` : item.message;
          save({ disabledRules: [...list, item.ruleId], ruleLabels: labels });
        }
        this.issues = this.issues.filter((i) => i.ruleId !== item.ruleId);
      } else if (kind === 'addAction') {
        // A promise ("I'll send it Friday") saved as an action item.
        const a = item.action || {};
        const key = issueKey(item);
        this.ignored.add(key);
        this.issues = this.issues.filter((i) => issueKey(i) !== key);
        if (PM.translate && PM.translate.addNote) {
          PM.translate.addNote('action', a.text || item.text, this.adapter.getClip(), { due: a.due || null });
        }
      } else if (kind === 'pauseSite') {
        const list = settings.disabledSites || [];
        const key = PM.siteKey(siteHost);
        if (!list.includes(key)) save({ disabledSites: [...list, key] });
        ui.toast('Paused on this site. Turn it back on from the toolbar button');
        endSession();
        return;
      } else if (kind === 'claudeOn') {
        save({ claudeCheck: true });
        claudeReset();
        this.scheduleCheck(0);
        ui.toast('Claude now checks what you write in boxes like this one');
      } else if (kind === 'hidePick') {
        const el = this.el;
        PM.quiet.pick({ avoid: el }).then((res) => {
          try { el.focus(); } catch (e) { /* gone */ }
          if (!res || !res.selector) return;
          const all = { ...(settings.hiddenElements || {}) };
          const key = PM.siteKey(siteHost);
          const list = (all[key] || []).filter((x) => x && x.selector !== res.selector);
          all[key] = [...list, { selector: res.selector, label: String(res.label || '').slice(0, 60) }].slice(-20);
          save({ hiddenElements: all });
          ui.toast('Hidden on this site. Bring it back in Settings, under Sites');
        });
        return;
      } else if (kind === 'hideKb') {
        this.hiddenKb.add(item.entry.id);
        this.refreshKb();
      }
      ui.scheduleRender();
    }

    // Dictated words go in at the caret, the way typing would (one undo step each).
    insertDictated(text) {
      if (!text || this.destroyed) return;
      const el = this.el;
      const active = deepActive();
      if (active !== el && !el.contains(active)) el.focus({ preventScroll: true });
      const type = (t) => {
        let ok = false;
        try { ok = document.execCommand('insertText', false, t); } catch (e) { ok = false; }
        return ok;
      };
      if (this.isCE) {
        const sel = window.getSelection();
        if (sel && (!sel.rangeCount || !el.contains(sel.getRangeAt(0).startContainer))) {
          const r = document.createRange(); // the caret left the box: carry on at its end
          r.selectNodeContents(el);
          r.collapse(false);
          sel.removeAllRanges();
          sel.addRange(r);
        }
        text.split('\n').forEach((part, i) => {
          if (i) { try { document.execCommand('insertParagraph'); } catch (e) { /* keep going */ } }
          if (part) type(part);
        });
      } else {
        const t = el.tagName === 'INPUT' ? text.replace(/\s*\n+\s*/g, ' ') : text;
        if (!type(t)) {
          try {
            el.setRangeText(t, el.selectionStart, el.selectionEnd, 'end');
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: t }));
          } catch (e) { /* a box that cannot be typed into */ }
        }
      }
      this.update();
    }

    destroy() {
      this.destroyed = true;
      if (dictating && dictating.session === this) stopDictation('blur');
      clearTimeout(this.timer);
      clearTimeout(this.qfTimer);
      clearTimeout(this.aiTimer);
      clearTimeout(this.logTimer);
      clearInterval(this.poll);
      ui.hideInstaFix();
      this.el.removeEventListener('input', this.onInput);
      this.el.removeEventListener('focusout', this.onBlur);
      this.el.removeEventListener('scroll', this.onScroll);
      if (this.ro) this.ro.disconnect();
      this.adapter.destroy();
    }
  }

  // ---------------------------------------------------------------------------
  // Dictation: speak instead of typing. dictate.js runs the browser's speech
  // recognizer; here the words go into the box at the caret, where the usual
  // checks (and InstaFix) pick them up like anything typed.
  let dictating = null; // { session, state: 'starting' | 'listening', detail, interim }

  // The text just left of the caret, so the next words can be spaced and capitalized.
  function leftOfCaret(s) {
    const el = s.el;
    try {
      if (typeof s.leftText === 'function') return String(s.leftText() || '').slice(-80);
      if (!s.isCE) {
        const v = String(el.value || '');
        let at = null;
        try { at = el.selectionStart; } catch (e) { at = null; }
        return (at == null ? v : v.slice(0, at)).slice(-80);
      }
      const sel = window.getSelection();
      const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
      if (!r || !el.contains(r.startContainer)) return String(s.adapter.readText() || '').slice(-80);
      const pre = document.createRange();
      pre.selectNodeContents(el);
      pre.setEnd(r.startContainer, r.startOffset);
      const left = pre.toString().slice(-80);
      if (!left) return '';
      // A caret at the start of a line has a line break or an empty block just before it.
      let last = pre.cloneContents();
      while (last.lastChild) last = last.lastChild;
      const inline = /^(SPAN|B|I|U|A|EM|STRONG|FONT|CODE|MARK|SMALL|SUB|SUP)$/;
      const lineStart = last.nodeType === 1 ? !inline.test(last.nodeName)
        : last.nodeType === 3 && !last.data && (!last.previousSibling || last.previousSibling.nodeName === 'BR');
      return lineStart && !/\n$/.test(left) ? left + '\n' : left;
    } catch (e) {
      return '';
    }
  }

  // Team terms and dictionary words help an on-device recognizer spell names.
  function dictationPhrases() {
    const out = [];
    for (const k of kbEntries) {
      if (k && k.term) out.push(String(k.term));
      for (const a of (k && k.aliases) || []) if (a && String(a).trim()) out.push(String(a));
    }
    for (const w of settings.ignoredWords || []) out.push(String(w));
    return [...new Set(out.map((x) => x.trim()).filter((x) => x && x.length <= 60))].slice(0, 100);
  }

  function showDictation() {
    ui.setDictation(dictating ? {
      state: dictating.state, detail: dictating.detail, interim: dictating.interim,
      key: settings.dictateShortcut ? PM.shortcutLabel(settings.dictateShortcut) : '',
    } : null);
    ui.scheduleRender();
    if (PM.onDictationChange) PM.onDictationChange();
  }

  function stopDictation(reason) {
    if (dictating && PM.dictation) PM.dictation.stop(reason || 'user');
  }

  function startDictation(s) {
    if (dictating || !s || s.destroyed || settings.dictationEnabled === false) return;
    if (!PM.dictation || !PM.dictation.supported()) {
      ui.toast('This browser does not support dictation');
      return;
    }
    const d = { session: s, state: 'starting', detail: '', interim: '' };
    // A page-wide session (a Google Docs document) says for itself whether it is still the place being written in.
    const mine = () => dictating === d && !s.destroyed && (typeof s.alive === 'function' ? s.alive() : session === s);
    dictating = d;
    const started = PM.dictation.start({
      lang: settings.dictationLang || navigator.language || 'en-US',
      onDevice: !!settings.dictationOnDevice,
      punctuation: settings.dictationPunctuation !== false,
      phrases: dictationPhrases(),
      context: () => leftOfCaret(s),
      onInterim: (t) => {
        if (!mine()) return;
        d.interim = t || '';
        showDictation();
      },
      onFinal: (t) => {
        if (mine()) s.insertDictated(t);
        dlog('dictation', mine() ? `Dictation typed ${String(t).length} characters` : 'Dictation heard words after the box was left; they were dropped',
          { text: PM.debug ? PM.debug.clip(t, 160) : '' });
      },
      onState: (state, detail) => {
        if (dictating !== d) return;
        dlog('dictation', `Dictation ${state}${detail ? ` (${detail})` : ''}`, { language: settings.dictationLang || navigator.language, onDevice: !!settings.dictationOnDevice });
        if (state === 'stopped') {
          dictating = null;
          showDictation();
          if (detail === 'idle') ui.toast('Dictation stopped after a pause');
          return;
        }
        d.state = state;
        d.detail = detail || '';
        showDictation();
      },
      onError: (err) => {
        dlog('error', `Dictation failed: ${(err && err.message) || 'unknown'}`, { code: err && err.code });
        ui.toast((err && err.message) || 'Dictation stopped unexpectedly.');
      },
    });
    if (!started && dictating === d) dictating = null;
    showDictation();
  }

  function toggleDictation(s) {
    if (dictating) stopDictation('user');
    else startDictation(s);
  }
  PM.debugDictating = () => (dictating ? { state: dictating.state, interim: dictating.interim } : null);
  PM.toggleDictation = toggleDictation;
  PM.stopDictation = stopDictation;
  PM.isDictating = (s) => !!dictating && (!s || dictating.session === s);
  PM.canDictate = () => settings.dictationEnabled !== false && !!(PM.dictation && PM.dictation.supported());
  PM.isFixable = fixable;

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopDictation('hidden');
  });

  // ---------------------------------------------------------------------------
  // The same checks a text box gets, for text that is not in one (the Google
  // Docs review reads the document and has no box to attach to).
  // The built-in engine's spelling: the dictionary in the background worker.
  // With LanguageTool (upgradeOnly) it only steps in where LanguageTool's guess is unsure.
  function withDictionary(text, issues, upgradeOnly) {
    if (!PM.withDictionary || !alive() || (settings.disabledRules || []).includes('PM_SPELL_DICT')) return Promise.resolve(issues);
    return PM.withDictionary(text, issues, { ignoredWords: settings.ignoredWords, kb: kbEntries, upgradeOnly: !!upgradeOnly });
  }

  async function checkPlainText(text) {
    text = String(text || '');
    let raw = null;
    let status = '';
    if (!text.trim()) return { issues: [], status };
    if (settings.engine === 'languagetool') {
      if (text.length > LT_MAX_CHARS) {
        status = 'This text is too long for LanguageTool, so the built-in rules were used';
      } else if (!alive()) {
        status = 'Athena Writer was updated; reload the page';
      } else {
        try {
          const res = await chrome.runtime.sendMessage({ type: 'pm-lt-check', text });
          if (res && Array.isArray(res.issues)) {
            raw = res.issues;
            if (PM.mergeLocal && (!res.language || /^en/i.test(res.language))) raw = await withDictionary(text, PM.mergeLocal(raw, PM.localCheck(text)), true);
          } else {
            status = 'LanguageTool was unavailable, so the built-in rules were used';
          }
        } catch (e) {
          status = 'LanguageTool was unavailable, so the built-in rules were used';
        }
      }
    }
    if (raw === null) raw = await withDictionary(text, PM.localCheck(text));
    let claudeRead = false;
    if (claudeOn() && alive() && PM.mergeClaudeIssues) {
      try {
        const res = await chrome.runtime.sendMessage({ type: 'pm-ai-check', text });
        if (res && res.ok && Array.isArray(res.issues)) {
          const end = res.partial && res.checkedEnd != null ? res.checkedEnd : text.length;
          raw = PM.mergeClaudeIssues(raw, res.issues, text, { checkedEnd: end });
          claudeRead = end >= text.length;
          if (!claudeRead) status = 'Claude read the first part of this text; the rest was checked on your device';
        } else if (res && res.code !== 'refusal') {
          status = (res && res.error) || 'Claude check unavailable; showing other suggestions';
        }
      } catch (e) {
        status = 'Claude check unavailable; showing other suggestions';
      }
    }
    raw = withInsights(withStyle(raw, text, claudeRead), text);
    const issues = FieldSession.prototype.filter.call({ ignored: new Set() }, raw, text);
    return { issues, status, claudeRead };
  }
  PM.checkPlainText = checkPlainText;
  PM.describeIssue = describeIssue;
  PM.engineState = engineState;
  PM.whenReady = (fn) => {
    const tick = () => (ready ? fn(settings) : setTimeout(tick, 60));
    tick();
  };
  PM.pageActive = () => isActive();
  PM.hasFieldSession = () => !!session;
  PM.endFieldSession = () => { if (session) endSession(); };
  // The parts of a card's actions that only change settings, for helpers that
  // show cards without a text box (the Google Docs review).
  PM.settingsAction = (kind, item, text) => {
    if (kind === 'dict') {
      dlog('info', `Added “${PM.debug ? PM.debug.clip(item.text, 80) : ''}” to the dictionary`, describeIssue(item, text));
      const word = item.text.trim().toLowerCase();
      const list = settings.ignoredWords || [];
      if (!list.includes(word)) save({ ignoredWords: [...list, word] });
      return true;
    }
    if (kind === 'rule' && item.pref && PM.stylePref && PM.stylePref(item.pref)) {
      const pref = PM.stylePref(item.pref);
      dlog('info', `Turned off the preference “${pref.title}”`, describeIssue(item, text));
      save({ writingPrefs: { ...(settings.writingPrefs || {}), [pref.id]: pref.choices ? 'off' : false } });
      ui.toast('Turned off. Writing preferences are in Settings');
      return true;
    }
    if (kind === 'rule') {
      dlog('info', `Turned off the rule ${item.ruleId}`, describeIssue(item, text));
      const list = settings.disabledRules || [];
      if (!list.includes(item.ruleId)) {
        const labels = { ...(settings.ruleLabels || {}) };
        labels[item.ruleId] = item.shortMessage ? `${item.shortMessage}: ${item.message}` : item.message;
        save({ disabledRules: [...list, item.ruleId], ruleLabels: labels });
      }
      return true;
    }
    return false;
  };
  // Nothing typed leaves this device: built-in engine and no Claude check.
  PM.staysOnDevice = () => settings.engine !== 'languagetool' && !claudeOn();

  function save(patch) {
    Object.assign(settings, patch);
    if (alive()) PM.saveSettings(patch).catch(() => {});
  }

  function editableFor(node) {
    if (!node || node.nodeType !== 1) return null;
    if (node.tagName === 'TEXTAREA') return node;
    if (node.tagName === 'INPUT') return node.type === 'text' ? node : null;
    if (node.isContentEditable) {
      let root = node;
      while (root.parentElement && root.parentElement.isContentEditable) root = root.parentElement;
      return root;
    }
    return null;
  }
  PM.editableFor = editableFor;

  function eligible(el) {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      if (el.readOnly || el.disabled) return false;
      if (el.tagName === 'INPUT') {
        if (el.getAttribute('spellcheck') === 'false') return false;
        if (SKIP_AUTOCOMPLETE.test(el.getAttribute('autocomplete') || '')) return false;
        const role = el.getAttribute('role');
        if (role === 'combobox' || role === 'searchbox') return false;
      }
    }
    if (el.closest(OPT_OUT) || el.closest(CODE_EDITORS)) return false;
    return true;
  }

  function deepActive() {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }
  PM.deepActive = deepActive;

  function endSession() {
    if (session) session.destroy();
    session = null;
    // A page-wide helper (the Google Docs review) takes over when no box is active.
    ui.setSession(PM.idleSession ? PM.idleSession() : null);
    syncQuiet();
  }

  function attach(target) {
    if (!ready || !isActive()) return;
    const el = editableFor(target);
    if (!el || !eligible(el)) return;
    if (session && session.el === el) return;
    endSession();
    session = new FieldSession(el);
    syncQuiet();
  }

  document.addEventListener('focusin', (e) => attach(e.composedPath()[0] || e.target), true);
  // Fallback for fields that were focused without a focusin we saw.
  document.addEventListener('input', (e) => {
    if (!session || !e.composedPath().includes(session.el)) attach(e.composedPath()[0] || e.target);
  }, true);

  // "Accept all suggestions": Tab while the InstaFix bubble shows, or the
  // shortcut, only while typing in a checked field.
  window.addEventListener('keydown', (e) => {
    if (ui.isInstaFixOpen() && !e.isComposing && !MODIFIER_KEYS.has(e.key)) {
      const plainTab = e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
      if (plainTab && session && e.composedPath().includes(session.el)) {
        e.preventDefault();
        e.stopPropagation();
        ui.acceptInstaFix();
        return;
      }
      ui.hideInstaFix(); // any other key: the user is still writing
    }
    // Dictation: the shortcut starts and stops it, and Escape stops it.
    if (dictating && e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      stopDictation('user');
      return;
    }
    if (settings.dictationEnabled !== false && PM.matchesShortcut(e, settings.dictateShortcut)) {
      if (dictating) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) stopDictation('user');
        return;
      }
      const box = e.composedPath()[0] || e.target;
      attach(box);
      if (!session || !e.composedPath().includes(session.el)) {
        if (isActive() && !e.repeat) ui.toast('Click into a text box, then press the shortcut to dictate');
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) startDictation(session);
      return;
    }
    if (!PM.matchesShortcut(e, settings.acceptAllShortcut)) return;
    const target = e.composedPath()[0] || e.target;
    attach(target);
    if (!session || !e.composedPath().includes(session.el)) return;
    e.preventDefault();
    e.stopPropagation();
    session.acceptAll();
  }, true);

  Promise.all([PM.loadSettings().catch(() => null), PM.loadKB().catch(() => [])])
    .then(([s, kb]) => {
      if (s) settings = s;
      setKnowledgeBase(kb);
      if (PM.loadSnippets) PM.loadSnippets().then((list) => { snippets = list; }, () => {});
    })
    .finally(() => {
      ready = true;
      askClaudeStatus();
      attach(deepActive());
      syncQuiet();
    });

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.snippets) {
        snippets = Array.isArray(changes.snippets.newValue) ? changes.snippets.newValue : [];
      }
      if (area === 'local' && changes.ai) {
        // Claude was connected, disconnected or its model changed: ask again.
        claudeReset();
        askClaudeStatus();
        if (session) {
          session.aiText = null;
          session.scheduleCheck(0);
        }
        return;
      }
      if (area === 'local' && changes.kb) {
        setKnowledgeBase(changes.kb.newValue);
        if (session) {
          session.refreshKb();
          session.scheduleCheck(0); // team-style checks depend on the Knowledge Base
        }
        return;
      }
      if (area !== 'sync') return;
      for (const [k, v] of Object.entries(changes)) {
        settings[k] = v.newValue === undefined ? PM.DEFAULTS[k] : v.newValue;
      }
      syncReading();
      if (!isActive()) {
        endSession();
        syncQuiet();
        return;
      }
      if (!session) {
        attach(deepActive());
        syncQuiet();
        return;
      }
      syncQuiet();
      if ('kbEnabled' in changes) session.refreshKb();
      if (changes.dictationEnabled && changes.dictationEnabled.newValue === false) stopDictation('off');
      if ('claudeCheck' in changes) {
        claudeReset();
        session.ai = [];
        session.aiText = null;
      }
      const recheck = ['engine', 'language', 'ltServer', 'ltUsername', 'ltApiKey', 'notesEnabled', 'claudeCheck'].some((k) => k in changes)
        || Object.keys(changes).some((k) => k.startsWith('check') || k.startsWith('writing'));
      if (recheck) session.scheduleCheck(0);
      else session.refilter();
      ui.scheduleRender();
    });
  } catch (e) { /* storage unavailable (e.g. test harness) */ }

  // For the test harness.
  PM.debugSession = () => session;
})();
