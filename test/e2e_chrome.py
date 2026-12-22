#!/usr/bin/env python3
"""End-to-end smoke test: loads the unpacked extension into a throwaway headless
Chrome profile, opens test/demo.html, types into the fields, clicks an
underline, and saves screenshots. Standard library only.

    python3 -m http.server 8765          # from the repo root, in another terminal
    python3 test/e2e_chrome.py [--lt] [--translate=browser|mymemory|libretranslate]
        --lt           check with LanguageTool instead of the built-in rules
        --translate=   translation engine to test (default: browser, on-device)

Set CHROME=/path/to/chrome if Chrome is not in the default macOS location.
If those ports are taken, serve elsewhere and set DEMO_URL (the demo page) and MOCK_URL
(test/mock_claude.py, started with MOCK_PORT).
Uses the DevTools protocol over a pipe (Extensions.loadUnpacked), because
branded Chrome no longer honours --load-extension.
"""
import base64
import json
import urllib.error
import urllib.parse
import urllib.request
import os
import subprocess
import sys
import tempfile
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
CHROME = os.environ.get('CHROME', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
DEMO = os.environ.get('DEMO_URL', 'http://localhost:8765/test/demo.html')
OUT = os.environ.get('OUT_DIR', tempfile.gettempdir())


class CDP:
    def __init__(self):
        to_chrome_r, self.to_chrome_w = os.pipe()
        self.from_chrome_r, from_chrome_w = os.pipe()

        def wire_fds():
            # Chrome reads commands on fd 3 and writes replies on fd 4. Dup first
            # so a same-number dup2 can't leave the close-on-exec flag set.
            a, b = os.dup(to_chrome_r), os.dup(from_chrome_w)
            os.dup2(a, 3)
            os.dup2(b, 4)

        self.profile = tempfile.mkdtemp(prefix='athena-writer-e2e-')
        self.proc = subprocess.Popen(
            [CHROME, '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
             '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
             '--window-size=900,760', f'--user-data-dir={self.profile}', 'about:blank'],
            pass_fds=(3, 4), preexec_fn=wire_fds,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(to_chrome_r)
        os.close(from_chrome_w)
        self.buf = b''
        self.next_id = 0
        self.events = []

    def send(self, method, params=None, session=None, timeout=30):
        self.next_id += 1
        msg = {'id': self.next_id, 'method': method, 'params': params or {}}
        if session:
            msg['sessionId'] = session
        os.write(self.to_chrome_w, json.dumps(msg).encode() + b'\0')
        deadline = time.time() + timeout
        while time.time() < deadline:
            m = self._read()
            if m.get('id') == self.next_id:
                if 'error' in m:
                    raise RuntimeError(f"{method}: {m['error']}")
                return m.get('result', {})
            self.events.append(m)
        raise TimeoutError(method)

    def _read(self):
        while b'\0' not in self.buf:
            chunk = os.read(self.from_chrome_r, 1 << 16)
            if not chunk:
                raise RuntimeError('Chrome closed the pipe')
            self.buf += chunk
        raw, self.buf = self.buf.split(b'\0', 1)
        return json.loads(raw)

    def close(self):
        self.proc.kill()


def evaluate(cdp, session, expr, ctx=None):
    params = {'expression': expr, 'awaitPromise': True, 'returnByValue': True}
    if ctx:
        params['contextId'] = ctx
    r = cdp.send('Runtime.evaluate', params, session)
    if 'exceptionDetails' in r:
        raise RuntimeError(json.dumps(r['exceptionDetails'])[:400])
    return r['result'].get('value')


def shot(cdp, session, name):
    data = cdp.send('Page.captureScreenshot', {'format': 'png'}, session)['data']
    path = os.path.join(OUT, name)
    with open(path, 'wb') as f:
        f.write(base64.b64decode(data))
    print('  screenshot:', path)


def content_context(cdp, session, ext_id):
    """Id of the extension's content-script world in the page."""
    cdp.send('Runtime.evaluate', {'expression': '1'}, session)  # drain pending events
    try:  # a page can hold frames (the mock document does): the world wanted is the top frame's
        top = cdp.send('Page.getFrameTree', {}, session)['frameTree']['frame']['id']
    except Exception:
        top = None
    found = None
    for e in cdp.events:
        if e.get('method') == 'Runtime.executionContextCreated' and e.get('sessionId') == session:
            c = e['params']['context']
            if c.get('origin', '').endswith(ext_id) or c.get('name') == 'Athena Writer':
                frame = (c.get('auxData') or {}).get('frameId')
                if top and frame and frame != top:
                    continue
                found = c['id']
    return found


SEED_KB = [
    {'id': 'sla', 'term': 'SLA', 'aliases': ['service level agreement'],
     'definition': 'Service Level Agreement: how fast we promise to respond to a customer.',
     'links': [{'title': 'Support SLA policy', 'url': 'https://example.com/sla'}], 'matchCase': False,
     'avoid': ['uptime guarantee']},
    {'id': 'q4', 'term': 'Q4 launch', 'aliases': [], 'definition': 'The product launch planned for October.',
     'links': [], 'matchCase': False},
]

SEED_SNIPPETS = [{'id': 's1', 'code': ';sig', 'text': 'Best regards, the Athena Writer team'}]
MOCK = os.environ.get('MOCK_URL', 'http://localhost:8766')
CLIO = os.environ.get('CLIO_URL', DEMO.rsplit('/', 1)[0] + '/clio-mock.html')
SEED_AI = {'apiKey': 'test-key', 'baseUrl': MOCK, 'model': 'claude-opus-5-5',
           'plugins': {'kb': {'enabled': True},
                       'calendar': {'enabled': True, 'bookingUrl': 'https://calendar.app.google/example', 'icsUrl': ''}}}

GEOMS_JS = """AthenaWriter.ui.debug.render(), AthenaWriter.ui.debug.geoms().map((g, i) => ({
    i, t: g.item.text, r: g.item.ruleId || '', kind: g.item.kind || 'issue',
    x: (g.rects[0].left + g.rects[0].right) / 2, y: (g.rects[0].top + g.rects[0].bottom) / 2}))"""


def mouse(cdp, s, kind, x, y, **extra):
    cdp.send('Input.dispatchMouseEvent', {'type': kind, 'x': x, 'y': y, **extra}, s)


def click(cdp, s, x, y):
    mouse(cdp, s, 'mouseMoved', x, y)
    mouse(cdp, s, 'mousePressed', x, y, button='left', clickCount=1)
    mouse(cdp, s, 'mouseReleased', x, y, button='left', clickCount=1)


def main():
    use_lt = '--lt' in sys.argv
    translate_engine = next((a.split('=', 1)[1] for a in sys.argv if a.startswith('--translate=')), 'browser')
    cdp = CDP()
    results = {}

    def check(name, cond, detail=''):
        results[name] = bool(cond)
        print(('  PASS ' if cond else '  FAIL ') + name + (f'  ({detail})' if detail else ''))

    try:
        try:  # start the stand-in Claude server's request counts from zero
            urllib.request.urlopen(urllib.request.Request(MOCK + '/_reset', data=b'', method='POST'), timeout=3)
        except Exception:
            pass
        ext_id = cdp.send('Extensions.loadUnpacked', {'path': ROOT})['id']
        print('loaded extension', ext_id)

        # Seed settings + Knowledge Base from the options page context.
        t = cdp.send('Target.createTarget', {'url': f'chrome-extension://{ext_id}/src/options/options.html'})
        o = cdp.send('Target.attachToTarget', {'targetId': t['targetId'], 'flatten': True})['sessionId']
        time.sleep(1)
        evaluate(cdp, o, 'chrome.storage.local.set({kb: %s, snippets: %s})' % (json.dumps(SEED_KB), json.dumps(SEED_SNIPPETS)))
        evaluate(cdp, o, "chrome.storage.sync.set({engine: '%s', translateEngine: '%s', translateTo: 'en'})"
                 % ('languagetool' if use_lt else 'local', translate_engine))
        print('engine:', 'languagetool' if use_lt else 'local', '| translation:', translate_engine)
        wait = 3 if use_lt else 1

        t = cdp.send('Target.createTarget', {'url': 'about:blank'})
        s = cdp.send('Target.attachToTarget', {'targetId': t['targetId'], 'flatten': True})['sessionId']
        cdp.send('Runtime.enable', {}, s)
        cdp.send('Page.enable', {}, s)
        cdp.send('Emulation.setFocusEmulationEnabled', {'enabled': True}, s)  # headless has no window focus
        cdp.send('Page.navigate', {'url': DEMO}, s)
        time.sleep(2.5)
        ctx = content_context(cdp, s, ext_id)
        if not ctx:
            raise RuntimeError('content script did not load')
        js = lambda expr: evaluate(cdp, s, expr, ctx)
        page = lambda expr: evaluate(cdp, s, expr)

        # 1) Underlines on existing text.
        page("document.getElementById('ta').focus()")
        time.sleep(wait)
        geoms = js(GEOMS_JS)
        check('textarea underlines', len(geoms) > 0, f'{len(geoms)} issues')

        # 2) Hover opens the card; moving away closes it.
        g = geoms[0]
        mouse(cdp, s, 'mouseMoved', g['x'], g['y'])
        time.sleep(0.7)
        check('hover opens card', js('AthenaWriter.ui.isCardOpen() && !AthenaWriter.ui.isPinned()'), g['t'])
        shot(cdp, s, 'athena-writer-e2e-1-hover.png')
        mouse(cdp, s, 'mouseMoved', 5, 5)
        time.sleep(0.8)
        check('card closes when mouse leaves', not js('AthenaWriter.ui.isCardOpen()'))

        # 3) Accept-all shortcut (Alt/Option+Shift+A), then a single undo restores it.
        before = page("document.getElementById('ta').value")
        page("document.getElementById('ta').focus()")
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'modifiers': 1 | 8, 'code': 'KeyA', 'key': 'A',
                                                'windowsVirtualKeyCode': 65}, s)
        time.sleep(wait)
        after = page("document.getElementById('ta').value")
        check('accept-all fixed the text', after != before and 'recieved' not in after and 'teh ' not in after, after[:70] + '…')
        shot(cdp, s, 'athena-writer-e2e-2-accept-all.png')
        page("document.getElementById('ta').focus(); document.execCommand('undo')")
        check('one undo restores the original', page("document.getElementById('ta').value") == before)

        # 3b) Accept-all in a rich editor keeps formatting.
        page("document.getElementById('ce').focus()")
        time.sleep(wait)
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'modifiers': 1 | 8, 'code': 'KeyA', 'key': 'A',
                                                'windowsVirtualKeyCode': 65}, s)
        time.sleep(wait)
        ce = page("[document.getElementById('ce').innerText, document.getElementById('ce').querySelector('b')?.textContent]")
        check('accept-all in rich editor keeps bold', 'definitely' in ce[0] and 'lose the keys,' in ce[0] and ce[1] == 'separate',
              ce[0].replace('\n', ' / ')[:80])

        # 4) Knowledge Base highlight + hover card.
        page("document.getElementById('kbdemo').scrollIntoView({block: 'center'}); document.getElementById('kbdemo').focus()")
        time.sleep(wait)
        kbg = [x for x in js(GEOMS_JS) if x['kind'] == 'kb']
        check('knowledge base terms highlighted', {x['t'] for x in kbg} >= {'SLA', 'Q4 launch', 'service level agreement'},
              ', '.join(x['t'] for x in kbg))
        sla = next((x for x in kbg if x['t'] == 'SLA'), None)
        if sla:
            mouse(cdp, s, 'mouseMoved', sla['x'], sla['y'])
            time.sleep(0.7)
            check('hover opens knowledge base card', js('AthenaWriter.ui.isCardOpen()'))
            shot(cdp, s, 'athena-writer-e2e-3-kb.png')
            mouse(cdp, s, 'mouseMoved', 5, 5)
            time.sleep(0.8)

        # 5) Select text by dragging, click the Translate button, get a translation.
        page("document.getElementById('tr').scrollIntoView({block: 'center'})")
        time.sleep(0.3)
        r = page("(() => { const r = document.getElementById('tr').getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; })()")
        y = (r[2] + r[3]) / 2
        mouse(cdp, s, 'mouseMoved', r[0] + 13, y)
        mouse(cdp, s, 'mousePressed', r[0] + 13, y, button='left', clickCount=1)
        mouse(cdp, s, 'mouseMoved', r[1] - 40, y, button='left', buttons=1)
        mouse(cdp, s, 'mouseReleased', r[1] - 40, y, button='left', clickCount=1)
        time.sleep(0.4)
        pill = js('AthenaWriter.translate.debug.pillRect()')
        check('translate button appears on selection', pill)
        shot(cdp, s, 'athena-writer-e2e-4-translate-button.png')
        tb = js("AthenaWriter.translate.debug.buttonRect('Translate')")
        if tb:
            click(cdp, s, tb['x'] + tb['width'] / 2, tb['y'] + tb['height'] / 2)
            for _ in range(40):
                time.sleep(0.5)
                last = js('AthenaWriter.translate.debug.last')
                if last:
                    break
            ok_tr = bool(last and last.get('result'))
            check('translation returned', ok_tr, (last or {}).get('result') or (last or {}).get('error') or 'timeout')
            shot(cdp, s, 'athena-writer-e2e-5-translation.png')

        # 6) Replace a selection in a text field with a translation.
        page("const k = document.getElementById('kbdemo'); k.focus(); k.setSelectionRange(4, 7)")
        js("(() => { const sel = AthenaWriter.translate.debug.currentSelection(null); "
           "return AthenaWriter.translate.debug.replaceSelection(sel, 'ANS'); })()")
        check('replace selection in a field', page("document.getElementById('kbdemo').value.startsWith('Our ANS for')"))

        # 7) InstaFix bubble: pause typing, the bubble appears at the end of the
        #    sentence; typing hides it; Tab accepts everything.
        mouse(cdp, s, 'mousePressed', 5, 5, button='left', clickCount=1)
        mouse(cdp, s, 'mouseReleased', 5, 5, button='left', clickCount=1)
        page("const t = document.getElementById('ta'); t.scrollIntoView({block: 'center'}); t.focus();"
             "t.setSelectionRange(t.value.length, t.value.length)")
        qf_before = page("document.getElementById('ta').value")
        cdp.send('Input.insertText', {'text': ' '}, s)
        time.sleep(0.5)
        check('InstaFix waits for a pause', not js('AthenaWriter.ui.debug.instaFix()'))
        time.sleep(1.6)
        js('AthenaWriter.ui.debug.render()')
        qf = js('AthenaWriter.ui.debug.instaFix()')
        ta_r = page("(() => { const r = document.getElementById('ta').getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; })()")
        near = bool(qf) and ta_r[2] - 4 <= qf['rect']['y'] <= ta_r[3] + 30 and qf['rect']['x'] >= ta_r[0]
        check('InstaFix bubble appears after typing stops', qf and qf['text'].startswith('Fix ') and near,
              qf and f"{qf['text']} at {round(qf['rect']['x'])},{round(qf['rect']['y'])}")
        shot(cdp, s, 'athena-writer-e2e-6-instafix.png')
        cdp.send('Input.insertText', {'text': ' '}, s)
        time.sleep(0.2)
        check('typing hides the bubble', not js('AthenaWriter.ui.debug.instaFix()'))
        time.sleep(2.0)
        js('AthenaWriter.ui.debug.render()')
        has_qf = bool(js('AthenaWriter.ui.debug.instaFix()'))
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'code': 'Tab', 'key': 'Tab', 'windowsVirtualKeyCode': 9}, s)
        time.sleep(wait)
        qf_after = page("document.getElementById('ta').value")
        focus_kept = page("document.activeElement && document.activeElement.id") == 'ta'
        check('tab accepts all from the bubble', has_qf and qf_after != qf_before and 'recieved' not in qf_after and focus_kept,
              f"focus on {page('document.activeElement && document.activeElement.id')}; " + qf_after[:50] + '…')
        shot(cdp, s, 'athena-writer-e2e-7-instafix-accepted.png')
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'code': 'Tab', 'key': 'Tab', 'windowsVirtualKeyCode': 9}, s)
        time.sleep(0.3)
        check('tab without the bubble moves focus as usual', page("document.activeElement && document.activeElement.id") != 'ta')

        # 7b) InstaFix in a rich editor.
        page("const c = document.getElementById('ce'); c.innerHTML = 'I recieved <b>teh</b> package yesterday.';"
             "c.scrollIntoView({block: 'center'}); c.focus(); const r = document.createRange();"
             "r.selectNodeContents(c); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r)")
        cdp.send('Input.insertText', {'text': ' '}, s)
        time.sleep(2.2)
        js('AthenaWriter.ui.debug.render()')
        qf = js('AthenaWriter.ui.debug.instaFix()')
        ce_r = page("(() => { const r = document.getElementById('ce').getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; })()")
        check('InstaFix bubble in rich editor', qf and ce_r[2] - 4 <= qf['rect']['y'] <= ce_r[3] + 30,
              qf and f"{qf['text']} at {round(qf['rect']['x'])},{round(qf['rect']['y'])}")
        shot(cdp, s, 'athena-writer-e2e-8-instafix-rich.png')

        # 8) Notes: select text, the toolbar offers Add note / Add action.
        def drag_select(el_id, frac=0.6):
            page(f"document.getElementById('{el_id}').scrollIntoView({{block: 'center'}})")
            time.sleep(0.3)
            r = page(f"(() => {{ const r = document.getElementById('{el_id}').getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; }})()")
            y = r[2] + 12
            x1 = r[0] + (r[1] - r[0]) * frac
            mouse(cdp, s, 'mouseMoved', r[0] + 2, y)
            mouse(cdp, s, 'mousePressed', r[0] + 2, y, button='left', clickCount=1)
            mouse(cdp, s, 'mouseMoved', x1, y, button='left', buttons=1)
            mouse(cdp, s, 'mouseReleased', x1, y, button='left', clickCount=1)
            time.sleep(0.4)

        mouse(cdp, s, 'mousePressed', 5, 5, button='left', clickCount=1)
        mouse(cdp, s, 'mouseReleased', 5, 5, button='left', clickCount=1)
        drag_select('notesdemo', 0.9)
        btns = js('AthenaWriter.translate.debug.pillButtons()') or []
        check('toolbar offers Translate, Add note, Add action', any('Translate' in b for b in btns)
              and any('Add note' in b for b in btns) and any('Add action' in b for b in btns), ' | '.join(btns))
        shot(cdp, s, 'athena-writer-e2e-9-toolbar.png')
        nb = js("AthenaWriter.translate.debug.buttonRect('Add note')")
        if nb:
            click(cdp, s, nb['x'] + nb['width'] / 2, nb['y'] + nb['height'] / 2)
        time.sleep(0.8)
        res = js('AthenaWriter.translate.debug.lastNote')
        check('add note saves', res and res.get('ok'), json.dumps(res))
        check('toast confirms with Open notes', 'Open notes' in (js('AthenaWriter.ui.debug.toast()') or ''),
              js('AthenaWriter.ui.debug.toast()'))
        shot(cdp, s, 'athena-writer-e2e-10-note-added.png')
        drag_select('actiondemo', 0.95)
        ab = js("AthenaWriter.translate.debug.buttonRect('Add action')")
        if ab:
            click(cdp, s, ab['x'] + ab['width'] / 2, ab['y'] + ab['height'] / 2)
        time.sleep(0.8)
        res = js('AthenaWriter.translate.debug.lastNote')
        check('add action saves', res and res.get('ok'), json.dumps(res))

        # 8b) Promises: "I'll send … by Friday" is marked and becomes an action with a due date.
        def field(el_id):
            mouse(cdp, s, 'mouseMoved', 5, 5)
            page(f"(() => {{ const e = document.getElementById('{el_id}'); e.scrollIntoView({{block: 'center'}}); e.focus(); }})()")
            for _ in range(12):  # let an earlier toast clear so screenshots are clean
                if not js('AthenaWriter.ui.debug.toast()'):
                    break
                time.sleep(0.5)
            time.sleep(wait + 0.4)
            return js(GEOMS_JS)

        def hover(g):
            mouse(cdp, s, 'mouseMoved', g['x'], g['y'])
            time.sleep(0.7)
            return js('AthenaWriter.ui.debug.card()') or {}

        # 8a) The Athena mark shows this box is being checked; its menu can fix or pause.
        gs = field('sure')
        ind = js('AthenaWriter.ui.debug.indicator()')
        box = page("(() => { const r = document.getElementById('sure').getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; })()")
        in_corner = bool(ind) and box[1] - 80 <= ind['rect']['x'] <= box[1] and box[3] - 45 <= ind['rect']['y'] <= box[3]
        check('the Athena mark sits in the corner of the box with a count', ind and ind['text'].strip().isdigit() and in_corner,
              ind and f"{ind['text']!r} at {round(ind['rect']['x'])},{round(ind['rect']['y'])}")
        shot(cdp, s, 'athena-writer-e2e-22-mark.png')
        js('AthenaWriter.ui.debug.clickIndicator()')
        time.sleep(0.4)
        js('AthenaWriter.ui.debug.render()')
        card = js('AthenaWriter.ui.debug.card()') or {}
        check('clicking the mark opens its menu', 'in this box' in card.get('text', '') and 'Pause on this site' in card.get('buttons', [])
              and page("document.activeElement && document.activeElement.id") == 'sure', card.get('text', '')[:80])
        shot(cdp, s, 'athena-writer-e2e-23-mark-menu.png')
        js("AthenaWriter.ui.debug.clickCard('×')")
        # InstaFix applies only the fixes it is sure of. With LanguageTool, "nee" and
        # "inwant" come back as guesses (née, infant), so they must be left alone.
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'modifiers': 1 | 8, 'code': 'KeyA', 'key': 'A',
                                                'windowsVirtualKeyCode': 65}, s)
        time.sleep(wait + 0.5)
        val = page("document.getElementById('sure').value")
        check('fix all applies sure fixes and leaves guesses alone',
              val.startswith('Hi, I nee help') and "don't work the way I inwant" in val
              and 'née' not in val and 'infant' not in val and 'Something' not in val, val.replace('\n', ' / '))
        shot(cdp, s, 'athena-writer-e2e-24-sure-fixes.png')
        page("document.getElementById('inp').focus()")
        time.sleep(0.6)
        js('AthenaWriter.ui.debug.render()')
        check('no mark in a single-line input', not js('AthenaWriter.ui.debug.indicator()'))

        gs = field('promise')
        pr = next((x for x in gs if x['r'] == 'PM_PROMISE'), None)
        check('promise is marked', pr, ', '.join(f"{x['r']}:{x['t']}" for x in gs))
        if pr:
            card = hover(pr)
            add = next((b for b in card.get('buttons', []) if b.startswith('Add action')), '')
            check('promise card offers an action with the due date', 'Fri' in add, ' | '.join(card.get('buttons', [])))
            shot(cdp, s, 'athena-writer-e2e-15-promise.png')
            js("AthenaWriter.translate.debug.lastNote = null")
            js("AthenaWriter.ui.debug.clickCard('Add action')")
            time.sleep(0.8)
            res = js('AthenaWriter.translate.debug.lastNote')
            check('promise saved as an action', res and res.get('ok'), json.dumps(res))

        # 8c) Team wording from the Knowledge Base.
        gs = field('teamdemo')
        tm = next((x for x in gs if x['r'].startswith('PM_TERM')), None)
        check('wording the team avoids is marked', tm, ', '.join(f"{x['r']}:{x['t']}" for x in gs))
        if tm:
            hover(tm)
            shot(cdp, s, 'athena-writer-e2e-16-team-wording.png')
            js(f"AthenaWriter.ui.debug.apply({tm['i']})")
            time.sleep(0.5)
            val = page("document.getElementById('teamdemo').value")
            check('the team term replaces it', 'SLA' in val and 'uptime guarantee' not in val, val)

        # 8d) Sensitive information, a wrong weekday and a leftover placeholder.
        gs = field('guard')
        rules = {x['r'] for x in gs}
        is_date = lambda r: r in ('PM_DATE_WEEKDAY', 'LT:EN_DATE_WEEKDAY')  # LanguageTool has its own date check
        check('card number, wrong weekday and placeholder are marked',
              {'PM_CARD_NUMBER', 'PM_PLACEHOLDER'} <= rules and any(is_date(r) for r in rules), ', '.join(sorted(rules)))
        cn = next((x for x in gs if x['r'] == 'PM_CARD_NUMBER'), None)
        if cn:
            card = hover(cn)
            check('sensitive card offers to mask it', 'Mask it' in card.get('buttons', []), ' | '.join(card.get('buttons', [])))
            shot(cdp, s, 'athena-writer-e2e-17-sensitive.png')
        # Fix all leaves both alone: masking is a choice, and either the weekday or the date could be the wrong one.
        mouse(cdp, s, 'mouseMoved', 5, 5)
        page("document.getElementById('guard').focus()")
        before = page("document.getElementById('guard').value")
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'modifiers': 1 | 8, 'code': 'KeyA', 'key': 'A',
                                                'windowsVirtualKeyCode': 65}, s)
        time.sleep(wait)
        check('fix all never masks or changes a date on its own', page("document.getElementById('guard').value") == before)
        gs = js(GEOMS_JS)
        dt = next((x for x in gs if x['r'] == 'PM_DATE_WEEKDAY'), None)  # our own card offers both fixes
        if dt:
            card = hover(dt)
            shot(cdp, s, 'athena-writer-e2e-17b-date.png')
            both = {'Friday, December 25, 2026', 'Thursday, December 24, 2026'} <= set(card.get('buttons', []))
            js(f"AthenaWriter.ui.debug.apply({dt['i']}, 1)")
            time.sleep(0.5)
            val = page("document.getElementById('guard').value")
            check('date card offers both fixes and applies the chosen one', both and 'Thursday, December 24' in val,
                  f"{card.get('buttons')} -> {val}")

        # 8e) Snippets: type a code, press Tab.
        page("(() => { const e = document.getElementById('snip'); e.scrollIntoView({block: 'center'}); e.focus(); })()")
        time.sleep(0.4)
        cdp.send('Input.insertText', {'text': ';sig'}, s)
        time.sleep(0.5)
        js('AthenaWriter.ui.debug.render()')
        qf = js('AthenaWriter.ui.debug.instaFix()')
        check('snippet bubble appears for a code', qf and 'Tab' in qf['text'], qf and qf['text'])
        shot(cdp, s, 'athena-writer-e2e-18-snippet.png')
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'code': 'Tab', 'key': 'Tab', 'windowsVirtualKeyCode': 9}, s)
        time.sleep(0.5)
        val = page("document.getElementById('snip').value")
        check('tab expands the snippet', val.startswith('Best regards, the Athena Writer team')
              and page("document.activeElement && document.activeElement.id") == 'snip', val)

        # 8f) Rewrite with Claude (against test/mock_claude.py, never the real API).
        cdp.send('Emulation.setDeviceMetricsOverride', {'width': 900, 'height': 900, 'deviceScaleFactor': 1, 'mobile': False}, s)
        def open_rewrite():
            mouse(cdp, s, 'mousePressed', 5, 5, button='left', clickCount=1)
            mouse(cdp, s, 'mouseReleased', 5, 5, button='left', clickCount=1)
            page("(() => { const e = document.getElementById('rw'); e.scrollIntoView({block: 'center'}); e.focus(); e.setSelectionRange(0, e.value.length); })()")
            time.sleep(0.3)
            js('AthenaWriter.translate.debug.showPill()')
            time.sleep(0.3)
            btns = js('AthenaWriter.translate.debug.pillButtons()') or []
            js("AthenaWriter.translate.debug.clickPill('Rewrite')")
            time.sleep(0.9)
            return btns

        btns = open_rewrite()
        check('toolbar offers Rewrite', any('Rewrite' in b for b in btns), ' | '.join(btns))
        card = js('AthenaWriter.ui.debug.card()') or {}
        check('without a key the card asks to connect Claude', 'Connect' in card.get('text', '')
              and 'Open settings' in card.get('buttons', []), card.get('text', '')[:90])
        shot(cdp, s, 'athena-writer-e2e-19-rewrite-connect.png')

        mock_up = False
        try:
            urllib.request.urlopen(MOCK + '/v1/models/claude-opus-5-5', timeout=3)
            mock_up = True
        except urllib.error.HTTPError:
            mock_up = True  # it answered (401 without a key), so it is running
        except Exception:
            pass
        if not mock_up:
            check('mock Claude server is running (python3 test/mock_claude.py)', False)
        else:
            evaluate(cdp, o, 'chrome.storage.local.set({ai: %s})' % json.dumps(SEED_AI))
            time.sleep(0.5)
            open_rewrite()
            card = js('AthenaWriter.ui.debug.card()') or {}
            check('connected card offers presets', {'Improve', 'Shorter', 'Friendlier', 'More formal'} <= set(card.get('buttons', [])),
                  ' | '.join(card.get('buttons', [])))
            original = page("document.getElementById('rw').value")

            def rewrite(action):
                js('AthenaWriter.translate.debug.lastRewrite = null')
                js(action)
                last = None
                for _ in range(40):
                    time.sleep(0.5)
                    last = js('AthenaWriter.translate.debug.lastRewrite')
                    if last:
                        break
                return last or {}

            last = rewrite("AthenaWriter.translate.debug.rewriteCard.pick('shorter')")
            check('Claude returns a rewrite', last.get('ok') and last.get('text') and last.get('text') != original,
                  last.get('text') or last.get('error') or 'timeout')
            shot(cdp, s, 'athena-writer-e2e-20-rewrite.png')
            last = rewrite("AthenaWriter.translate.debug.rewriteCard.ask('Offer a calendar link for a 30 minute call')")
            check('the Calendar plugin adds a link', last.get('ok') and 'calendar' in (last.get('text') or '')
                  and any(t.startswith('calendar_') for t in last.get('tools') or []),
                  f"{last.get('tools')} {last.get('text') or last.get('error') or 'timeout'}"[:160])
            js('AthenaWriter.ui.debug.render()')
            shot(cdp, s, 'athena-writer-e2e-21-rewrite-calendar.png')
            js('AthenaWriter.translate.debug.rewriteCard.replace()')
            time.sleep(0.5)
            check('Replace puts the rewrite in the field', page("document.getElementById('rw').value") == last.get('text'),
                  page("document.getElementById('rw').value")[:80])

            # 8g) Check with Claude (same stand-in server). Off by default: nothing was sent
            # while typing in any of the steps above.
            def stats():
                return json.load(urllib.request.urlopen(MOCK + '/_stats', timeout=3))

            def claude_state():
                return js("""(() => { const s = AthenaWriter.debugSession(); return s && {
                    read: s.aiText === s.text, pending: s.aiPending,
                    issues: s.issues.map((i) => [i.text, (i.replacements || [])[0], i.source || '']) }; })()""") or {}

            def wait_claude():
                st = {}
                for _ in range(40):
                    time.sleep(0.5)
                    st = claude_state()
                    if st.get('read') and not st.get('pending'):
                        break
                return st

            check('nothing goes to Claude while the check is off', stats().get('checks') == 0, str(stats().get('checks')))
            # Connected but not switched on: the mark's menu offers to turn it on.
            field('aic')
            js('AthenaWriter.ui.debug.clickIndicator()')
            time.sleep(0.4)
            card = js('AthenaWriter.ui.debug.card()') or {}
            check('the mark offers to turn on the Claude check', 'Turn on Claude check' in card.get('buttons', []),
                  ' | '.join(card.get('buttons', [])))
            js("AthenaWriter.ui.debug.clickCard('Turn on Claude check')")
            time.sleep(0.8)
            check('turning it on from the mark saves the setting',
                  evaluate(cdp, o, "chrome.storage.sync.get('claudeCheck').then((r) => r.claudeCheck)") is True)
            st = wait_claude()
            fixes = {b: a for b, a, src in st.get('issues', []) if src == 'claude'}
            check('Claude reads the whole sentence', st.get('read') and any('need' in (v or '') for v in fixes.values())
                  and any('Some things' in (v or '') for v in fixes.values()) and 'née' not in json.dumps(st, ensure_ascii=False),
                  json.dumps(st.get('issues'), ensure_ascii=False)[:200])
            gs = js(GEOMS_JS)
            card = hover(gs[0]) if gs else {}
            check('the card says the fix came from Claude', 'Checked by Claude' in card.get('text', ''), card.get('text', '')[:90])
            ind = js('AthenaWriter.ui.debug.indicator()')
            shot(cdp, s, 'athena-writer-e2e-25-claude-check.png')
            mouse(cdp, s, 'mouseMoved', 5, 5)
            for kind in ('rawKeyDown', 'keyUp'):
                cdp.send('Input.dispatchKeyEvent', {'type': kind, 'modifiers': 1 | 8, 'code': 'KeyA', 'key': 'A',
                                                    'windowsVirtualKeyCode': 65}, s)
            time.sleep(wait + 0.5)
            val = page("document.getElementById('aic').value")
            check('fix all with Claude gives the sentence the writer meant',
                  val == "Hi, I need help right away\n\nSome things don't work the way I want it to.", val.replace('\n', ' / '))
            st = wait_claude()
            check('after the fix Claude finds nothing left', st.get('read') and not st.get('issues'), json.dumps(st.get('issues'))[:120])
            js('AthenaWriter.ui.debug.render()')
            shot(cdp, s, 'athena-writer-e2e-26-claude-fixed.png')
            field('guard')
            wait_claude()
            sent = json.dumps((stats().get('last_check') or {}), ensure_ascii=False)
            check('a card number is hidden before the text goes to Claude', '4111' not in sent and '••••' in sent and 'card on file' in sent,
                  sent[:160])
            field('inp')
            time.sleep(1.5)
            n_checks = stats().get('checks')
            page("(() => { const e = document.getElementById('inp'); e.value = 'i nee help with teh search'; e.dispatchEvent(new Event('input', {bubbles: true})); })()")
            time.sleep(wait + 2)
            check('single-line boxes are never sent to Claude', stats().get('checks') == n_checks, f"{n_checks} -> {stats().get('checks')}")
            evaluate(cdp, o, 'chrome.storage.sync.set({claudeCheck: false})')
            time.sleep(0.5)

        # 8h) Hide other writing help: pick an element from the mark's menu.
        field('ta')
        js('AthenaWriter.ui.debug.clickIndicator()')
        time.sleep(0.4)
        card = js('AthenaWriter.ui.debug.card()') or {}
        check('the mark offers to hide something on the page', 'Hide something here' in card.get('buttons', []),
              ' | '.join(card.get('buttons', [])))
        js("AthenaWriter.ui.debug.clickCard('Hide something here')")
        time.sleep(0.4)
        picking = js('AthenaWriter.quiet.debug.picking()')
        shot(cdp, s, 'athena-writer-e2e-27-hide-picker.png')
        js("AthenaWriter.quiet.debug.hover(document.getElementById('rival')); AthenaWriter.quiet.debug.choose()")
        time.sleep(0.8)
        shown = page("getComputedStyle(document.getElementById('rival')).display")
        saved = evaluate(cdp, o, "chrome.storage.sync.get('hiddenElements').then((r) => JSON.stringify(r.hiddenElements || {}))")
        check('the picked element is hidden and remembered for the site', picking and shown == 'none' and 'Other assistant' in saved,
              f'{picking} {shown} {saved}'[:160])
        evaluate(cdp, o, 'chrome.storage.sync.set({hiddenElements: {}})')
        time.sleep(0.8)
        check('removing it in settings shows it again', page("getComputedStyle(document.getElementById('rival')).display") != 'none')

        # 8i) Writing preferences: the house style, checked on the device.
        PREFS_TEXT = page("document.getElementById('prefs').value")
        gs = field('prefs')
        rules = {g['r'] for g in gs}
        want = {'ST_PASSIVE', 'ST_ABBREVIATIONS', 'ST_TIME_SPACING', 'ST_SLANG', 'ST_OXFORD_COMMA', 'ST_EM_DASHES'}
        check('writing preferences are underlined', want <= rules, ' '.join(sorted(r for r in rules if r.startswith('ST_'))))
        g = next((g for g in gs if g['r'] == 'ST_OXFORD_COMMA'), None)
        card = hover(g) if g else {}
        check('the card names the preference and where it was checked', 'Comma before the last item' in card.get('text', '')
              and 'checked on your device' in card.get('text', ''), card.get('text', '')[:140])
        shot(cdp, s, 'athena-writer-e2e-28-preference-card.png')
        mouse(cdp, s, 'mouseMoved', 5, 5)
        time.sleep(0.5)
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'modifiers': 1 | 8, 'code': 'KeyA', 'key': 'A',
                                                'windowsVirtualKeyCode': 65}, s)
        time.sleep(wait + 0.5)
        val = page("document.getElementById('prefs').value")
        check('fix all applies the mechanical preferences', 'department' in val and '9 a.m.' in val and '—' in val and 'kind of' in val, val)
        check('fix all leaves rewording and judgment calls to the writer', 'was written by' in val and 'paper, and tape' in val, val)
        gs = js(GEOMS_JS)
        g = next((g for g in gs if g['r'] == 'ST_PASSIVE'), None)
        card = hover(g) if g else {}
        check('the card can turn the preference off', 'Turn off this preference' in card.get('buttons', []),
              ' | '.join(card.get('buttons', [])))
        js("AthenaWriter.ui.debug.clickCard('Turn off this preference')")
        time.sleep(wait + 0.8)
        saved = evaluate(cdp, o, "chrome.storage.sync.get('writingPrefs').then((r) => JSON.stringify(r.writingPrefs || {}))")
        gs = js(GEOMS_JS)
        check('turning it off is saved and the mark goes away', '"passive":false' in saved
              and not any(g['r'] == 'ST_PASSIVE' for g in gs), f"{saved} {[g['r'] for g in gs]}")
        evaluate(cdp, o, "chrome.storage.sync.set({writingPrefs: {oxfordComma: 'always'}})")
        time.sleep(wait + 0.8)
        gs = js(GEOMS_JS)
        check('a changed choice is checked the other way', not any(g['r'] == 'ST_OXFORD_COMMA' for g in gs)
              and any(g['r'] == 'ST_PASSIVE' for g in gs), str([g['r'] for g in gs]))
        evaluate(cdp, o, 'chrome.storage.sync.set({writingPrefsEnabled: false})')
        time.sleep(wait + 0.8)
        gs = js(GEOMS_JS)
        check('the master switch turns every preference off', not any(g['r'].startswith('ST_') for g in gs), str([g['r'] for g in gs]))
        evaluate(cdp, o, 'chrome.storage.sync.set({writingPrefsEnabled: true, writingPrefs: {}})')
        time.sleep(0.5)

        if mock_up:
            # With Claude checking, the preferences go along and Claude's rewrite replaces the pattern's guess.
            page("(() => { const e = document.getElementById('prefs'); e.value = %s; e.dispatchEvent(new Event('input', {bubbles: true})); })()"
                 % json.dumps(PREFS_TEXT))
            evaluate(cdp, o, 'chrome.storage.sync.set({claudeCheck: true})')
            time.sleep(0.6)
            field('prefs')
            st = wait_claude()
            sent = stats().get('last_check') or {}
            ids = [r.get('id') for r in sent.get('style_rules', [])]
            check('the preferences in force go to Claude with the text', 'passive' in ids and 'oxfordComma' in ids
                  and 'conjunctionStart' not in ids and sent.get('formality') == 'business', f"{sent.get('formality')} {ids}"[:200])
            full = js("""(() => { const s = AthenaWriter.debugSession(); return s.issues.map((i) =>
                ({t: i.text, r: i.ruleId, src: i.source || '', fix: (i.replacements || [])[0] || '', auto: i.autoFix})); })()""") or []
            pas = next((i for i in full if i['r'] == 'ST_PASSIVE'), {})
            check("Claude's rewrite stands in for the pattern's guess", pas.get('src') == 'claude'
                  and 'team wrote the report' in pas.get('fix', '') and pas.get('auto') is False, json.dumps(pas))
            gs = js(GEOMS_JS)
            g = next((g for g in gs if g['r'] == 'ST_PASSIVE'), None)
            card = hover(g) if g else {}
            check('the card says Claude checked the preference', 'Your writing preferences, checked by Claude' in card.get('text', ''),
                  card.get('text', '')[:160])
            shot(cdp, s, 'athena-writer-e2e-29-preference-claude.png')
            js("AthenaWriter.ui.debug.clickCard('team wrote the report')")
            time.sleep(wait + 0.5)
            val = page("document.getElementById('prefs').value")
            check('accepting the rewrite changes the sentence', val.startswith('The team wrote the report.'), val[:80])
            mouse(cdp, s, 'mouseMoved', 5, 5)
            evaluate(cdp, o, 'chrome.storage.sync.set({claudeCheck: false})')
            time.sleep(0.5)


        # A greeting line with no comma, in a rich text box built from one <div> per line.
        gs = field('greet')
        g = next((g for g in gs if g['r'] == 'ST_GREETING_COMMA'), None)
        card = hover(g) if g else {}
        check('a greeting with no comma is marked', bool(g) and g['t'] == 'everyone' and 'Comma after a greeting' in card.get('text', ''),
              f"{[(x['t'], x['r']) for x in gs]} {card.get('text', '')[:60]}")
        shot(cdp, s, 'athena-writer-e2e-33-greeting.png')
        mouse(cdp, s, 'mouseMoved', 5, 5)
        time.sleep(0.4)
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'modifiers': 1 | 8, 'code': 'KeyA', 'key': 'A',
                                                'windowsVirtualKeyCode': 65}, s)
        time.sleep(wait + 0.5)
        lines = page("[...document.getElementById('greet').children].map((d) => d.textContent)")
        check('fix all adds the comma after the greeting', lines[:1] == ['Hi everyone,'] and len(lines) == 3, str(lines)[:120])

        # 8k) Dictation: the shortcut starts it, the words go in at the caret, Esc stops it.
        # A stand-in recognizer plays the part of the browser's (no microphone here).
        js("""(() => {
          class Fake {
            constructor() { Fake.last = this; Fake.made = (Fake.made || 0) + 1; this.calls = []; }
            start() { this.calls.push('start'); setTimeout(() => this.onstart && this.onstart({}), 20); }
            stop() { this.calls.push('stop'); setTimeout(() => this.onend && this.onend({}), 20); }
            abort() { this.stop(); }
          }
          Fake.say = (text, final) => { const r = [{ transcript: text }]; r.isFinal = !!final;
            Fake.last.onresult({ resultIndex: 0, results: [r] }); };
          Fake.fail = (code) => Fake.last.onerror({ error: code });
          self.__Fake = Fake;
          AthenaWriter.dictation.debug.use(Fake);
        })()""")

        def hotkey():
            for kind in ('rawKeyDown', 'keyUp'):
                cdp.send('Input.dispatchKeyEvent', {'type': kind, 'modifiers': 1 | 8, 'code': 'KeyD', 'key': 'D',
                                                    'windowsVirtualKeyCode': 68}, s)
            time.sleep(0.4)

        field('dict')
        page("(() => { const e = document.getElementById('dict'); e.setSelectionRange(e.value.length, e.value.length); })()")
        js('AthenaWriter.ui.debug.clickIndicator()')
        time.sleep(0.4)
        card = js('AthenaWriter.ui.debug.card()') or {}
        check('the mark offers Dictate with its shortcut', any(b.startswith('Dictate') and 'D' in b[7:] for b in card.get('buttons', [])),
              ' | '.join(card.get('buttons', [])))
        js('AthenaWriter.ui.hideCard()')
        hotkey()
        pill = js('AthenaWriter.ui.debug.dictation()') or {}
        check('the shortcut starts dictation and shows Listening', (js('AthenaWriter.debugDictating()') or {}).get('state') == 'listening'
              and pill.get('text') == 'Listening' and ' on' in pill.get('cls', ''), json.dumps(pill)[:120])
        js("__Fake.say(' hello team comma can we', false)")
        time.sleep(0.3)
        pill = js('AthenaWriter.ui.debug.dictation()') or {}
        check('words show in the pill while they are heard, not yet in the box', 'hello team' in pill.get('text', '')
              and page("document.getElementById('dict').value") == 'Thanks for the update.', pill.get('text', ''))
        js('AthenaWriter.ui.debug.render()')
        shot(cdp, s, 'athena-writer-e2e-31-dictation.png')
        js("__Fake.say(' hello team comma can we meet friday question mark', true)")
        time.sleep(0.3)
        js("__Fake.say(' new paragraph i will send the dept numbers period', true)")
        time.sleep(wait + 0.5)
        val = page("document.getElementById('dict').value")
        check('dictated words go in at the caret with punctuation and capitals',
              val == 'Thanks for the update. Hello team, can we meet friday?\n\nI will send the dept numbers.', val.replace('\n', ' / '))
        gs = js(GEOMS_JS)
        check('dictated text is checked like typed text', any(g['r'] == 'ST_ABBREVIATIONS' for g in gs), str([g['r'] for g in gs]))
        shot(cdp, s, 'athena-writer-e2e-32-dictation-checked.png')
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'code': 'Escape', 'key': 'Escape', 'windowsVirtualKeyCode': 27}, s)
        time.sleep(0.5)
        check('Esc stops dictation and removes the pill', js('AthenaWriter.debugDictating()') is None
              and js('AthenaWriter.ui.debug.dictation()') is None and js("__Fake.last.calls.includes('stop')"))
        page("document.getElementById('dict').focus(); document.execCommand('undo')")
        check('undo takes back the last dictated sentence',
              page("document.getElementById('dict').value") == 'Thanks for the update. Hello team, can we meet friday?',
              page("document.getElementById('dict').value").replace('\n', ' / '))

        # A rich text box: the caret is on an empty line, so the sentence starts with a capital and no space.
        page("""(() => { const e = document.getElementById('dictce'); e.scrollIntoView({block: 'center'}); e.focus();
          const r = document.createRange(); r.setStart(e.lastElementChild, 0); r.collapse(true);
          const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); })()""")
        time.sleep(wait + 0.4)
        hotkey()
        js("__Fake.say('thanks for the notes period new line i will reply today', true)")
        time.sleep(0.5)
        lines = page("[...document.getElementById('dictce').children].map((d) => d.textContent)")
        check('dictation into a rich text box keeps its lines', lines == ['Hi Sam,', 'Thanks for the notes.', 'I will reply today'], str(lines))
        hotkey()
        check('the shortcut pressed again stops it', js('AthenaWriter.debugDictating()') is None)

        # Problems are said plainly, and switching it off in settings disables the shortcut.
        field('dict')
        hotkey()
        js("__Fake.fail('not-allowed')")
        time.sleep(0.5)
        toast = js('AthenaWriter.ui.debug.toast()') or ''
        check('a blocked microphone is explained', 'microphone is blocked' in toast and js('AthenaWriter.debugDictating()') is None, toast)
        evaluate(cdp, o, 'chrome.storage.sync.set({dictationEnabled: false})')
        time.sleep(0.8)
        made = js('__Fake.made')
        field('dict')
        hotkey()
        check('with dictation off the shortcut does nothing', js('AthenaWriter.debugDictating()') is None and js('__Fake.made') == made)
        evaluate(cdp, o, 'chrome.storage.sync.set({dictationEnabled: true})')
        js('AthenaWriter.dictation.debug.use(null)')
        time.sleep(0.5)

        # 8j) Settings: every preference is listed, and a change there is saved.
        evaluate(cdp, o, "location.hash = '#prefs'")
        time.sleep(0.8)
        info = evaluate(cdp, o, """(() => ({
          n: document.querySelectorAll('#prefList [data-pref]').length,
          all: AthenaWriter.STYLE_PREFS.length,
          groups: [...document.querySelectorAll('#prefList h3')].map((h) => h.textContent),
          oxford: (document.querySelector('#prefList [data-pref="oxfordComma"]') || {}).value,
          dialect: (document.querySelector('#prefList [data-pref="dialect"]') || {}).value,
          citations: (document.querySelector('#prefList [data-pref="citations"]') || {}).value,
          needs: [...document.querySelectorAll('#prefList .tag')].map((t) => t.textContent),
          formality: document.getElementById('prefFormality').value,
        }))()""") or {}
        check('settings list every writing preference in its group', info.get('n') == info.get('all') and info.get('n', 0) >= 24
              and len(info.get('groups', [])) == 11, f"{info.get('n')}/{info.get('all')} in {len(info.get('groups', []))} groups")
        check('the defaults follow the house style', info.get('oxford') == 'never' and info.get('dialect') == 'american'
              and info.get('citations') == 'off' and info.get('formality') == 'business', json.dumps(info)[:200])
        check('preferences that need Claude say so', info.get('needs', []).count('Needs Claude') == 7, str(info.get('needs')))
        evaluate(cdp, o, """(() => { const c = document.querySelector('#prefList [data-pref="citations"]'); c.value = 'apa';
          c.dispatchEvent(new Event('change', {bubbles: true}));
          const p = document.querySelector('#prefList [data-pref="ellipses"]'); p.click();
          const f = document.getElementById('prefFormality'); f.value = 'academic'; f.dispatchEvent(new Event('change', {bubbles: true})); })()""")
        time.sleep(0.8)
        saved = evaluate(cdp, o, "chrome.storage.sync.get(['writingPrefs', 'writingFormality']).then((r) => JSON.stringify(r))")
        check('changing a preference in settings saves it', '"citations":"apa"' in saved and '"ellipses":false' in saved
              and '"writingFormality":"academic"' in saved, saved)
        cdp.send('Emulation.setDeviceMetricsOverride', {'width': 1100, 'height': 1500, 'deviceScaleFactor': 2, 'mobile': False}, o)
        time.sleep(0.4)
        shot(cdp, o, 'athena-writer-e2e-30-preferences-settings.png')
        evaluate(cdp, o, "window.confirm = () => true; document.getElementById('prefReset').click()")
        time.sleep(0.8)
        saved = evaluate(cdp, o, "chrome.storage.sync.get(['writingPrefs', 'writingFormality']).then((r) => JSON.stringify(r))")
        check('reset puts the defaults back', 'apa' not in saved and 'academic' not in saved, saved)

        info = evaluate(cdp, o, """(() => ({
          label: document.getElementById('dkLabel').textContent,
          langs: document.getElementById('dictationLang').options.length,
          on: document.querySelector('[data-setting="dictationEnabled"]').checked,
          device: document.getElementById('dkDevice').textContent,
          supported: document.getElementById('dkSupport').hidden,
        }))()""") or {}
        check('settings show the dictation shortcut, languages and on-device state', info.get('label', '').endswith('D')
              and info.get('langs', 0) > 20 and info.get('on') and info.get('supported') and bool(info.get('device')), json.dumps(info, ensure_ascii=False))
        evaluate(cdp, o, """(() => { const l = document.getElementById('dictationLang'); l.value = 'en-GB';
          l.dispatchEvent(new Event('change', {bubbles: true})); })()""")
        time.sleep(0.6)
        check('the dictation language is saved',
              evaluate(cdp, o, "chrome.storage.sync.get('dictationLang').then((r) => r.dictationLang)") == 'en-GB')
        evaluate(cdp, o, "chrome.storage.sync.set({dictationLang: ''})")

        # 8l) Debug log: off by default; when on it records reports, fixes and checks, on this computer.
        def log_entries():
            return json.loads(evaluate(cdp, o, "chrome.storage.local.get('debugLog').then((r) => JSON.stringify(r.debugLog || []))"))

        def set_text(el_id, text):
            page("(() => { const e = document.getElementById('%s'); e.scrollIntoView({block: 'center'}); e.focus(); e.value = %s;"
                 " e.dispatchEvent(new Event('input', {bubbles: true})); })()" % (el_id, json.dumps(text)))

        def find(gs, word):
            return next((g for g in gs if g['t'].strip() == word), None)

        CARD = '4111 1111 1111 1111'
        set_text('ta', f'I recieved teh report. My card is {CARD} for the the order.')
        gs = field('ta')
        card = hover(find(gs, 'recieved') or gs[0])
        check('with the debug log off, cards have no report button and nothing is stored',
              'Report as wrong' not in ' '.join(card.get('buttons', [])) and log_entries() == [], f'{len(log_entries())} entries')
        evaluate(cdp, o, 'chrome.storage.sync.set({debugLogEnabled: true})')
        time.sleep(1)
        gs = field('ta')
        g = find(gs, 'recieved')
        card = hover(g) if g else {}
        check('with the log on, a card offers Report as wrong', any('Report as wrong' in b for b in card.get('buttons', [])), str(card.get('buttons')))
        shot(cdp, s, 'athena-writer-e2e-36-report-wrong.png')
        js("AthenaWriter.ui.debug.clickCard('Report as wrong')")
        time.sleep(0.5)
        toast = js('AthenaWriter.ui.debug.toast()') or ''
        gs = js(GEOMS_JS)
        check('reporting a wrong suggestion takes it off the page and says where it went',
              'Saved to the debug log' in toast and 'Open log' in toast and not find(gs, 'recieved'), toast)
        g = find(gs, 'teh')
        js(f"AthenaWriter.ui.debug.apply({g['i']})" if g else '0')
        time.sleep(wait + 0.3)
        js('AthenaWriter.ui.debug.render()')
        js('AthenaWriter.ui.debug.clickIndicator()')
        time.sleep(0.4)
        menu = js('AthenaWriter.ui.debug.card()') or {}
        check('the mark menu offers Report a problem here', any('Report a problem here' in b for b in menu.get('buttons', [])), str(menu.get('buttons')))
        js("AthenaWriter.ui.debug.clickCard('Report a problem here')")
        time.sleep(4)  # the check entry waits for the box to settle, then the page hands its entries over
        entries = log_entries()
        kinds = [e.get('kind') for e in entries]
        dump = json.dumps(entries, ensure_ascii=False)
        wrong = next((e for e in entries if e.get('kind') == 'wrong'), {})
        check('the log has the wrong suggestion with its rule and the words around it',
              'recieved' in json.dumps(wrong) and 'rule' in json.dumps(wrong.get('data', {})) and 'localhost' in str(wrong.get('where', '')),
              json.dumps(wrong, ensure_ascii=False)[:260])
        check('the log has the fix, the reported box and the check', all(k in kinds for k in ('fix', 'report', 'check')), ' '.join(kinds))
        check('private details are hidden in the log', CARD not in dump and '4111' not in dump, f'{len(dump)} characters')

        t = cdp.send('Target.createTarget', {'url': f'chrome-extension://{ext_id}/src/log/log.html'})
        lg = cdp.send('Target.attachToTarget', {'targetId': t['targetId'], 'flatten': True})['sessionId']
        cdp.send('Emulation.setDeviceMetricsOverride', {'width': 1000, 'height': 760, 'deviceScaleFactor': 2, 'mobile': False}, lg)
        time.sleep(1.2)
        info = evaluate(cdp, lg, """(() => ({
          rows: document.querySelectorAll('#list .entry').length, count: document.getElementById('count').textContent,
          on: document.getElementById('enabled').checked,
          kinds: [...document.querySelectorAll('#list .kind')].map((k) => k.textContent),
        }))()""") or {}
        check('the debug log page lists the entries', info.get('rows') == len(entries) and info.get('on')
              and 'Wrong' in ' '.join(info.get('kinds', [])), json.dumps(info))
        evaluate(cdp, lg, "document.querySelector('.chip[data-show=\"wrong\"]').click()")
        time.sleep(0.3)
        evaluate(cdp, lg, "document.querySelector('#list .row').click()")
        time.sleep(0.3)
        info = evaluate(cdp, lg, """(() => ({ rows: document.querySelectorAll('#list .entry').length,
          detail: (document.querySelector('#list .detail pre') || {}).textContent || '' }))()""") or {}
        check('the Wrong suggestions filter shows the report with its details', info.get('rows') == 1 and 'recieved' in info.get('detail', ''),
              info.get('detail', '')[:160])
        shot(cdp, lg, 'athena-writer-e2e-37-debug-log.png')
        cdp.send('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-color-scheme', 'value': 'dark'}]}, lg)
        evaluate(cdp, lg, "document.querySelector('.chip[data-show=\"all\"]').click()")
        time.sleep(0.4)
        shot(cdp, lg, 'athena-writer-e2e-38-debug-log-dark.png')

        evaluate(cdp, o, "location.hash = '#debug'")
        time.sleep(0.5)
        count = evaluate(cdp, o, "document.getElementById('logCount').textContent")
        check('settings show the debug log switch and how much is in it', f'{len(entries)} entries' in count
              and evaluate(cdp, o, "!!document.querySelector('[data-setting=\"debugLogEnabled\"]') && !!document.getElementById('openLog')"), count)
        cdp.send('Emulation.setDeviceMetricsOverride', {'width': 1100, 'height': 700, 'deviceScaleFactor': 2, 'mobile': False}, o)
        evaluate(cdp, o, "document.querySelector('[data-setting=\"debugLogEnabled\"]').checked = true; document.getElementById('debug').scrollIntoView({behavior: 'instant', block: 'start'})")
        time.sleep(1)
        shot(cdp, o, 'athena-writer-e2e-39-debug-settings.png')
        evaluate(cdp, o, """(() => { const sw = document.querySelector('[data-setting="debugLogEnabled"]'); sw.checked = false;
          sw.dispatchEvent(new Event('change', {bubbles: true})); })()""")
        time.sleep(1)
        gs = field('ta')
        g = find(gs, 'the the') or (gs[0] if gs else None)
        js(f"AthenaWriter.ui.debug.apply({g['i']})" if g else '0')
        time.sleep(4)
        check('switching the log off stops it, and keeps what was saved', len(log_entries()) == len(entries), f'{len(log_entries())} entries')
        evaluate(cdp, o, 'chrome.storage.sync.set({debugLogEnabled: true})')
        time.sleep(0.8)

        # 8l2) The dictionary: typos the list of common misspellings does not know (an email with a signature).
        set_text('ta', "hiii, hows everohg doing.\n\n--\n\nDana Okafor")
        gs = field('ta')
        flagged = sorted(g['t'] for g in gs)
        check('the dictionary finds typos the built-in list does not know', all(w in flagged for w in ('hiii', 'hows', 'everohg'))
              and 'Dana' not in flagged and 'Okafor' not in flagged, str(flagged))
        card = hover(find(gs, 'everohg')) if find(gs, 'everohg') else {}
        check('a word with no clear fix offers choices', len([b for b in card.get('buttons', []) if b.startswith('ever')]) >= 2, str(card.get('buttons')))
        shot(cdp, s, 'athena-writer-e2e-33b-dictionary-choices.png')
        js('AthenaWriter.ui.hideCard()')
        page("(() => { const e = document.getElementById('ta'); e.focus(); e.setSelectionRange(5, 5); })()")
        for kind in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': kind, 'modifiers': 1 | 8, 'code': 'KeyA', 'key': 'A', 'windowsVirtualKeyCode': 65}, s)
        time.sleep(wait + 0.5)
        val = page("document.getElementById('ta').value")
        check('fix all turns "hiii, hows" into "Hi, how\'s" and leaves the unclear word for you', val.startswith("Hi, how's everohg doing."), val[:40])
        js('AthenaWriter.ui.debug.render()')
        shot(cdp, s, 'athena-writer-e2e-33c-dictionary-fixed.png')

        # 8m) A document drawn on a canvas (Google Docs): nothing to underline, so the text is read
        #     from the plain view and the suggestions are listed in a panel.
        cdp.send('Page.navigate', {'url': DEMO.replace('demo.html', 'gdocs-mock.html')}, s)
        time.sleep(2.5)
        ctx = content_context(cdp, s, ext_id)
        check('ordinary pages have no document review mark', js('AthenaWriter.ui.debug.docs()') is None)
        started = js("AthenaWriter.gdocs.debug.start({url: '/test/gdocs-mobilebasic.html'})")
        time.sleep(0.5)
        d = js('AthenaWriter.ui.debug.docs()') or {}
        check('a canvas document gets a review mark', started and d.get('open') is False and 'docs-btn' in d.get('cls', ''), json.dumps(d)[:120])
        js("AthenaWriter.ui.debug.clickDocs('mark')")
        time.sleep(wait + 3)
        d = js('AthenaWriter.ui.debug.docs()') or {}
        st = js('AthenaWriter.gdocs.debug.state()') or {}
        flagged = [i['flagged'] for i in d.get('items', [])]
        check('the review reads the document and lists its mistakes', d.get('open') and st.get('state') == 'done'
              and all(w in flagged for w in ('recieved', 'teh', 'tomorow')), ' | '.join(flagged))
        text = st.get('text', '')
        check('only the document text is read, as paragraphs and list lines', text.startswith('Launch plan\n\nHi everyone\n\nWe recieved')
              and '\u2022 Review the the budget\n\u2022 Book a room for Friday' in text and 'header' not in text and 'script' not in text
              and flagged.count('teh') == 1, repr(text[:90]))
        check('comments and their markers are left out; footnotes are kept', 'Next steps\n' in text and '[a]' not in text and '[1]' not in text
              and 'reviewer comment' not in text and text.endswith('Thanks for all your help.\n\nThe budget is in the shared folder.'), repr(text[-90:]))
        item = next((i for i in d.get('items', []) if i['flagged'] == 'recieved'), {})
        check('each suggestion shows its sentence, a fix to copy and what to do', 'received' in item.get('fixes', [])
              and 'final numbers' in item.get('context', '') and 'Show in document' in item.get('buttons', [])
              and 'Report as wrong' in item.get('buttons', []), json.dumps(item, ensure_ascii=False)[:240])
        check('the panel says where the underlines are', 'underlined there' in d.get('text', ''), d.get('text', '')[:120])
        shot(cdp, s, 'athena-writer-e2e-40-docs-review.png')
        n = len(flagged)
        idx = flagged.index('recieved') if 'recieved' in flagged else 0
        js(f"AthenaWriter.ui.debug.clickDocs('Done', {idx})")
        time.sleep(0.3)
        idx = next((k for k, i in enumerate((js('AthenaWriter.ui.debug.docs()') or {}).get('items', [])) if i['flagged'] == 'teh'), 0)
        js(f"AthenaWriter.ui.debug.clickDocs('Report as wrong', {idx})")
        time.sleep(0.3)
        d = js('AthenaWriter.ui.debug.docs()') or {}
        check('Done and Report as wrong take a suggestion off the list', len(d.get('items', [])) == n - 2, f"{n} -> {len(d.get('items', []))}")
        js("AthenaWriter.gdocs.debug.start({url: '/test/no-such-document.html'})")
        js("AthenaWriter.ui.debug.clickDocs('mark')")
        time.sleep(1.5)
        d = js('AthenaWriter.ui.debug.docs()') or {}
        check('a document that cannot be read says so and offers to try again', 'could not be read' in d.get('text', '')
              and 'Try again' in d.get('text', ''), d.get('text', '')[:140])
        shot(cdp, s, 'athena-writer-e2e-41-docs-error.png')

        # 8n) In the document: underlines sit on the drawn words, and a fix is made by selecting
        #     the words, checking the selection, and replacing it.
        def doc_state():
            return js('AthenaWriter.gdocs.debug.state()') or {}

        def doc_start(path=''):
            nonlocal ctx
            if path:
                cdp.send('Page.navigate', {'url': DEMO.replace('demo.html', 'gdocs-mock.html' + path)}, s)
                time.sleep(2.5)
                ctx = content_context(cdp, s, ext_id)
            js("AthenaWriter.gdocs.debug.start({from: '#plain'})")
            js('AthenaWriter.gdocs.debug.check()')
            time.sleep(wait + 0.6)
            js('AthenaWriter.ui.debug.render()')
            return doc_state()

        def doc_index(st, word):
            return next((k for k, i in enumerate(st.get('issues', [])) if i['text'] == word), -1)

        st = doc_start()
        placed = [i['text'] for i in st.get('issues', []) if i.get('placed')]
        check('suggestions are matched to the words drawn in the document', st.get('inDoc') and all(w in placed for w in ('recieved', 'teh', 'tomorow')),
              ' | '.join(placed))
        want = page("""(() => { const c = document.getElementById('page'); const r = c.getBoundingClientRect();
          const ln = __mock.lines().find((l) => l.text.includes('recieved')); const x = c.getContext('2d'); x.font = ln.font;
          const i = ln.text.indexOf('recieved');
          return { left: r.left + ln.x + x.measureText(ln.text.slice(0, i)).width - 3, right: r.left + ln.x + x.measureText(ln.text.slice(0, i + 8)).width - 3,
            base: r.top + ln.y - 3 }; })()""")
        got = js("""(() => { const g = AthenaWriter.ui.debug.geoms().find((x) => x.item.text === 'recieved'); return g ? g.rects[0] : null; })()""") or {}
        check('the underline sits under the word', got and abs(got['left'] - want['left']) < 1.5 and abs(got['right'] - want['right']) < 1.5
              and want['base'] + 1 <= got['bottom'] <= want['base'] + 6, f"{json.dumps(got)} vs {json.dumps(want)}")
        gs = js(GEOMS_JS)
        card = hover(find(gs, 'recieved')) if find(gs, 'recieved') else {}
        check('hovering an underline in the document opens the same card', 'received' in card.get('buttons', []), str(card.get('buttons')))
        shot(cdp, s, 'athena-writer-e2e-42-docs-underlines.png')
        js("AthenaWriter.ui.debug.clickCard('received')")
        time.sleep(1.6)
        text = page('__mock.text()')
        st = doc_state()
        check('clicking the fix changes the words in the document', 'We received the final numbers' in text and page('__edits') == 1
              and doc_index(st, 'recieved') < 0, text[:80])
        shot(cdp, s, 'athena-writer-e2e-43-docs-fixed.png')
        js("AthenaWriter.ui.debug.clickDocs('mark')")
        time.sleep(0.4)
        d = js('AthenaWriter.ui.debug.docs()') or {}
        idx = next((k for k, i in enumerate(d.get('items', [])) if i['flagged'] == 'teh'), -1)
        js(f"AthenaWriter.ui.debug.clickDocs('the', {idx})")
        time.sleep(1.6)
        check('a fix clicked in the list is made in the document too', 'and the launch is on track' in page('__mock.text()') and page('__edits') == 2,
              page('__mock.text()')[:90])
        idx = next((k for k, i in enumerate((js('AthenaWriter.ui.debug.docs()') or {}).get('items', [])) if i['flagged'] == 'tomorow'), -1)
        js(f"AthenaWriter.ui.debug.clickDocs('Show in document', {idx})")
        time.sleep(0.8)
        check('Show in document selects the words there', page('__mock.selectedText()') == 'tomorow' and page('__edits') == 2, page('__mock.selectedText()'))
        js("AthenaWriter.ui.debug.clickDocs('mark')")
        time.sleep(5)  # the document is read again a few seconds after a change
        st = doc_state()
        check('after a fix the document is read again', 'We received the final numbers yesterday and the launch' in st.get('text', '')
              and doc_index(st, 'tomorow') >= 0 and doc_index(st, 'teh') < 0, st.get('text', '')[:100])
        page("document.getElementById('note').focus()")
        time.sleep(wait + 0.6)
        in_box = [g['t'] for g in js(GEOMS_JS)]
        page("document.getElementById('note').blur()")
        box = page("(() => { const r = document.getElementById('page').getBoundingClientRect(); return [r.left + 400, r.top + 420]; })()")
        click(cdp, s, box[0], box[1])
        time.sleep(0.6)
        js('AthenaWriter.ui.debug.render()')
        back = [g['t'] for g in js(GEOMS_JS)]
        check('a text box on the page is checked while you are in it, then the document again', in_box == ['recieved'] and 'tomorow' in back,
              f'{in_box} / {back}')

        st = doc_start('?readonly')
        res = js(f"AthenaWriter.gdocs.debug.fix({doc_index(st, 'recieved')})") or {}
        time.sleep(0.4)
        toast = js('AthenaWriter.ui.debug.toast()') or ''
        check('a document that refuses the change is left alone and the fix is offered to paste', res.get('ok') is False
              and 'did not take the change' in toast and 'We recieved' in page('__mock.text()') and not page('window.__edits'), toast)
        check('before changing anything the selection is checked', page('__mock.selectedText()') == 'recieved', page('__mock.selectedText()'))
        st = doc_start('?nopaste')
        res = js(f"AthenaWriter.gdocs.debug.fix({doc_index(st, 'tomorow')})") or {}
        check('if a paste is ignored the fix is typed instead, once', res.get('ok') and res.get('how') == 'typed'
              and 'the report tomorrow.' in page('__mock.text()') and page('__edits') == 1, json.dumps(res))
        time.sleep(2.5)
        entries = log_entries()
        check('the log records fixes made in the document and the ones that could not be', any(e.get('kind') == 'fix' and 'Fixed in Google Docs' in e.get('msg', '') for e in entries)
              and any('Fix not made in the document (not accepted)' in e.get('msg', '') for e in entries),
              ' / '.join(e.get('msg', '')[:44] for e in entries[-5:]))
        docs = [e for e in entries if e.get('kind') == 'docs']
        check('the log records the document review, the report and the failure', any('read ' in e.get('msg', '') for e in docs)
              and any(e.get('kind') == 'wrong' and 'Google Docs' in e.get('msg', '') for e in entries)
              and any(e.get('kind') == 'error' and 'Google Docs review failed' in e.get('msg', '') for e in entries),
              ' / '.join(e.get('msg', '')[:50] for e in entries[-6:] if isinstance(e, dict)))

        # 8o) InstaFix and dictation inside a document.
        FAKE_JS = """(() => {
          class Fake {
            constructor() { Fake.last = this; Fake.made = (Fake.made || 0) + 1; this.calls = []; }
            start() { this.calls.push('start'); setTimeout(() => this.onstart && this.onstart({}), 20); }
            stop() { this.calls.push('stop'); setTimeout(() => this.onend && this.onend({}), 20); }
            abort() { this.stop(); }
          }
          Fake.say = (text, final) => { const r = [{ transcript: text }]; r.isFinal = !!final;
            Fake.last.onresult({ resultIndex: 0, results: [r] }); };
          self.__Fake = Fake;
          AthenaWriter.dictation.debug.use(Fake);
        })()"""

        def doc_click_end(word):
            """A real click just after the last character of the line that holds `word`."""
            p = page("""(() => { const c = document.getElementById('page'); const r = c.getBoundingClientRect();
              const ln = __mock.lines().find((l) => l.text.includes(%s)); const x = c.getContext('2d'); x.font = ln.font;
              return [r.left + ln.x + x.measureText(ln.text).width - 3 + 6, r.top + ln.y - 3 - 5]; })()""" % json.dumps(word))
            click(cdp, s, p[0], p[1])
            time.sleep(0.3)

        def doc_type(text):
            for ch in text:
                cdp.send('Input.dispatchKeyEvent', {'type': 'keyDown', 'key': ch, 'text': ch}, s)
                cdp.send('Input.dispatchKeyEvent', {'type': 'keyUp', 'key': ch}, s)
            time.sleep(0.2)

        def doc_key(key, code, vk, modifiers=0):
            for kind in ('rawKeyDown', 'keyUp'):
                cdp.send('Input.dispatchKeyEvent', {'type': kind, 'modifiers': modifiers, 'code': code, 'key': key,
                                                    'windowsVirtualKeyCode': vk}, s)

        st = doc_start('?instafix')
        sure = js('AthenaWriter.gdocs.debug.sure()') or []
        doc_click_end('Thanks for all')
        check('a click in the document puts a caret there that Athena Writer can see',
              (page('__mock.caret()') or {}).get('o') == len('Thanks for all your help.') and (js('AthenaWriter.gdocs.debug.caret()') or {}).get('height', 0) > 2,
              json.dumps(page('__mock.caret()')))
        check('nothing is offered before any typing', not js('AthenaWriter.ui.debug.instaFix()'))
        doc_type(' See teh end.')
        typed = page('__mock.text()')
        time.sleep(2.2 + wait + 1.2)  # the pause, then the document is read again
        js('AthenaWriter.ui.debug.render()')
        qf = js('AthenaWriter.ui.debug.instaFix()') or {}
        caret = js('AthenaWriter.gdocs.debug.caret()') or {}
        sure = js('AthenaWriter.gdocs.debug.sure()') or []
        check('after a pause in typing the InstaFix bubble shows beside the caret', 'See teh end.' in typed and 'Tab' in qf.get('text', '')
              and str(len(sure)) in qf.get('text', '') and qf.get('rect') and abs(qf['rect']['left'] - caret.get('right', -99) - 8) < 40
              and abs((qf['rect']['top'] + qf['rect']['bottom']) / 2 - (caret.get('top', 0) + caret.get('bottom', 0)) / 2) < 30,
              f"{qf.get('text')} / sure: {sure}")
        shot(cdp, s, 'athena-writer-e2e-44-docs-instafix.png')
        n_before = len(doc_state().get('issues', []))
        doc_key('Tab', 'Tab', 9)
        toast = ''
        for _ in range(40):  # the fixes go in one after another, then the toast says how many
            time.sleep(0.3)
            toast = js('AthenaWriter.ui.debug.toast()') or ''
            if toast:
                break
        text = page('__mock.text()')
        caret = page('__mock.caret()') or {}
        check('Tab makes every sure fix in the document', len(sure) >= 4 and all(w in text for w in ('We received the final', 'and the launch', 'report tomorrow.', 'See the end.'))
              and 'teh' not in text and f'Fixed {len(sure)}' in toast, f'{toast} / {text[-90:]}')
        check('the Tab key is kept from the document', 'Tab' not in (page('window.__keys') or []) and '\t' not in text, str(page('window.__keys'))[-60:])
        check('the caret goes back to where the writing was', caret.get('text', '').endswith('See the end.') and caret.get('o') == len(caret.get('text', '')),
              json.dumps(caret))
        left = [i['text'] for i in doc_state().get('issues', [])]
        check('suggestions that need a choice are left alone', len(left) == n_before - len(sure), f'{n_before} before, left: {left}')
        shot(cdp, s, 'athena-writer-e2e-45-docs-instafix-done.png')
        time.sleep(0.8)
        entries = log_entries()
        check('the log records a fix-all in the document', any('Fix all in Google Docs made' in e.get('msg', '') for e in entries),
              ' / '.join(e.get('msg', '')[:44] for e in entries[-4:]))

        st = doc_start('?shortcut')
        doc_click_end('Thanks for all')
        doc_key('A', 'KeyA', 65, 1 | 8)
        time.sleep(1.2 + 0.9 * len(js('AthenaWriter.gdocs.debug.sure()') or [1, 2, 3, 4]))
        text = page('__mock.text()')
        check('the accept-all shortcut works in a document too', 'We received the final' in text and 'report tomorrow.' in text
              and 'A' not in (page('window.__keys') or []), text[:90])
        js("AthenaWriter.ui.debug.clickDocs('mark')")
        time.sleep(0.4)
        d = js('AthenaWriter.ui.debug.docs()') or {}
        check('the panel offers Dictate (and Fix all when there are sure fixes)', 'Dictate' in json.dumps(d), json.dumps(d)[:160])
        js("AthenaWriter.ui.debug.clickDocs('mark')")

        st = doc_start('?dictate')
        js(FAKE_JS)
        doc_click_end('Thanks for all')
        check('Athena Writer reads the words left of the caret', js('AthenaWriter.gdocs.debug.left()') == 'Thanks for all your help.',
              str(js('AthenaWriter.gdocs.debug.left()')))
        doc_key('D', 'KeyD', 68, 1 | 8)
        time.sleep(0.5)
        pill = js('AthenaWriter.ui.debug.dictation()') or {}
        check('the dictation shortcut starts listening in a document', (js('AthenaWriter.debugDictating()') or {}).get('state') == 'listening'
              and pill.get('text') == 'Listening' and 'D' not in (page('window.__keys') or []), json.dumps(pill)[:120])
        js("__Fake.say(' can we meet friday', false)")
        time.sleep(0.3)
        js('AthenaWriter.ui.debug.render()')
        shot(cdp, s, 'athena-writer-e2e-46-docs-dictation.png')
        js("__Fake.say(' can we meet friday question mark', true)")
        time.sleep(1.2)
        text = page('__mock.text()')
        check('dictated words are typed at the caret, spaced and capitalized', 'Thanks for all your help. Can we meet friday?' in text and page('__edits') == 1,
              text[-70:])
        js("__Fake.say(' new paragraph i will send teh numbers period', true)")
        time.sleep(1.4)
        blocks = page('__mock.blocks.map((b) => b.text)')
        check('a new paragraph is a new paragraph in the document', blocks[-1].startswith('I will send teh numbers.') and blocks[-3].endswith('friday?') and blocks[-2] == '',
              ' | '.join(blocks[-3:]))
        doc_key('Escape', 'Escape', 27)
        time.sleep(0.5)
        check('Esc stops dictation and stays out of the document', js('AthenaWriter.debugDictating()') is None
              and 'Escape' not in (page('window.__keys') or []), str(page('window.__keys'))[-40:])
        time.sleep(2.2 + wait + 1.0)
        js('AthenaWriter.ui.debug.render()')
        qf = js('AthenaWriter.ui.debug.instaFix()') or {}
        check('dictated words are checked like typed ones', 'Tab' in qf.get('text', '') and 'teh' in (js('AthenaWriter.gdocs.debug.sure()') or []),
              str(qf.get('text')))
        check('the hidden box that takes the keys is not checked as a text box', not js('AthenaWriter.hasFieldSession()'))
        entries = log_entries()
        check('the log records dictation in the document', any(e.get('kind') == 'dictation' and 'typed' in e.get('msg', '') for e in entries),
              ' / '.join(e.get('msg', '')[:40] for e in entries[-4:]))

        st = doc_start('?keysonly')
        doc_click_end('Hi everyone')
        way = js("AthenaWriter.gdocs.debug.type(', and welcome')")
        check('if a paste and typed input are ignored the words go in as key presses, once', way == 'keys'
              and 'Hi everyone, and welcome' in page('__mock.text()') and ', and welcome, and welcome' not in page('__mock.text()'), f"{way} / {page('__mock.text()')[:60]}")
        st = doc_start('?readonly')
        doc_click_end('Hi everyone')
        way = js("AthenaWriter.gdocs.debug.type(' there')")
        time.sleep(0.3)
        toast = js('AthenaWriter.ui.debug.toast()') or ''
        check('a document that takes no changes says so', way == '' and 'did not take the dictated words' in toast and not page('window.__edits'), toast)
        res = js('AthenaWriter.gdocs.debug.fixAll()')
        time.sleep(0.3)
        toast = js('AthenaWriter.ui.debug.toast()') or ''
        check('fix all stops at the first refusal', res == 0 and 'did not take the fixes' in toast and not page('window.__edits'), toast)

        # 8p) Fix all in a document also makes the period at the end of a paragraph and a double
        #     space (both were left behind in a real document).
        para = 'Works well in here too see.  thss  is what im saying\nI dont see any bubble'
        st = doc_start('?text=' + urllib.parse.quote(para))
        sure = js('AthenaWriter.gdocs.debug.sure()') or []
        check('a double space in the document is found (Docs writes it as a no-break space)', '  ' in sure, str(sure))
        done = js('AthenaWriter.gdocs.debug.fixAll()')
        time.sleep(1)
        text = page('__mock.text()')
        check('fix all makes the end-of-paragraph period and the double-space fix too', done == len(sure) >= 4
              and ' is what ' in text and 'saying.' in text and "I don't see" in text and ' IM ' not in text, f'{done} of {sure}: {text}')
        evaluate(cdp, o, 'chrome.storage.sync.set({debugLogEnabled: false})')

        # 9) The Notes document organizes and timestamps them.
        t = cdp.send('Target.createTarget', {'url': f'chrome-extension://{ext_id}/src/notes/notes.html'})
        n = cdp.send('Target.attachToTarget', {'targetId': t['targetId'], 'flatten': True})['sessionId']
        cdp.send('Emulation.setDeviceMetricsOverride', {'width': 400, 'height': 760, 'deviceScaleFactor': 2, 'mobile': False}, n)
        time.sleep(1.2)
        info = evaluate(cdp, n, """(() => ({
          heads: [...document.querySelectorAll('.group-head')].map(h => h.textContent.trim()),
          actions: [...document.querySelectorAll('.group:first-child .item .text')].map(e => e.textContent),
          when: [...document.querySelectorAll('.when')].map(e => e.textContent),
          sources: [...document.querySelectorAll('.source')].map(e => e.textContent),
          count: document.getElementById('count').textContent,
          due: [...document.querySelectorAll('.meta .due')].map(e => e.textContent),
        }))()""")
        check('notes page groups actions and today', info['heads'] and info['heads'][0].startswith('Actions')
              and any(h.startswith('Today') for h in info['heads']), ' / '.join(info['heads']))
        check('notes are time stamped with their source page', info['when'] and info['sources']
              and 'localhost' in info['sources'][0], f"{info['when']} {info['sources']}")
        check('the promised action shows its due date', info['due'] and info['due'][0].startswith('Due'), str(info['due']))
        shot(cdp, n, 'athena-writer-e2e-11-notes.png')
        evaluate(cdp, n, "document.querySelector('.group:first-child .check').click()")
        time.sleep(0.6)
        heads = evaluate(cdp, n, "[...document.querySelectorAll('.group-head')].map(h => h.textContent.trim())")
        check('checking an action moves it to Done', any(h.startswith('›Done') or 'Done' in h for h in heads), ' / '.join(heads))
        md = evaluate(cdp, n, "AthenaWriter.notesToMarkdown([])") is not None
        evaluate(cdp, n, "document.querySelector('details.done-group').open = true")
        shot(cdp, n, 'athena-writer-e2e-12-notes-done.png')

        # 9b) Clio bridge: a mock Clio page (in a sandboxed frame, like the real one) pings,
        #     pulls with a wrong key (ok:false, no notes), pulls with the right key, and ticks
        #     an action off with clio:done.
        clio_key = 'e2e-clio-key-0123456789abcdefgh'
        evaluate(cdp, o, "chrome.runtime.sendMessage({type: 'pm-notes-add', kind: 'action', "
                         "text: 'Clio e2e action', url: 'https://example.com/clio', title: 'Clio test'})")
        evaluate(cdp, o, 'chrome.storage.local.set({clioKey: %s, clioEnabled: true})' % json.dumps(clio_key))
        t = cdp.send('Target.createTarget', {'url': 'about:blank'})
        ag = cdp.send('Target.attachToTarget', {'targetId': t['targetId'], 'flatten': True})['sessionId']
        cdp.send('Page.enable', {}, ag)
        cdp.send('Page.navigate', {'url': CLIO + '?key=' + urllib.parse.quote(clio_key)}, ag)
        res = None
        for _ in range(40):
            time.sleep(0.5)
            res = evaluate(cdp, ag, 'window.__clio || null')
            if res:
                break
        res = res or {}
        version = json.load(open(os.path.join(ROOT, 'manifest.json')))['version']
        pong = res.get('pong') or {}
        check('Clio: ping gets a pong', pong.get('ext') == 'Athena Writer' and pong.get('paired') is True
              and pong.get('version') == version and pong.get('v') == 1, json.dumps(pong))
        wrong = res.get('wrong') or {}
        check('Clio: a wrong key gets ok:false and no notes', wrong.get('ok') is False and wrong.get('reason') == 'key'
              and 'notes' not in wrong, json.dumps(wrong))
        right = res.get('right') or {}
        texts = [x.get('text') for x in right.get('notes') or []]
        check('Clio: the right key gets the notes', right.get('ok') is True and 'Clio e2e action' in texts, f'{len(texts)} notes')
        after = {x['id']: x for x in (res.get('after') or {}).get('notes') or []}
        ticked = after.get(res.get('ticked')) or {}
        check('Clio: clio:done ticks the action off and the page hears clio:changed',
              res.get('changed') == {'v': 1} and ticked.get('done') is True and ticked.get('doneAt'), json.dumps(ticked)[:120])
        saved = evaluate(cdp, o, "chrome.storage.local.get(['notes', 'clioLastPull']).then(g => ({"
                                 "done: (g.notes || []).filter(n => n.id === %s).map(n => n.done), last: g.clioLastPull}))"
                         % json.dumps(res.get('ticked')))
        check('Clio: the tick is saved and the last pull remembered', saved['done'] == [True] and saved['last']
              and saved['last'].get('host') == urllib.parse.urlparse(CLIO).netloc, json.dumps(saved))
        shot(cdp, ag, 'athena-writer-e2e-12b-clio.png')

        # 10) Settings and the toolbar popup load cleanly (screenshots for review).
        for name, path, w, hgt in (('13-settings', 'src/options/options.html', 1100, 900),
                                   ('14-popup', 'src/popup/popup.html', 320, 380)):
            t = cdp.send('Target.createTarget', {'url': f'chrome-extension://{ext_id}/{path}'})
            p = cdp.send('Target.attachToTarget', {'targetId': t['targetId'], 'flatten': True})['sessionId']
            cdp.send('Emulation.setDeviceMetricsOverride',
                     {'width': w, 'height': hgt, 'deviceScaleFactor': 2, 'mobile': False}, p)
            time.sleep(1)
            ready = evaluate(cdp, p, "document.readyState === 'complete' && !!document.querySelector('.switch')")
            check(f'{name[3:]} page loads', ready)
            shot(cdp, p, f'athena-writer-e2e-{name}.png')
            if name == '13-settings':
                evaluate(cdp, p, "document.documentElement.style.scrollBehavior = 'auto'; "
                                 "document.getElementById('clio').scrollIntoView({block: 'start'})")
                time.sleep(0.3)
                state = evaluate(cdp, p, "document.getElementById('clioState').textContent")
                check('Clio: settings show when and from where it last read', state.startswith('On. Last read')
                      and urllib.parse.urlparse(CLIO).netloc in state, state)
                shot(cdp, p, 'athena-writer-e2e-13b-settings-clio.png')
                evaluate(cdp, p, "window.confirm = () => true; document.getElementById('clioForget').click()")
                time.sleep(0.5)
                left = evaluate(cdp, p, "chrome.storage.local.get(['clioKey', 'clioEnabled', 'clioLastPull'])"
                                        ".then(g => Object.keys(g).length)")
                sw = evaluate(cdp, p, "[document.getElementById('clioEnabled').disabled, document.getElementById('clioEnabled').checked]")
                check('Clio: Forget key removes the key and turns sending off', left == 0 and sw == [True, False], f'{left} {sw}')
    finally:
        cdp.close()
    ok = all(results.values())
    print('RESULT:', 'PASS' if ok else 'FAIL', f'({sum(results.values())}/{len(results)})')
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
