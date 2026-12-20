# Athena Writer accuracy benchmark

Measures how well Athena Writer's two checking engines find and fix real writing
errors, and how often they flag text that is already correct:

- **local**: the built-in rules in `src/shared/rules.js` (`AthenaWriter.localCheck`),
  run in JavaScriptCore (`jsc`, ships with macOS) or, if that is missing,
  headless Chrome.
- **languagetool**: the public LanguageTool API (`https://api.languagetool.org/v2/check`),
  requested the same way `src/background.js` does (form fields `text` and
  `language`, first five replacements, rule id prefixed `LT:`).

Python 3 standard library only. No Node.js needed.

## Run it

```sh
python3 bench/download.py      # datasets -> bench/data/   (~9 MB, one time)
python3 bench/run.py fetch-lt  # LanguageTool results -> bench/cache/ (~25-35 min the first time)
python3 bench/run.py           # evaluate -> bench/results/results.json + summary.md (seconds)
```

`run.py` never calls LanguageTool unless you ask (`fetch-lt`, or `--fetch-lt`
to fetch then evaluate); documents with no cached LanguageTool result are left
out of the LanguageTool numbers and reported as missing. `--no-lt` evaluates the
built-in rules only. Every step is rerunnable: the LanguageTool cache is keyed by
`sha1(language + text)`, so a rerun only fetches texts it has never seen (for
example new scenario files).

The LanguageTool client is deliberately polite: several documents per request
joined by a blank line (at most 18 KB per request), at most 18 requests and
70 KB per minute, 60 s back-off on HTTP 429.

## Datasets

| Set | What | Licence |
|---|---|---|
| W&I A / B / C dev | Write & Improve learner essays at beginner, intermediate and advanced CEFR levels (BEA-2019 shared task, v2.1, JSON) | Non-commercial research only (`data/wi+locness/licence.wi.txt`) |
| LOCNESS N dev | Native-speaker student essays, same annotation | Non-commercial research only (`data/wi+locness/license.locness.txt`) |
| FCE test | Cambridge First Certificate exam scripts (BEA-2019 v2.1, JSON) | Non-commercial research only (`data/fce/licence.txt`) |
| GitHub typos | ~2,000 single-typo fixes from GitHub commits (GitHub Typo Corpus). The original S3 download is gone, so `download.py` samples the Hugging Face copy `chirunder/github_typo_corrections` and `run.py` keeps short plain-ASCII prose lines with one small word-level fix (code, markup and camelCase lines dropped) | Each text keeps the licence of its source repository |
| Scenario: … | Hand-written examples in `bench/scenarios/*.jsonl` (email, chat, technical, social, business, academic), about 30% clean | Part of Athena Writer |

**Never commit `bench/data/` or `bench/cache/`** (both are in `.gitignore`).

All text is the raw, untokenized essay text; the tokenized M2 files are not
used, because their spacing (`do n't`, ` ,`) would look like errors. Like the
BEA `json_to_m2.py` script, runs of spaces and tabs are collapsed to one space
(newlines kept) before scoring, because handwritten FCE scripts and pasted
essays carry transcription double spaces that no annotator marked. Only the
first annotator's edits are used. Detection-only gold edits (no correction
given) that contain a correction edit are dropped, as in `json_to_m2.py`.
LanguageTool uses `en-GB` for W&I, LOCNESS and FCE (British annotation) and
`en-US` for the typo and scenario sets.

Scenario gold edits come from a word-level diff of `text` against `corrected`,
mapped back to character offsets (character-level diff when only whitespace
changed).

## Metrics

All metrics work on character spans in the original text.

- **Detection** P / R / F0.5. An issue is a true positive if its span overlaps a
  gold edit span; a gold insertion (start == end) counts as hit if the issue
  comes within one character of that point. Precision = true-positive issues /
  all issues. Recall = gold edits overlapped by at least one issue / all gold
  edits. F0.5 weighs precision twice as much as recall.
- **Correction** P / R / F0.5. Take the region covering the issue and the gold
  edits it overlaps; the issue is correct if applying its first replacement to
  that region gives the same text as applying those gold edits
  (whitespace-normalised). Issues with no replacement, or overlapping no gold
  edit, are wrong; so is an issue that fixes only part of a larger gold edit
  (gold `Barcelona,Madrid,Sevilla` → `Barcelona, Madrid, Sevilla` is one edit,
  and three separate missing-space fixes each count as wrong). Issues that only overlap detection-only gold edits are left
  out (there is no reference correction), as are those gold edits from recall.
- **False alarms per 1,000 words**: each engine also checks the corrected
  version of every document (all gold corrections applied) and every clean
  scenario example; every issue there counts as a false alarm, except issues on
  a leftover detection-only span. Annotators do not mark everything, so some of
  these are real errors the gold missed (space before a full stop, for
  example), and LanguageTool on `en-GB` flags American spellings in LOCNESS.
  The chat scenario keeps lowercase sentence starts and missing final periods
  on purpose, so capitalisation flags there count as false alarms.
- **Recall by category**: gold edits are sorted by a simple heuristic
  (spelling, punctuation, capitalization/whitespace, grammar/word choice,
  missing/extra word, other). It is approximate.
- **Per rule**: detection and correction precision for each built-in rule, and
  the LanguageTool rules with the most false alarms on clean text.
- **Speed**: built-in rules, median of three passes over all original texts,
  milliseconds per 1,000 words.

### Caveat

These span-based numbers are comparable between Athena Writer's engines on the
same data, but **not** directly with published BEA-2019 / CoNLL ERRANT F0.5
leaderboards, which score token-level edits on tokenized sentences against
every annotator. A grammar checker also only flags what it is sure of, while
the gold annotation rewrites anything awkward, so recall on learner essays is
low for every rule-based checker.

## Files

- `download.py`: fetches the datasets into `bench/data/`.
- `run.py`: loads data, runs both engines, scores, writes results.
- `jsc_driver.js`: runs `rules.js` over a batch of texts in JavaScriptCore.
- `scenarios/*.jsonl`: hand-written scenario examples.
- `results/results.json`: every number, per dataset and engine, plus examples.
- `results/summary.md`: the same as readable tables.
