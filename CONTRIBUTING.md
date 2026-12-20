# Contributing to Athena Writer

Thanks for helping! Athena Writer has no build step: edit a file, then press the reload button on
`chrome://extensions` (and reload the page you're testing on).

## Ground rules

- **No dependencies and no build tooling** in the extension itself. It should stay possible to
  read every line that runs in someone's browser.
- **Privacy first.** Nothing may send text off the device unless the user picked an engine that
  says so in the settings page, or asked for it right then (Translate, Rewrite). A plugin must say
  in one sentence what it shares.
- **Tests never call a paid service.** Claude requests are tested against `test/mock_claude.py`.
- **Never break typing.** Code in content scripts must fail quietly: a bug should mean a missing
  underline, never a broken text box.
- **False positives are worse than misses.** A rule that cries wolf gets turned off, and then it
  catches nothing.

## Before opening a pull request

1. Add or update cases in `test/rules.test.html` if you touched rules, or
   `test/insights.test.html` for smart checks (a flagged sentence and one that must stay quiet).
2. Run the rule tests and the end-to-end test (see the README).
3. Try your change on `test/demo.html` and on one real site with a rich editor.
4. If you changed something visual, include a before/after screenshot.

## Good first issues

- More entries in the misspellings list in `src/shared/rules.js` (only words that are never
  correct)
- Underline alignment for centered or right-aligned inputs
- A keyboard shortcut to open the suggestion under the caret
