# Privacy

Athena Writer collects no analytics, has no accounts and sends nothing to its authors.

**Built-in rules engine (default).** Text is checked entirely in your browser. Nothing you type
leaves your device.

**LanguageTool engine (opt-in).** When you choose this engine, the text of the field you are
typing in is sent to the LanguageTool server you configured each time it is checked:

- `https://api.languagetool.org` (the default public server), under
  [LanguageTool's privacy policy](https://languagetool.org/legal/privacy)
- `https://api.languagetoolplus.com`, if you enter a Premium username and API key
- your own server, if you run one; then the text goes nowhere else

Results are cached in memory only while the browser is running.

**Knowledge Base.** Your terms, definitions and links are stored only in your browser
(`chrome.storage.local`) and matched on your device. Export creates a file on your computer; nothing
is uploaded.

**Translation (when you click Translate).** Only the text you selected is translated, and only
when you ask:

- **On-device (default):** Chrome's built-in translator. Text never leaves your device.
- **LibreTranslate:** the selected text goes to the LibreTranslate server you configured.
- **MyMemory:** the selected text goes to `api.mymemory.translated.net`, under
  [MyMemory's terms](https://mymemory.translated.net/terms-and-conditions).

**Smart checks and snippets.** Promises, team wording, sensitive information, dates and
placeholders are all detected in your browser. Nothing they find is sent anywhere. Snippets are
stored only in your browser (`chrome.storage.local`).

**Writing preferences.** Your preferences are stored with your settings. The rules that can be
checked with patterns run in your browser and send nothing. The rules marked "Needs Claude" do
nothing unless Check with Claude is on.

**Dictation (only while you dictate).** Athena Writer has no speech service and never receives
or stores audio. It asks the browser's built-in speech recognizer to listen and gets back text,
which it types into the box you are writing in. By default Chrome sends the audio to its own
speech service to do that. With "Keep my voice on this device" on, Chrome's on-device recognizer
is used, no audio leaves your computer, and dictation never falls back to the online service;
your Knowledge Base terms and dictionary words are then passed to that on-device recognizer as
spelling hints. The microphone is on only between the moment you start dictating and the moment
it stops, and a red dot shows beside the box the whole time.

**Google Docs.** Google Docs has no text on the page to read. When you are in a document (and,
if nothing leaves your device, as soon as it opens), the page asks Google for the plain view of
that same document, using your own sign-in, exactly as opening that view in a tab would. The
text is then checked the way any other text is: on your device with the built-in engine, or
sent to LanguageTool or Claude only if you chose those. To place underlines, a script in the
page notes what text Docs draws and where; that stays in the page. To make a fix you click,
Athena Writer selects the words in the document and replaces them, as you would by hand.
InstaFix makes several such fixes in a row, and dictated words are typed where the caret is;
dictation in a document uses the browser's speech recognizer exactly as it does in any text
box (see Dictation above). It
needs no extra permission, does not keep the document, and does not identify itself to Google
as any other extension.

**Debug log (only if you turn it on).** This is off by default. While it is on, Athena Writer
keeps a record of what it did (checks, fixes, dismissals, errors, and anything you report) in
your browser's local storage on this computer, up to the newest 500 entries. Entries include
short pieces of the text around a suggestion, and a reported box includes up to 1,500 characters
of its text; API keys, passwords, card numbers and Social Security numbers are masked first.
The log is never sent anywhere. It leaves your computer only if you copy or download it and
give it to someone. **Clear log** deletes it.

**Reading mode.** Knowledge Base terms are matched against the text of pages you read, on your
device. The page is not changed and nothing about it is stored or sent.

**Rewrite with Claude (only when you ask for a rewrite).** Opening the Rewrite card sends nothing. When you pick a rewrite, these go to Anthropic's API
(`https://api.anthropic.com`, or the address you set) under your own API key and
[Anthropic's terms](https://www.anthropic.com/legal/commercial-terms): the text you selected, your
instruction, the page's title and address, the current date and time zone, and anything your
enabled plugins add. Your API key is stored only in your browser (`chrome.storage.local`, never
synced), is sent only to that API address, and is never available to web pages.

**Check with Claude (only if you turn it on).** This is off by default. While it is on, each
time you pause typing in a multi-line box, the paragraphs that changed go to the same Anthropic
API under your own key, together with your personal dictionary words and the names of your
Knowledge Base terms (so they are left alone) and the list of writing preferences you switched
on (so Claude applies them). Before sending, card numbers, API keys, passwords
and similar data that Athena Writer recognizes are replaced with dots. Single-line boxes (search,
names, passwords) are never sent, and neither are sites where you paused Athena Writer. Results
are kept in memory for a short time so unchanged paragraphs are not sent again; nothing is
stored on disk.

**Plugins.** Each plugin shows exactly what it shares, and is off until you connect Claude:

- **Knowledge Base:** the entries whose terms appear in the selected text (term, definition and
  wording to avoid).
- **Google Calendar:** calendar links are built on your device. If you add your calendar's secret
  iCal address, Athena Writer downloads the calendar to your device (from Google) to work out
  events and free times; only the titles and times Claude asks for are sent to Anthropic, never
  the address itself.

**Notes and actions.** Text you save with Add note or Add action is stored only in your browser
(`chrome.storage.local`), with the time and the address and title of the page it came from.
Nothing is uploaded. Copy and Export put it on your clipboard or in a file on your computer.

**Clio bridge (only if you pair it).** This is off until you paste a pairing key from Clio into
Settings → Clio. While it is on, a page open in your browser that presents that exact key can
read your notes and action items (the text, when it was saved, the page address and title, the
due date and whether it is done) and can mark action items done or not done; it cannot change or
delete anything else. A page without the key gets nothing, and attempts are limited to 20 a
minute per page. Any page can learn that Athena Writer is installed and whether a key is saved,
but not the key. This happens inside your browser: nothing goes to Athena Writer's authors, and
where Clio keeps what it reads is up to Clio. The key is stored only in `chrome.storage.local`
(never synced). Settings show when and from which site notes were last read. **Forget key**
removes the key and stops it. **Copy for Clio** on the Notes page only copies your notes to your
clipboard.

**Stored settings.** Your settings, personal dictionary, turned-off rules and turned-off sites
are saved with `chrome.storage.sync`. If you are signed in to your browser, the browser syncs them
between your devices.

**Never checked.** Password, email, URL, search and number fields, code editors, and any field
marked `data-athena-writer="false"`, `data-gramm="false"` or `data-enable-grammarly="false"`.
