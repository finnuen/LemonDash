// LemonDash - browser end-to-end check (headless Edge + CDP, no npm packages).
// Build first, then run:
//   powershell -ExecutionPolicy Bypass -File tools\build.ps1
//   node tools\e2e.mjs
//
// Loads build/LemonDash in a throwaway profile against a local fixture site
// and checks the parts tools/selftest.mjs cannot see: the results page and
// its settings panel, the floating bar in Shadow DOM, sorting, favicons,
// per-site drag/collapse memory, and the two-way JSON sync file through the
// offscreen engine (using an origin-private file as the handle).
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXT = join(ROOT, 'build', 'LemonDash');
const EDGE = process.env.LEMONDASH_BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const TEMP = process.env.TEMP || 'C:\\Users\\kuuha\\AppData\\Local\\Temp';
const TEMP_ROOT = join(TEMP, 'opencode');
const PROFILE = join(TEMP_ROOT, 'lemondash-e2e-' + Date.now());
const DBG_PORT = 9337 + Math.floor(Math.random() * 200);
const EXPECTED_VERSION = JSON.parse(readFileSync(join(EXT, '..', '..', 'extension', 'manifest.json'), 'utf8')).version;
const ICON_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

if (!existsSync(EXT)) {
  console.error('Missing ' + EXT + ' - run tools\\build.ps1 first.');
  process.exit(2);
}
if (!existsSync(EDGE)) {
  console.error('Browser executable not found: ' + EDGE);
  process.exit(2);
}

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; console.log('ok   ' + name); }
  else { failures.push(name + (detail ? '  (' + detail + ')' : '')); console.log('FAIL ' + name + (detail ? '  (' + detail + ')' : '')); }
}

function recycleDir(path) {
  if (!existsSync(path)) return;
  try {
    const escaped = path.replace(/'/g, "''");
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      "Add-Type -AssemblyName Microsoft.VisualBasic; " +
      "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('" + escaped + "','OnlyErrorDialogs','SendToRecycleBin')"
    ], { stdio: 'ignore', timeout: 20000 });
  } catch (e) {}
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let nextId = 1;
    ws.addEventListener('open', () => resolve({
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const id = nextId++;
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params }));
        });
      },
      close() { try { ws.close(); } catch (e) {} }
    }));
    ws.addEventListener('message', async (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
      const msg = JSON.parse(raw);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        else res(msg.result);
      }
    });
    ws.addEventListener('error', () => reject(new Error('ws error')));
  });
}

async function evalIn(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    const text = r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text;
    throw new Error('eval: ' + text);
  }
  return r.result ? r.result.value : undefined;
}

async function waitFor(fn, timeout = 15000, interval = 150) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error('timeout waiting' + (last ? ': ' + last.message : ''));
}

async function targetFor(url) {
  const res = await fetch('http://127.0.0.1:' + DBG_PORT + '/json/new?about:blank', { method: 'PUT' });
  const json = await res.json();
  const cdp = await connect(json.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Page.bringToFront');
  await cdp.send('Page.navigate', { url });
  return cdp;
}

async function waitReady(cdp) {
  await waitFor(async () => (await evalIn(cdp, 'document.readyState')) === 'complete', 15000, 200);
}

// --- local fixture site: / redirects to /en/home/ where form action="" ------
const requests = [];
const server = http.createServer((req, res) => {
  requests.push(req.url);
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/') {
    res.writeHead(302, { Location: '/en/home/' });
    res.end();
    return;
  }
  if (u.pathname === '/assets/icon.png' || u.pathname === '/cover.jpg') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(ICON_PNG);
    return;
  }
  if (u.pathname === '/en/home/') {
    const q = u.searchParams.get('q');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (q === 'naruto') {
      res.end('<!doctype html><html><head><meta charset="utf-8"><title>Search results for naruto | YourSite</title>' +
        '<link rel="shortcut icon" href="/assets/icon.png" type="image/png"></head><body>' +
        '<form action="" method="get"><input type="search" name="q" placeholder="Search titles" aria-label="Search titles"><button type="submit">Search</button></form>' +
        '<main><div class="result-card">' +
        '<a href="/manga/naruto"><img src="/cover.jpg" alt="Cover for Naruto"></a>' +
        '<a class="title" href="/manga/naruto">Naruto</a>' +
        '<span class="meta">Chapter 12</span>' +
        '</div></main></body></html>');
    } else {
      res.end('<!doctype html><html><head><meta charset="utf-8"><title>YourSite</title>' +
        '<link rel="shortcut icon" href="/assets/icon.png" type="image/png"></head><body>' +
        '<header><a href="/">Home</a></header>' +
        '<form action="" method="get"><input type="search" name="q" placeholder="Search titles" aria-label="Search titles"><button type="submit">Search</button></form>' +
        '</body></html>');
    }
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const HTTP_PORT = server.address().port;
const SITE_URL = 'http://127.0.0.1:' + HTTP_PORT + '/';

const edge = spawn(EDGE, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions-except=' + EXT,
  '--load-extension=' + EXT,
  '--user-data-dir=' + PROFILE,
  '--remote-debugging-port=' + DBG_PORT,
  '--window-size=900,700',
  'about:blank'
], { stdio: 'ignore' });

try {
  await waitFor(async () => {
    const r = await fetch('http://127.0.0.1:' + DBG_PORT + '/json/version');
    return r.ok;
  }, 20000, 250);

  const extId = await waitFor(async () => {
    for (const file of ['Secure Preferences', 'Preferences']) {
      const p = join(PROFILE, 'Default', file);
      if (!existsSync(p)) continue;
      try {
        const data = JSON.parse(readFileSync(p, 'utf8'));
        const settings = data && data.extensions && data.extensions.settings;
        if (!settings) continue;
        for (const [id, val] of Object.entries(settings)) {
          if (!val) continue;
          if (val.manifest && val.manifest.name === 'LemonDash') return id;
          if (val.path && /LemonDash/i.test(val.path) && /build[\\/]LemonDash/i.test(val.path)) return id;
        }
      } catch (e) {}
    }
    return null;
  }, 20000, 250);
  console.log('extension id: ' + extId + '  version: ' + EXPECTED_VERSION);

  // --- results page (extension page) --------------------------------------
  const results = await targetFor('chrome-extension://' + extId + '/results/results.html');
  await waitReady(results);
  await evalIn(results, `(async () => {
    await chrome.storage.local.set({ 'lemondash.state.v1': {
      sites: [{ id: 's1', url: ${JSON.stringify(SITE_URL)}, type: 'manga' }],
      appearOn: [],
      barBySite: {}
    } });
    return true;
  })()`);

  await results.send('Page.navigate', { url: 'chrome-extension://' + extId + '/results/results.html?q=naruto' });
  await waitReady(results);
  await waitFor(async () => {
    const state = await evalIn(results, `(() => {
      const sections = document.getElementById('resultsSections');
      const failures = document.getElementById('failuresSection');
      return sections.innerText.trim().length > 0 || !failures.hidden;
    })()`);
    return state;
  }, 20000, 200);
  const finalState = await evalIn(results, `({
    text: document.getElementById('resultsSections').innerText,
    failures: document.getElementById('failuresSection').hidden ? '' : document.getElementById('failuresSection').innerText,
    status: document.getElementById('statusLine').innerText
  })`);
  check('results page renders Naruto from redirected home form action=""',
    /Naruto/.test(finalState.text), JSON.stringify(finalState));
  check('search request used final redirected URL /en/home/?q=naruto',
    requests.includes('/en/home/?q=naruto') && !requests.includes('/?q=naruto'),
    JSON.stringify(requests));

  // --- results settings panel ---------------------------------------------
  await results.send('Page.bringToFront');
  await evalIn(results, `document.getElementById('settingsBtn').click()`);
  await waitFor(() => evalIn(results, `!document.getElementById('settingsPanel').hidden && !!document.querySelector('#siteRows .ld-mgmt-row')`), 5000, 150);
  const resultsMeta = await evalIn(results, `({
    version: document.getElementById('versionLabel').textContent,
    href: document.querySelector('#settingsPanel .ld-release-link').getAttribute('href'),
    linkText: document.querySelector('#settingsPanel .ld-release-link').textContent,
    syncLabel: document.getElementById('syncFileBtn').textContent
  })`);
  check('results panel footer shows manifest version v' + EXPECTED_VERSION, resultsMeta.version === 'v' + EXPECTED_VERSION, JSON.stringify(resultsMeta));
  check('results panel footer Releases link points at releases/latest',
    /\/releases\/latest$/.test(resultsMeta.href) && resultsMeta.linkText === 'Releases',
    JSON.stringify(resultsMeta));
  check('results panel has a Sync file button', /Sync file/.test(resultsMeta.syncLabel), JSON.stringify(resultsMeta));

  await evalIn(results, `document.querySelector('#siteRows .ld-pill[data-type="anime"]').click()`);
  await sleep(400);
  check('clicking a category pill keeps results settings panel open',
    await evalIn(results, `!document.getElementById('settingsPanel').hidden`));
  const storedType = await waitFor(async () => {
    const t = await evalIn(results, `chrome.storage.local.get('lemondash.state.v1').then(r => r['lemondash.state.v1'].sites[0].type)`);
    return t === 'anime' ? t : null;
  }, 3000, 150);
  check('category pill saved anime', storedType === 'anime');

  await evalIn(results, `document.getElementById('queryInput').focus()`);
  await sleep(200);
  const focusState = await evalIn(results, `({
    hidden: document.getElementById('settingsPanel').hidden,
    active: document.activeElement && document.activeElement.id,
    hasFocus: document.hasFocus()
  })`);
  check('focus moving outside closes results settings panel', focusState.hidden, JSON.stringify(focusState));

  await evalIn(results, `document.getElementById('settingsBtn').click()`);
  await sleep(150);
  await evalIn(results, `window.dispatchEvent(new Event('blur'))`);
  check('window blur closes results settings panel',
    await evalIn(results, `document.getElementById('settingsPanel').hidden`));

  await evalIn(results, `document.getElementById('settingsBtn').click()`);
  await sleep(150);
  await results.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await results.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(200);
  const escState = await evalIn(results, `({
    hidden: document.getElementById('settingsPanel').hidden,
    active: document.activeElement && document.activeElement.id
  })`);
  check('Esc closes results settings panel and restores gear focus',
    escState.hidden && escState.active === 'settingsBtn', JSON.stringify(escState));

  await evalIn(results, `document.getElementById('settingsBtn').click()`);
  await sleep(150);
  await evalIn(results, `document.body.click()`);
  await sleep(150);
  check('outside click closes results settings panel',
    await evalIn(results, `document.getElementById('settingsPanel').hidden`));

  // --- seed sorted sites + a legacy expanded global bar -------------------
  const sortedSeed = [
    { id: 'n1', url: 'https://novel-b.test/', type: 'novel' },
    { id: 'm2', url: 'https://zeta.test/', type: 'manga' },
    { id: 'a2', url: 'https://naruto.test/', type: 'anime' },
    { id: 'local', url: SITE_URL, type: 'manga' },
    { id: 'a1', url: 'https://alpha.test/', type: 'anime' }
  ];
  const expectedUrls = [SITE_URL, 'https://zeta.test/', 'https://alpha.test/', 'https://naruto.test/', 'https://novel-b.test/'];
  await evalIn(results, `(async () => {
    await chrome.storage.local.set({ 'lemondash.state.v1': {
      sites: ${JSON.stringify(sortedSeed)},
      appearOn: [],
      bar: { collapsed: false, x: 60, y: 70 },
      barBySite: {}
    } });
    return true;
  })()`);
  await evalIn(results, `document.getElementById('settingsBtn').click()`);
  await waitFor(() => evalIn(results, `!document.getElementById('settingsPanel').hidden && document.querySelectorAll('#siteRows .ld-mgmt-row').length === 5`), 5000, 150);
  const resultsOrder = await evalIn(results, `[...document.querySelectorAll('#siteRows .ld-addr-input')].map(i => i.value)`);
  check('results panel rows sorted Manga -> Anime -> Novel, A-Z inside type',
    JSON.stringify(resultsOrder) === JSON.stringify(expectedUrls), JSON.stringify(resultsOrder));
  const resultsFavicon = await waitFor(async () => {
    const v = await evalIn(results, `(() => {
      const img = document.querySelector('#siteRows .ld-mgmt-row[data-site-id="local"] .ld-open-site img');
      return img && img.src.indexOf('data:image/png;base64,') === 0 && img.naturalWidth > 0 ? img.src.slice(0, 40) : null;
    })()`);
    return v || null;
  }, 10000, 200);
  check('results settings row resolves declared favicon path via worker', !!resultsFavicon, String(resultsFavicon));

  // --- floating bar on a live page ----------------------------------------
  const page = await targetFor(SITE_URL);
  await waitReady(page);
  const barPresent = await waitFor(async () => {
    return evalIn(page, `(() => {
      const h = document.getElementById('lemondash-host');
      return !!(h && h.shadowRoot && h.style.display !== 'none');
    })()`);
  }, 15000, 200);
  check('floating bar mounts on redirected page', barPresent);

  const defaultState = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    const sr = h.shadowRoot;
    const rect = h.getBoundingClientRect();
    return {
      collapsed: sr.querySelector('.ld-root').classList.contains('ld-collapsed'),
      chevron: sr.querySelector('.ld-chevron').title,
      version: sr.querySelector('.ld-version').textContent,
      releases: sr.querySelector('.ld-release-link').textContent,
      left: parseFloat(h.style.left),
      top: parseFloat(h.style.top),
      expectedLeft: Math.max(8, document.documentElement.clientWidth - rect.width - 12)
    };
  })()`);
  check('floating bar starts collapsed by default', defaultState.collapsed && defaultState.chevron === 'Expand', JSON.stringify(defaultState));
  check('missing per-site entry starts at the default top-right position, ignoring legacy bar',
    Math.abs(defaultState.left - defaultState.expectedLeft) <= 2 && defaultState.top === 12 && defaultState.left !== 60,
    JSON.stringify(defaultState));
  check('bar panel footer shows manifest version v' + EXPECTED_VERSION, defaultState.version === 'v' + EXPECTED_VERSION, JSON.stringify(defaultState));
  check('bar panel footer has Releases button', defaultState.releases === 'Releases', JSON.stringify(defaultState));

  const barBeforeGear = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    const r = h.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  })()`);
  const savedBeforeGear = await evalIn(results, `chrome.storage.local.get('lemondash.state.v1').then(r => r['lemondash.state.v1'].barBySite['127.0.0.1'] || null)`);

  await page.send('Page.bringToFront');
  await evalIn(page, `document.getElementById('lemondash-host').shadowRoot.querySelector('.ld-gear').click()`);
  await waitFor(() => evalIn(page, `(() => {
    const sr = document.getElementById('lemondash-host').shadowRoot;
    return !sr.querySelector('.ld-panel').hidden && sr.querySelectorAll('.ld-mgmt-row').length === 5;
  })()`), 5000, 150);
  const panelInfo = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    const sr = h.shadowRoot;
    const panel = sr.querySelector('.ld-panel');
    const meta = sr.querySelector('.ld-panel-meta');
    const pr = panel.getBoundingClientRect();
    const mr = meta.getBoundingClientRect();
    const hr = h.getBoundingClientRect();
    return {
      open: !panel.hidden,
      pr: { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom, width: pr.width },
      mr: { left: mr.left, right: mr.right, width: mr.width },
      host: { left: hr.left, top: hr.top, width: hr.width, height: hr.height },
      panelPosition: getComputedStyle(panel).position,
      vw: document.documentElement.clientWidth,
      vh: document.documentElement.clientHeight,
      versionVisible: sr.querySelector('.ld-version').getBoundingClientRect().width > 0,
      releaseVisible: sr.querySelector('.ld-release-link').getBoundingClientRect().width > 0,
      syncVisible: sr.querySelector('.ld-sync-file').getBoundingClientRect().width > 0,
      order: [...sr.querySelectorAll('.ld-addr-input')].map(i => i.value)
    };
  })()`);
  const savedWhileGearOpen = await evalIn(results, `chrome.storage.local.get('lemondash.state.v1').then(r => r['lemondash.state.v1'].barBySite['127.0.0.1'] || null)`);
  check('bar gear opens panel as an overlay with footer controls visible',
    panelInfo.open && panelInfo.versionVisible && panelInfo.releaseVisible && panelInfo.syncVisible &&
    panelInfo.panelPosition === 'absolute' &&
    panelInfo.pr.left >= 0 && panelInfo.pr.right <= panelInfo.vw + 1 &&
    panelInfo.pr.top >= 0 && panelInfo.pr.bottom <= panelInfo.vh + 1 &&
    panelInfo.mr.right <= panelInfo.pr.right + 1,
    JSON.stringify(panelInfo));
  check('opening the gear leaves the collapsed bar and its saved position untouched',
    JSON.stringify(panelInfo.host) === JSON.stringify(barBeforeGear) && savedBeforeGear === null && savedWhileGearOpen === null,
    JSON.stringify({ barBeforeGear, host: panelInfo.host, savedBeforeGear, savedWhileGearOpen }));
  check('bar panel rows sorted Manga -> Anime -> Novel, A-Z inside type',
    JSON.stringify(panelInfo.order) === JSON.stringify(expectedUrls), JSON.stringify(panelInfo.order));
  const barFavicon = await waitFor(async () => {
    const v = await evalIn(page, `(() => {
      const sr = document.getElementById('lemondash-host').shadowRoot;
      const row = sr.querySelector('.ld-mgmt-row[data-site-id="local"]');
      const img = row && row.querySelector('.ld-open-site img');
      return img && img.src.indexOf('data:image/png;base64,') === 0 && img.naturalWidth > 0 ? img.src.slice(0, 40) : null;
    })()`);
    return v || null;
  }, 10000, 200);
  check('bar settings row resolves declared favicon path via worker', !!barFavicon, String(barFavicon));

  await evalIn(page, `document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }))`);
  await sleep(200);
  const closedState = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    const sr = h.shadowRoot;
    const r = h.getBoundingClientRect();
    return {
      hidden: sr.querySelector('.ld-panel').hidden,
      collapsed: sr.querySelector('.ld-root').classList.contains('ld-collapsed'),
      host: { left: r.left, top: r.top, width: r.width, height: r.height }
    };
  })()`);
  const savedAfterGearClose = await evalIn(results, `chrome.storage.local.get('lemondash.state.v1').then(r => r['lemondash.state.v1'].barBySite['127.0.0.1'] || null)`);
  check('outside pointerdown closes bar panel without moving the collapsed pill',
    closedState.hidden && closedState.collapsed &&
    JSON.stringify(closedState.host) === JSON.stringify(barBeforeGear) && savedAfterGearClose === null,
    JSON.stringify({ closedState, barBeforeGear, savedAfterGearClose }));

  const grip = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    const r = h.shadowRoot.querySelector('.ld-drag').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: parseFloat(h.style.left), top: parseFloat(h.style.top) };
  })()`);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: grip.x, y: grip.y, button: 'left', buttons: 1, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: grip.x - 120, y: grip.y + 60, button: 'left', buttons: 1 });
  await sleep(150);
  const midDrag = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    return { left: parseFloat(h.style.left), top: parseFloat(h.style.top) };
  })()`);
  check('drag tracks pointer outside the bar (window pointermove)',
    Math.abs(midDrag.left - (grip.left - 120)) <= 2 && Math.abs(midDrag.top - (grip.top + 60)) <= 2,
    JSON.stringify({ grip, midDrag }));
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: grip.x - 120, y: grip.y + 60, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(350);
  const savedBar = await waitFor(async () => {
    const b = await evalIn(results, `chrome.storage.local.get('lemondash.state.v1').then(r => r['lemondash.state.v1'].barBySite['127.0.0.1'])`);
    return b && typeof b.x === 'number' ? b : null;
  }, 3000, 150);
  check('drag release persists per-site position in barBySite',
    savedBar && Math.abs(savedBar.x - midDrag.left) <= 1 && Math.abs(savedBar.y - midDrag.top) <= 1 && savedBar.collapsed === true,
    JSON.stringify({ savedBar, midDrag }));

  // Gear on a collapsed bar near the bottom edge: the overlay flips above the
  // bar, and neither opening nor closing it moves the bar or rewrites state.
  const lowGrip = await evalIn(page, `(() => {
    const sr = document.getElementById('lemondash-host').shadowRoot;
    const r = sr.querySelector('.ld-drag').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, vh: document.documentElement.clientHeight };
  })()`);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: lowGrip.x, y: lowGrip.y, button: 'left', buttons: 1, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lowGrip.x, y: lowGrip.vh - 8, button: 'left', buttons: 1 });
  await sleep(100);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: lowGrip.x, y: lowGrip.vh - 8, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(350);
  const lowBar = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    const r = h.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  })()`);
  const lowSaved = await waitFor(async () => {
    const b = await evalIn(results, `chrome.storage.local.get('lemondash.state.v1').then(r => r['lemondash.state.v1'].barBySite['127.0.0.1'])`);
    return b && Math.abs(b.y - lowBar.top) <= 1 ? b : null;
  }, 3000, 150);
  check('dragging near the bottom edge saves the bar there', !!lowSaved, JSON.stringify({ lowBar, lowSaved }));
  await evalIn(page, `document.getElementById('lemondash-host').shadowRoot.querySelector('.ld-gear').click()`);
  await sleep(250);
  const lowOpen = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    const sr = h.shadowRoot;
    const panel = sr.querySelector('.ld-panel');
    const pr = panel.getBoundingClientRect();
    const hr = h.getBoundingClientRect();
    return {
      open: !panel.hidden,
      panel: { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom },
      host: { left: hr.left, top: hr.top, width: hr.width, height: hr.height },
      vw: document.documentElement.clientWidth,
      vh: document.documentElement.clientHeight
    };
  })()`);
  const lowSavedOpen = await evalIn(results, `chrome.storage.local.get('lemondash.state.v1').then(r => r['lemondash.state.v1'].barBySite['127.0.0.1'])`);
  check('gear near the bottom opens above the bar without moving it or rewriting state',
    lowOpen.open && lowOpen.panel.left >= 0 && lowOpen.panel.right <= lowOpen.vw + 1 &&
    lowOpen.panel.top >= 0 && lowOpen.panel.bottom <= lowOpen.vh + 1 &&
    lowOpen.panel.bottom <= lowOpen.host.top + 1 &&
    JSON.stringify(lowOpen.host) === JSON.stringify(lowBar) &&
    JSON.stringify(lowSavedOpen) === JSON.stringify(lowSaved),
    JSON.stringify({ lowOpen, lowBar, lowSaved, lowSavedOpen }));
  await evalIn(page, `document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }))`);
  await sleep(250);
  const lowClosed = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    const sr = h.shadowRoot;
    const r = h.getBoundingClientRect();
    return {
      hidden: sr.querySelector('.ld-panel').hidden,
      host: { left: r.left, top: r.top, width: r.width, height: r.height }
    };
  })()`);
  const lowSavedClosed = await evalIn(results, `chrome.storage.local.get('lemondash.state.v1').then(r => r['lemondash.state.v1'].barBySite['127.0.0.1'])`);
  check('closing the gear near the bottom leaves the bar and its saved position untouched',
    lowClosed.hidden &&
    JSON.stringify(lowClosed.host) === JSON.stringify(lowBar) &&
    JSON.stringify(lowSavedClosed) === JSON.stringify(lowSaved),
    JSON.stringify({ lowClosed, lowBar, lowSaved, lowSavedClosed }));

  // Expand and reload: explicit expanded state persists across reloads.
  await evalIn(page, `document.getElementById('lemondash-host').shadowRoot.querySelector('.ld-chevron').click()`);
  await sleep(300);
  const expandedInfo = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    const sr = h.shadowRoot;
    return {
      collapsed: sr.querySelector('.ld-root').classList.contains('ld-collapsed'),
      left: parseFloat(h.style.left),
      top: parseFloat(h.style.top)
    };
  })()`);
  check('chevron expands the collapsed bar', expandedInfo.collapsed === false, JSON.stringify(expandedInfo));
  await waitFor(async () => {
    const b = await evalIn(results, `chrome.storage.local.get('lemondash.state.v1').then(r => r['lemondash.state.v1'].barBySite['127.0.0.1'])`);
    return b && b.collapsed === false ? b : null;
  }, 3000, 150);
  await page.send('Page.reload');
  await sleep(400);
  await waitReady(page);
  await waitFor(() => evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    return !!(h && h.shadowRoot && h.style.display !== 'none');
  })()`), 15000, 200);
  await page.send('Page.bringToFront');
  const afterReload = await evalIn(page, `(() => {
    const h = document.getElementById('lemondash-host');
    const sr = h.shadowRoot;
    return {
      collapsed: sr.querySelector('.ld-root').classList.contains('ld-collapsed'),
      left: parseFloat(h.style.left),
      top: parseFloat(h.style.top)
    };
  })()`);
  check('explicit expanded state and position survive reload',
    afterReload.collapsed === false && Math.abs(afterReload.left - expandedInfo.left) <= 2 && Math.abs(afterReload.top - expandedInfo.top) <= 2,
    JSON.stringify({ afterReload, expandedInfo }));

  // Dropdown uses the same sorted order.
  await evalIn(page, `document.getElementById('lemondash-host').shadowRoot.querySelector('.ld-input').focus()`);
  await sleep(300);
  const dropdownInfo = await evalIn(page, `(() => {
    const sr = document.getElementById('lemondash-host').shadowRoot;
    return {
      hidden: sr.querySelector('.ld-dropdown').hidden,
      names: [...sr.querySelectorAll('.ld-site-row .ld-site-name')].map(e => e.textContent)
    };
  })()`);
  const expectedLabels = ['127.0.0.1', 'zeta.test', 'alpha.test', 'naruto.test', 'novel-b.test'];
  check('bar dropdown lists saved sites in sorted order',
    JSON.stringify(dropdownInfo.names) === JSON.stringify(expectedLabels), JSON.stringify(dropdownInfo));

  // --- two-way JSON sync file via the offscreen engine --------------------
  const syncPage = await targetFor('chrome-extension://' + extId + '/sync/sync.html');
  await waitReady(syncPage);
  const syncIntro = await evalIn(syncPage, `({
    unlinkedVisible: !document.getElementById('unlinkedCard').hidden,
    linkedHidden: document.getElementById('linkedCard').hidden,
    hasSavePicker: typeof window.showSaveFilePicker === 'function',
    hasOpenPicker: typeof window.showOpenFilePicker === 'function',
    exportLabel: document.getElementById('exportBtn').textContent,
    openLabel: document.getElementById('openBtn').textContent
  })`);
  check('sync page starts unlinked with export and open pickers',
    syncIntro.unlinkedVisible && syncIntro.linkedHidden && syncIntro.hasSavePicker && syncIntro.hasOpenPicker &&
    /Export/.test(syncIntro.exportLabel) && /Open JSON/.test(syncIntro.openLabel),
    JSON.stringify(syncIntro));

  const seededSync = await evalIn(syncPage, `(async () => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('lemondash-test.json', { create: true });
    const state = await LemonDashStore.load();
    const text = LemonDashSync.serializeState(state, '2026-12-30T00:00:00.000Z');
    const w = await handle.createWritable();
    await w.write(text);
    await w.close();
    await LemonDashSyncFileStore.setHandle(handle);
    await LemonDashSyncFileStore.setLastKnownText(text);
    await LemonDashSyncFileStore.setStatus({ linked: true, fileName: 'lemondash-test.json', state: 'syncing', error: '', lastSyncedAt: '' });
    const reply = await chrome.runtime.sendMessage({ type: 'ld-sync-restart' });
    return { reply };
  })()`);
  check('sync engine restarts for a linked handle', seededSync.reply && seededSync.reply.ok === true, JSON.stringify(seededSync));
  await waitFor(async () => {
    const s = await evalIn(syncPage, `chrome.storage.local.get('lemondash.sync.v1').then(r => r['lemondash.sync.v1'])`);
    return s && s.state === 'synced' ? s : null;
  }, 10000, 200);
  const syncedUi = await evalIn(syncPage, `(async () => ({
    unlinkedHidden: document.getElementById('unlinkedCard').hidden,
    linkedVisible: !document.getElementById('linkedCard').hidden,
    fileName: document.getElementById('fileName').textContent,
    stateText: document.getElementById('syncState').textContent,
    contexts: await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })
  }))()`);
  check('sync page shows linked file and synced status',
    syncedUi.unlinkedHidden && syncedUi.linkedVisible && syncedUi.fileName === 'lemondash-test.json' && /Synced/.test(syncedUi.stateText),
    JSON.stringify(syncedUi));
  check('offscreen sync engine document is running', Array.isArray(syncedUi.contexts) && syncedUi.contexts.length === 1, JSON.stringify(syncedUi.contexts));

  const readSyncFile = `(async () => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('lemondash-test.json');
    const file = await handle.getFile();
    return file.text();
  })()`;
  const writeSyncFile = (text) => `(async () => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('lemondash-test.json');
    const w = await handle.createWritable();
    await w.write(${JSON.stringify(text)});
    await w.close();
    return true;
  })()`;

  // Local change -> file updated automatically.
  await evalIn(syncPage, `(async () => {
    await LemonDashStore.update(function (state) {
      state.sites.push({ id: 'sync-local', url: 'https://local-sync.test/', type: 'novel' });
    });
    return true;
  })()`);
  const localPushed = await waitFor(async () => {
    const text = await evalIn(syncPage, readSyncFile);
    return text.includes('local-sync.test') ? text : null;
  }, 10000, 250);
  const pushedRaw = JSON.parse(localPushed);
  check('local change is written into the linked JSON file', pushedRaw.sites.some(s => s.url === 'https://local-sync.test/' && s.type === 'novel'), JSON.stringify(pushedRaw.sites));

  // External edit -> local state updated automatically.
  await evalIn(syncPage, `(async () => {
    const state = await LemonDashStore.load();
    state.sites.push({ id: 'sync-ext', url: 'https://external-sync.test/', type: 'anime' });
    const text = LemonDashSync.serializeState(state, '2026-12-30T00:01:00.000Z');
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('lemondash-test.json');
    const w = await handle.createWritable();
    await w.write(text);
    await w.close();
    return true;
  })()`);
  const externalApplied = await waitFor(async () => {
    const state = await evalIn(syncPage, `LemonDashStore.load()`);
    return state.sites.some(s => s.url === 'https://external-sync.test/') ? state : null;
  }, 10000, 250);
  check('external edit to the JSON file updates local saved sites',
    externalApplied.sites.some(s => s.url === 'https://external-sync.test/' && s.type === 'anime'),
    JSON.stringify(externalApplied.sites));

  // Invalid JSON is reported and leaves local data alone.
  await evalIn(syncPage, writeSyncFile('{ not valid json'));
  const errorStatus = await waitFor(async () => {
    const s = await evalIn(syncPage, `chrome.storage.local.get('lemondash.sync.v1').then(r => r['lemondash.sync.v1'])`);
    return s && s.state === 'error' ? s : null;
  }, 10000, 250);
  let errorUi;
  try {
    errorUi = await waitFor(async () => {
      const ui = await evalIn(syncPage, `({
        stateText: document.getElementById('syncState').textContent,
        errorHidden: document.getElementById('syncError').hidden,
        errorText: document.getElementById('syncError').textContent
      })`);
      return ui.errorHidden === false && /not valid JSON/.test(ui.errorText) ? ui : null;
    }, 5000, 100);
  } catch (e) {
    errorUi = await evalIn(syncPage, `({
      stateText: document.getElementById('syncState').textContent,
      errorHidden: document.getElementById('syncError').hidden,
      errorText: document.getElementById('syncError').textContent
    })`);
  }
  const afterInvalid = await evalIn(syncPage, `LemonDashStore.load()`);
  check('invalid JSON shows an error without clearing local data',
    /not valid JSON/.test(errorStatus.error) && /not valid JSON/.test(errorUi.errorText) &&
    errorUi.errorHidden === false && afterInvalid.sites.some(s => s.url === 'https://external-sync.test/'),
    JSON.stringify({ errorStatus, errorUi }));
  check('sync page announces the invalid file', /Needs attention/.test(errorUi.stateText), JSON.stringify(errorUi));

  // Fixing the file recovers and applies the new content.
  await evalIn(syncPage, `(async () => {
    const state = await LemonDashStore.load();
    state.sites.push({ id: 'sync-recovered', url: 'https://recovered-sync.test/', type: 'novel' });
    const text = LemonDashSync.serializeState(state, '2026-12-30T00:02:00.000Z');
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('lemondash-test.json');
    const w = await handle.createWritable();
    await w.write(text);
    await w.close();
    return true;
  })()`);
  const recovered = await waitFor(async () => {
    const state = await evalIn(syncPage, `LemonDashStore.load()`);
    const status = await evalIn(syncPage, `chrome.storage.local.get('lemondash.sync.v1').then(r => r['lemondash.sync.v1'])`);
    return state.sites.some(s => s.url === 'https://recovered-sync.test/') && status.state === 'synced' ? { state, status } : null;
  }, 10000, 250);
  check('fixing the JSON file resumes two-way sync',
    recovered.state.sites.some(s => s.url === 'https://recovered-sync.test/' && s.type === 'novel') && recovered.status.state === 'synced',
    JSON.stringify(recovered.status));

  // Sync now stays responsive and Stop unlinks + closes the offscreen engine.
  await evalIn(syncPage, `document.getElementById('syncNowBtn').click()`);
  await sleep(600);
  const afterSyncNow = await evalIn(syncPage, `chrome.storage.local.get('lemondash.sync.v1').then(r => r['lemondash.sync.v1'])`);
  check('Sync now leaves the file synced', afterSyncNow.state === 'synced', JSON.stringify(afterSyncNow));

  await evalIn(syncPage, `document.getElementById('stopBtn').click()`);
  await waitFor(async () => {
    const linked = await evalIn(syncPage, `(async () => (await LemonDashSyncFileStore.getHandle()) === null)()`);
    return linked;
  }, 5000, 150);
  await waitFor(async () => {
    const count = await evalIn(syncPage, `chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }).then(c => c.length)`);
    return count === 0;
  }, 5000, 150);
  let stoppedUi;
  try {
    stoppedUi = await waitFor(async () => {
      const ui = await evalIn(syncPage, `(async () => ({
        unlinkedVisible: !document.getElementById('unlinkedCard').hidden,
        linkedHidden: document.getElementById('linkedCard').hidden,
        handleGone: (await LemonDashSyncFileStore.getHandle()) === null
      }))()`);
      return ui.unlinkedVisible && ui.linkedHidden ? ui : null;
    }, 5000, 100);
  } catch (e) {
    stoppedUi = await evalIn(syncPage, `(async () => ({
      unlinkedVisible: !document.getElementById('unlinkedCard').hidden,
      linkedHidden: document.getElementById('linkedCard').hidden,
      handleGone: (await LemonDashSyncFileStore.getHandle()) === null
    }))()`);
  }
  check('Stop syncing unlinks the file, restores the unlinked view and closes the engine',
    stoppedUi.unlinkedVisible && stoppedUi.linkedHidden && stoppedUi.handleGone, JSON.stringify(stoppedUi));

  // The settings-panel entry point reuses the single sync tab.
  const openSync = await evalIn(results, `(async () => {
    await chrome.runtime.sendMessage({ type: 'ld-open-sync' });
    await new Promise(r => setTimeout(r, 300));
    const tabs = (await chrome.tabs.query({})).filter(t => t.url && t.url.includes('/sync/sync.html'));
    return { count: tabs.length };
  })()`);
  check('Sync file entry point keeps exactly one sync tab open', openSync.count === 1, JSON.stringify(openSync));
} catch (err) {
  failures.push('script: ' + (err && err.stack || err));
  console.log('FAIL script: ' + (err && err.stack || err));
} finally {
  try {
    const v = await fetch('http://127.0.0.1:' + DBG_PORT + '/json/version').then(r => r.json());
    const b = await connect(v.webSocketDebuggerUrl);
    await b.send('Browser.close');
  } catch (e) {
    try { edge.kill(); } catch (e2) {}
  }
  await sleep(700);
  try { edge.kill(); } catch (e) {}
  server.close();
  recycleDir(PROFILE);
}

console.log('\n' + (failures.length ? failures.length + ' FAILURE(S), ' + passed + ' passed' : 'E2E ALL PASS (' + passed + ' checks)'));
process.exit(failures.length ? 1 : 0);
