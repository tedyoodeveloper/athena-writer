/*
 * Built-in rules engine. Runs entirely on the device; English only.
 *
 * PM.localCheck(text) returns a list of issues:
 *   { offset, length, message, shortMessage, replacements: [string],
 *     type: 'spelling' | 'grammar' | 'punctuation' | 'style',
 *     ruleId, source: 'local' }
 *
 * Offsets are UTF-16 code units into `text`, the same as String#slice.
 * To add a rule, append to PATTERNS (simple regex rules) or RULES (rules that
 * need custom logic), then add a case to test/rules.test.html.
 */
(function (root) {
  const PM = (root.AthenaWriter = root.AthenaWriter || {});

  // ---------------------------------------------------------------------------
  // Masking: URLs, emails, @mentions, #tags and `code` are blanked out (same
  // length, so offsets stay valid) so rules never fire inside them.
  const MASK_CHAR = '\uE000';
  const MASK_RE =
    /```[\s\S]*?```|`[^`\n]*`|\b(?:https?:\/\/|www\.)[^\s<>"'`]+|(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?<=^|\s)[@#][\w.-]+/g;

  function mask(text) {
    return text.replace(MASK_RE, (m) => MASK_CHAR.repeat(m.length));
  }

  function matchCase(original, replacement) {
    if (!replacement) return replacement;
    if (original.length > 1 && original === original.toUpperCase() && original !== original.toLowerCase()) {
      return replacement.toUpperCase();
    }
    const first = original[0];
    if (first && first !== first.toLowerCase()) {
      return replacement[0].toUpperCase() + replacement.slice(1);
    }
    return replacement;
  }

  function issue(offset, length, message, replacements, type, ruleId, shortMessage) {
    return { offset, length, message, shortMessage, replacements, type, ruleId, source: 'local' };
  }

  function eachMatch(re, s, fn) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      fn(m);
      if (m[0].length === 0) re.lastIndex++;
    }
  }

  // ---------------------------------------------------------------------------
  // Common misspellings: wrong -> right. Keep entries unambiguous: never list a
  // word that is itself a real English word.
  const MISSPELLINGS = {
    accomodate: 'accommodate', accomodation: 'accommodation', acheive: 'achieve',
    acheived: 'achieved', accross: 'across', adress: 'address', agressive: 'aggressive',
    alot: 'a lot', alittle: 'a little', apparantly: 'apparently', appearence: 'appearance',
    arguement: 'argument', aswell: 'as well', atleast: 'at least', basicly: 'basically',
    beacuse: 'because', becuase: 'because', begining: 'beginning', beleive: 'believe',
    belive: 'believe', beautifull: 'beautiful', buisness: 'business', calender: 'calendar',
    carefull: 'careful', catagory: 'category', cemetary: 'cemetery', collegue: 'colleague',
    comming: 'coming', commited: 'committed', completly: 'completely', concious: 'conscious',
    curiousity: 'curiosity', definately: 'definitely', definatly: 'definitely',
    dissapoint: 'disappoint', dissapointed: 'disappointed', eachother: 'each other',
    embarass: 'embarrass', embarassed: 'embarrassed', enviroment: 'environment',
    everytime: 'every time', existance: 'existence', experiance: 'experience',
    familar: 'familiar', finaly: 'finally', foriegn: 'foreign', freind: 'friend',
    garantee: 'guarantee', gaurd: 'guard', goverment: 'government', grammer: 'grammar',
    happend: 'happened', harrass: 'harass', hieght: 'height', immediatly: 'immediately',
    incase: 'in case', independant: 'independent', infact: 'in fact', interupt: 'interrupt',
    knowlege: 'knowledge', liason: 'liaison', libary: 'library', lisence: 'license',
    maintainance: 'maintenance', millenium: 'millennium', mispell: 'misspell',
    neccessary: 'necessary', necesary: 'necessary', noticable: 'noticeable',
    occassion: 'occasion', occassionally: 'occasionally', occured: 'occurred',
    occurence: 'occurrence', ocurred: 'occurred', persistant: 'persistent',
    posession: 'possession', prefered: 'preferred', privelege: 'privilege',
    probaly: 'probably', pronounciation: 'pronunciation', publically: 'publicly',
    recieve: 'receive', recieved: 'received', recieving: 'receiving', reccomend: 'recommend',
    recomend: 'recommend', refered: 'referred', relevent: 'relevant', religous: 'religious',
    remeber: 'remember', resistence: 'resistance', responsability: 'responsibility',
    rythm: 'rhythm', seperate: 'separate', seperately: 'separately', sieze: 'seize',
    similiar: 'similar', sincerly: 'sincerely', speach: 'speech', succesful: 'successful',
    successfull: 'successful', supercede: 'supersede', suprise: 'surprise',
    suprised: 'surprised', tendancy: 'tendency', thankyou: 'thank you', thier: 'their',
    threshhold: 'threshold', tomorow: 'tomorrow', tommorow: 'tomorrow', tounge: 'tongue',
    truely: 'truly', unfortunatly: 'unfortunately', untill: 'until', usualy: 'usually',
    wellcome: 'welcome', wierd: 'weird', wich: 'which', whith: 'with', writting: 'writing',
    teh: 'the', adn: 'and', taht: 'that', waht: 'what',
    // Contractions typed without the apostrophe (only forms that are not words themselves).
    dont: "don't", doesnt: "doesn't", didnt: "didn't", isnt: "isn't", arent: "aren't",
    wasnt: "wasn't", werent: "weren't", couldnt: "couldn't", wouldnt: "wouldn't",
    shouldnt: "shouldn't", havent: "haven't", hasnt: "hasn't", hadnt: "hadn't",
    youre: "you're", theyre: "they're", thats: "that's", youve: "you've", theyve: "they've",
    weve: "we've", couldve: "could've", wouldve: "would've", shouldve: "should've",
    // These are rare words too ("hows" and "whats" as plurals), but in writing they are almost
    // always the contraction.
    hows: "how's", whats: "what's", wheres: "where's", whos: "who's", heres: "here's",
    theres: "there's", im: "I'm", ive: "I've", youll: "you'll", theyll: "they'll",
    itll: "it'll", thatll: "that'll",
  };

  // ---------------------------------------------------------------------------
  // Simple regex rules: [ruleId, type, regex, replacements, message, shortMessage]
  // `replacements` is either a list (case is matched to the original) or a
  // function (match) => list.
  const PATTERNS = [
    ['PM_COULD_OF', 'grammar',
      /(?<=\b(?:could|should|would|must|might|may)(?:n['’]t)?[ \t]+)of\b/gi, ['have'],
      'After “could”, “should”, “would” and similar words, use “have”, not “of”.', 'Verb form'],
    ['PM_THEN_THAN', 'grammar',
      /(?<=\b(?:more|less|better|worse|bigger|smaller|greater|fewer|larger|faster|slower|higher|lower|older|younger|rather|other|easier|harder)[ \t]+)then\b/gi,
      ['than'], 'Use “than” for comparisons. “Then” is about time or order.', 'Word choice'],
    ['PM_ITS_OWN', 'grammar', /\bit['’]s(?=[ \t]+own\b)/gi, ['its'],
      '“It’s” means “it is”. To show possession, use “its”.', 'Its / it’s'],
    ['PM_ITS_IS', 'grammar',
      /\bits(?=[ \t]+(?:been|going|not|gonna|getting|already|almost)\b)/gi, ["it's"],
      '“Its” shows possession. Did you mean “it’s” (it is / it has)?', 'Its / it’s'],
    ['PM_YOUR_YOURE', 'grammar',
      /\byour(?=[ \t]+(?:welcome|not|gonna|kidding|so|too|very|probably|definitely|absolutely|really|going)\b)/gi,
      ["you're"], '“Your” shows possession. Did you mean “you’re” (you are)?', 'Your / you’re'],
    ['PM_THEIR_THEYRE', 'grammar',
      /\btheir(?=[ \t]+(?:going|not|gonna|probably|definitely|really)\b)/gi, ["they're"],
      '“Their” shows possession. Did you mean “they’re” (they are)?', 'Their / they’re'],
    ['PM_LOOSE_LOSE', 'grammar',
      /(?<=\b(?:to|will|might|may|could|would|should|can|cannot|don['’]t|didn['’]t|won['’]t|not|never)[ \t]+)loose\b/gi,
      ['lose'], '“Loose” means not tight. The verb for misplacing something or not winning is “lose”.', 'Word choice'],
    ['PM_AFFECT_EFFECT', 'grammar',
      /(?<=\b(?:the|an|no|any|positive|negative|side|big|huge|great|little|lasting)[ \t]+)affect\b/gi,
      ['effect'], 'As a noun, the usual word is “effect”. “Affect” is mostly a verb.', 'Word choice'],
    ['PM_COULD_CARE_LESS', 'style', /\bcould care less\b/gi, ["couldn't care less"],
      'The idiom is usually “couldn’t care less”.', 'Idiom'],
    ['PM_INTENSIVE_PURPOSES', 'style', /\bfor all intensive purposes\b/gi,
      ['for all intents and purposes'], 'The phrase is “for all intents and purposes”.', 'Idiom'],
    ['PM_IRREGARDLESS', 'style', /\birregardless\b/gi, ['regardless'],
      '“Irregardless” is nonstandard. Use “regardless”.', 'Word choice'],
    ['PM_I_LOWER', 'grammar',
      /(?<=^|[\s"“(])i(?=['’](?:m|ll|ve|d)\b|[ \t\n,!?;:)”"]|\.(?!e\.)|$)/g, ['I'],
      'The pronoun “I” is always capitalized.', 'Capitalization'],
    ['PM_DOUBLE_PUNCT', 'punctuation', /([,;:])\1+/g, (m) => [m[1]],
      'This punctuation mark is repeated.', 'Punctuation'],
    ['PM_SPACE_BEFORE_PUNCT', 'punctuation', /(?<=[^\s\uE000])[ \t]+[,.;:!?](?=\s|$)/g,
      (m) => [m[0].trim()], 'Remove the space before this punctuation mark.', 'Punctuation'],
    ['PM_MISSING_SPACE', 'punctuation', /(?<=[a-z]{2})[,;](?=[A-Za-z]{2})/g,
      (m) => [m[0] + ' '], 'Add a space after this punctuation mark.', 'Punctuation'],
    ['PM_DOUBLE_SPACE', 'punctuation', /(?<=[^\s.!?\uE000]) {2,}(?=\S)/g, [' '],
      'Use a single space between words.', 'Spacing'],
  ];

  // ---------------------------------------------------------------------------
  // Rules with custom logic.
  const RULES = [];

  // Common misspellings.
  RULES.push((t, out) => {
    eachMatch(/[A-Za-z][A-Za-z']*/g, t, (m) => {
      const word = m[0];
      const fix = MISSPELLINGS[word.toLowerCase()];
      if (fix && !(word === 'IM')) { // "IM" in capitals is an instant message
        out.push(issue(m.index, word.length, `“${word}” looks misspelled.`,
          [matchCase(word, fix)], 'spelling', 'PM_SPELLING', 'Spelling'));
      }
    });
  });

  // Repeated words: "the the".
  const REPEAT_OK = new Set(['had', 'that', 'is']);
  RULES.push((t, out) => {
    eachMatch(/\b([A-Za-z']+)([ \t]+)\1\b/gi, t, (m) => {
      if (REPEAT_OK.has(m[1].toLowerCase())) return;
      const start = m.index + m[1].length;
      out.push(issue(start, m[0].length - m[1].length, `The word “${m[1]}” is repeated.`,
        [''], 'grammar', 'PM_REPEATED_WORD', 'Repeated word'));
    });
  });

  // a / an.
  const AN_AMBIGUOUS = /^(herb|historic|hotel|heroic|hysteric|[a-z]-)/;
  function needsAn(w) {
    if (/^(hour|honest|honou?r|heir)/.test(w)) return true;
    if (/^(uni(?![nm])|use|usu|usa|uti|ura|ure|uro|eu|ewe|one(?!r)|once|ufo|ubiq|ukr|ugand|ukulele|unanim)/.test(w)) return false;
    return /^[aeiou]/.test(w);
  }
  function atSentenceStart(t, i) {
    let j = i - 1;
    while (j >= 0 && /[\s"“'‘(\[]/.test(t[j])) j--;
    return j < 0 || /[.!?\n]/.test(t[j]);
  }
  RULES.push((t, out) => {
    eachMatch(/\b(a|an)([ \t]+)([A-Za-z][A-Za-z'-]*)/gi, t, (m) => {
      const art = m[1];
      const word = m[3];
      if (word.length < 2 || word === word.toUpperCase()) return; // letters, acronyms
      if (art === 'A' && !atSentenceStart(t, m.index)) return; // "Plan A is"
      const prev = t[m.index - 1];
      if (prev && /[-'’.]/.test(prev)) return;
      const lw = word.toLowerCase();
      if (AN_AMBIGUOUS.test(lw)) return;
      const wantAn = needsAn(lw);
      if (wantAn === (art.toLowerCase() === 'an')) return;
      out.push(issue(m.index, art.length,
        wantAn
          ? `Use “an” before a word that starts with a vowel sound: “an ${word}”.`
          : `Use “a” before a word that starts with a consonant sound: “a ${word}”.`,
        [matchCase(art, wantAn ? 'an' : 'a')], 'grammar', 'PM_A_AN', 'Article'));
    });
  });

  // Capital letter at the start of a sentence.
  const ABBREV = new Set([
    'e.g', 'i.e', 'eg', 'ie', 'etc', 'vs', 'mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'no',
    'approx', 'ca', 'cf', 'al', 'fig', 'inc', 'ltd', 'co', 'vol', 'ed', 'est', 'min', 'max',
    'dept', 'misc', 'ref', 'avg', 'am', 'pm',
  ]);
  RULES.push((t, out) => {
    eachMatch(/([.!?])(\s+)([a-z][a-z'’-]*)/g, t, (m) => {
      const p = m.index;
      if (m[1] === '.') {
        if (t[p - 1] === '.') return; // ellipsis
        const before = t.slice(Math.max(0, p - 12), p);
        if (/\d$/.test(before)) return; // "1. item"
        const wm = /([A-Za-z.]+)$/.exec(before);
        if (wm) {
          const w = wm[1].toLowerCase();
          if (w.length === 1 || w.includes('.') || ABBREV.has(w)) return;
        }
      }
      const word = m[3];
      const start = p + 1 + m[2].length;
      out.push(issue(start, word.length, 'Start a new sentence with a capital letter.',
        [word[0].toUpperCase() + word.slice(1)], 'grammar', 'PM_SENTENCE_CAPITAL', 'Capitalization'));
    });
  });

  // ---------------------------------------------------------------------------
  function dedupe(list) {
    list.sort((a, b) => a.offset - b.offset || b.length - a.length);
    const res = [];
    let end = -1;
    for (const it of list) {
      if (it.offset >= end) {
        res.push(it);
        end = it.offset + it.length;
      }
    }
    return res;
  }

  PM.dedupeIssues = dedupe;
  PM.maskText = mask;
  PM.matchCase = matchCase;
  PM.MASK_CHAR = MASK_CHAR;

  PM.localCheck = function (text) {
    const t = mask(String(text || ''));
    const out = [];
    for (const rule of RULES) {
      try { rule(t, out); } catch (e) { /* a broken rule must never break typing */ }
    }
    for (const [id, type, re, rep, message, short] of PATTERNS) {
      eachMatch(re, t, (m) => {
        if (m[0].includes(MASK_CHAR)) return;
        const reps = typeof rep === 'function' ? rep(m) : rep.map((r) => matchCase(m[0], r));
        out.push(issue(m.index, m[0].length, message, reps, type, id, short));
      });
    }
    return dedupe(out);
  };
})(globalThis);
