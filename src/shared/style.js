/*
 * Writing preferences: house style rules the person can switch on and off.
 *
 *   PM.STYLE_GROUPS / PM.STYLE_PREFS      the catalog the settings page is drawn from
 *   PM.styleValues(settings)              -> { id: value } with defaults filled in
 *   PM.styleOn(pref, settings)            -> is this preference in force right now?
 *   PM.styleForClaude(settings)           -> { rules: [{ id, rule }], skip: [text], formality }
 *   PM.styleCheck(text, settings)         -> issues found on the device
 *
 * Each preference says where it can be checked:
 *   'device'  a pattern on this device is enough
 *   'both'    a pattern catches the plain cases; Claude, when connected, does it properly
 *   'claude'  needs a reader that understands the sentence, so only Claude can do it
 *
 * `auto` marks mechanical fixes that InstaFix may apply unasked. Everything that
 * rewords a sentence is offered and never applied on its own.
 */
(function (root) {
  const PM = (root.AthenaWriter = root.AthenaWriter || {});

  PM.STYLE_FORMALITY = Object.freeze([
    { value: 'everyday', label: 'Everyday', note: 'Messages to people you know. Slang and loose sentences are fine.' },
    { value: 'business', label: 'Business', note: 'Email and documents at work.' },
    { value: 'academic', label: 'Academic', note: 'Papers and formal reports. The strictest rules apply.' },
  ]);

  PM.STYLE_GROUPS = Object.freeze([
    { id: 'clarity', title: 'Clarity' },
    { id: 'tone', title: 'Voice and tone' },
    { id: 'formality', title: 'Formality' },
    { id: 'structure', title: 'Sentence structure' },
    { id: 'inclusive', title: 'Inclusive language' },
    { id: 'abbreviations', title: 'Abbreviations' },
    { id: 'consistency', title: 'Consistency' },
    { id: 'capitalization', title: 'Capitalization' },
    { id: 'punctuation', title: 'Punctuation' },
    { id: 'dates', title: 'Dates and times' },
    { id: 'formatting', title: 'Formatting' },
  ]);

  const DIALECTS = { american: 'American', british: 'British', canadian: 'Canadian', australian: 'Australian' };
  const CITATIONS = { apa: 'APA', mla: 'MLA', chicago: 'Chicago' };

  // `claude` is the instruction Claude gets when the preference is on (a function of
  // the chosen value for a choice). `skip` is what Claude is told to leave alone when a
  // preference that is part of ordinary proofreading is switched off.
  PM.STYLE_PREFS = Object.freeze([
    // ---- Clarity
    { id: 'clarity', group: 'clarity', title: 'Clearer sentences', engine: 'claude', auto: false, def: true,
      hint: 'Suggests a clearer, smoother version of a sentence that is hard to follow.',
      claude: 'Where a sentence is hard to follow, awkward or wordy, offer a clearer and more fluent version that keeps its meaning. Leave sentences that already read well.' },
    { id: 'passive', group: 'clarity', title: 'Active voice', engine: 'both', auto: false, def: true,
      hint: 'Marks passive sentences (“the report was written by the team”) and offers the active form.',
      claude: 'Rewrite passive-voice sentences in the active voice when the doer is known or obvious. Leave the passive where the doer is unknown or beside the point.' },
    { id: 'longSentences', group: 'clarity', title: 'Split long sentences', engine: 'both', auto: false, def: true,
      hint: 'Marks sentences over about 35 words and offers two shorter ones.',
      claude: 'Split a long, hard-to-read sentence (roughly 35 words or more) into two or three shorter ones.' },

    // ---- Voice and tone
    { id: 'tone', group: 'tone', title: 'Better tone', engine: 'claude', auto: false, def: true,
      hint: 'Rephrases sentences that come across as curt, harsh or unsure.',
      claude: 'Where a sentence sounds curt, harsh, passive-aggressive or needlessly unsure, offer a rephrasing with a better tone that says the same thing.' },

    // ---- Formality
    { id: 'slang', group: 'formality', title: 'No slang', engine: 'both', auto: true, def: true, when: ['business', 'academic'],
      hint: 'Replaces slang such as “gonna” or “kinda” with standard words. Applies to business and academic writing.',
      claude: 'Replace slang and very casual wording (gonna, kinda, lol, stuff like that) with standard wording.' },
    { id: 'splitInfinitives', group: 'formality', title: 'No split infinitives', engine: 'both', auto: false, def: true,
      hint: 'Marks an adverb between “to” and its verb (“to boldly go”) and moves it.',
      claude: 'Fix split infinitives: move an adverb that sits between "to" and its verb.' },
    { id: 'conjunctionStart', group: 'formality', title: 'No sentences starting with “And” or “But”', engine: 'both', auto: false, def: true, when: ['academic'],
      hint: 'Marks sentences that open with a conjunction. Applies to academic writing only.',
      claude: 'Do not let a sentence start with a coordinating conjunction (And, But, Or, So, Yet): join it to the sentence before or reword its opening.' },
    { id: 'articles', group: 'formality', title: 'Add missing articles', engine: 'claude', auto: true, def: true,
      hint: 'Adds a missing “a”, “an” or “the”.',
      claude: 'Add missing articles (a, an, the).', skip: 'missing articles (a, an, the)' },

    // ---- Sentence structure
    { id: 'fragments', group: 'structure', title: 'No sentence fragments', engine: 'claude', auto: false, def: true,
      hint: 'Completes sentence fragments, including ones written that way for effect.',
      claude: 'Turn sentence fragments into complete sentences, including fragments used on purpose for effect.' },

    // ---- Inclusive language
    { id: 'inclusive', group: 'inclusive', title: 'Inclusive wording', engine: 'both', auto: false, def: true,
      hint: 'Offers an alternative for biased, outdated or disrespectful words (“chairman”, “manpower”).',
      claude: 'Replace biased, outdated or disrespectful wording with an inclusive alternative.' },

    // ---- Abbreviations
    { id: 'abbreviations', group: 'abbreviations', title: 'Spell out abbreviations', engine: 'both', auto: true, def: true,
      hint: 'Writes “department”, not “dept”. Common short forms such as “Dr.” and “e.g.” are left alone.',
      claude: 'Spell out informal abbreviations and truncations (dept, approx, mgmt, info). Leave standard ones (Dr., Mr., e.g., i.e., etc., a.m., p.m.), units and acronyms.' },

    // ---- Consistency
    { id: 'consistency', group: 'consistency', title: 'Consistent style', engine: 'claude', auto: false, def: true,
      hint: 'Marks the odd one out when the same thing is written two ways (“email” and “e-mail”, “10” and “ten”).',
      claude: 'Where the same thing is styled two ways in the text (spelling variants, hyphenation, number style, capitalization of a term), change the less frequent form to match the more frequent one.' },
    { id: 'dialect', group: 'consistency', title: 'Spelling', engine: 'both', auto: true, def: 'american',
      hint: 'Keeps spelling to one kind of English (“color” or “colour”).',
      choices: [{ value: 'off', label: 'Leave as written' }].concat(Object.entries(DIALECTS).map(([value, label]) => ({ value, label: label + ' English' }))),
      claude: (v) => `Use ${DIALECTS[v] || 'American'} English spelling throughout; change words spelled the way another variety spells them.` },

    // ---- Capitalization
    { id: 'capSentences', group: 'capitalization', title: 'Capitalize the first word of a sentence', engine: 'both', auto: true, def: true,
      hint: 'Includes the first word of a message.',
      claude: 'Capitalize the first word of every sentence.', skip: 'a lowercase first word of a sentence' },
    { id: 'capProper', group: 'capitalization', title: 'Capitalize proper nouns', engine: 'both', auto: true, def: true,
      hint: 'People, places, organizations, days and months.',
      claude: 'Capitalize proper nouns: names of people, places, organizations, days and months.', skip: 'uncapitalized proper nouns' },

    // ---- Punctuation
    { id: 'oxfordComma', group: 'punctuation', title: 'Comma before the last item in a list', engine: 'both', auto: false, def: 'never',
      hint: 'The Oxford comma: “red, white, and blue” or “red, white and blue”.',
      choices: [{ value: 'off', label: 'Leave as written' }, { value: 'never', label: 'Never use it' }, { value: 'always', label: 'Always use it' }],
      claude: (v) => (v === 'always'
        ? 'Use the Oxford comma: add a comma before the final "and" or "or" in a list of three or more items.'
        : 'Do not use the Oxford comma: remove the comma before the final "and" or "or" in a list of three or more items. Keep a comma that separates two full clauses.') },
    { id: 'greetingComma', group: 'punctuation', title: 'Comma after a greeting', engine: 'both', auto: true, def: true,
      hint: 'Ends the opening line of a message, such as “Hi everyone” or “Dear Sam”, with a comma.',
      claude: 'End the greeting line that opens a message (Hi everyone, Hello Sam, Dear Dr. Lee) with a comma when it has no closing punctuation.' },
    { id: 'emDashes', group: 'punctuation', title: 'Em dashes', engine: 'both', auto: true, def: true,
      hint: 'Uses an em dash (—) for an aside or a change of thought, in place of a hyphen or two hyphens.',
      claude: 'Set off an aside or a change in thought with an em dash (—, no spaces around it) where the writer used a hyphen, a double hyphen or a spaced dash.' },
    { id: 'semicolons', group: 'punctuation', title: 'Semicolons between full clauses', engine: 'claude', auto: false, def: true,
      hint: 'Replaces a comma that joins two complete sentences with a semicolon.',
      claude: 'Where a comma alone joins two independent clauses, replace that comma with a semicolon.' },
    { id: 'quotePunctuation', group: 'punctuation', title: 'Punctuation inside closing quotation marks', engine: 'both', auto: true, def: true,
      hint: 'Periods and commas go before the closing quotation mark: “like this.”',
      claude: 'Put a period or comma that follows a closing quotation mark inside the quotation mark.' },
    { id: 'paragraphEnd', group: 'punctuation', title: 'End every paragraph with punctuation', engine: 'both', auto: true, def: true,
      hint: 'Marks a paragraph that stops without a period, question mark or exclamation point. Greetings, sign-offs and the paragraph you are typing are left alone.',
      claude: 'End every paragraph with a period or other closing punctuation, except greetings, sign-offs, headings, list items and a final paragraph that is still being typed.' },
    { id: 'slashSpacing', group: 'punctuation', title: 'No spaces around slashes', engine: 'both', auto: true, def: true,
      hint: 'Writes “and/or”, not “and / or”.',
      claude: 'Remove spaces around a slash between two words (and/or, not and / or).' },
    { id: 'ellipses', group: 'punctuation', title: 'No unnecessary ellipses', engine: 'both', auto: false, def: true,
      hint: 'Marks “…” used as a trailing-off, where a period would do.',
      claude: 'Replace an ellipsis used as a pause or trailing-off with the punctuation the sentence needs. Keep an ellipsis that marks words left out of a quotation.' },

    // ---- Dates and times
    { id: 'timeSpacing', group: 'dates', title: 'Space before a.m. and p.m.', engine: 'both', auto: true, def: true,
      hint: 'Writes “9 a.m.”, not “9a.m.”',
      claude: 'Put a space between a time and a.m. or p.m. (9 a.m., not 9a.m.).' },

    // ---- Formatting
    { id: 'citations', group: 'formatting', title: 'Citation style', engine: 'claude', auto: false, def: 'off',
      hint: 'Checks citations and references against one style guide.',
      choices: [{ value: 'off', label: 'Don’t check' }].concat(Object.entries(CITATIONS).map(([value, label]) => ({ value, label }))),
      claude: (v) => `Format in-text citations and reference entries in ${CITATIONS[v] || 'APA'} style; fix ones that break it.` },
  ]);

  const BY_ID = new Map(PM.STYLE_PREFS.map((p) => [p.id, p]));
  PM.stylePref = (id) => BY_ID.get(id) || null;

  PM.styleFormality = function (settings) {
    const v = settings && settings.writingFormality;
    return PM.STYLE_FORMALITY.some((f) => f.value === v) ? v : 'business';
  };

  PM.styleValues = function (settings) {
    const stored = (settings && settings.writingPrefs) || {};
    const out = {};
    for (const p of PM.STYLE_PREFS) {
      let v = Object.prototype.hasOwnProperty.call(stored, p.id) ? stored[p.id] : p.def;
      if (p.choices) {
        if (!p.choices.some((c) => c.value === v)) v = p.def;
      } else {
        v = !!v;
      }
      out[p.id] = v;
    }
    return out;
  };

  // Switched on, and it applies to the kind of writing the person chose.
  PM.styleOn = function (pref, settings) {
    const p = typeof pref === 'string' ? BY_ID.get(pref) : pref;
    if (!p || !settings || settings.writingPrefsEnabled === false) return false;
    const v = PM.styleValues(settings)[p.id];
    if (p.choices ? v === 'off' : !v) return false;
    return !p.when || p.when.includes(PM.styleFormality(settings));
  };

  // What Claude is told: the rules in force, and the ordinary proofreading that
  // the person has switched off.
  PM.styleForClaude = function (settings) {
    const values = PM.styleValues(settings || {});
    const rules = [];
    const skip = [];
    for (const p of PM.STYLE_PREFS) {
      if (PM.styleOn(p, settings)) {
        rules.push({ id: p.id, rule: typeof p.claude === 'function' ? p.claude(values[p.id]) : p.claude });
      } else if (p.skip && settings && settings.writingPrefsEnabled !== false) {
        skip.push(p.skip);
      }
    }
    return { rules, skip, formality: PM.styleFormality(settings || {}) };
  };

  // ---------------------------------------------------------------------------
  // On-device checks. Each detector looks for the plain, unmistakable cases of one
  // preference; Claude covers the rest when it is connected.
  //
  //   detector(text, value, ctx) -> [{ offset, length, message, replacements }]
  //
  // ---- Private helpers for the detectors -----------------------------------
  // URLs, email addresses, @mentions, #tags, `code`, file paths, domains and file
  // names are blanked out (same length, so offsets stay valid) before any detector
  // looks at the text, so nothing is ever flagged inside them.
  const MASK = '\uE000';
  const MASK_RE = new RegExp([
    '```[\\s\\S]*?```',
    '`[^`\\n]*`',
    '\\b(?:https?:\\/\\/|ftp:\\/\\/|www\\.)[^\\s<>"\'`]+',
    '(?<![\\w.+-])[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+',
    '(?<=^|\\s)[@#][\\w.-]+',
    '\\b[A-Za-z]:\\\\[^\\s]+',
    '(?<![\\w\\/~.\\\\-])(?:~\\/[\\w.-]+(?:\\/[\\w.-]+)*|\\.{0,2}\\/[\\w.-]+(?:\\/[\\w.-]+)+|[\\w.-]+(?:\\/[\\w.-]+){2,})\\/?',
    '(?<![\\w.@-])[\\w-]{2,}(?:\\.[\\w-]+)*\\.[A-Za-z][\\w-]+',
  ].join('|'), 'gm');
  let maskedFor = null;
  let maskedText = '';
  function masked(text) {
    if (text !== maskedFor) {
      maskedFor = text;
      maskedText = text.replace(MASK_RE, (m) => MASK.repeat(m.length));
    }
    return maskedText;
  }
  function each(re, s, fn) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      fn(m);
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const q = (w) => '\u201C' + w + '\u201D';
  const cap = (w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w);
  const isUpper = (c) => !!c && c !== c.toLowerCase() && c === c.toUpperCase();
  const isLower = (c) => !!c && c !== c.toUpperCase() && c === c.toLowerCase();
  const allCaps = (w) => w.length > 1 && w === w.toUpperCase() && w !== w.toLowerCase();
  function matchCase(orig, rep) {
    if (!rep) return rep;
    if (allCaps(orig)) return rep.toUpperCase();
    if (isUpper(orig[0])) return cap(rep);
    return rep;
  }
  // Whole-word edges: not inside a word, a number, an identifier, a path or a masked span.
  const WB = '(?<![\\p{L}\\p{N}_\\uE000@\\/\\\\.\'\u2019-])';
  const WE = '(?![\\p{L}\\p{N}_\\uE000@\\/\\\\-])(?![\'\u2019][\\p{L}])(?!\\.[\\p{L}\\p{N}])';
  function wordRe(keys, flags) {
    const alt = keys.slice().sort((a, b) => b.length - a.length).map(esc).join('|');
    return new RegExp(WB + '(' + alt + ')' + WE, flags || 'giu');
  }
  const LETTER = /\p{L}/u;
  const WORDS_RE = /\p{L}[\p{L}'\u2019-]*/gu;
  const PRONOUNS = new Set(['i', 'we', 'you', 'they', 'he', 'she', 'it', 'me', 'us', 'them', 'him', 'her']);

  // Periods that do not end a sentence: abbreviations, initials, ellipses, numbers.
  const ABBR = new Set(['e.g', 'i.e', 'eg', 'ie', 'etc', 'vs', 'mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'no',
    'approx', 'ca', 'cf', 'al', 'fig', 'inc', 'ltd', 'co', 'corp', 'vol', 'ed', 'est', 'min', 'max', 'dept',
    'misc', 'ref', 'avg', 'am', 'pm', 'prof', 'gen', 'sen', 'rep', 'gov', 'jan', 'feb', 'mar', 'apr', 'jun',
    'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs',
    'fri', 'sat', 'sun', 'pp', 'op', 'tel', 'ext', 'govt', 'mgmt', 'mgr', 'appt', 'attn', 'bldg', 'intl']);
  function abbrevPeriod(t, d) {
    if (t[d - 1] === '.' || t[d + 1] === '.' || t[d - 1] === MASK) return true;
    const before = t.slice(Math.max(0, d - 12), d);
    if (/\d$/.test(before)) return true;
    const m = /([A-Za-z.]+)$/.exec(before);
    if (!m) return false;
    const w = m[1].toLowerCase().replace(/^\.+/, '');
    return w.length === 1 || w.includes('.') || ABBR.has(w);
  }
  // Does a sentence start at index i (only spaces and opening quotes before it)?
  function sentenceStart(t, i) {
    let j = i - 1;
    while (j >= 0 && /[ \t"\u201C'\u2018([]/.test(t[j])) j--;
    if (j < 0 || t[j] === '\n') return true;
    if (t[j] === '!' || t[j] === '?') return true;
    if (t[j] === '.') return !abbrevPeriod(t, j);
    if (/["\u201D\u2019)]/.test(t[j]) && /[.!?]/.test(t[j - 1] || '')) return true;
    return false;
  }
  function paraBounds(t, i) {
    const s = t.lastIndexOf('\n', i - 1) + 1;
    let e = t.indexOf('\n', i);
    if (e < 0) e = t.length;
    return [s, e];
  }
  // Is index i inside an open quotation in its paragraph?
  function insideQuote(t, i) {
    const s = t.lastIndexOf('\n', i - 1) + 1;
    const seg = t.slice(s, i);
    const straight = (seg.match(/"/g) || []).length;
    if (straight % 2 === 1) return true;
    return seg.lastIndexOf('\u201C') > seg.lastIndexOf('\u201D');
  }
  function nextWord(t, i) {
    const m = /^[ \t]+([\p{L}\p{N}][\p{L}\p{N}'\u2019-]*)/u.exec(t.slice(i, i + 40));
    return m ? m[1] : '';
  }
  function prevWord(t, i) {
    const m = /([\p{L}\p{N}][\p{L}\p{N}'\u2019-]*)[ \t]+$/u.exec(t.slice(Math.max(0, i - 40), i));
    return m ? m[1] : '';
  }

  // ---- Passive voice
  const BE_RE = "am|is|are|was|were|be|been|being|isn't|aren't|wasn't|weren't|isn\u2019t|aren\u2019t|wasn\u2019t|weren\u2019t";
  const IRREGULAR = ('written given taken made done seen known shown sent built told paid held led left kept brought ' +
    'bought caught taught found sold spent won chosen driven eaten broken spoken stolen forgotten gotten hidden ' +
    'beaten bitten frozen worn torn drawn grown thrown blown flown begun hit put set cut hurt read understood met ' +
    'heard said struck hung fed bound lost lent dealt shot fought sought overseen undertaken rewritten withdrawn ' +
    'forgiven sung rung swung woken ridden shaken mistaken overtaken upheld withheld').split(' ');
  const PASSIVE_RE = new RegExp(WB + '(' + BE_RE + ')\\s+(?:([a-z]+ly)\\s+)?([a-z]{2,}ed|' + IRREGULAR.join('|') + ')' +
    '((?:\\s+[a-z]+){0,2}?)\\s+by\\s+([\\p{L}\\p{N}]+)(?:\\s+([\\p{L}\\p{N}]+))?', 'giud');
  const PASSIVE_SKIP = new Set(('located based situated interested involved married related concerned supposed used ' +
    'tired engaged dressed hundred sacred naked wicked kindred rugged ragged').split(' '));
  const NOT_AGENT = new Set(('far then now default hand mistake accident design email mail phone post courier car ' +
    'train bus plane air law chance noon midnight tomorrow today tonight eod cob end next this monday tuesday ' +
    'wednesday thursday friday saturday sunday january february march april may june july august september ' +
    'october november december itself themselves himself herself myself yourself ourselves week month year ' +
    'close weight volume percent').split(' '));

  const NOT_AGENT_AFTER = new Set(('end beginning start middle time deadline close weekend morning afternoon evening ' +
    'night day week month year quarter summer winter spring fall autumn way margin hour minute second meeting ' +
    'launch date wide large small factor').split(' '));

  // ---- Slang
  const SLANG = {
    gonna: 'going to', wanna: 'want to', gotta: 'have to', kinda: 'kind of', sorta: 'sort of', dunno: "don't know",
    lemme: 'let me', gimme: 'give me', "y'all": 'you all', 'y\u2019all': 'you all', "ain't": 'is not', 'ain\u2019t': 'is not',
    cuz: 'because', coz: 'because', "'cause": 'because', '\u2019cause': 'because', tho: 'though', thru: 'through',
    pls: 'please', plz: 'please', thx: 'thanks', thnx: 'thanks', btw: 'by the way', lol: null, lmao: null, omg: null,
  };
  const SLANG_INITIALISMS = new Set(['btw', 'thx', 'thnx', 'pls', 'plz', 'lol', 'lmao', 'omg']);
  const SLANG_RE = wordRe(Object.keys(SLANG));
  // A lone "u" is "you" only next to words that go with "you".
  const U_BEFORE = new Set(('can could will would are do did thank if have see love miss when let tell call text send ' +
    'help need want ask got hope r').split(' '));
  const U_AFTER = new Set(('are can know have need want will should think got were did do r').split(' '));

  // ---- Split infinitives
  const NOT_ADVERB = new Set(('only family reply supply apply rely fly early july italy ally belly bully daily weekly ' +
    'monthly yearly hourly quarterly nightly lovely friendly likely unlikely ugly silly holy jolly lonely costly ' +
    'timely elderly orderly curly hilly oily chilly deadly lively lowly bubbly smelly wobbly assembly anomaly rally ' +
    'tally folly jelly sally billy emily kelly molly lily holly butterfly firefly dragonfly monopoly comply multiply ' +
    'imply unruly gully sully dally reply homely manly womanly worldly scholarly cowardly friendly underbelly ' +
    'newly').split(' '));
  const NOT_VERB = new Set(('good bad new old different same other remote sure safe high low full empty true false ' +
    'wrong right final real ready many much more most less least few all every each such very own whole entire ' +
    'public private local simple large small big little long short early late great the a an my your our their ' +
    'his her its this that these those it them you me us him and or but of in on at for with from not never non ' +
    'better faster larger bigger smaller higher lower greater easier harder simpler cheaper other former latter ' +
    'later earlier newer older longer shorter wider stronger weaker unique certain clear open free').split(' '));
  const ENT_VERBS = new Set(('represent prevent present implement document invent comment augment supplement ' +
    'complement consent lament repent resent ferment segment cement orient dissent experiment invent').split(' '));
  function plausibleVerb(w) {
    if (w.length < 2 || NOT_VERB.has(w)) return false;
    if (ENT_VERBS.has(w)) return true;
    if (/(?:ing|ed|est|ly|ive|ous|ful|less|able|ible|ical|ial|ual|ary|ness|ment|tion|sion|ity)$/.test(w)) return false;
    if (/(?:ent|ant)$/.test(w) && !ENT_VERBS.has(w)) return false;
    if (/s$/.test(w) && !/(?:ss|us)$/.test(w)) return false;
    return true;
  }

  // ---- Inclusive language: wrong -> alternatives
  const INCLUSIVE = {
    chairman: ['chair', 'chairperson'], chairmen: ['chairs'], mankind: ['humankind', 'humanity'],
    manpower: ['workforce', 'staff'], 'man-made': ['artificial', 'human-made'], manmade: ['artificial', 'human-made'],
    policeman: ['police officer'], policemen: ['police officers'], fireman: ['firefighter'], firemen: ['firefighters'],
    stewardess: ['flight attendant'], stewardesses: ['flight attendants'], mailman: ['mail carrier'],
    mailmen: ['mail carriers'], salesman: ['salesperson'], salesmen: ['salespeople'], businessman: ['businessperson'],
    businessmen: ['businesspeople'], congressman: ['member of Congress'], congressmen: ['members of Congress'],
    freshman: ['first-year student'], freshmen: ['first-year students'],
    whitelist: ['allowlist'], whitelists: ['allowlists'], whitelisted: ['allowlisted'], whitelisting: ['allowlisting'],
    blacklist: ['blocklist', 'denylist'], blacklists: ['blocklists', 'denylists'],
    blacklisted: ['blocklisted', 'denylisted'], blacklisting: ['blocklisting', 'denylisting'],
    'master/slave': ['primary/replica'], 'sanity check': ['quick check', 'confidence check'],
    'sanity checks': ['quick checks', 'confidence checks'], grandfathered: ['legacy', 'exempted'],
    'man hours': ['person-hours', 'work hours'], 'man-hours': ['person-hours', 'work hours'],
    manned: ['staffed', 'crewed'], unmanned: ['uncrewed'],
    'wheelchair-bound': [], 'confined to a wheelchair': [],
    'the elderly': ['older people'], 'the disabled': ['people with disabilities'],
    'the handicapped': ['people with disabilities'],
  };
  const INCLUSIVE_RE = wordRe(Object.keys(INCLUSIVE));
  // "the disabled button", "the elderly woman": only a group noun when what follows is not a noun.
  const GROUP_NEXT = new Set(('are were have had and or in of who to with for at often may can need should will ' +
    'would deserve face living').split(' '));
  const GUYS_RE = /(?<![\p{L}\p{N}_\uE000])(hey|hi|hello|you)([ \t]+)(guys)(?![\p{L}\p{N}_\uE000'\u2019-])/giu;

  // ---- Abbreviations: short -> full. sure:false where the short form is often fine.
  const ABBREVIATIONS = {
    dept: 'department', depts: 'departments', govt: 'government', "gov't": 'government', 'gov\u2019t': 'government',
    mgmt: 'management', mgr: 'manager', mgrs: 'managers', approx: 'approximately', appt: 'appointment',
    appts: 'appointments', info: 'information', misc: 'miscellaneous', acct: 'account', accts: 'accounts',
    addl: 'additional', "add'l": 'additional', 'add\u2019l': 'additional', amt: 'amount', attn: 'attention',
    avg: 'average', bldg: 'building', bldgs: 'buildings', intl: 'international', "int'l": 'international',
    'int\u2019l': 'international', natl: 'national', "nat'l": 'national', 'nat\u2019l': 'national', mtg: 'meeting',
    mtgs: 'meetings', msg: 'message', msgs: 'messages', pkg: 'package', pkgs: 'packages', qty: 'quantity',
    recd: 'received', "rec'd": 'received', 'rec\u2019d': 'received', reqd: 'required', "req'd": 'required',
    'req\u2019d': 'required', tmrw: 'tomorrow', tmw: 'tomorrow', yr: 'year', yrs: 'years', wk: 'week', wks: 'weeks',
    hr: 'hour', hrs: 'hours',
  };
  const ABBR_UNSURE = new Set(['info', 'yr', 'wk', 'hr']);
  // ALL CAPS forms that are certainly the truncation and not an acronym (HR, MSG, AVG are acronyms).
  const ABBR_CAPS_OK = new Set(['dept', 'depts', 'govt', 'mgmt', 'approx', 'appt', 'appts', 'misc', 'acct', 'addl',
    'bldg', 'intl', 'natl', 'qty', 'recd', 'reqd', 'tmrw']);
  const ABBR_RE = new RegExp(WB + '(' + Object.keys(ABBREVIATIONS).sort((a, b) => b.length - a.length).map(esc).join('|') +
    ')(?![\\p{L}\\p{N}_\\uE000@\\/\\\\-])(?![\'\u2019][\\p{L}])(?!\\.[\\p{L}\\p{N}])(\\.?)', 'giu');
  const ABBR_SYMBOL_RE = /(?<![\p{L}\p{N}_\uE000\/.@\\-])(w\/o|w\/|b\/c)(?=[ \t]|[,.;:!?)](?!\S)|$)/giu;
  const ABBR_B4_RE = new RegExp(WB + '(b4)' + WE, 'gu');

  // ---- Dialect spelling. [american, british]; `ize` marks -ize/-ise and -yze/-yse pairs,
  // `ca` marks words where Canadian spelling follows American.
  const DIALECT_PAIRS = [];
  function dp(am, br, flags) { DIALECT_PAIRS.push([am, br, flags || '']); }
  function our(stem, sufs) { for (const s of sufs) dp(stem + 'or' + s, stem + 'our' + s); }
  our('col', ['', 's', 'ed', 'ing', 'ful', 'less']);
  our('fav', ['', 's', 'ed', 'ing', 'able', 'ably', 'ite', 'ites', 'itism']);
  our('hon', ['', 's', 'ed', 'ing', 'able', 'ably']);
  our('lab', ['', 's', 'ed', 'ing', 'er', 'ers']);
  our('neighb', ['', 's', 'hood', 'hoods', 'ing', 'ly']);
  our('behavi', ['', 's', 'al']);
  our('flav', ['', 's', 'ed', 'ing', 'ful', 'less']);
  our('hum', ['', 's', 'ed', 'ing']);
  our('harb', ['', 's', 'ed', 'ing']);
  our('rum', ['', 's', 'ed']);
  our('vap', ['', 's']);
  our('vig', ['']);
  our('arm', ['', 'ed']);
  our('endeav', ['', 's', 'ed', 'ing']);
  our('od', ['', 's', 'less']);
  our('tum', ['', 's']);
  our('cand', ['']);
  our('splend', ['']);
  our('rig', ['']);
  our('ferv', ['']);
  our('parl', ['', 's']);
  dp('center', 'centre'); dp('centers', 'centres'); dp('centered', 'centred'); dp('centering', 'centring');
  dp('theater', 'theatre'); dp('theaters', 'theatres'); dp('fiber', 'fibre'); dp('fibers', 'fibres');
  dp('liter', 'litre'); dp('liters', 'litres'); dp('meager', 'meagre'); dp('somber', 'sombre');
  dp('caliber', 'calibre'); dp('luster', 'lustre'); dp('specter', 'spectre'); dp('maneuver', 'manoeuvre');
  dp('maneuvers', 'manoeuvres'); dp('maneuvered', 'manoeuvred'); dp('maneuvering', 'manoeuvring');
  for (const stem of ['organ', 'real', 'recogn', 'apolog', 'priorit', 'summar', 'emphas', 'custom', 'optim', 'minim',
    'maxim', 'final', 'author', 'standard', 'special', 'util', 'categor', 'critic', 'memor', 'visual', 'normal',
    'personal', 'character', 'modern', 'mobil', 'capital', 'sympath', 'familiar', 'general', 'monet', 'digit',
    'central', 'harmon', 'stabil', 'synchron', 'scrutin', 'symbol', 'jeopard', 'patron', 'agon', 'econom']) {
    for (const s of ['e', 'ed', 'es', 'ing', 'ation', 'ations', 'er', 'ers']) dp(stem + 'iz' + s, stem + 'is' + s, 'ize');
  }
  dp('recognizable', 'recognisable', 'ize');
  for (const s of ['e', 'ed', 'ing']) {
    dp('analyz' + s, 'analys' + s, 'ize'); dp('paralyz' + s, 'paralys' + s, 'ize'); dp('catalyz' + s, 'catalys' + s, 'ize');
  }
  for (const stem of ['travel', 'cancel', 'model', 'label', 'level', 'fuel', 'signal', 'total', 'counsel', 'marvel',
    'dial', 'equal', 'channel', 'tunnel', 'quarrel', 'panel', 'duel', 'shovel', 'snorkel', 'yodel', 'grovel']) {
    dp(stem + 'ed', stem + 'led'); dp(stem + 'ing', stem + 'ling');
  }
  dp('traveler', 'traveller'); dp('travelers', 'travellers'); dp('counselor', 'counsellor');
  dp('counselors', 'counsellors'); dp('jeweler', 'jeweller'); dp('jewelers', 'jewellers');
  dp('marvelous', 'marvellous'); dp('modeler', 'modeller'); dp('modelers', 'modellers');
  dp('fulfill', 'fulfil'); dp('fulfills', 'fulfils'); dp('fulfillment', 'fulfilment');
  dp('enroll', 'enrol'); dp('enrolls', 'enrols'); dp('enrollment', 'enrolment'); dp('enrollments', 'enrolments');
  dp('installment', 'instalment'); dp('installments', 'instalments');
  dp('skillful', 'skilful'); dp('skillfully', 'skilfully'); dp('willful', 'wilful'); dp('willfully', 'wilfully');
  dp('gray', 'grey'); dp('grays', 'greys'); dp('grayed', 'greyed'); dp('grayish', 'greyish'); dp('grayscale', 'greyscale');
  dp('defense', 'defence'); dp('defenses', 'defences'); dp('offense', 'offence'); dp('offenses', 'offences');
  dp('pretense', 'pretence'); dp('catalog', 'catalogue'); dp('catalogs', 'catalogues');
  dp('cataloged', 'catalogued'); dp('cataloging', 'cataloguing');
  dp('aluminum', 'aluminium', 'ca'); dp('jewelry', 'jewellery'); dp('judgment', 'judgement', 'oneway');
  dp('judgments', 'judgements', 'oneway'); dp('aging', 'ageing', 'oneway'); dp('plow', 'plough', 'ca'); dp('plows', 'ploughs', 'ca');
  dp('plowed', 'ploughed', 'ca'); dp('pajamas', 'pyjamas', 'ca'); dp('mold', 'mould'); dp('molds', 'moulds');
  dp('moldy', 'mouldy'); dp('mustache', 'moustache', 'ca'); dp('cozy', 'cosy', 'ca'); dp('airplane', 'aeroplane', 'ca');
  dp('airplanes', 'aeroplanes', 'ca'); dp('sulfur', 'sulphur'); dp('pediatric', 'paediatric');
  dp('pediatrician', 'paediatrician'); dp('estrogen', 'oestrogen'); dp('leukemia', 'leukaemia');
  dp('anemia', 'anaemia'); dp('anesthesia', 'anaesthesia'); dp('encyclopedic', 'encyclopaedic');
  dp('skeptic', 'sceptic'); dp('skeptical', 'sceptical'); dp('skepticism', 'scepticism');
  dp('woolen', 'woollen'); dp('fueled', 'fuelled');
  const AM_TO_BR = new Map();
  const BR_TO_AM = new Map();
  for (const [am, br, flags] of DIALECT_PAIRS) {
    if (!AM_TO_BR.has(am)) AM_TO_BR.set(am, { to: br, flags });
    if (!BR_TO_AM.has(br)) BR_TO_AM.set(br, { to: am, flags });
  }
  const DIALECT_WORD_RE = /(?<![\p{L}\p{N}_\uE000@\/\\.'\u2019])[A-Za-z]{3,}(?![\p{L}\p{N}_\uE000@\/\\])(?!['\u2019][\p{L}])(?!\.[\p{L}\p{N}])/gu;

  // ---- Proper nouns written in lowercase
  const PROPER = {};
  for (const w of ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']) {
    PROPER[w] = cap(w); PROPER[w + 's'] = cap(w) + 's';
  }
  for (const w of ['january', 'february', 'april', 'june', 'july', 'september', 'october', 'november', 'december',
    'english', 'spanish', 'french', 'german', 'chinese', 'japanese', 'american', 'british', 'european', 'african',
    'asian', 'christmas', 'easter', 'google', 'microsoft', 'gmail', 'facebook', 'instagram', 'america', 'europe',
    'africa', 'asia', 'australia', 'canada', 'england', 'france', 'germany', 'india', 'japan', 'mexico', 'london',
    'paris', 'tokyo']) PROPER[w] = cap(w);
  Object.assign(PROPER, {
    linkedin: 'LinkedIn', youtube: 'YouTube', whatsapp: 'WhatsApp', 'new york': 'New York',
    'los angeles': 'Los Angeles', 'san francisco': 'San Francisco', 'united states': 'United States',
    'united kingdom': 'United Kingdom', americans: 'Americans', europeans: 'Europeans',
  });
  const PROPER_RE = wordRe(Object.keys(PROPER), 'gu');
  const MONTH_IF_DATE_RE = new RegExp(WB + '(may|march|august)(?=[ \\t]+\\d{1,2}(?!\\d))', 'gu');

  // ---- Oxford comma
  const LIST_INTRO = new Set(('after before when while if unless although though because since as once until in on ' +
    'at during for by with without from to into yes no however also then so well sure thanks thank hi hello hey dear ' +
    'ok okay today tomorrow yesterday tonight first second third finally lastly meanwhile otherwise instead still ' +
    'besides overall again now here there please note sorry oh plus and but or nor yet that which who where whom ' +
    'whose what next').split(' '));
  const LIST_END_WORDS = new Set(('from to for in on at with by are is were was will would have has had should can ' +
    'could that which who as').split(' '));
  const NOT_ITEM_START = new Set(['then', 'so', 'also', 'now', 'yet', 'not', 'that', 'which', 'if', 'when']);
  function listItem(seg, max) {
    // seg is the raw text of one item; 1..max words of letters only.
    if (!/^[\p{L}'\u2019\- \t]+$/u.test(seg)) return null;
    const words = seg.trim().split(/[ \t]+/).filter(Boolean);
    if (words.length < 1 || words.length > max) return null;
    if (words.some((w) => PRONOUNS.has(w.toLowerCase()))) return null;
    return words;
  }
  // The list the conjunction at [c0, c1) closes: B is the item before it, A the one before that.
  function listBefore(t, c0) {
    // B: back to the previous comma; must be 1-3 words.
    const s = t.slice(Math.max(0, c0 - 200), c0);
    const lastDelim = Math.max(s.lastIndexOf(','), s.lastIndexOf(';'), s.lastIndexOf(':'), s.lastIndexOf('.'),
      s.lastIndexOf('!'), s.lastIndexOf('?'), s.lastIndexOf('('), s.lastIndexOf(')'), s.lastIndexOf('\n'));
    if (lastDelim < 0 || s[lastDelim] !== ',') return false;
    if (!listItem(s.slice(lastDelim + 1), 3)) return false;
    // A: the piece before that comma.
    const a = s.slice(0, lastDelim);
    const d2 = Math.max(a.lastIndexOf(','), a.lastIndexOf(';'), a.lastIndexOf(':'), a.lastIndexOf('.'),
      a.lastIndexOf('!'), a.lastIndexOf('?'), a.lastIndexOf('('), a.lastIndexOf(')'), a.lastIndexOf('\n'));
    if (d2 < 0 && c0 > 200) return false;
    const piece = a.slice(d2 + 1);
    if (!/^[\p{L}'\u2019\- \t]+$/u.test(piece)) return false;
    const words = piece.trim().split(/[ \t]+/).filter(Boolean);
    if (!words.length) return false;
    const first = words[0].toLowerCase();
    if (LIST_INTRO.has(first) || /ly$/.test(first)) return false;
    return true;
  }
  const LIST_TAIL_RE = /[ \t]*(?:[.,;:!?)\n]|$)/y;
  function listAfter(t, i) {
    // C: 1-3 words, then punctuation, a line end, the end, or a word that starts the predicate.
    const m = /^((?:\p{L}[\p{L}'\u2019-]*)(?:[ \t]+\p{L}[\p{L}'\u2019-]*){0,3})/u.exec(t.slice(i, i + 120));
    if (!m) return false;
    const words = m[1].split(/[ \t]+/);
    if (PRONOUNS.has(words[0].toLowerCase()) || NOT_ITEM_START.has(words[0].toLowerCase())) return false;
    let n = 0;
    while (n < words.length && n < 3 && !(n > 0 && LIST_END_WORDS.has(words[n].toLowerCase()))) n++;
    if (words.slice(0, n).some((w) => PRONOUNS.has(w.toLowerCase()))) return false;
    if (n < words.length) return LIST_END_WORDS.has(words[n].toLowerCase());
    LIST_TAIL_RE.lastIndex = i + m[1].length;
    return LIST_TAIL_RE.test(t);
  }

  // ---- Paragraph ends
  const QUESTION_START_RE = /^(?:who|whom|whose|what|when|where|why|how|which|is|are|am|was|were|do|does|did|can|could|would|will|should|shall|may|might|have|has|had|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|can't|couldn't|won't|wouldn't|shouldn't|haven't|hasn't)\b/i;
  const GREETING_RE = /^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening)|greetings|morning|afternoon)\b/i;
  const SIGNOFF_RE = /^(?:thanks|thank you|many thanks|best|regards|kind regards|warm regards|best regards|sincerely|cheers|all the best|talk soon|see you|take care|love|yours|respectfully|with thanks|thanks again|thx)\b/i;
  const SMALL_WORDS = new Set(['a', 'an', 'the', 'of', 'and', 'or', 'for', 'to', 'in', 'on', 'at', 'by', 'with', 'vs', 'from', 'nor', 'but', 'is']);
  function looksLikeHeading(line) {
    const words = line.trim().split(/\s+/);
    if (!/[a-z]/.test(line)) return true; // ALL CAPS
    if (words.length > 8) return false;
    return words.every((w, i) => !LETTER.test(w[0]) || isUpper(w[0]) || (i > 0 && SMALL_WORDS.has(w.toLowerCase())));
  }
  function looksLikeName(line) {
    const words = line.trim().split(/\s+/);
    return words.length >= 1 && words.length <= 3 && words.every((w) => /^\p{Lu}[\p{L}.'\u2019-]*,?$/u.test(w));
  }

  // The first line of the text when it is nothing but a greeting and has no closing
  // punctuation: a greeting word, then up to four names or words like "everyone".
  const GREETING_LINE_RE = new RegExp('^(\\s*)((?:[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Gg]reetings|[Gg]ood [Mm]orning|[Gg]ood [Aa]fternoon|[Gg]ood [Ee]vening)'
    + "(?:[ \\t]+(?:there|all|everyone|everybody|team|folks|both|again|guys|y['\u2019]all|\\p{Lu}[\\p{L}.'\u2019-]*)){0,4})"
    + '[ \\t]*\\r?\\n(?=[\\s\\S]*\\S)', 'u');

  // DETECTORS-BEGIN
  const DETECTORS = {
    passive(text) {
      const t = masked(text);
      const out = [];
      each(PASSIVE_RE, t, (m) => {
        const part = m[3].toLowerCase();
        if (PASSIVE_SKIP.has(part)) return;
        if (/eed$/.test(part) && !/^(?:agreed|freed|guaranteed|decreed)$/.test(part)) return;
        const agent = m[5].toLowerCase();
        if (NOT_AGENT.has(agent) || /^\d/.test(agent)) return;
        // "by the end of May", "by this time", "by a wide margin": not who did it.
        if (/^(?:the|a|an|this|that|next|then)$/.test(agent) && m[6] && NOT_AGENT_AFTER.has(m[6].toLowerCase())) return;
        out.push({ offset: m.index, length: m.indices[3][1] - m.index,
          message: 'This looks like passive voice. Consider putting the one who acts first.',
          replacements: [], heuristic: true });
      });
      return out;
    },

    longSentences(text) {
      const t = masked(text);
      const out = [];
      const re = /[^\n]+/g;
      each(re, t, (line) => {
        const ends = /[.!?]+["\u201D\u2019)]*(?=\s|$)/g;
        let start = 0;
        const segs = [];
        let e;
        while ((e = ends.exec(line[0]))) { segs.push([start, e.index + e[0].length]); start = e.index + e[0].length; }
        if (start < line[0].length) segs.push([start, line[0].length]);
        for (const [s0, s1] of segs) {
          const seg = line[0].slice(s0, s1);
          const words = [];
          const wr = /[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu;
          let w;
          while ((w = wr.exec(seg))) words.push([w.index, w.index + w[0].length]);
          if (words.length > 35) {
            const off = line.index + s0 + words[0][0];
            out.push({ offset: off, length: line.index + s0 + words[3][1] - off,
              message: `This sentence has ${words.length} words. Consider splitting it.`,
              replacements: [], heuristic: true });
          }
        }
      });
      return out;
    },

    slang(text) {
      const t = masked(text);
      const out = [];
      each(SLANG_RE, t, (m) => {
        const orig = m[1];
        const key = orig.toLowerCase();
        let rep = SLANG[key];
        let sure = true;
        const prev = prevWord(t, m.index).toLowerCase().replace('\u2019', "'");
        if (key === 'gotta') {
          if (/'ve$/.test(prev) || prev === 'have' || prev === 'has') rep = 'got to';
          else if (!['i', 'we', 'you', 'they'].includes(prev)) sure = false;
        }
        if (key === "ain't" || key === 'ain\u2019t') {
          rep = prev === 'i' ? 'am not' : ['we', 'you', 'they'].includes(prev) ? 'are not' : 'is not';
          sure = false;
        }
        if (rep === null) {
          out.push({ offset: m.index, length: orig.length, message: `${q(orig)} is too casual for this kind of writing.`,
            replacements: [] });
          return;
        }
        let fixed;
        if (allCaps(orig) && SLANG_INITIALISMS.has(key)) fixed = sentenceStart(t, m.index) ? cap(rep) : rep;
        else fixed = matchCase(orig, rep);
        out.push({ offset: m.index, length: orig.length,
          message: `Use ${q(rep)} instead of ${q(orig)} in this kind of writing.`, replacements: [fixed], sure });
      });
      each(/(?<= )u(?= )/g, t, (m) => {
        const before = prevWord(t, m.index).toLowerCase();
        const after = nextWord(t, m.index + 1).toLowerCase();
        if (!U_BEFORE.has(before) && !U_AFTER.has(after)) return; // "the value of u is 3"
        out.push({ offset: m.index, length: 1, message: `Write ${q('you')} in full.`, replacements: ['you'], sure: false });
      });
      return out;
    },

    splitInfinitives(text) {
      const t = masked(text);
      const out = [];
      const re = new RegExp(WB + '([Tt]o)([ \\t]+)([a-z]{3,}ly|really)([ \\t]+)([a-z]+)' + WE, 'gu');
      each(re, t, (m) => {
        const adv = m[3];
        const verb = m[5];
        if (NOT_ADVERB.has(adv) || !plausibleVerb(verb)) return;
        const offset = m.index + m[1].length + m[2].length;
        const length = adv.length + m[4].length + verb.length;
        if (adv === 'really') {
          out.push({ offset, length, message: `${q(adv)} splits ${q('to ' + verb)}.`, replacements: [], sure: false });
          return;
        }
        out.push({ offset, length, message: `${q(adv)} splits ${q('to ' + verb)}. Consider moving it after the verb.`,
          replacements: [verb + ' ' + adv], sure: false });
      });
      return out;
    },

    conjunctionStart(text) {
      const t = masked(text);
      const out = [];
      const re = /(?<![\p{L}\p{N}_\uE000'\u2019-])(And|But|Or|So|Yet)(,?)([ \t]+)(\p{L}[\p{L}'\u2019-]*)/gu;
      const SO_NEXT = new Set(("i we you they he she it the this these those there our my your their let's let\u2019s " +
        "if now what how why i'm i\u2019m we're we\u2019re it's it\u2019s").split(' '));
      each(re, t, (m) => {
        if (!sentenceStart(t, m.index)) return;
        const conj = m[1];
        const next = m[4];
        const nl = next.toLowerCase();
        if (!m[2]) {
          if ((conj === 'So' && (nl === 'far' || nl === 'that')) || (conj === 'Or' && nl === 'else') ||
            (conj === 'Yet' && nl === 'another')) return;
          if ((conj === 'So' || conj === 'Yet') && !SO_NEXT.has(nl)) return;
        }
        const length = m[0].length;
        out.push({ offset: m.index, length, message: `Avoid starting a sentence with ${q(conj)} in academic writing.`,
          replacements: [cap(next)], sure: false });
      });
      return out;
    },

    inclusive(text) {
      const t = masked(text);
      const out = [];
      each(INCLUSIVE_RE, t, (m) => {
        const orig = m[1];
        const key = orig.toLowerCase();
        let offset = m.index;
        let length = orig.length;
        let reps = INCLUSIVE[key].slice();
        if (key.startsWith('the ')) {
          const nxt = t.slice(m.index + orig.length);
          const nw = nextWord(t, m.index + orig.length).toLowerCase();
          if (!(/^[ \t]*(?:[.,;:!?)\n]|$)/.test(nxt) || GROUP_NEXT.has(nw))) return;
        }
        if (key === 'freshman' && isLower(nextWord(t, m.index + orig.length)[0])) reps = ['first-year'];
        if (key === 'wheelchair-bound' || key === 'confined to a wheelchair') {
          const pm = /\b(is|was|are|were)[ \t]+$/i.exec(t.slice(Math.max(0, m.index - 8), m.index));
          if (pm) {
            offset = m.index - pm[0].length;
            length = orig.length + pm[0].length;
            const v = pm[1].toLowerCase();
            reps = [v === 'is' ? 'uses a wheelchair' : v === 'are' ? 'use wheelchairs' : 'used a wheelchair'];
            if (v === 'were') reps = ['used wheelchairs'];
            out.push({ offset, length, message: `Consider ${q(reps[0])} instead of ${q(text.substr(offset, length))}.`,
              replacements: reps.map((r) => matchCase(pm[1], r)) });
          } else {
            out.push({ offset, length, message: `Consider describing this as someone who uses a wheelchair.`, replacements: [] });
          }
          return;
        }
        out.push({ offset, length, message: `Consider ${reps.map(q).join(' or ')} instead of ${q(orig)}.`,
          replacements: reps.map((r) => matchCase(orig, r)) });
      });
      each(GUYS_RE, t, (m) => {
        const lead = m[1].toLowerCase();
        const off = m.index + m[1].length + m[2].length;
        const reps = lead === 'you' ? ['all'] : ['everyone', 'all'];
        out.push({ offset: off, length: m[3].length,
          message: lead === 'you' ? `Consider ${q('you all')} instead of ${q('you guys')}.` : `Consider ${q('everyone')} or ${q('all')} instead of ${q('guys')}.`,
          replacements: reps.map((r) => matchCase(m[3], r)) });
      });
      return out;
    },

    abbreviations(text) {
      const t = masked(text);
      const out = [];
      each(ABBR_RE, t, (m) => {
        const orig = m[1];
        const key = orig.toLowerCase();
        if (allCaps(orig) && !ABBR_CAPS_OK.has(key)) return;
        if (!allCaps(orig) && orig !== key && orig !== cap(key)) return; // mIxEd case
        let rep = matchCase(orig, ABBREVIATIONS[key]);
        if (m[2]) {
          const after = t.slice(m.index + m[0].length, m.index + m[0].length + 3);
          if (after === '' || /^[ \t]*(?:\n|$)/.test(after) || /^[ \t]+\p{Lu}/u.test(after)) rep += '.';
        }
        out.push({ offset: m.index, length: m[0].length, message: `Write ${q(ABBREVIATIONS[key])} in full.`,
          replacements: [rep], sure: !ABBR_UNSURE.has(key) });
      });
      each(ABBR_SYMBOL_RE, t, (m) => {
        const key = m[1].toLowerCase();
        const full = key === 'w/o' ? 'without' : key === 'w/' ? 'with' : 'because';
        out.push({ offset: m.index, length: m[1].length, message: `Write ${q(full)} in full.`,
          replacements: [matchCase(m[1][0], full)] });
      });
      each(ABBR_B4_RE, t, (m) => {
        out.push({ offset: m.index, length: 2, message: `Write ${q('before')} in full.`, replacements: ['before'] });
      });
      return out;
    },

    dialect(text, value) {
      const t = masked(text);
      const out = [];
      const toAm = value === 'american';
      const map = toAm ? BR_TO_AM : AM_TO_BR;
      const label = toAm ? 'American' : value === 'canadian' ? 'Canadian' : value === 'australian' ? 'Australian' : 'British';
      each(DIALECT_WORD_RE, t, (m) => {
        const w = m[0];
        const hit = map.get(w.toLowerCase());
        if (!hit) return;
        if (w !== w.toLowerCase() && !allCaps(w) && w !== cap(w.toLowerCase())) return;
        if (!toAm && hit.flags === 'oneway') return;
        if (value === 'canadian' || value === 'australian') {
          if (hit.flags === 'ize') return;
          if (value === 'canadian' && hit.flags === 'ca') return;
        }
        if (isUpper(w[0]) && !allCaps(w) && !sentenceStart(t, m.index)) return; // likely a name
        out.push({ offset: m.index, length: w.length, message: `${label} spelling: ${q(hit.to)}.`,
          replacements: [matchCase(w, hit.to)] });
      });
      return out;
    },

    capSentences(text) {
      const t = masked(text);
      const out = [];
      const KEEP_LOWER = /^(?:npm|pnpm|git|iphone|ipad|ipod|imac|icloud|itunes|ios|ebay|macos|www)$/;
      const consider = (i) => {
        const m = /^[a-z][\p{L}\p{N}_'\u2019.\/@:\\-]*/u.exec(t.slice(i, i + 60));
        if (!m) return;
        let word = m[0].replace(/[.:]+$/, '');
        if (/[A-Z0-9_.\/@:\\\uE000]/.test(word) || /[A-Z]/.test(word.slice(1)) || KEEP_LOWER.test(word.toLowerCase())) return;
        if (/^[(=[{]/.test(t[i + word.length] || '')) return;
        word = /^[\p{L}'\u2019-]+/u.exec(word)[0];
        out.push({ offset: i, length: word.length, message: 'Start the sentence with a capital letter.',
          replacements: [cap(word)] });
      };
      // Start of the text or of a paragraph.
      each(/(?:^|\n)([ \t]*)(?=[a-z])/g, t, (m) => {
        const nl = t[m.index] === '\n';
        const i = m.index + (nl ? 1 : 0) + m[1].length;
        if (nl) {
          const prevStart = t.lastIndexOf('\n', m.index - 1) + 1;
          const prevLine = t.slice(prevStart, m.index).replace(/[ \t]+$/, '');
          const blank = prevLine.trim() === '';
          const ended = /[.!?]["\u201D\u2019)]?$/.test(prevLine) &&
            !(/\.$/.test(prevLine) && abbrevPeriod(t, prevStart + prevLine.length - 1));
          const greeting = /^\s*(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b.{0,40},$/i.test(prevLine);
          if (!blank && !ended && !greeting) return;
        }
        consider(i);
      });
      // After the end of a sentence on the same line. Not after a closing quotation
      // mark: “Ready?” he asked.
      each(/([.!?])([ \t]+)(?=[a-z])/g, t, (m) => {
        if (m[1] === '.' && abbrevPeriod(t, m.index)) return;
        if (m[1] !== '.' && t[m.index - 1] === '.') return;
        consider(m.index + m[0].length);
      });
      return out;
    },

    capProper(text) {
      const t = masked(text);
      const out = [];
      each(PROPER_RE, t, (m) => {
        const w = m[1];
        if (w === 'google' && /^(?:it|that|this|them|him|her|me)$/.test(nextWord(t, m.index + w.length))) return;
        out.push({ offset: m.index, length: w.length, message: `Write ${q(PROPER[w])} with a capital letter.`,
          replacements: [PROPER[w]] });
      });
      each(MONTH_IF_DATE_RE, t, (m) => {
        out.push({ offset: m.index, length: m[1].length, message: `Write ${q(cap(m[1]))} with a capital letter.`,
          replacements: [cap(m[1])] });
      });
      return out;
    },

    oxfordComma(text, value) {
      const t = masked(text);
      const out = [];
      if (value === 'never') {
        each(/,([ \t]+)(and|or)([ \t]+)/g, t, (m) => {
          if (!listBefore(t, m.index)) return;
          if (!listAfter(t, m.index + m[0].length)) return;
          out.push({ offset: m.index, length: 1 + m[1].length + m[2].length,
            message: `Leave out the comma before ${q(m[2])} at the end of a list.`, replacements: [' ' + m[2]], heuristic: true });
        });
      } else if (value === 'always') {
        each(/(?<=[\p{L}'\u2019])([ \t]+)(and|or)([ \t]+)/gu, t, (m) => {
          if (!listBefore(t, m.index)) return;
          if (!listAfter(t, m.index + m[0].length)) return;
          out.push({ offset: m.index, length: m[1].length + m[2].length,
            message: `Add a comma before ${q(m[2])} at the end of a list.`, replacements: [', ' + m[2]], heuristic: true });
        });
      }
      return out;
    },

    // "Hi everyone" on the line that opens a message, once another line follows it.
    greetingComma(text) {
      const t = masked(text);
      const m = GREETING_LINE_RE.exec(t);
      if (!m) return [];
      const start = m.index + m[1].length;
      const line = m[2];
      if (text.substr(start, line.length) !== line) return []; // part of the line is a link, a mention or code
      const word = /[^ \t]+$/.exec(line)[0];
      return [{ offset: start + line.length - word.length, length: word.length,
        message: 'Add a comma after the greeting.', replacements: [word + ','] }];
    },

    emDashes(text) {
      const t = masked(text);
      const out = [];
      each(/(?<=\p{L})(--|[ \t]--[ \t])(?=\p{L})/gu, t, (m) => {
        out.push({ offset: m.index, length: m[0].length, message: 'Use an em dash (\u2014) here.', replacements: ['\u2014'] });
      });
      each(/(?<=\p{L})([ \t][-\u2013][ \t])(?=\p{L})/gu, t, (m) => {
        const [s] = paraBounds(t, m.index);
        if (/^[ \t]*[-\u2013*\u2022][ \t]/.test(t.slice(s, s + 8))) return; // a list item
        out.push({ offset: m.index, length: m[0].length, message: 'Use an em dash (\u2014) here.',
          replacements: ['\u2014'], sure: false });
      });
      return out;
    },

    quotePunctuation(text) {
      const t = masked(text);
      const out = [];
      each(/(["\u201D])([.,])(?![.,])/g, t, (m) => {
        const i = m.index;
        const [s] = paraBounds(t, i);
        const seg = t.slice(s, i);
        let open;
        if (m[1] === '"') {
          if ((seg.match(/"/g) || []).length % 2 !== 1) return;
          open = s + seg.lastIndexOf('"');
        } else {
          const o = seg.lastIndexOf('\u201C');
          if (o < 0 || seg.lastIndexOf('\u201D') > o) return;
          open = s + o;
        }
        if (open > 0 && !/[\s(\[\u2014-]/.test(t[open - 1])) return; // inch marks, odd quoting
        const content = t.slice(open + 1, i);
        if (content !== content.trim() || !/\p{L}{2,}/u.test(content)) return;
        if (/[{}()<>=;_\\\/|`$#@\uE000]/.test(content) || /\.[A-Za-z0-9]{1,5}$/.test(content)) return;
        if (/[.,!?;:\u2026]$/.test(content)) return;
        out.push({ offset: i, length: 2,
          message: m[2] === '.' ? 'Put the period inside the quotation marks.' : 'Put the comma inside the quotation marks.',
          replacements: [m[2] + m[1]] });
      });
      return out;
    },

    paragraphEnd(text) {
      const t = masked(text);
      const out = [];
      const lines = [];
      let pos = 0;
      for (const line of t.split('\n')) { lines.push([pos, line]); pos += line.length + 1; }
      let lastNonEmpty = -1;
      for (let k = 0; k < lines.length; k++) if (lines[k][1].trim()) lastNonEmpty = k;
      for (let k = 0; k < lastNonEmpty; k++) {
        const [start, line] = lines[k];
        const trimmed = line.trim();
        if (!/[\p{L}\p{N}]$/u.test(trimmed)) continue; // has closing punctuation, a URL, an emoji...
        const words = trimmed.match(/[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu) || [];
        if (words.length < 6) continue;
        if (/^(?:[-*\u2022>|]|\d+[.)])/.test(trimmed)) continue; // list items, quoted replies, tables
        if (looksLikeHeading(trimmed) || GREETING_RE.test(trimmed) || SIGNOFF_RE.test(trimmed)) continue;
        const next = lines[k + 1][1];
        if (next.trim()) {
          if (looksLikeName(next)) continue; // a sign-off line followed by a name
          if (/^[ \t]*[\p{Ll}\p{N}]/u.test(next)) continue; // the sentence goes on in the next line
          if (trimmed.length >= 60) continue; // probably a hard-wrapped paragraph
        }
        const lw = /[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*$/u.exec(trimmed)[0];
        const end = start + line.replace(/\s+$/, '').length;
        // A period is the sure fix for a statement. A paragraph that reads like a question
        // may want a question mark, so that one is left for the writer to choose.
        const question = QUESTION_START_RE.test(trimmed.replace(/^[^\p{L}]+/u, ''));
        out.push({ offset: end - lw.length, length: lw.length,
          message: question ? 'End the paragraph with a period, or a question mark if it asks something.' : 'End the paragraph with a period.',
          replacements: [text.slice(end - lw.length, end) + '.'], sure: !question });
      }
      return out;
    },

    slashSpacing(text) {
      const t = masked(text);
      const out = [];
      const busy = new Set();
      each(/[^\n]+/g, t, (line) => {
        if ((line[0].match(/[ \t]\/|\/[ \t]/g) || []).length >= 2) busy.add(line.index);
      });
      each(/(?<=\p{L})([ \t]+\/[ \t]*|\/[ \t]+)(?=\p{L})/gu, t, (m) => {
        const [s] = paraBounds(t, m.index);
        if (busy.has(s)) return;
        const before = /\p{L}+$/u.exec(t.slice(Math.max(0, m.index - 30), m.index))[0];
        const after = /^\p{L}+/u.exec(t.slice(m.index + m[0].length, m.index + m[0].length + 30))[0];
        if (isUpper(before[0]) && isUpper(after[0])) return; // labels and breadcrumbs: "Settings / Privacy"
        out.push({ offset: m.index, length: m[0].length, message: 'Remove the spaces around the slash.', replacements: ['/'] });
      });
      return out;
    },

    ellipses(text) {
      const TRAIL_WS_RE = /\s*/y;
      const t = masked(text);
      const out = [];
      each(/\.{3,}|\u2026/g, t, (m) => {
        const i = m.index;
        const end = i + m[0].length;
        const [s, e] = paraBounds(t, i);
        const line = t.slice(s, e);
        if (/[{}]|=>|;\s*$/.test(line)) return;
        let b = i;
        while (b > s && (t[b - 1] === ' ' || t[b - 1] === '\t')) b--;
        if (b === s || !/[\p{L}\p{N}]/u.test(t[b - 1])) return;
        if (insideQuote(t, i)) return;
        TRAIL_WS_RE.lastIndex = end;
        TRAIL_WS_RE.test(t);
        if (TRAIL_WS_RE.lastIndex >= t.length) return; // the end of the text: still typing
        const rest = t.slice(end, end + 3);
        let rep;
        let sure = true;
        if (/^[ \t]*\n/.test(rest) || /^[ \t]+\p{Lu}/u.test(rest)) rep = '.';
        else if (/^[ \t]+\p{Ll}/u.test(rest)) { rep = ','; sure = false; } else return;
        out.push({ offset: b, length: end - b,
          message: rep === '.' ? 'Use a period instead of the ellipsis.' : 'Use a comma instead of the ellipsis.',
          replacements: [rep], sure });
      });
      return out;
    },

    timeSpacing(text) {
      const t = masked(text);
      const out = [];
      each(/(?<![\p{L}\p{N}_:.,\/\\\uE000$])((?:1[0-2]|0?[1-9])(?::[0-5]\d)?)([aApP]\.?[mM]\.?)(?![\p{L}\p{N}_])/gu, t, (m) => {
        const ap = m[2];
        const shown = /\./.test(ap.slice(0, -1)) ? ap : ap.replace(/\.$/, '');
        out.push({ offset: m.index, length: m[0].length, message: `Put a space between the time and ${q(shown)}.`,
          replacements: [m[1] + ' ' + ap] });
      });
      return out;
    },
  };
  // DETECTORS-END

  PM.styleCheck = function (text, settings) {
    const out = [];
    if (!text || !settings || settings.writingPrefsEnabled === false) return out;
    const values = PM.styleValues(settings);
    const ctx = { formality: PM.styleFormality(settings) };
    for (const p of PM.STYLE_PREFS) {
      const detect = DETECTORS[p.id];
      if (!detect || p.engine === 'claude' || !PM.styleOn(p, settings)) continue;
      let found = [];
      try { found = detect(text, values[p.id], ctx) || []; } catch (e) { found = []; }
      for (const f of found) {
        if (!(f.length > 0) || f.offset < 0 || f.offset + f.length > text.length) continue;
        const replacements = (f.replacements || []).filter((r) => typeof r === 'string');
        out.push({
          offset: f.offset, length: f.length, message: f.message, shortMessage: p.title,
          replacements, type: 'style', ruleId: 'ST_' + p.id.replace(/[A-Z]/g, (c) => '_' + c).toUpperCase(),
          pref: p.id, source: 'style',
          // Applied unasked only when the fix is mechanical and there is exactly one.
          autoFix: !!p.auto && replacements.length === 1 && f.sure !== false,
          // A pattern's guess that Claude may overrule once it has read the sentence.
          heuristic: f.heuristic === true,
        });
      }
    }
    out.sort((a, b) => a.offset - b.offset || b.length - a.length);
    // One mark per stretch of text: the earlier, longer one wins.
    const kept = [];
    let end = -1;
    for (const i of out) {
      if (i.offset < end) continue;
      kept.push(i);
      end = i.offset + i.length;
    }
    return kept;
  };
  PM._style = { DETECTORS };
})(typeof globalThis !== 'undefined' ? globalThis : this);
