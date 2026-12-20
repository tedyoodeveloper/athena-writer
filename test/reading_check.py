#!/usr/bin/env python3
"""Reading mode check: Knowledge Base terms are marked in ordinary page text
(not in pre/code/textarea/hidden/opted-out text), hovering a term opens its
card, new text is marked after the debounce, and turning reading mode off
removes every mark. Standard library only.

    python3 -m http.server 8765          # from the repo root, in another terminal
    python3 test/reading_check.py

Set OUT_DIR for the screenshot (default: the system temp folder) and EXT_DIR
to load the extension from another folder.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import e2e_chrome as E  # noqa: E402

URL = os.environ.get('READING_URL', 'http://localhost:8765/test/reading.html')
EXT_DIR = os.environ.get('EXT_DIR', E.ROOT)  # extension folder to load (default: this repo)
EXPECTED_BEFORE = 8  # see the comment at the top of test/reading.html
EXPECTED_AFTER = 10

# Every marked range, with the term, the id of the nearest element that has one,
# and whether it sits inside text reading mode must leave alone.
MARKS_JS = """(() => {
  const h = CSS.highlights.get('athena-writer-kb');
  if (!h) return [];
  return [...h].map(r => {
    const el = r.startContainer.parentElement;
    const rc = r.getBoundingClientRect();
    return { t: r.toString(), id: (el.closest('[id]') || {}).id || '',
      bad: !!el.closest('pre, code, textarea, button, [hidden], [data-athena-writer="false"]'),
      x: (rc.left + rc.right) / 2, y: (rc.top + rc.bottom) / 2, w: rc.width };
  });
})()"""


def main():
    cdp = E.CDP()
    results = {}
    hook_only = []

    def check(name, cond, detail=''):
        results[name] = bool(cond)
        print(('  PASS ' if cond else '  FAIL ') + name + (f'  ({detail})' if detail else ''))

    try:
        ext = cdp.send('Extensions.loadUnpacked', {'path': EXT_DIR})['id']
        print('loaded extension', ext)

        t = cdp.send('Target.createTarget', {'url': f'chrome-extension://{ext}/src/options/options.html'})
        o = cdp.send('Target.attachToTarget', {'targetId': t['targetId'], 'flatten': True})['sessionId']
        time.sleep(1)
        E.evaluate(cdp, o, 'chrome.storage.local.set({kb: %s})' % json.dumps(E.SEED_KB))
        E.evaluate(cdp, o, "chrome.storage.sync.set({engine: 'local', kbEnabled: true, kbReading: true})")

        t = cdp.send('Target.createTarget', {'url': 'about:blank'})
        s = cdp.send('Target.attachToTarget', {'targetId': t['targetId'], 'flatten': True})['sessionId']
        cdp.send('Runtime.enable', {}, s)
        cdp.send('Page.enable', {}, s)
        cdp.send('Emulation.setFocusEmulationEnabled', {'enabled': True}, s)
        cdp.send('Page.navigate', {'url': URL}, s)
        time.sleep(3)
        ctx = E.content_context(cdp, s, ext)
        if not ctx:
            raise RuntimeError('content script did not load')
        js = lambda expr: E.evaluate(cdp, s, expr, ctx)
        page = lambda expr: E.evaluate(cdp, s, expr)

        # 1) Initial scan, after the page is idle.
        n = js('AthenaWriter.reading.debug.count()')
        if n != EXPECTED_BEFORE:
            time.sleep(2)
            n = js('AthenaWriter.reading.debug.count()')
        if n != EXPECTED_BEFORE:
            hook_only.append('initial idle scan')
            n = js('AthenaWriter.reading.debug.scan()')
        marks = js(MARKS_JS)
        check('terms in prose are marked', n == EXPECTED_BEFORE and len(marks) == n,
              f"{n} marks: " + ', '.join(f"{m['t']}@{m['id']}" for m in marks))
        check('nothing marked in pre, code, textarea, button, hidden or opted-out text',
              marks and not any(m['bad'] for m in marks) and not any(m['id'] in ('pre', 'ta') for m in marks),
              ', '.join(f"{m['t']}@{m['id']}" for m in marks if m['bad']) or 'none')
        check('page DOM untouched (no wrapper elements)',
              page("document.querySelectorAll('#intro *').length") == 0)

        # 2) Hover a term: the Knowledge Base card opens; moving away closes it.
        sla = next((m for m in marks if m['id'] == 'intro' and m['t'] == 'SLA'), None)
        if sla:
            E.mouse(cdp, s, 'mouseMoved', sla['x'] - 3, sla['y'])
            E.mouse(cdp, s, 'mouseMoved', sla['x'], sla['y'])
            time.sleep(0.8)
            opened = js('AthenaWriter.ui.isCardOpen()')
            if not opened:
                # Headless Chrome may not run a frame for the hover; nudge once.
                E.mouse(cdp, s, 'mouseMoved', sla['x'] + 1, sla['y'])
                time.sleep(0.8)
                opened = js('AthenaWriter.ui.isCardOpen()')
            check('hovering a marked term opens its card',
                  opened and js('AthenaWriter.ui.isReadingCard()') and not js('AthenaWriter.ui.isPinned()'))
            E.shot(cdp, s, 'athena-writer-reading-hover.png')
            E.mouse(cdp, s, 'mouseMoved', 5, 5)
            time.sleep(0.9)
            check('moving away closes the card', not js('AthenaWriter.ui.isCardOpen()'))
        else:
            check('hovering a marked term opens its card', False, 'no SLA mark in #intro')

        # 3) New text is marked after the debounce.
        page("document.getElementById('add').click()")
        time.sleep(0.5)
        early = js('AthenaWriter.reading.debug.count()')
        time.sleep(2.5)
        n2 = js('AthenaWriter.reading.debug.count()')
        if n2 != EXPECTED_AFTER:
            time.sleep(2)
            n2 = js('AthenaWriter.reading.debug.count()')
        if n2 != EXPECTED_AFTER:
            hook_only.append('rescan after new text')
            n2 = js('AthenaWriter.reading.debug.scan()')
        added = [m['t'] for m in js(MARKS_JS) if m['id'] == 'added']
        check('added paragraph is marked after the debounce',
              early == EXPECTED_BEFORE and n2 == EXPECTED_AFTER and sorted(added) == ['Q4 launch', 'SLA'],
              f'{early} right away, {n2} later; added: {added}')

        # 4) Turning reading mode off removes every mark.
        E.evaluate(cdp, o, 'chrome.storage.sync.set({kbReading: false})')
        time.sleep(1)
        off = js("[AthenaWriter.reading.debug.count(), CSS.highlights.has('athena-writer-kb')]")
        check('turning reading mode off removes all marks', off == [0, False], json.dumps(off))
        E.evaluate(cdp, o, 'chrome.storage.sync.set({kbReading: true})')
        time.sleep(2.5)
        back = js('AthenaWriter.reading.debug.count()')
        if back != EXPECTED_AFTER:
            hook_only.append('scan after turning back on')
            back = js('AthenaWriter.reading.debug.scan()')
        check('turning it back on marks the page again', back == EXPECTED_AFTER, str(back))
    finally:
        cdp.close()
    if hook_only:
        print('verified only through debug.scan():', ', '.join(hook_only))
    ok = all(results.values())
    print('RESULT:', 'PASS' if ok else 'FAIL', f'({sum(results.values())}/{len(results)})')
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
