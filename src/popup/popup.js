(async function () {
  const PM = globalThis.AthenaWriter;
  const $ = (id) => document.getElementById(id);
  const s = await PM.loadSettings();

  $('enabled').checked = s.enabled;
  $('enabled').addEventListener('change', (e) => PM.saveSettings({ enabled: e.target.checked }));

  let host = '';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = new URL(tab.url);
    if (url.protocol === 'http:' || url.protocol === 'https:') host = PM.siteKey(url.hostname);
  } catch (e) { /* no tab URL available */ }

  if (host) {
    $('site').textContent = host;
    $('siteEnabled').checked = !(s.disabledSites || []).includes(host);
    $('siteEnabled').addEventListener('change', async (e) => {
      const cur = await PM.loadSettings();
      const set = new Set(cur.disabledSites || []);
      if (e.target.checked) set.delete(host);
      else set.add(host);
      PM.saveSettings({ disabledSites: [...set] });
    });
  } else {
    $('siteRow').hidden = true;
  }

  // What's on, as a short list of facts under the switches.
  const fact = (label, value) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    dd.title = value;
    $('facts').append(dt, dd);
  };
  let engine = 'Built-in rules, on device';
  if (s.engine === 'languagetool') {
    let server = s.ltServer;
    try { server = new URL(s.ltServer).host; } catch (e) { /* keep raw */ }
    engine = `LanguageTool (${server})`;
  }
  if (s.claudeCheck) engine += ', then Claude';
  fact('Checked by', engine);
  if (s.acceptAllShortcut) fact('Fix all', PM.shortcutLabel(s.acceptAllShortcut));
  if (s.dictationEnabled !== false && s.dictateShortcut) fact('Dictate', PM.shortcutLabel(s.dictateShortcut));
  const kb = await PM.loadKB();
  fact('Knowledge Base', `${kb.length} term${kb.length === 1 ? '' : 's'}`);
  const notes = await PM.loadNotes();
  const open = notes.filter((n) => n.kind === 'action' && !n.done).length;
  fact('Notes', notes.length ? `${notes.length} saved, ${open} open action${open === 1 ? '' : 's'}` : 'None yet');

  try {
    const st = await chrome.runtime.sendMessage({ type: 'pm-ai-status' });
    if (st && st.connected) {
      const on = (st.plugins || []).filter((p) => p.enabled && p.ready).length;
      fact('Rewrite', `Claude connected${on ? `, ${on} plugin${on === 1 ? '' : 's'}` : ''}`);
    } else if (s.rewriteEnabled !== false) {
      fact('Rewrite', 'Connect Claude in Settings');
    }
  } catch (e) { /* background not ready */ }

  const showState = () => {
    const siteOff = host && !$('siteEnabled').checked;
    $('state').textContent = !$('enabled').checked ? 'Paused everywhere' : siteOff ? `Paused on ${host}` : 'Checking as you type';
  };
  showState();
  $('enabled').addEventListener('change', showState);
  $('siteEnabled').addEventListener('change', showState);

  // Side panel in Chrome, sidebar in Firefox, otherwise a tab.
  // Looked up now: sidePanel.open() must run straight from the click.
  const win = await chrome.windows.getCurrent().catch(() => null);
  $('openNotes').addEventListener('click', async () => {
    const url = chrome.runtime.getURL('src/notes/notes.html');
    try {
      if (chrome.sidePanel && win) {
        await chrome.sidePanel.open({ windowId: win.id });
      } else if (typeof browser !== 'undefined' && browser.sidebarAction) {
        await browser.sidebarAction.open();
      } else {
        throw new Error('no side panel');
      }
    } catch (e) {
      await chrome.tabs.create({ url });
    }
    window.close();
  });

  $('openOptions').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
})();
