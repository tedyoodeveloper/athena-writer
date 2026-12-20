#!/usr/bin/env python3
"""Download the benchmark datasets into bench/data/ (git-ignored).

    python3 bench/download.py            # BEA-2019 W&I+LOCNESS + FCE + typo sample
    python3 bench/download.py --no-typos # skip the GitHub Typo Corpus sample

Licences: W&I+LOCNESS and FCE are released for non-commercial research use
only (see bench/data/*/licence*.txt after download). The GitHub Typo Corpus
texts follow the licences of the repositories they come from. None of this data
may be committed to the Athena Writer repository.

Python 3 standard library only.
"""
import argparse
import json
import os
import random
import tarfile
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, 'data')
UA = {'User-Agent': 'athena-writer-bench/1.0 (research benchmark)'}

ARCHIVES = [
    ('https://www.cl.cam.ac.uk/research/nl/bea2019st/data/wi+locness_v2.1.bea19.tar.gz',
     'wi+locness_v2.1.bea19.tar.gz', 'wi+locness'),
    ('https://www.cl.cam.ac.uk/research/nl/bea2019st/data/fce_v2.1.bea19.tar.gz',
     'fce_v2.1.bea19.tar.gz', 'fce'),
]

# The original S3 download of the GitHub Typo Corpus (v1.0.0) now returns 404.
# This Hugging Face copy holds the same (text, correction) line pairs, without
# the is_typo flag, so run.py filters it heuristically for small English typo
# fixes. We read a sample through the datasets-server rows API (no parquet deps).
TYPO_DATASET = 'chirunder/github_typo_corrections'
TYPO_ROWS = 353055
TYPO_PAGES = 150         # x 100 rows = 15,000 candidate rows; ~2,000 survive the filters
TYPO_OUT = os.path.join(DATA, 'github_typo_sample.jsonl')


def fetch(url, dest):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=120) as r, open(dest + '.part', 'wb') as f:
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            f.write(chunk)
    os.replace(dest + '.part', dest)


def safe_extract(tar_path, dest):
    with tarfile.open(tar_path) as tf:
        for m in tf.getmembers():
            target = os.path.realpath(os.path.join(dest, m.name))
            if not target.startswith(os.path.realpath(dest) + os.sep):
                raise RuntimeError('unsafe path in archive: ' + m.name)
            if m.issym() or m.islnk():
                raise RuntimeError('link in archive: ' + m.name)
        tf.extractall(dest)


def get_archives():
    for url, fname, folder in ARCHIVES:
        tar_path = os.path.join(DATA, fname)
        if not os.path.exists(tar_path):
            print('downloading', url)
            fetch(url, tar_path)
        if not os.path.isdir(os.path.join(DATA, folder)):
            print('extracting', fname)
            safe_extract(tar_path, DATA)
        print('ok', folder)


def get_typos():
    if os.path.exists(TYPO_OUT):
        print('ok github typo sample (cached)')
        return
    rng = random.Random(2019)
    offsets = sorted(rng.sample(range(0, TYPO_ROWS - 100, 100), TYPO_PAGES))
    rows = []
    for i, off in enumerate(offsets):
        q = urllib.parse.urlencode({'dataset': TYPO_DATASET, 'config': 'default', 'split': 'train',
                                    'offset': off, 'length': 100})
        url = 'https://datasets-server.huggingface.co/rows?' + q
        for attempt in range(4):
            try:
                req = urllib.request.Request(url, headers=UA)
                with urllib.request.urlopen(req, timeout=60) as r:
                    data = json.load(r)
                break
            except Exception as e:  # noqa: BLE001
                print('  retry', off, e)
                time.sleep(5 * (attempt + 1))
        else:
            continue
        for r in data.get('rows', []):
            row = r.get('row', {})
            rows.append({'row': r.get('row_idx'), 'text': row.get('text', ''),
                         'correction': row.get('correction', '')})
        print('  typo page %d/%d' % (i + 1, len(offsets)))
        time.sleep(0.5)
    with open(TYPO_OUT, 'w') as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    print('ok github typo sample: %d raw rows' % len(rows))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--no-typos', action='store_true')
    a = ap.parse_args()
    os.makedirs(DATA, exist_ok=True)
    get_archives()
    if not a.no_typos:
        try:
            get_typos()
        except Exception as e:  # noqa: BLE001
            print('SKIPPED github typo sample:', e)


if __name__ == '__main__':
    main()
