# Athena Writer accuracy benchmark

Generated 2026-12-18 19:36:03. Built-in rules: `src/shared/rules.js` sha1 `52381c05a9` (run in JavaScriptCore (jsc)). LanguageTool: public API (6.9-SNAPSHOT).

Char-span metrics, first annotator; comparable between Athena Writer engines, **not** to published ERRANT F0.5 leaderboards. Percentages. FA/1k = false alarms per 1,000 words on the corrected (clean) text. See README for definitions.

## Headline

| Dataset | Engine | Det P | Det R | Det F0.5 | Corr P | Corr R | Corr F0.5 | FA/1k | Docs |
|---|---|---|---|---|---|---|---|---|---|
| W&I A (beginner) dev | local | 95.0 | 7.2 | 27.7 | 69.3 | 5.3 | 20.3 | 1.4 | 130/130 |
| W&I A (beginner) dev | languagetool | – | – | – | – | – | – | – | 0 |
| W&I B (intermediate) dev | local | 93.2 | 3.7 | 15.8 | 65.0 | 2.6 | 11.0 | 1.1 | 100/100 |
| W&I B (intermediate) dev | languagetool | – | – | – | – | – | – | – | 0 |
| W&I C (advanced) dev | local | 87.5 | 1.3 | 5.9 | 68.8 | 1.0 | 4.7 | 0.3 | 70/70 |
| W&I C (advanced) dev | languagetool | – | – | – | – | – | – | – | 0 |
| LOCNESS N (native) dev | local | 71.9 | 2.5 | 10.9 | 56.2 | 1.9 | 8.4 | 0.4 | 50/50 |
| LOCNESS N (native) dev | languagetool | – | – | – | – | – | – | – | 0 |
| FCE test | local | 79.9 | 2.8 | 12.4 | 43.2 | 1.5 | 6.4 | 1.1 | 194/194 |
| FCE test | languagetool | – | – | – | – | – | – | – | 0 |
| GitHub typos (technical writing) | local | 61.1 | 5.3 | 19.8 | 57.7 | 5.1 | 18.7 | 1.6 | 2000/2000 |
| GitHub typos (technical writing) | languagetool | – | – | – | – | – | – | – | 0 |
| Scenario: academic | local | 100.0 | 36.7 | 74.3 | 100.0 | 36.7 | 74.3 | 0.0 | 40/40 |
| Scenario: academic | languagetool | – | – | – | – | – | – | – | 0 |
| Scenario: business | local | 100.0 | 33.3 | 71.4 | 100.0 | 33.3 | 71.4 | 0.0 | 40/40 |
| Scenario: business | languagetool | – | – | – | – | – | – | – | 0 |
| Scenario: chat | local | 85.7 | 42.9 | 71.4 | 78.6 | 39.3 | 65.5 | 6.6 | 40/40 |
| Scenario: chat | languagetool | – | – | – | – | – | – | – | 0 |
| Scenario: email | local | 100.0 | 48.5 | 82.5 | 100.0 | 48.5 | 82.5 | 0.0 | 40/40 |
| Scenario: email | languagetool | – | – | – | – | – | – | – | 0 |
| Scenario: social | local | 100.0 | 31.0 | 69.2 | 100.0 | 31.0 | 69.2 | 0.0 | 40/40 |
| Scenario: social | languagetool | – | – | – | – | – | – | – | 0 |
| Scenario: technical | local | 100.0 | 33.3 | 71.4 | 90.0 | 30.0 | 64.3 | 0.0 | 40/40 |
| Scenario: technical | languagetool | – | – | – | – | – | – | – | 0 |

> Scenario: chat keeps lowercase sentence starts and missing final periods on purpose (the clean examples are casual but acceptable), so capitalisation and end-punctuation flags there count as false alarms.

> False alarms on the learner/native essays include real errors the annotators left unmarked (for example a space before a full stop), and LanguageTool runs with en-GB there, so it also flags American spellings in LOCNESS.


## False alarms by rule, per scenario

| Scenario | Engine | False alarms | Top rules |
|---|---|---|---|
| academic | local | 0 | – |
| business | local | 0 | – |
| chat | local | 2 | PM_SENTENCE_CAPITAL ×2 |
| email | local | 0 | – |
| social | local | 0 | – |
| technical | local | 0 | – |

## Dataset sizes

| Dataset | Docs | Sentences (approx) | Words | Gold edits | of which detection-only | Clean docs | LT language |
|---|---|---|---|---|---|---|---|
| W&I A (beginner) dev | 130 | 1015 | 16541 | 3203 | 82 | 0 | en-GB |
| W&I B (intermediate) dev | 100 | 1272 | 21016 | 2676 | 54 | 0 | en-GB |
| W&I C (advanced) dev | 70 | 1091 | 19004 | 1117 | 14 | 1 | en-GB |
| LOCNESS N (native) dev | 50 | 1018 | 20614 | 967 | 21 | 0 | en-GB |
| FCE test | 194 | 2804 | 36970 | 4787 | 211 | 0 | en-GB |
| GitHub typos (technical writing) | 2000 | 2673 | 29522 | 2000 | 0 | 0 | en-US |
| Scenario: academic | 40 | 40 | 492 | 30 | 0 | 12 | en-US |
| Scenario: business | 40 | 48 | 494 | 30 | 0 | 12 | en-US |
| Scenario: chat | 40 | 42 | 306 | 28 | 0 | 12 | en-US |
| Scenario: email | 40 | 80 | 668 | 33 | 0 | 12 | en-US |
| Scenario: social | 40 | 66 | 456 | 29 | 0 | 12 | en-US |
| Scenario: technical | 40 | 48 | 450 | 30 | 0 | 12 | en-US |

## Speed (built-in rules)

0.271 ms per 1,000 words (median of 3 passes over 146533 words, JavaScriptCore (jsc)).


## Recall by gold error category (approximate heuristic classifier)

Pooled over all datasets.

| Category | Gold edits | local recall | languagetool recall |
|---|---|---|---|
| spelling | 2271 | 5.9 | – |
| punctuation | 2355 | 3.1 | – |
| capitalization/whitespace | 1003 | 29.9 | – |
| grammar/word choice | 6119 | 1.7 | – |
| missing/extra word | 2800 | 2.3 | – |
| other | 382 | 1.3 | – |

## Built-in rules: precision per rule (all datasets pooled)

| Rule | Issues | Det precision | Corr precision | False alarms on clean text |
|---|---|---|---|---|
| PM_SPELLING | 169 | 97.0 | 84.5 | 6 |
| PM_SPACE_BEFORE_PUNCT | 138 | 84.8 | 49.3 | 62 |
| PM_SENTENCE_CAPITAL | 136 | 74.3 | 60.0 | 30 |
| PM_MISSING_SPACE | 135 | 94.1 | 58.5 | 13 |
| PM_A_AN | 58 | 89.7 | 75.9 | 6 |
| PM_I_LOWER | 56 | 96.4 | 80.4 | 2 |
| PM_REPEATED_WORD | 34 | 52.9 | 47.1 | 12 |
| PM_DOUBLE_SPACE | 25 | 0.0 | 0.0 | 0 |
| PM_DOUBLE_PUNCT | 20 | 40.0 | 5.0 | 17 |
| PM_THEN_THAN | 10 | 90.0 | 90.0 | 1 |
| PM_COULD_OF | 6 | 83.3 | 83.3 | 1 |
| PM_ITS_OWN | 3 | 100.0 | 100.0 | 0 |
| PM_AFFECT_EFFECT | 1 | 100.0 | 100.0 | 0 |
| PM_ITS_IS | 1 | 100.0 | 100.0 | 0 |
| PM_YOUR_YOURE | 1 | 100.0 | 100.0 | 0 |

## LanguageTool: top 15 rules by false alarms on clean text

| Rule | False alarms on clean text | Issues on original | Det precision |
|---|---|---|---|

## Examples: local

**Misses** (gold edit in `[[ ]]`, → gold correction):

- *W&I B (intermediate) dev* `punctuation` → `,` — …e experience I have gained and[[]] what is more It would provide…
- *W&I B (intermediate) dev* `grammar/word choice` → `live` — …l-Shamoun. I am 20 years old, [[living]] in Port-Said, Egypt. I am a s…
- *FCE test* `grammar/word choice` → `local` — …st you to take a visit to the [[locall]] museum and the ruin's Castle.…
- *W&I A (beginner) dev* `grammar/word choice` → `doing a` — … time spending in writing and [[did]] good job he went to give his …
- *W&I B (intermediate) dev* `grammar/word choice` → `everywhere` — The advertising is [[everysite]]. There are adds in TV, radio,…
- *FCE test* `grammar/word choice` → `is` — …y happens! Well, unless there [[wasn't]] anything wrong with the power…
- *FCE test* `missing/extra word` → `` — … the TV is, that they telling [[about]] interesting reports, for inst…
- *FCE test* `grammar/word choice` → `and` — … It is called Penrhyh Castle, [[as]] the building will tell you al…
- *W&I B (intermediate) dev* `missing/extra word` → `` — …rsity. I managed to succeeded [[in]] many competitions in the coun…
- *W&I B (intermediate) dev* `missing/extra word` → `` — …st Friday,Michael and I was in[[ the]] school playing happily with e…
- *FCE test* `punctuation` → `` — …one, who has a special illness[[,]] gets operations by a foreign …
- *W&I B (intermediate) dev* `grammar/word choice` → `pleasant` — …forecast for next month looks [[pleasantly]] as it is usual at this time o…
- *FCE test* `grammar/word choice` → `husbands` — …ost of old woman have not her [[husband]] anymore. ⏎  ⏎ Television is a goo…
- *FCE test* `grammar/word choice` → `number 50 bus` — …nference you have to take the [[bus number 50]], that stop near the hotel and…
- *GitHub typos (technical writing)* `spelling` → `publicly` — List all [[publicely]] visible comments for thread `…

**False alarms on clean text** (flagged span in `[[ ]]`):

- *GitHub typos (technical writing)* `PM_SENTENCE_CAPITAL` → `Error` — !!! [[error]] TS5074: Option '--incremental…
- *GitHub typos (technical writing)* `PM_SPELLING` → `separately` — If you run each setup step [[seperately]], they must be performed in th…
- *GitHub typos (technical writing)* `PM_SPELLING` → `None` — …tion also takes the limits as [[constructor]] arguments.
- *GitHub typos (technical writing)* `PM_SPACE_BEFORE_PUNCT` → `:` — …criteria to decide if it's URL[[ :]]
- *W&I B (intermediate) dev* `PM_REPEATED_WORD` → `` — Dear Sergio García[[ A]], ⏎ My name is Guillermo Sedillo…
- *GitHub typos (technical writing)* `PM_MISSING_SPACE` → `, ` — typeof b // b is not declared[[,]]but it still can be displayed …
- *GitHub typos (technical writing)* `PM_MISSING_SPACE` → `, ` — Death Stench,en[[,]]LR,,Death Stench Brain,Death S…
- *W&I B (intermediate) dev* `PM_REPEATED_WORD` → `` — …, only with more money in bank[[ bank]] accounts ⏎  ⏎ So, as you can see,…
- *GitHub typos (technical writing)* `PM_MISSING_SPACE` → `, ` — …tench Grip,Death Stench Bowels[[,]]Death Stench Heel,
- *GitHub typos (technical writing)* `PM_SPELLING` → `None` — …y to replace two methods: the [[constructor]] and `Next`.
- *W&I A (beginner) dev* `PM_SPACE_BEFORE_PUNCT` → `,` — …nts of my village, they try to[[ ,]] so that our village is clean …
- *FCE test* `PM_SPACE_BEFORE_PUNCT` → `.` — … can contact Alexia on 0033***[[ .]] ⏎  ⏎ I look forward to hearing fr…
- *FCE test* `PM_SENTENCE_CAPITAL` → `B` — …00000 original art pictures. ⏎  ⏎ [[b]]) The building was built in 19…
- *GitHub typos (technical writing)* `PM_DOUBLE_PUNCT` → `:` — …e incremented and decremented [[::]]
- *W&I B (intermediate) dev* `PM_SPACE_BEFORE_PUNCT` → `.` — … do not hesitate to contact me[[ .]] I enclose my curriculum vitae…

## Examples: languagetool

**Misses** (gold edit in `[[ ]]`, → gold correction):


**False alarms on clean text** (flagged span in `[[ ]]`):

