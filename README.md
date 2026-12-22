<img src="art/logo.png" alt="Athena Writer" width="480">

# Athena Writer

**An open-source writing assistant for your browser.** Athena Writer underlines spelling and
grammar mistakes as you type, in almost any text box on the web, and suggests fixes you can
apply with one click. It also catches the things a grammar checker doesn't: a promise you made, a
password you're about to send, a date that doesn't add up. When you want a full rewrite, it hands
the selection to Claude with your own API key.

**Current version: 0.11.0** ([what's new](#whats-new-in-0110))

![Athena Writer underlining mistakes, with a suggestion card open and the Athena mark counting the issues in the box](docs/screenshot.png)

- Works in `<textarea>`, text inputs and rich editors (`contenteditable`): Gmail, Slack,
  GitHub, Notion, Reddit, most CMSs.
- **Private by default.** The built-in engine runs entirely on your device.
- **Full grammar when you want it.** Switch to [LanguageTool](https://languagetool.org)
  (open source, 30+ languages) using the public server, a Premium account, or your own server.
- **Hover** an underline to see the suggestion (or click to pin it). **Fix it**, **ignore it**,
  **add the word to your dictionary** or **turn that rule off**. Fixes go through the browser's
  normal editing path, so **Ctrl/Cmd+Z undoes them** and web apps (React and others) see the change.
- **InstaFix.** Pause typing and a small bubble appears at the end of your sentence:
  *Fix all 3 issues?* Press <kbd>Tab</kbd> (or click it) to accept them all. Keep typing and it
  goes away. Tab works normally whenever the bubble isn't showing.
- **Only sure fixes are applied for you.** InstaFix and Accept all skip any suggestion that is a
  guess (for "nee", is it *need*, *new* or *née*?) and leave it underlined for you to choose. The
  card lists the closest guesses first.
- **The Athena mark.** A small mark in the corner of the box you're writing in shows that it is
  being checked and how many suggestions there are. Click it to fix them or pause the site.
- **Accept all** suggestions at once with a shortcut too (default <kbd>⌥⇧A</kbd> on Mac,
  <kbd>Alt+Shift+A</kbd> elsewhere; change or turn it off in settings). In plain text boxes it's
  one edit, so one undo reverts it.
- **Knowledge Base.** Define your team's terms, acronyms and product names, with links to more
  context. They get a subtle dotted underline wherever you write; hover to see the definition.
  Add terms from the right-click menu, and import/export JSON to share a Knowledge Base with your team.
- **Translate selected text.** Select text anywhere and click **Translate** (or right-click).
  In a text box, replace the selection with the translation. Uses Chrome's built-in on-device
  translator by default, or LibreTranslate (self-hostable) or MyMemory.
- **Notes and actions.** Select text anywhere and choose **Add note** or **Add action** (next to
  Translate, or right-click). Your Notes document opens in the browser side panel and organizes
  itself: open actions with checkboxes at the top, then notes grouped by day and by the page they
  came from, each with its time and a link back. Search, edit, check off, copy or export it all
  as Markdown. Notes stay on your device.
- **Clio bridge (opt-in).** Paste the pairing key from Clio (a docs app) into
  **Settings → Clio** and your notes and action items show up in Clio whenever it is open in a
  tab; ticking an action off in either place ticks it off in both. Only a page that presents that
  key gets anything. For Clio's Mac app, **Copy for Clio** on the Notes page copies everything
  as JSON to paste in.
- **Smart checks**, all on your device:
  - **Promises.** Write "I'll send the report by Friday" and the card offers to save it to your
    Notes as an action, due Friday.
  - **Team wording.** Give a Knowledge Base term the words your team avoids ("uptime guarantee")
    and Athena Writer marks them and offers the term you do use ("SLA").
  - **Sensitive information.** A warning before you send an API key, private key, password, card
    number or Social Security number, with one click to mask it. Never fixed automatically.
  - **Dates.** "Friday, December 24" when the 24th is a Thursday. Optionally, an exact date next
    to "tomorrow" or "next Friday".
  - **Leftover placeholders.** `[first name]`, `{{company}}`, `TODO`, lorem ipsum.
  - **Plain language** (off by default). Very long sentences and stacked hedges.
- **Snippets.** Type a short code such as `;sig`, press <kbd>Tab</kbd>, and it becomes the text
  you saved. `{date}`, `{time}` and `{day}` fill in today's values.
- **Explains terms while you read.** Knowledge Base terms get the same dotted underline in
  ordinary page text, without changing the page (CSS Custom Highlight API).
- **Writing preferences.** A house style you set once: active voice, no slang in business
  writing, spelled-out abbreviations, American or British spelling, the Oxford comma (always or
  never), em dashes, punctuation inside quotation marks, a space before a.m./p.m. and more, each
  with its own switch. See [Writing preferences](#writing-preferences).
- **Dictation.** Press a shortcut (default <kbd>⌥⇧D</kbd> on Mac, <kbd>Alt+Shift+D</kbd> elsewhere)
  and speak. Your words go in at the cursor, "comma", "period" and "new line" become punctuation,
  and the usual checks tidy up what you said. See [Dictation](#dictation).
- **Check with Claude** (optional). When you pause, Claude proofreads the box you're writing in
  and its fixes replace the quick engine's guesses. It reads the whole sentence, so "I nee help"
  becomes "I need help", not "née". Off by default, because it sends that text to Anthropic.
- **Rewrite with Claude.** Select text and choose **Rewrite**: Improve, Shorter, Friendlier, More
  formal, or say what you want in your own words. It uses your own
  [Anthropic API key](https://platform.claude.com/settings/keys); nothing is sent until you ask.
- **Plugins** give Claude context for a rewrite. **Knowledge Base** shares the definitions of
  terms in the selection. **Google Calendar** lets Claude add an "add to calendar" link, your
  booking page link, or times you're free ("offer three times next week").
- **Keeps the box to itself.** While Athena Writer is on for a site it can hide other writing
  help: Gemini's "Help me write" in Gmail's compose window (best effort, since Gmail's pages
  change), and anything you pick with **Hide something here** in the Athena mark's menu. Nothing
  is switched off for good; pause Athena Writer on the site and it is all back.
- Turn it off per site from the toolbar button.
- No build step, no dependencies, no tracking. Plain JavaScript, Manifest V3.

## What's new in 0.11.0

- **Dictionary spelling.** The built-in engine now checks every word against a 126,000-word
  American English list ([SCOWL](http://wordlist.aspell.net/)), on your device. It catches typos
  the old list of common misspellings missed ("everohg", "tommorrow", "realy").
- **Stretched words.** "hiii", "sooo" and "pleaseee" become *hi*, *so* and *please*, with the
  capital fixed in the same step at the start of a sentence.
- **More missing apostrophes.** hows, whats, wheres, whos, heres, theres, im, ive, youll,
  theyll, itll and thatll.
- **Still only sure fixes.** InstaFix applies a dictionary fix only for a stretched word or a
  one-letter slip from a common word. Anything less clear is underlined with choices. Names,
  ALL CAPS words, Knowledge Base terms and the word you're still typing are left alone.
- **Works with LanguageTool too.** When LanguageTool is unsure of a guess and the dictionary is
  sure, the dictionary's fix wins.
- **Check with Claude** now fixes typos, stretched words and missing apostrophes in casual
  writing instead of treating them as style.
- **Clio bridge** (opt-in): send your notes and actions to the Clio docs app (see below).

## Install (development)

**Chrome, Edge, Brave, Arc**
1. Download or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the repository folder.

**Firefox** (121+)
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and pick `manifest.json`.

On first install the settings page opens so you can choose an engine.

Try it on the demo page: run `python3 -m http.server 8000` in the repo and open
<http://localhost:8000/test/demo.html>.

## Engines

| | Built-in rules | LanguageTool |
|---|---|---|
| Where it runs | Your device | A LanguageTool server |
| Text leaves your device | Never | Yes, to the server you choose |
| Languages | English | 30+ |
| Catches | Spelling against a 126,000-word dictionary, stretched words (hiii), missing apostrophes (dont, hows), a/an, repeated words, its/it's, your/you're, then/than, could of, capitalization, spacing and punctuation | Deep grammar, full spell checking, style, punctuation |

**Check with Claude** is a second pass on top of either engine, not a third choice. The quick
engine underlines at once; when you pause, the multi-line box you're in is sent to Claude
(changed paragraphs only, with card numbers, keys and passwords hidden), and its edits take the
place of overlapping guesses. Unsure spelling guesses that Claude did not confirm are dropped,
which removes most false alarms on names. It needs a connected API key, see
[Claude](#claude).

**The dictionary.** The built-in engine checks every word against an English word list
(`dict/words.txt`, from [SCOWL](http://wordlist.aspell.net/); license in `dict/COPYRIGHT`). The
list lives only in the extension's background worker, so it is not loaded into the pages you
visit. A word it does not know is underlined with the closest words. It counts as a sure fix (the
kind Fix all makes) only when one common word is clearly the closest, or when a word is stretched
("hiii" to "hi"). Otherwise you choose. Names are left alone: capitalized words in mid-sentence,
acronyms, words like iPhone, web and email addresses, and your Knowledge Base and dictionary
words. With LanguageTool on, the dictionary steps in only where LanguageTool's guess is unsure.

### Writing preferences

Settings → Writing preferences lists every rule, grouped the way a style guide is: clarity,
tone, formality, sentence structure, inclusive language, abbreviations, consistency,
capitalization, punctuation, dates and times, and citations. Rules are blue underlines.

| | Checked on your device | Needs Check with Claude |
|---|---|---|
| Rules | Active voice (clear cases), long sentences, slang, split infinitives, sentences opening with And/But, inclusive wording, abbreviations, spelling variety, capitalization, comma after a greeting, Oxford comma, em dashes, punctuation inside quotation marks, paragraph endings, slashes, ellipses, a.m./p.m. | Clearer sentences, tone, missing articles, sentence fragments, consistent style, semicolons between full clauses, citation style (APA, MLA, Chicago) |
| How | Patterns that catch the plain cases and stay quiet when unsure | Claude gets the list of rules you switched on and applies them while proofreading |

- **"I mostly write"** (everyday, business, academic) decides which rules apply: slang is
  flagged in business and academic writing, and sentences opening with a conjunction only in
  academic writing.
- **Mechanical fixes** (punctuation, spelling variety, abbreviations) are applied by InstaFix.
  **Rewording** (active voice, tone, clarity, fragments) is only ever offered.
- With Claude on, a pattern's guess that Claude did not confirm is dropped, and Claude's
  version of a fix replaces the pattern's.
- "Turn off this preference" on a suggestion card switches the rule off in Settings.
- The catalog is one array, `PM.STYLE_PREFS` in `src/shared/style.js`: add an entry (and, if a
  pattern can catch it, a detector) and it shows up in Settings and in what Claude is told.

### Dictation

Click into a text box and press the dictation shortcut, or choose **Dictate** from the Athena
mark. A small pill beside the mark shows a red dot while the microphone is on and the words as
they are heard. Each finished phrase is typed in at the cursor as its own undo step. Press the
shortcut again, <kbd>Esc</kbd>, or the pill to stop. It also stops when you move to another
box, switch tabs, or say nothing for 20 seconds.

- **Spoken punctuation:** comma, period (or full stop), question mark, exclamation point, colon,
  semicolon, new line, new paragraph, open quote, close quote, open paren, close paren, em dash,
  hyphen. Sentences are capitalized, and the first word is spaced and capitalized to fit what is
  already in the box. "The trial period ends Friday" keeps the word "period".
- **Who hears you.** Athena Writer has no speech service of its own. It uses the recognizer built
  into the browser (the Web Speech API), and the audio never reaches Athena Writer's code, only
  the text does. By default Chrome sends the audio to its speech service to turn it into text.
  Turn on **Keep my voice on this device** in Settings → Dictation to use Chrome's on-device
  recognizer instead (Chrome 139 or later; the language downloads once). With that on, dictation
  never falls back to the online service, and your Knowledge Base terms and dictionary words are
  given to the recognizer as hints so it spells names right.
- **Microphone permission** is asked by Chrome for each site the first time you dictate there.
- Settings → Dictation holds the on/off switch, the shortcut, the language and spoken
  punctuation. Firefox has no speech recognizer, so dictation is not offered there.
- The recognizer is `src/content/dictate.js`: `PM.dictationFormat(raw, left, opts)` turns heard
  words into text, and `PM.dictation` starts, restarts and stops the recognizer.

### Google Docs

Google Docs draws a document as a picture on a canvas, so there is no text on the page to
underline and no box to type fixes into. Google gives a short list of approved extensions a
special view of the canvas. Athena Writer is not on that list and does not pretend to be an
extension that is. It gets to the same place with a few things of its own:

- **It reads the text.** The page asks Google for the plain view of the same document
  (`…/mobilebasic`) with your own sign-in, the way opening that address in a tab would, and
  runs the same checks as everywhere else (the engine you chose, your writing preferences,
  smart checks, and Claude if you turned that on).
- **It finds the words.** A small script in the page (`src/content/gdocs-page.js`) notes each
  piece of text Docs draws and where. Each suggestion is matched to the drawn text by the words
  around it and underlined there, with the same hover card as in any text box.
- **It makes a fix the way you would.** Clicking a fix selects the words in the document (a
  click, then a shift-click), reads the selection back to be sure it is exactly the flagged
  words, and only then puts the fix in. It is an ordinary edit, so Docs' own undo takes it
  back. If any step does not check out (a view-only document, words it cannot select), nothing
  is changed, the fix is copied, and a message says so.
- **InstaFix works there.** After you pause typing and the document has been read again, the
  **Fix all N issues? Tab** bubble shows on the caret's line, past the last word so it covers
  nothing. Tab (or the accept-all shortcut, or **Fix all** in the review panel) makes every sure
  fix that is on screen, one after another, each with the same select, check and replace as a
  single fix. Then the caret goes back to where you were writing. Suggestions that need a
  choice are left for you. Docs' undo takes the fixes back one at a time.
- **Dictation works there.** The dictation shortcut (or **Dictate** in the review panel) starts
  and stops it, Esc stops it, and the words are typed where the caret is, spaced and
  capitalized to fit what is written to the left of it. If the document does not take the
  words (a view-only document), a message says so and dictation stops.

The Athena mark sits in the bottom right corner of a document with the number of suggestions.
Click it for **Review this document**: every suggestion with its sentence, including the ones on
pages Docs has not drawn yet (it only draws the pages near the one you are looking at).
**Show in document** scrolls to the words and selects them.

The document is checked when you are in it, and again a few seconds after you stop typing. When
nothing leaves your device (built-in engine, Claude check off) it is checked as soon as it opens.

Limits: comments are left out and footnotes are checked; text in tables or columns may get its
suggestion in the list but no underline; a short word that cannot be told apart from the same
letters elsewhere on the page gets no underline either; the InstaFix bubble comes a few seconds after you stop typing, later than in a text box,
because Docs has to save before the new text can be read; very long documents are checked up to
the first 60,000 characters. All of this depends on how Docs draws and takes input today, and a change
on Google's side can break it. The debug log records what happened when a fix is not made.
The code is `src/content/gdocs.js`.

### Debug log

For when a suggestion is wrong or something misbehaves. Turn on **Keep a debug log** in
Settings → Debug log (it is off by default). While it is on:

- every suggestion card has **Report as wrong**, which saves the rule, the suggestion and the
  words around it, and takes the suggestion off the page;
- the Athena mark's menu has **Report a problem here**, which saves a snapshot of the box
  (its text, up to 1,500 characters, and everything Athena Writer suggested), for a mistake
  that was missed or a fix that went wrong;
- each check, fix, dismissal, dictation session, Claude request, Google Docs review and error
  is recorded with the site it happened on.

**Open the debug log** (in Settings, or from the toast after a report) shows the entries with
filters for wrong suggestions, reported problems and errors, a search box, and **Copy all** /
**Download** to hand the log to whoever is fixing the problem. The log keeps the newest 500
entries in the browser's local storage on this computer and is never sent anywhere. API keys,
passwords, card numbers and Social Security numbers are masked before an entry is saved.
The logger is `src/shared/debuglog.js`; the page is `src/log/`.

### Translation services

| | On-device (default) | LibreTranslate | MyMemory |
|---|---|---|---|
| Where it runs | Your device (Chrome 138+) | A LibreTranslate server | mymemory.translated.net |
| Text leaves your device | Never | Yes, to the server you choose | Yes |
| Setup | None; each language pair downloads once | Self-host (`docker run -d -p 5000:5000 libretranslate/libretranslate`) or an API key | None (about 5,000 characters a day) |

### Knowledge Base file format

Export produces, and import accepts, this JSON (a plain array of terms also works). Imported
terms replace existing ones with the same name.

```json
{
  "athenaWriter": "knowledge-base",
  "version": 1,
  "terms": [
    {
      "term": "SLA",
      "aliases": ["service level agreement"],
      "definition": "How fast we promise to respond to a customer.",
      "links": [{ "title": "Support SLA policy", "url": "https://example.com/sla" }],
      "matchCase": false
    }
  ]
}
```

### Running your own LanguageTool server

Keep LanguageTool-quality checking fully private by running the server yourself:

```sh
docker run -d -p 8010:8010 erikvl87/languagetool
```

Then in Athena Writer's settings choose **LanguageTool** and set the server to
`http://localhost:8010`. The browser will ask for permission to contact that address.

The free public server (`api.languagetool.org`) allows roughly 20 checks a minute. When the
limit is hit, Athena Writer falls back to the built-in rules for a minute.

## How it works

```
manifest.json
src/
  background.js        Service worker: LanguageTool, translation and Claude requests, right-click menu
  shared/settings.js   Defaults and storage helpers (chrome.storage.sync)
  shared/theme.css     Colors, type and controls shared by settings, popup and Notes
  shared/debuglog.js   The opt-in debug log: PM.debug.log(kind, message, data), masking, storage
  shared/rules.js      Built-in rules engine: PM.localCheck(text) -> issues
  shared/spell.js      Dictionary spelling: lookups in the background worker, merged into the checks
dict/words.txt         The English word list (SCOWL), dict/COPYRIGHT its license
  shared/kb.js         Knowledge Base matching: PM.kbFind(matcher, text) -> matches
  shared/notes.js      Notes storage and auto-organizing: PM.organizeNotes(notes) -> groups
  shared/insights.js   Smart checks and snippets: PM.insightCheck(text, opts) -> issues
  shared/style.js      Writing preferences: the catalog, on-device detectors, and the rules Claude is given
  shared/confidence.js Which fixes are sure enough to apply unasked: PM.rankFixes(issue)
  shared/claude.js     Rewrite with Claude: Messages API request, tool loop, error messages
  shared/plugins.js    Plugins that give Claude context and tools (Knowledge Base, Google Calendar)
  shared/aicheck.js    Check with Claude: splits text into paragraphs, asks for edits as JSON, finds each edit in the text
  content/adapters.js  Reads text from fields and finds where each issue is on screen
  content/quiet.js     Hides other writing help (Gemini in Gmail, picked elements) while Athena Writer is on
  content/dictate.js   Dictation: runs the browser's speech recognizer and turns heard words into text
  content/markicon.js  The picture in the Athena mark, generated by tools/build_icons.sh
  content/ui.js        Underlines, KB highlights, glass cards, the Athena mark and toasts, in a closed shadow root
  content/reading.js   Knowledge Base terms in page text you are reading
  content/translate.js Selection toolbar (Rewrite / Translate / Add note / Add action) and its cards
  content/content.js   Tracks the focused field, debounces checks, applies fixes, InstaFix + shortcut
  content/bridge.js    Clio bridge: answers clio: events from a page that presents the pairing key
  content/gdocs-page.js  Google Docs, in the page: notes where Docs draws each piece of text
  content/gdocs.js     Google Docs: reads the document, underlines over the canvas, makes fixes by selecting and replacing
  log/                 The debug log page
  notes/               The Notes document (side panel in Chrome, sidebar in Firefox, or a tab)
  popup/               Toolbar popup (on/off, per-site toggle, open notes)
  options/             Settings page
test/                  Rule tests, demo page, visual harness, end-to-end test
tools/build_icons.sh   Builds icons/, the Athena mark and art/logo.png from the drawings in art/ (needs sips and Chrome)
```

- **Textareas and inputs** can't have styled text inside them, so Athena Writer lays the same text
  out in a hidden "mirror" element with identical typography and measures where each mistake
  falls. Underlines are drawn in an overlay on top of the page.
- **Rich editors** are read by walking their text nodes. Each issue's position is measured with
  a DOM `Range`.
- Edits use `document.execCommand('insertText')`, which keeps undo history and fires the input
  events that editors and frameworks listen for.
- While you type, existing underlines shift with the text, and the field is re-checked after a
  short pause (300 ms built-in, 1 s LanguageTool).

Athena Writer never checks password, email, URL, search or number fields, or code editors
(CodeMirror, Monaco, Ace). It also skips anything marked `data-athena-writer="false"`.
For compatibility it honors `data-gramm="false"` and `data-enable-grammarly="false"` too.

## Tests

```sh
python3 -m http.server 8765                   # from the repo root, keep running

# Unit tests (or just open them in a browser)
for t in rules kb notes clio spell insights style dictate debuglog confidence claude aicheck quiet; do "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
  --virtual-time-budget=20000 --dump-dom http://localhost:8765/test/$t.test.html | grep -o 'id="summary">[^<]*'; done

# End-to-end: loads the real extension into headless Chrome and drives it like a user
# (hover, accept-all shortcut + undo, Knowledge Base, drag-select + Translate, replace,
#  InstaFix bubble + Tab, Add note / Add action, the Notes document, smart checks, snippets,
#  Rewrite and Check with Claude against a local stand-in for the API, and the Clio
#  bridge against a mock Clio page, test/clio-mock.html)
python3 test/mock_claude.py &                    # stand-in for the Claude API on port 8766
python3 test/e2e_chrome.py                       # built-in rules, on-device translation
python3 test/reading_check.py                    # Knowledge Base terms in page text
python3 test/e2e_chrome.py --lt                  # LanguageTool engine (uses the public API)
python3 test/e2e_chrome.py --translate=mymemory  # MyMemory translation
```

No test calls the real Claude API or needs a key.

`test/glass.html` puts text and color behind the cards, for checking the glass in light and dark.
`test/harness.html` and `test/apply.test.html` run the content scripts outside the extension,
which is handy for quick debugging.

## Claude

Rewrites and checks call the [Claude Messages API](https://platform.claude.com/docs) straight from the
extension's background worker, with the key you paste into settings. The key is stored in
`chrome.storage.local` (never synced) and is never given to web pages or content scripts.

- **You need an API key** from the Claude Console. That is a developer account, separate from a
  Claude.ai subscription, and each rewrite or check is billed to it.
- **Model.** Claude Opus 5.5 by default; Sonnet 5.5 and Haiku 5.5 cost less and are faster. The
  check has its own model setting, because it runs on every pause: Haiku 5.5 is the fast,
  low-cost choice there.
- **What a rewrite sends**, only when you ask for one: the selected text, your instruction, the
  page's title and address, today's date, and what your enabled plugins add.
- **What the check sends**, only while "Check my writing with Claude" is on: the paragraphs of
  the multi-line box you're writing in that changed since the last check, plus your dictionary
  words, Knowledge Base term names and the writing preferences you switched on. Sensitive information the extension recognizes is
  replaced with dots first. Single-line inputs are never sent.
- **How the check stays accurate.** Claude returns edits as JSON (the exact words to replace and
  their replacement). An edit is used only if those words are found in your text, and edits that
  rewrite more than a few words are discarded.
- **Company gateway.** Under Advanced you can point it at another https address that speaks the
  same API.

### Writing a plugin

A plugin is one object in `PM.PLUGINS` in [`src/shared/plugins.js`](src/shared/plugins.js):

```js
{
  id: 'calendar', name: 'Google Calendar', description: '…',
  sends: 'One plain sentence saying what this shares with Claude.',
  fields: [{ key: 'bookingUrl', label: 'Booking page link', type: 'url' }],
  ready: (cfg) => true,
  context: (cfg, ctx) => null,              // text added to the request, or null
  tools: (cfg, ctx) => [{ name, description, input_schema, run: async (input) => 'result' }],
}
```

Tools run on the user's device; only their results go to Claude. The Google Calendar plugin needs
no Google sign-in: event links are built locally, and free times come from the calendar's
"secret address in iCal format" if the user adds it.

## Adding a rule

Most rules are one line in `PATTERNS` in [`src/shared/rules.js`](src/shared/rules.js):

```js
['PM_MY_RULE', 'grammar', /\bteh\b/gi, ['the'], 'Message shown on the card.', 'Card title'],
```

Rules that need logic go in `RULES`. Add a case to [`test/rules.test.html`](test/rules.test.html)
for both a sentence that should be flagged and one that should not. False positives are worse
than misses.

## Roadmap

- On-device full grammar engine (for example [Harper](https://github.com/Automattic/harper) compiled to WebAssembly)
- Only re-check changed paragraphs with LanguageTool, for long documents
- Keyboard shortcut to jump between suggestions
- Google sign-in for the Calendar plugin (create events, read several calendars)
- More plugins: contacts, a team style guide document, your own notes
- Shared team Knowledge Bases loaded from a URL
- Safari build
- Store listings (Chrome Web Store, Firefox Add-ons, Edge Add-ons)

## Known limitations

- Single-line inputs with centered or right-aligned text may show underlines slightly offset.
- Google Docs is supported without Google's approved-extension access, by reading what Docs
  draws (see [Google Docs](#google-docs)). It is a best effort that a Docs update can break.
  Google Sheets and Slides are not covered.
- Hiding Gemini in Gmail works from the labels on Gmail's buttons, not from a published list of
  page elements, so a Gmail redesign can break it; **Hide something here** is the fallback.
  Gmail's own underlines inside the message (its Proofread suggestions) are not hidden, because
  changing anything inside the message body could end up in the email you send.
- Fields inside a modal `<dialog>` opened with `showModal()` can show underlines behind the dialog.
- Smart checks and the on-device writing preferences are English only.
- Dictation takes whatever languages the browser's recognizer offers, but the spoken punctuation
  commands are English only. It has been tested with a stand-in recognizer, not across real
  microphones and accents.
- Reading mode needs the CSS Custom Highlight API (Chrome 105+, Firefox 140+, Safari 17.2+).

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). The word list in `dict/` is SCOWL by Kevin Atkinson and others, under its own
permissive license in [dict/COPYRIGHT](dict/COPYRIGHT).
