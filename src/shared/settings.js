/*
 * Shared settings helpers. Loaded by the content script, the background
 * worker, the popup and the options page.
 *
 * Settings live in chrome.storage.sync (small, synced between devices).
 * The Knowledge Base lives in chrome.storage.local under "kb" because it can
 * grow past sync's per-item size limit.
 */
(function (root) {
  const PM = (root.AthenaWriter = root.AthenaWriter || {});

  PM.DEFAULTS = Object.freeze({
    enabled: true,
    // 'local' = built-in rules, nothing leaves the device.
    // 'languagetool' = full grammar checking through a LanguageTool server.
    engine: 'local',
    ltServer: 'https://api.languagetool.org',
    ltUsername: '',
    ltApiKey: '',
    language: 'auto',
    disabledSites: [],
    disabledRules: [],
    ruleLabels: {},
    ignoredWords: [],
    // Keyboard shortcut that accepts every suggestion in the current field.
    // null turns it off. `code` is a KeyboardEvent.code, so it works on any layout.
    acceptAllShortcut: { code: 'KeyA', altKey: true, shiftKey: true, ctrlKey: false, metaKey: false },
    // InstaFix bubble: after you pause typing, offer to fix everything with Tab.
    instaFixBubble: true,
    showIndicator: true,
    // "Add note" / "Add action" on selected text.
    notesEnabled: true,
    // Knowledge Base highlighting while writing.
    kbEnabled: true,
    // Also explain Knowledge Base terms in page text you are reading.
    kbReading: true,
    // Extra checks that run on your device (see src/shared/insights.js).
    checkPromises: true,
    checkTeamStyle: true,
    checkSensitive: true,
    checkDates: true,
    checkRelativeDates: false,
    checkPlaceholders: true,
    checkPlainLanguage: false,
    // Snippets: type a short code, press Tab to expand it.
    snippetsEnabled: true,
    // Rewrite selected text with Claude (needs a connection in settings).
    rewriteEnabled: true,
    // Proofread with Claude as you type. Off until the person turns it on, because
    // it sends the text of the box they are writing in to Anthropic.
    claudeCheck: false,
    // While Athena Writer is on for a site: hide Gmail's Gemini writing help, and
    // anything the person picked with "Hide something here" ({ host: [{ selector, label }] }).
    hideGemini: true,
    hiddenElements: {},
    // Writing preferences (src/shared/style.js): the master switch, the kind of
    // writing, and { id: value } for each preference the person changed.
    writingPrefsEnabled: true,
    writingFormality: 'business',
    writingPrefs: {},
    // Dictation (src/content/dictate.js): speak into the box you are writing in.
    // The shortcut starts and stops it; null turns the shortcut off.
    dictationEnabled: true,
    dictateShortcut: { code: 'KeyD', altKey: true, shiftKey: true, ctrlKey: false, metaKey: false },
    dictationLang: '', // '' = the browser's language
    dictationOnDevice: false, // true = never send audio to a speech service
    dictationPunctuation: true, // say "comma", "period", "new line"
    // Debug log (src/shared/debuglog.js): a record, kept on this computer only, of
    // what was checked, what was fixed, errors, and suggestions reported as wrong.
    debugLogEnabled: false,
    // Translate button on selected text.
    translateEnabled: true,
    // 'browser' = on-device (Chrome's built-in Translator), 'libretranslate', 'mymemory'
    translateEngine: 'browser',
    translateTo: '',
    libreServer: 'https://libretranslate.com',
    libreApiKey: '',
  });

  PM.loadSettings = async function () {
    const stored = await chrome.storage.sync.get(null);
    return { ...PM.DEFAULTS, ...stored };
  };

  PM.saveSettings = function (patch) {
    return chrome.storage.sync.set(patch);
  };

  // Snippets ({ id, code, text }) live in chrome.storage.local, like the Knowledge Base.
  PM.loadSnippets = async function () {
    const { snippets } = await chrome.storage.local.get('snippets');
    return Array.isArray(snippets) ? snippets : [];
  };
  PM.saveSnippets = function (list) {
    return chrome.storage.local.set({ snippets: list });
  };

  PM.siteKey = function (hostname) {
    return String(hostname || '').toLowerCase().replace(/^www\./, '');
  };

  PM.isSiteDisabled = function (settings, hostname) {
    const list = settings.disabledSites || [];
    return list.includes(PM.siteKey(hostname));
  };

  // ---------------------------------------------------------------------------
  // Knowledge Base: [{ id, term, aliases: [], definition, links: [{ title, url }], matchCase }]
  PM.loadKB = async function () {
    const { kb } = await chrome.storage.local.get('kb');
    return Array.isArray(kb) ? kb : [];
  };

  PM.saveKB = function (kb) {
    return chrome.storage.local.set({ kb });
  };

  PM.newId = function () {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  };

  // Only http(s) links are ever rendered as clickable.
  PM.safeUrl = function (url) {
    try {
      const u = new URL(String(url || '').trim());
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
    } catch (e) {
      return '';
    }
  };

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts
  const nav = root.navigator || {};
  PM.isMac = /Mac|iPhone|iPad/.test(nav.platform || nav.userAgent || '');

  const KEY_NAMES = {
    Space: 'Space', Enter: 'Enter', Period: '.', Comma: ',', Slash: '/', Semicolon: ';',
    Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=',
    Backquote: '`', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  };

  PM.keyName = function (code) {
    let m;
    if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
    if ((m = /^Digit(\d)$/.exec(code))) return m[1];
    return KEY_NAMES[code] || code;
  };

  PM.shortcutLabel = function (sc) {
    if (!sc || !sc.code) return 'Off';
    if (PM.isMac) {
      return (sc.ctrlKey ? '⌃' : '') + (sc.altKey ? '⌥' : '') + (sc.shiftKey ? '⇧' : '') +
        (sc.metaKey ? '⌘' : '') + PM.keyName(sc.code);
    }
    const parts = [];
    if (sc.ctrlKey) parts.push('Ctrl');
    if (sc.altKey) parts.push('Alt');
    if (sc.shiftKey) parts.push('Shift');
    if (sc.metaKey) parts.push('Win');
    parts.push(PM.keyName(sc.code));
    return parts.join('+');
  };

  PM.matchesShortcut = function (e, sc) {
    return !!sc && e.code === sc.code && !!e.altKey === !!sc.altKey && !!e.shiftKey === !!sc.shiftKey &&
      !!e.ctrlKey === !!sc.ctrlKey && !!e.metaKey === !!sc.metaKey;
  };

  // ---------------------------------------------------------------------------
  // Translation languages: [code, English name]
  PM.LANGUAGES = [
    ['ar', 'Arabic'], ['zh', 'Chinese (Simplified)'], ['zh-Hant', 'Chinese (Traditional)'],
    ['cs', 'Czech'], ['da', 'Danish'], ['nl', 'Dutch'], ['en', 'English'], ['fi', 'Finnish'],
    ['fr', 'French'], ['de', 'German'], ['el', 'Greek'], ['he', 'Hebrew'], ['hi', 'Hindi'],
    ['hu', 'Hungarian'], ['id', 'Indonesian'], ['it', 'Italian'], ['ja', 'Japanese'],
    ['ko', 'Korean'], ['no', 'Norwegian'], ['pl', 'Polish'], ['pt', 'Portuguese'],
    ['ro', 'Romanian'], ['ru', 'Russian'], ['es', 'Spanish'], ['sv', 'Swedish'], ['th', 'Thai'],
    ['tr', 'Turkish'], ['uk', 'Ukrainian'], ['vi', 'Vietnamese'],
  ];

  PM.languageName = function (code) {
    const hit = PM.LANGUAGES.find(([c]) => c === code) ||
      PM.LANGUAGES.find(([c]) => c === String(code || '').split('-')[0]);
    return hit ? hit[1] : code;
  };

  // Default target: English for non-English browsers, Spanish otherwise.
  PM.defaultTargetLanguage = function () {
    const ui = String(nav.language || 'en').split('-')[0];
    return ui === 'en' ? 'es' : 'en';
  };
})(globalThis);
