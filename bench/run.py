#!/usr/bin/env python3
"""Athena Writer accuracy benchmark.

    python3 bench/run.py             # evaluate everything (LanguageTool from cache only)
    python3 bench/run.py fetch-lt    # fill the LanguageTool cache (slow, polite, resumable)
    python3 bench/run.py --fetch-lt  # fetch missing LanguageTool results, then evaluate

Engines: Athena Writer's built-in rules (src/shared/rules.js run in JavaScriptCore or
headless Chrome) and the public LanguageTool API, requested the same way as
src/background.js. Results go to bench/results/results.json and summary.md.

Python 3 standard library only. See bench/README.md for metric definitions.
"""
import argparse
import bisect
import collections
import difflib
import glob
import hashlib
import json
import os
import random
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DATA = os.path.join(HERE, 'data')
CACHE = os.path.join(HERE, 'cache')
LT_CACHE = os.path.join(CACHE, 'lt')
RESULTS = os.path.join(HERE, 'results')
RULES_JS = os.path.join(ROOT, 'src', 'shared', 'rules.js')
JSC = '/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc'
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

LT_URL = 'https://api.languagetool.org/v2/check'
LT_MAX_REQ_BYTES = 18 * 1024
LT_MAX_REQ_PER_MIN = 18
LT_MAX_BYTES_PER_MIN = 70 * 1024
LT_SEP = '\n\n'

ENGINES = ['local', 'languagetool']
CATEGORIES = ['spelling', 'punctuation', 'capitalization/whitespace', 'grammar/word choice',
              'missing/extra word', 'other']


# =============================================================================
# Text helpers

def utf16_to_cp_map(text):
    """List mapping UTF-16 offsets to code-point offsets (None if identity)."""
    if all(ord(c) <= 0xFFFF for c in text):
        return None
    m = []
    for i, c in enumerate(text):
        m.append(i)
        if ord(c) > 0xFFFF:
            m.append(i)
    m.append(len(text))
    return m


def u16_to_cp(m, off):
    if m is None:
        return off
    return m[min(off, len(m) - 1)]


def word_count(text):
    return len(re.findall(r'\S+', text))


def sentence_count(text):
    n = 0
    for para in text.split('\n'):
        if para.strip():
            n += len([s for s in re.split(r'(?<=[.!?])["\')\]]*\s+', para.strip()) if s.strip()])
    return n


def ws_norm(s):
    return re.sub(r'\s+', ' ', s).strip()


def collapse_spaces(text, spans):
    """Turn tabs/CR etc. into spaces and collapse runs of spaces (newlines kept).

    `spans` is a list of [start, end, ...] lists, adjusted in place.
    Mirrors clean_para() in the BEA json_to_m2.py script: handwritten FCE
    scripts and pasted essays carry transcription double spaces that no
    annotator marked, and they would otherwise dominate the false alarms."""
    text = re.sub(r'[^\S\n]', ' ', text)
    newpos = [0] * (len(text) + 1)
    out = []
    for i, c in enumerate(text):
        newpos[i] = len(out)
        if c == ' ' and out and out[-1] == ' ':
            continue
        out.append(c)
    newpos[len(text)] = len(out)
    for sp in spans:
        sp[0] = newpos[sp[0]]
        sp[1] = newpos[sp[1]]
    return ''.join(out), spans


def apply_edits(text, edits):
    """Apply correction edits (corr is not None). Returns (new_text, det_spans)
    where det_spans are detection-only edits mapped into new_text."""
    cor = sorted([e for e in edits if e[2] is not None], key=lambda e: (e[0], e[1]))
    dets = [e for e in edits if e[2] is None]
    pieces = []
    pos = 0
    # map original offset -> new offset for unchanged regions
    shifts = []  # (orig_end_of_edit, delta_after)
    delta = 0
    for s, e, c in cor:
        if s < pos:  # overlapping edit: skip (rare)
            continue
        pieces.append(text[pos:s])
        pieces.append(c)
        pos = e
        delta += len(c) - (e - s)
        shifts.append((e, delta))
    pieces.append(text[pos:])
    new = ''.join(pieces)

    def mp(o):
        d = 0
        for end, dl in shifts:
            if end <= o:
                d = dl
            else:
                break
        return o + d

    det_spans = [[mp(s), mp(e), None] for s, e, _ in dets]
    new, det_spans = collapse_spaces(new, det_spans)
    return new, det_spans


# =============================================================================
# Datasets

def load_bea(path, name, lang):
    docs = []
    with open(path, encoding='utf-8') as f:
        for line in f:
            d = json.loads(line)
            text = d['text']
            raw = d['edits'][0][1]  # first annotator
            corr = [[e[0], e[1], e[2]] for e in raw if e[2] is not None]
            cor_spans = [(e[0], e[1]) for e in corr]
            edits = list(corr)
            for e in raw:
                if e[2] is not None:
                    continue
                # Drop detection edits that contain correction edits (as json_to_m2.py does).
                if any((cs != ce and cs >= e[0] and ce <= e[1]) or
                       (cs == ce and e[0] < cs < e[1]) for cs, ce in cor_spans):
                    continue
                edits.append([e[0], e[1], None])
            edits.sort(key=lambda e: (e[0], e[1]))
            text, edits = collapse_spaces(text, edits)
            docs.append({'id': d.get('id', str(len(docs))), 'text': text, 'edits': edits})
    return {'name': name, 'lang': lang, 'docs': docs, 'source': os.path.relpath(path, HERE)}


def tok_spans(text):
    return [(m.start(), m.end()) for m in re.finditer(r'\S+', text)]


def diff_edits(text, corrected):
    """Word-level diff of text vs corrected, as char-offset edits on text."""
    if text == corrected:
        return []
    a, b = tok_spans(text), tok_spans(corrected)
    at = [text[s:e] for s, e in a]
    bt = [corrected[s:e] for s, e in b]
    edits = []
    sm = difflib.SequenceMatcher(None, at, bt, autojunk=False)
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == 'equal':
            continue
        if op == 'replace':
            edits.append([a[i1][0], a[i2 - 1][1], corrected[b[j1][0]:b[j2 - 1][1]]])
        elif op == 'delete':
            if i2 < len(a):
                edits.append([a[i1][0], a[i2][0], ''])
            elif i1 > 0:
                edits.append([a[i1 - 1][1], a[i2 - 1][1], ''])
            else:
                edits.append([a[i1][0], a[i2 - 1][1], ''])
        elif op == 'insert':
            if i1 < len(a):
                end_c = b[j2][0] if j2 < len(b) else len(corrected)
                edits.append([a[i1][0], a[i1][0], corrected[b[j1][0]:end_c]])
            else:
                start_c = b[j1 - 1][1] if j1 > 0 else 0
                edits.append([len(text), len(text), corrected[start_c:b[j2 - 1][1]]])
    new, _ = apply_edits(text, edits)
    if ws_norm(new) != ws_norm(corrected) or (new != corrected and not edits):
        # Whitespace-only or awkward changes: fall back to a char-level diff.
        edits = []
        sm = difflib.SequenceMatcher(None, text, corrected, autojunk=False)
        for op, i1, i2, j1, j2 in sm.get_opcodes():
            if op != 'equal':
                if edits and i1 - edits[-1][1] <= 1 and edits[-1][3] >= j1 - 1:
                    # merge near-adjacent ops
                    edits[-1][2] = corrected[edits[-1][4]:j2]
                    edits[-1][1] = i2
                    edits[-1][3] = j2
                else:
                    edits.append([i1, i2, corrected[j1:j2], j2, j1])
        edits = [[e[0], e[1], e[2]] for e in edits]
    return edits


def load_scenarios():
    groups = collections.OrderedDict()
    for path in sorted(glob.glob(os.path.join(HERE, 'scenarios', '*.jsonl'))):
        with open(path, encoding='utf-8') as f:
            for ln, line in enumerate(f):
                line = line.strip()
                if not line:
                    continue
                try:
                    d = json.loads(line)
                except ValueError:
                    print('  bad json line %s:%d' % (os.path.basename(path), ln + 1), file=sys.stderr)
                    continue
                text = d.get('text')
                cor = d.get('corrected', text)
                if not isinstance(text, str) or not isinstance(cor, str) or not text.strip():
                    continue
                scen = d.get('scenario') or os.path.splitext(os.path.basename(path))[0]
                g = groups.setdefault(scen, {'name': 'Scenario: ' + scen, 'lang': 'en-US', 'docs': [],
                                             'source': 'scenarios/' + os.path.basename(path)})
                g['docs'].append({'id': str(d.get('id', ln)), 'text': text,
                                  'edits': diff_edits(text, cor), 'corrected': cor,
                                  'notes': d.get('notes', '')})
    return list(groups.values())


CODEY = re.compile(r'[{}<>=;\\|$#*_\[\]]|://|\.\w+\(|\w\.\w+\.\w|[a-z][A-Z]')


def load_typos(limit=2000):
    path = os.path.join(DATA, 'github_typo_sample.jsonl')
    if not os.path.exists(path):
        return None
    docs, seen = [], set()
    with open(path, encoding='utf-8') as f:
        rows = [json.loads(l) for l in f if l.strip()]
    for r in rows:
        src, tgt = (r.get('text') or '').strip(), (r.get('correction') or '').strip()
        if src == tgt or src in seen or not (30 <= len(src) <= 400):
            continue
        if any(ord(c) > 127 for c in src + tgt):
            continue  # keep plain-ASCII (English-like) lines only
        if CODEY.search(src) or CODEY.search(tgt):
            continue  # skip code, markup and config lines
        if len(re.findall(r'[A-Za-z]{2,}', src)) < 6:
            continue
        edits = diff_edits(src, tgt)
        if len(edits) != 1:
            continue
        s, e, c = edits[0]
        o = src[s:e]
        # Small typo fixes only: one or two words changed, letters mostly kept.
        if len(o.split()) > 2 or len(c.split()) > 2 or not re.search('[A-Za-z]', o + c):
            continue
        if difflib.SequenceMatcher(None, o.lower(), c.lower()).ratio() < 0.6:
            continue
        seen.add(src)
        docs.append({'id': 'row%s' % r.get('row'), 'text': src, 'edits': edits})
    random.Random(7).shuffle(docs)
    docs = docs[:limit]
    docs.sort(key=lambda d: d['id'])
    return {'name': 'GitHub typos (technical writing)', 'lang': 'en-US', 'docs': docs,
            'source': 'data/github_typo_sample.jsonl (HF mirror, heuristic filter)'}


def load_all():
    sets, skipped = [], []
    wi = os.path.join(DATA, 'wi+locness', 'json')
    for lvl, label in [('A', 'W&I A (beginner)'), ('B', 'W&I B (intermediate)'),
                       ('C', 'W&I C (advanced)'), ('N', 'LOCNESS N (native)')]:
        p = os.path.join(wi, '%s.dev.json' % lvl)
        if os.path.exists(p):
            sets.append(load_bea(p, label + ' dev', 'en-GB'))
        else:
            skipped.append(p)
    p = os.path.join(DATA, 'fce', 'json', 'fce.test.json')
    if os.path.exists(p):
        sets.append(load_bea(p, 'FCE test', 'en-GB'))
    else:
        skipped.append(p)
    t = load_typos()
    if t and t['docs']:
        sets.append(t)
    else:
        skipped.append('GitHub typo sample (run download.py)')
    sets.extend(load_scenarios())
    for ds in sets:
        for d in ds['docs']:
            if 'corrected' in d and not d['edits']:
                d['clean'], d['clean_det'] = d['text'], []
            else:
                d['clean'], d['clean_det'] = apply_edits(d['text'], d['edits'])
    return sets, skipped


# =============================================================================
# Engine: built-in rules

def run_local(texts):
    """Returns (issues per text, timing passes in ms, runner name)."""
    tmpdir = tempfile.mkdtemp(prefix='pm-bench-')
    try:
        inp = os.path.join(tmpdir, 'in.json')
        with open(inp, 'w', encoding='utf-8') as f:
            json.dump({'texts': texts}, f, ensure_ascii=False)
        if os.path.exists(JSC):
            r = subprocess.run([JSC, os.path.join(HERE, 'jsc_driver.js'), '--', RULES_JS, inp, '3'],
                               capture_output=True, text=True, timeout=1800)
            if r.returncode != 0:
                raise RuntimeError('jsc failed: ' + (r.stderr or r.stdout)[-2000:])
            data = json.loads(r.stdout.strip().splitlines()[-1])
            runner = 'JavaScriptCore (jsc)'
        else:
            data = run_local_chrome(inp, tmpdir)
            runner = 'headless Chrome'
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)
    out = []
    for text, iss in zip(texts, data['issues']):
        m = utf16_to_cp_map(text)
        lst = []
        for off, ln, reps, rid, typ in iss:
            s = u16_to_cp(m, off)
            e = u16_to_cp(m, off + ln)
            lst.append({'s': s, 'e': e, 'reps': reps, 'rule': rid, 'type': typ})
        out.append(lst)
    return out, data['timing_ms'], runner


def run_local_chrome(inp, tmpdir):
    with open(inp, encoding='utf-8') as f:
        payload = f.read()
    with open(os.path.join(HERE, 'jsc_driver.js')) as f:
        _ = f.read()
    html = os.path.join(tmpdir, 'run.html')
    rules_url = 'file://' + RULES_JS
    with open(html, 'w', encoding='utf-8') as f:
        f.write('<!doctype html><meta charset="utf-8"><pre id="out"></pre>'
                '<script src="%s"></script><script>const T=(%s).texts;'
                'const issues=T.map(t=>AthenaWriter.localCheck(t).map(x=>[x.offset,x.length,'
                '(x.replacements||[]).slice(0,5),x.ruleId,x.type]));const timing=[];'
                'for(let p=0;p<3;p++){const t0=performance.now();for(const t of T)AthenaWriter.localCheck(t);'
                'timing.push(performance.now()-t0);}'
                'document.getElementById("out").textContent=JSON.stringify({issues,timing_ms:timing});'
                '</script>' % (rules_url, payload.replace('</', '<\\/')))
    r = subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--allow-file-access-from-files',
                        '--virtual-time-budget=600000', '--dump-dom', 'file://' + html],
                       capture_output=True, text=True, timeout=1800)
    m = re.search(r'<pre id="out">(.*?)</pre>', r.stdout, re.S)
    import html as htmlmod
    return json.loads(htmlmod.unescape(m.group(1)))


# =============================================================================
# Engine: LanguageTool (public API, cached on disk)

def lt_key(lang, text):
    return hashlib.sha1((lang + '\u0000' + text).encode('utf-8')).hexdigest()


def lt_cache_path(lang, text):
    k = lt_key(lang, text)
    return os.path.join(LT_CACHE, k[:2], k + '.json')


def lt_cached(lang, text):
    p = lt_cache_path(lang, text)
    if not os.path.exists(p):
        return None
    with open(p, encoding='utf-8') as f:
        return json.load(f)['matches']


class RateLimiter:
    def __init__(self):
        self.log = collections.deque()  # (time, bytes)

    def wait(self, nbytes):
        while True:
            now = time.time()
            while self.log and now - self.log[0][0] > 60:
                self.log.popleft()
            used = sum(b for _, b in self.log)
            if len(self.log) < LT_MAX_REQ_PER_MIN and used + nbytes <= LT_MAX_BYTES_PER_MIN:
                self.log.append((now, nbytes))
                return
            time.sleep(1.0 if not self.log else max(1.0, 60.5 - (now - self.log[0][0])))


def lt_post(text, lang, limiter, stats):
    body = urllib.parse.urlencode({'text': text, 'language': lang}).encode('utf-8')
    for attempt in range(6):
        limiter.wait(len(text.encode('utf-8')))
        req = urllib.request.Request(LT_URL, data=body, headers={
            'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json',
            'User-Agent': 'athena-writer-bench/1.0'})
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                data = json.load(r)
            stats['requests'] += 1
            stats['latency_s'].append(time.time() - t0)
            return data
        except urllib.error.HTTPError as e:
            stats['errors'] += 1
            if e.code == 429:
                print('  LT 429: backing off 60 s', flush=True)
                time.sleep(60)
            else:
                print('  LT HTTP %s (attempt %d)' % (e.code, attempt + 1), flush=True)
                time.sleep(15 * (attempt + 1))
        except Exception as e:  # noqa: BLE001
            stats['errors'] += 1
            print('  LT error %r (attempt %d)' % (e, attempt + 1), flush=True)
            time.sleep(15 * (attempt + 1))
    return None


def lt_fetch(jobs, stats):
    """jobs: list of (lang, text). Fetches every uncached text, batching by language."""
    limiter = RateLimiter()
    todo = collections.OrderedDict()
    for lang, text in jobs:
        if text.strip() and lt_cached(lang, text) is None:
            todo.setdefault((lang, text), None)
    todo = list(todo.keys())
    total_bytes = sum(len(t.encode('utf-8')) for _, t in todo)
    print('LanguageTool: %d texts to fetch (%.0f KB)' % (len(todo), total_bytes / 1024), flush=True)
    batches = []
    for lang in sorted(set(l for l, _ in todo)):
        cur, size = [], 0
        for l, t in todo:
            if l != lang:
                continue
            b = len(t.encode('utf-8'))
            if cur and size + b + 2 > LT_MAX_REQ_BYTES:
                batches.append((lang, cur))
                cur, size = [], 0
            cur.append(t)
            size += b + 2
        if cur:
            batches.append((lang, cur))
    done_bytes = 0
    t_start = time.time()
    for bi, (lang, texts) in enumerate(batches):
        if len(texts) == 1 and len(texts[0].encode('utf-8')) > LT_MAX_REQ_BYTES:
            print('  skipping oversize text (%d bytes)' % len(texts[0].encode('utf-8')))
            continue
        joined = LT_SEP.join(texts)
        starts, pos = [], 0
        for t in texts:
            starts.append(pos)
            pos += len(t) + len(LT_SEP)
        data = lt_post(joined, lang, limiter, stats)
        if data is None:
            print('  batch %d failed; will retry on next run' % bi, flush=True)
            continue
        m = utf16_to_cp_map(joined)
        per = [[] for _ in texts]
        for x in data.get('matches', []):
            s = u16_to_cp(m, x['offset'])
            e = u16_to_cp(m, x['offset'] + x['length'])
            k = bisect.bisect_right(starts, s) - 1
            if k < 0 or e > starts[k] + len(texts[k]):
                continue  # crosses a document boundary
            rule = x.get('rule') or {}
            per[k].append({'s': s - starts[k], 'e': e - starts[k],
                           'reps': [str(r.get('value')) for r in (x.get('replacements') or [])[:5]],
                           'rule': 'LT:' + str(rule.get('id', 'UNKNOWN')),
                           'issueType': rule.get('issueType', ''),
                           'category': (rule.get('category') or {}).get('id', ''),
                           'message': x.get('message', '')})
        for t, matches in zip(texts, per):
            p = lt_cache_path(lang, t)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, 'w', encoding='utf-8') as f:
                json.dump({'lang': lang, 'matches': matches,
                           'software': data.get('software', {}).get('version')}, f, ensure_ascii=False)
        done_bytes += len(joined.encode('utf-8'))
        el = time.time() - t_start
        print('  LT batch %d/%d  %.0f/%.0f KB  %.1f min elapsed' %
              (bi + 1, len(batches), done_bytes / 1024, total_bytes / 1024, el / 60), flush=True)


def lt_type(issue_type):
    if issue_type == 'misspelling':
        return 'spelling'
    if issue_type in ('typographical', 'whitespace'):
        return 'punctuation'
    if issue_type in ('grammar', 'duplication', 'inconsistency', 'uncategorized', 'non-conformance'):
        return 'grammar'
    return 'style'


def run_lt(lang, texts):
    out = []
    for t in texts:
        if not t.strip():
            out.append([])
            continue
        ms = lt_cached(lang, t)
        if ms is None:
            out.append(None)
        else:
            out.append([dict(x, type=lt_type(x.get('issueType', ''))) for x in ms])
    return out


# =============================================================================
# Metrics

def overlaps(a, b, s, e):
    if s == e:  # gold insertion point: touch within +-1 char
        return a <= s + 1 and b >= s - 1
    if a == b:  # zero-length issue
        return s - 1 <= a <= e + 1 if e - s <= 0 else s <= a <= e
    return a < e and s < b


def apply_in_region(text, r0, r1, edits):
    pieces, pos = [], r0
    for s, e, c in sorted(edits, key=lambda x: (x[0], x[1])):
        if s < pos:
            continue
        pieces.append(text[pos:s])
        pieces.append(c)
        pos = e
    pieces.append(text[pos:r1])
    return ''.join(pieces)


def categorize(orig, corr):
    if corr is None:
        return 'other'
    o, c = orig, corr
    if o.strip() == '' or c.strip() == '':
        if re.search(r'\w', o + c):
            return 'missing/extra word'
        if re.sub(r'\s', '', o + c) == '':
            return 'capitalization/whitespace'
        return 'punctuation'
    if re.sub(r'\s', '', o) == re.sub(r'\s', '', c):
        return 'capitalization/whitespace'
    if o.lower() == c.lower() or ws_norm(o).lower() == ws_norm(c).lower():
        return 'capitalization/whitespace'
    alnum = lambda x: re.sub(r'[^\w]', '', x).lower()  # noqa: E731
    if alnum(o) == alnum(c):
        return 'punctuation'
    ow, cw = re.findall(r"[\w']+", o), re.findall(r"[\w']+", c)
    if len(ow) == 1 and len(cw) == 1:
        a, b = ow[0].lower(), cw[0].lower()
        if a.isalpha() and b.isalpha():
            if a.startswith(b) or b.startswith(a):
                return 'grammar/word choice'  # inflection: play -> plays
            if len(a) >= 4 and difflib.SequenceMatcher(None, a, b).ratio() >= 0.75:
                return 'spelling'
        return 'grammar/word choice'
    if len(ow) != len(cw) and (set(ow) <= set(cw) or set(cw) <= set(ow)):
        return 'missing/extra word'
    if ow or cw:
        return 'grammar/word choice'
    return 'other'


def prf(tp_p, n_p, tp_r, n_r):
    p = tp_p / n_p if n_p else None
    r = tp_r / n_r if n_r else None
    if p is None or r is None:
        f = None
    elif p + r == 0:
        f = 0.0
    else:
        f = 1.25 * p * r / (0.25 * p + r)
    return {'precision': p, 'recall': r, 'f05': f, 'tp_pred': tp_p, 'n_pred': n_p,
            'tp_gold': tp_r, 'n_gold': n_r}


def ctx(text, s, e, width=60):
    a = max(0, s - width // 2)
    b = min(len(text), e + width // 2)
    return (('…' if a > 0 else '') + text[a:s] + '[[' + text[s:e] + ']]' + text[e:b] +
            ('…' if b < len(text) else '')).replace('\n', ' ⏎ ')


def evaluate(ds, engine, results_orig, results_clean):
    """results_*: list per doc of issue lists (None = not available)."""
    det_tp_p = det_n_p = det_tp_r = det_n_r = 0
    cor_tp_p = cor_n_p = cor_tp_r = cor_n_r = 0
    fa_count = fa_words = 0
    cat_tot, cat_hit = collections.Counter(), collections.Counter()
    rule_stats = collections.defaultdict(lambda: collections.Counter())
    misses, false_alarms = [], []
    docs_used = 0
    for d, iss, iss_clean in zip(ds['docs'], results_orig, results_clean):
        if iss is None or iss_clean is None:
            continue
        docs_used += 1
        text, gold = d['text'], d['edits']
        gold_hit = [False] * len(gold)
        gold_cor_hit = [False] * len(gold)
        for it in iss:
            a, b = it['s'], it['e']
            ov = [k for k, (s, e, c) in enumerate(gold) if overlaps(a, b, s, e)]
            det_n_p += 1
            rs = rule_stats[it['rule']]
            rs['n'] += 1
            if ov:
                det_tp_p += 1
                rs['det_tp'] += 1
                for k in ov:
                    gold_hit[k] = True
            ov_c = [k for k in ov if gold[k][2] is not None]
            if ov and not ov_c:
                continue  # overlaps only detection-only gold: no reference correction
            cor_n_p += 1
            rs['cor_n'] += 1
            if not ov_c or not it['reps']:
                continue
            ge = [gold[k] for k in ov_c]
            r0 = min([a] + [g[0] for g in ge])
            r1 = max([b] + [g[1] for g in ge])
            mine = apply_in_region(text, r0, r1, [(a, b, it['reps'][0])])
            ref = apply_in_region(text, r0, r1, ge)
            if ws_norm(mine) == ws_norm(ref):
                cor_tp_p += 1
                rs['cor_tp'] += 1
                for k in ov_c:
                    gold_cor_hit[k] = True
        for k, (s, e, c) in enumerate(gold):
            det_n_r += 1
            det_tp_r += gold_hit[k]
            cat = categorize(text[s:e], c)
            cat_tot[cat] += 1
            cat_hit[cat] += gold_hit[k]
            if c is not None:
                cor_n_r += 1
                cor_tp_r += gold_cor_hit[k]
            if not gold_hit[k]:
                misses.append({'doc': d['id'], 'category': cat, 'gold': c,
                               'context': ctx(text, s, e)})
        # False alarms on clean text
        clean = d['clean']
        fa_words += word_count(clean)
        for it in iss_clean:
            if any(overlaps(it['s'], it['e'], s, e) for s, e, _ in d['clean_det']):
                continue  # residual detection-only error, not a false alarm
            fa_count += 1
            rule_stats[it['rule']]['clean_fa'] += 1
            false_alarms.append({'doc': d['id'], 'rule': it['rule'],
                                 'suggestion': it['reps'][0] if it['reps'] else None,
                                 'context': ctx(clean, it['s'], it['e'])})
    out = {
        'docs_evaluated': docs_used,
        'detection': prf(det_tp_p, det_n_p, det_tp_r, det_n_r),
        'correction': prf(cor_tp_p, cor_n_p, cor_tp_r, cor_n_r),
        'false_alarms': {'count': fa_count, 'words': fa_words,
                         'per_1k_words': (1000.0 * fa_count / fa_words) if fa_words else None,
                         'by_rule': dict(collections.Counter(x['rule'] for x in false_alarms).most_common(10))},
        'recall_by_category': {c: {'gold': cat_tot[c], 'detected': cat_hit[c],
                                   'recall': (cat_hit[c] / cat_tot[c]) if cat_tot[c] else None}
                               for c in CATEGORIES},
    }
    return out, rule_stats, misses, false_alarms


def sizes(ds):
    docs = ds['docs']
    return {'essays': len(docs),
            'sentences_approx': sum(sentence_count(d['text']) for d in docs),
            'words': sum(word_count(d['text']) for d in docs),
            'gold_edits': sum(len(d['edits']) for d in docs),
            'gold_detection_only': sum(1 for d in docs for e in d['edits'] if e[2] is None),
            'clean_examples': sum(1 for d in docs if not d['edits']),
            'lt_language': ds['lang'], 'source': ds['source']}


# =============================================================================
# Report

def fmt(x, pct=True):
    if x is None:
        return '–'
    return ('%.1f' % (100 * x)) if pct else ('%.1f' % x)


def write_summary(res, path):
    L = []
    L.append('# Athena Writer accuracy benchmark\n')
    L.append('Generated %s. Built-in rules: `src/shared/rules.js` sha1 `%s` (run in %s). '
             'LanguageTool: public API (%s).\n' % (res['generated'], res['rules_sha1'][:10],
                                                     res['local_runner'], res['lt_version'] or 'n/a'))
    L.append('Char-span metrics, first annotator; comparable between Athena Writer engines, **not** to '
             'published ERRANT F0.5 leaderboards. Percentages. FA/1k = false alarms per 1,000 words '
             'on the corrected (clean) text. See README for definitions.\n')
    L.append('## Headline\n')
    L.append('| Dataset | Engine | Det P | Det R | Det F0.5 | Corr P | Corr R | Corr F0.5 | FA/1k | Docs |')
    L.append('|---|---|---|---|---|---|---|---|---|---|')
    for name, per in res['datasets'].items():
        for eng in ENGINES:
            m = per['engines'].get(eng)
            if not m:
                L.append('| %s | %s | – | – | – | – | – | – | – | 0 |' % (name, eng))
                continue
            d, c, fa = m['detection'], m['correction'], m['false_alarms']
            L.append('| %s | %s | %s | %s | %s | %s | %s | %s | %s | %d/%d |' % (
                name, eng, fmt(d['precision']), fmt(d['recall']), fmt(d['f05']),
                fmt(c['precision']), fmt(c['recall']), fmt(c['f05']),
                fmt(fa['per_1k_words'], False), m['docs_evaluated'], per['size']['essays']))
    notes = []
    if any(n.startswith('Scenario: chat') for n in res['datasets']):
        notes.append('Scenario: chat keeps lowercase sentence starts and missing final periods on purpose '
                     '(the clean examples are casual but acceptable), so capitalisation and end-punctuation '
                     'flags there count as false alarms.')
    notes.append('False alarms on the learner/native essays include real errors the annotators left '
                 'unmarked (for example a space before a full stop), and LanguageTool runs with en-GB '
                 'there, so it also flags American spellings in LOCNESS.')
    L.append('')
    L.extend('> ' + n + '\n' for n in notes)
    L.append('\n## False alarms by rule, per scenario\n')
    L.append('| Scenario | Engine | False alarms | Top rules |')
    L.append('|---|---|---|---|')
    for name, per in res['datasets'].items():
        if not name.startswith('Scenario: '):
            continue
        for eng in ENGINES:
            m = per['engines'].get(eng)
            if m:
                fa = m['false_alarms']
                L.append('| %s | %s | %d | %s |' % (name[10:], eng, fa['count'], ', '.join(
                    '%s ×%d' % (r, c) for r, c in list(fa['by_rule'].items())[:4]) or '–'))
    L.append('\n## Dataset sizes\n')
    L.append('| Dataset | Docs | Sentences (approx) | Words | Gold edits | of which detection-only | Clean docs | LT language |')
    L.append('|---|---|---|---|---|---|---|---|')
    for name, per in res['datasets'].items():
        s = per['size']
        L.append('| %s | %d | %d | %d | %d | %d | %d | %s |' % (
            name, s['essays'], s['sentences_approx'], s['words'], s['gold_edits'],
            s['gold_detection_only'], s['clean_examples'], s['lt_language']))
    L.append('\n## Speed (built-in rules)\n')
    sp = res['speed']['local']
    L.append('%.3f ms per 1,000 words (median of %d passes over %d words, %s).\n' % (
        sp['ms_per_1k_words'], len(sp['passes_ms']), sp['words'], res['local_runner']))
    if res['speed'].get('languagetool', {}).get('requests'):
        lt = res['speed']['languagetool']
        L.append('LanguageTool (this run\'s fetches): %d requests, median latency %.2f s per request.\n'
                 % (lt['requests'], lt['median_latency_s'] or 0))
    L.append('\n## Recall by gold error category (approximate heuristic classifier)\n')
    L.append('Pooled over all datasets.\n')
    L.append('| Category | Gold edits | ' + ' | '.join('%s recall' % e for e in ENGINES) + ' |')
    L.append('|---|---|' + '---|' * len(ENGINES))
    for c in CATEGORIES:
        row = res['pooled']['recall_by_category'][c]
        L.append('| %s | %d | %s |' % (c, row['gold'], ' | '.join(fmt(row.get(e)) for e in ENGINES)))
    L.append('\n## Built-in rules: precision per rule (all datasets pooled)\n')
    L.append('| Rule | Issues | Det precision | Corr precision | False alarms on clean text |')
    L.append('|---|---|---|---|---|')
    for r in res['rules']['local']:
        L.append('| %s | %d | %s | %s | %d |' % (r['rule'], r['issues'], fmt(r['det_precision']),
                                               fmt(r['cor_precision']), r['clean_false_alarms']))
    L.append('\n## LanguageTool: top 15 rules by false alarms on clean text\n')
    L.append('| Rule | False alarms on clean text | Issues on original | Det precision |')
    L.append('|---|---|---|---|')
    for r in res['rules']['languagetool_top_false_alarms']:
        L.append('| %s | %d | %d | %s |' % (r['rule'], r['clean_false_alarms'], r['issues'],
                                            fmt(r['det_precision'])))
    for eng in ENGINES:
        ex = res['examples'][eng]
        L.append('\n## Examples: %s\n' % eng)
        L.append('**Misses** (gold edit in `[[ ]]`, → gold correction):\n')
        for m in ex['misses']:
            L.append('- *%s* `%s` → `%s` — %s' % (m['dataset'], m['category'], m['gold'], m['context']))
        L.append('\n**False alarms on clean text** (flagged span in `[[ ]]`):\n')
        for m in ex['false_alarms']:
            L.append('- *%s* `%s` → `%s` — %s' % (m['dataset'], m['rule'], m['suggestion'], m['context']))
    if res['skipped']:
        L.append('\n## Skipped / not available\n')
        for s in res['skipped']:
            L.append('- ' + s)
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(L) + '\n')


# =============================================================================
# Main

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('command', nargs='?', default='eval', choices=['eval', 'fetch-lt'])
    ap.add_argument('--fetch-lt', action='store_true', help='fetch missing LT results before evaluating')
    ap.add_argument('--no-lt', action='store_true')
    a = ap.parse_args()

    sets, skipped = load_all()
    print('Loaded %d datasets: %s' % (len(sets), ', '.join('%s (%d)' % (s['name'], len(s['docs']))
                                                         for s in sets)), flush=True)
    lt_stats = {'requests': 0, 'errors': 0, 'latency_s': []}
    if a.command == 'fetch-lt' or a.fetch_lt:
        jobs = []
        for ds in sets:
            for d in ds['docs']:
                jobs.append((ds['lang'], d['text']))
                jobs.append((ds['lang'], d['clean']))
        lt_fetch(jobs, lt_stats)
        if a.command == 'fetch-lt':
            print('LanguageTool fetch done: %d requests, %d errors' % (lt_stats['requests'], lt_stats['errors']))
            return

    # Built-in rules over every original + clean text in one jsc run.
    all_texts, index = [], []
    for di, ds in enumerate(sets):
        for d in ds['docs']:
            index.append((di, d))
            all_texts.append(d['text'])
            all_texts.append(d['clean'])
    print('Running built-in rules on %d texts…' % len(all_texts), flush=True)
    local_iss, _, runner = run_local(all_texts)
    orig_only = [d['text'] for _, d in index]
    _, timing, _ = run_local(orig_only)
    words_orig = sum(word_count(t) for t in orig_only)

    res = {'generated': time.strftime('%Y-%m-%d %H:%M:%S'),
           'rules_sha1': hashlib.sha1(open(RULES_JS, 'rb').read()).hexdigest(),
           'local_runner': runner, 'lt_version': None, 'skipped': list(skipped),
           'datasets': collections.OrderedDict(), 'speed': {}, 'rules': {}, 'examples': {},
           'pooled': {}}
    res['speed']['local'] = {'passes_ms': timing, 'words': words_orig,
                             'ms_per_1k_words': statistics.median(timing) * 1000.0 / max(1, words_orig)}
    if lt_stats['requests']:
        res['speed']['languagetool'] = {'requests': lt_stats['requests'], 'errors': lt_stats['errors'],
                                        'median_latency_s': statistics.median(lt_stats['latency_s'])}

    pooled_rules = {e: collections.defaultdict(collections.Counter) for e in ENGINES}
    pooled_cat = {e: (collections.Counter(), collections.Counter()) for e in ENGINES}
    all_misses = {e: [] for e in ENGINES}
    all_fas = {e: [] for e in ENGINES}
    pos = 0
    lt_missing_total = 0
    for ds in sets:
        n = len(ds['docs'])
        loc = local_iss[pos:pos + 2 * n]
        pos += 2 * n
        per = {'size': sizes(ds), 'engines': {}}
        engine_results = {'local': (loc[0::2], loc[1::2])}
        if not a.no_lt:
            lo = run_lt(ds['lang'], [d['text'] for d in ds['docs']])
            lc = run_lt(ds['lang'], [d['clean'] for d in ds['docs']])
            missing = sum(1 for x, y in zip(lo, lc) if x is None or y is None)
            lt_missing_total += missing
            if missing < n:
                engine_results['languagetool'] = (lo, lc)
            per['lt_coverage'] = (n - missing) / n if n else None
        for eng, (ro, rc) in engine_results.items():
            m, rules, misses, fas = evaluate(ds, eng, ro, rc)
            per['engines'][eng] = m
            for rid, c in rules.items():
                pooled_rules[eng][rid].update(c)
            for cat, row in m['recall_by_category'].items():
                pooled_cat[eng][0][cat] += row['gold']
                pooled_cat[eng][1][cat] += row['detected']
            for x in misses:
                x['dataset'] = ds['name']
            for x in fas:
                x['dataset'] = ds['name']
            all_misses[eng].extend(misses)
            all_fas[eng].extend(fas)
        res['datasets'][ds['name']] = per
    if lt_missing_total and not a.no_lt:
        res['skipped'].append('LanguageTool results missing for %d documents (run `python3 bench/run.py fetch-lt`); '
                              'LT metrics cover only cached documents' % lt_missing_total)

    # LT version from any cache file
    for p in glob.glob(os.path.join(LT_CACHE, '*', '*.json'))[:1]:
        res['lt_version'] = json.load(open(p)).get('software')

    res['pooled']['recall_by_category'] = {}
    for c in CATEGORIES:
        row = {'gold': pooled_cat['local'][0][c]}
        for e in ENGINES:
            tot, hit = pooled_cat[e]
            row[e] = (hit[c] / tot[c]) if tot[c] else None
            row[e + '_gold'] = tot[c]
        res['pooled']['recall_by_category'][c] = row

    def rule_rows(eng):
        rows = []
        for rid, c in pooled_rules[eng].items():
            rows.append({'rule': rid, 'issues': c['n'],
                         'det_precision': c['det_tp'] / c['n'] if c['n'] else None,
                         'cor_precision': c['cor_tp'] / c['cor_n'] if c['cor_n'] else None,
                         'clean_false_alarms': c['clean_fa']})
        return rows

    res['rules']['local'] = sorted(rule_rows('local'), key=lambda r: (-r['issues'], r['rule']))
    lt_rows = rule_rows('languagetool')
    res['rules']['languagetool_top_false_alarms'] = sorted(
        lt_rows, key=lambda r: (-r['clean_false_alarms'], r['rule']))[:15]
    res['rules']['languagetool_all'] = sorted(lt_rows, key=lambda r: (-r['issues'], r['rule']))

    rng = random.Random(42)
    for e in ENGINES:
        mi = list(all_misses[e])
        fa = list(all_fas[e])
        rng.shuffle(mi)
        rng.shuffle(fa)
        res['examples'][e] = {'misses': mi[:15], 'false_alarms': fa[:15]}

    os.makedirs(RESULTS, exist_ok=True)
    with open(os.path.join(RESULTS, 'results.json'), 'w', encoding='utf-8') as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    write_summary(res, os.path.join(RESULTS, 'summary.md'))
    print('Wrote bench/results/results.json and bench/results/summary.md')
    for name, per in res['datasets'].items():
        for eng, m in per['engines'].items():
            print('%-38s %-13s detP %5s detR %5s detF %5s corF %5s FA/1k %5s' % (
                name[:38], eng, fmt(m['detection']['precision']), fmt(m['detection']['recall']),
                fmt(m['detection']['f05']), fmt(m['correction']['f05']),
                fmt(m['false_alarms']['per_1k_words'], False)))


if __name__ == '__main__':
    main()
