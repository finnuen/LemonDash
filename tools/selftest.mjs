// LemonDash - dependency-free self-test.
// Runs the pure shared logic (storage, ghost title, search discovery) against
// plain fixtures plus a few static invariants over the extension tree, so a
// change can be checked in a second without a browser:
//
//   node tools\selftest.mjs
//
// Browser-only behavior (Shadow DOM, panels, live-tab search) still needs an
// Edge/CDP check against build/LemonDash.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ext = join(root, 'extension');

const Store = require(join(ext, 'shared/storage.js'));
const Sync = require(join(ext, 'shared/sync_schema.js'));
const Title = require(join(ext, 'shared/title_detect.js'));
const Discovery = require(join(ext, 'shared/search_discovery.js'));

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('ok   ' + name);
  } catch (err) {
    failures.push({ name, err });
    console.log('FAIL ' + name + '  (' + (err && err.message ? err.message : err) + ')');
  }
}

// --- storage -----------------------------------------------------------------

test('normalizeUrl adds https, strips hash, rejects empty', () => {
  assert.equal(Store.normalizeUrl('your.site'), 'https://your.site/');
  assert.equal(Store.normalizeUrl('  https://www.your.site/path#frag  '), 'https://www.your.site/path');
  assert.equal(Store.normalizeUrl(''), null);
  assert.equal(Store.normalizeUrl('https://'), null);
});

test('siteLabel is host (www stripped) plus non-root path', () => {
  assert.equal(Store.siteLabel('https://www.your.site/'), 'your.site');
  assert.equal(Store.siteLabel('https://www.your.site/path/'), 'your.site/path');
  assert.equal(Store.siteLabel('https://your.site/a/b'), 'your.site/a/b');
});

test('normalizeSite drops name and defaults type to manga', () => {
  const site = Store.normalizeSite({ id: 's1', name: 'Old', url: 'your.site', type: 'anime' });
  assert.equal(site.url, 'https://your.site/');
  assert.equal(site.type, 'anime');
  assert.equal(Object.prototype.hasOwnProperty.call(site, 'name'), false);
  const fallback = Store.normalizeSite({ id: 's2', url: 'other.site', type: 'bogus' });
  assert.equal(fallback.type, 'manga');
  assert.equal(Store.normalizeSite(null), null);
  assert.equal(Store.normalizeSite({ url: 'https://' }), null);
});

test('normalizePattern accepts domains, wildcards, URLs and localhost', () => {
  assert.equal(Store.normalizePattern('your.site'), 'your.site');
  assert.equal(Store.normalizePattern('www.your.site'), 'your.site');
  assert.equal(Store.normalizePattern('*.www.your.site'), '*.your.site');
  assert.equal(Store.normalizePattern('https://www.your.site/path'), 'your.site');
  assert.equal(Store.normalizePattern('*'), '*');
  assert.equal(Store.normalizePattern('localhost'), 'localhost');
  assert.equal(Store.normalizePattern('foo'), null);
  assert.equal(Store.normalizePattern('bad host'), null);
  assert.equal(Store.normalizePattern(''), null);
});

test('hostMatches ignores leading www on both sides', () => {
  assert.equal(Store.hostMatches('your.site', 'your.site'), true);
  assert.equal(Store.hostMatches('your.site', 'www.your.site'), true);
  assert.equal(Store.hostMatches('www.your.site', 'www.your.site'), true);
  assert.equal(Store.hostMatches('*.your.site', 'your.site'), true);
  assert.equal(Store.hostMatches('*.your.site', 'www.your.site'), true);
  assert.equal(Store.hostMatches('*.your.site', 'a.b.your.site'), true);
  assert.equal(Store.hostMatches('*.your.site', 'notyour.site'), false);
  assert.equal(Store.hostMatches('*', 'anything.test'), true);
  assert.equal(Store.hostMatches('your.site', 'other.site'), false);
  assert.equal(Store.hostMatches('', 'your.site'), false);
});

test('matchesAppearOn: empty list means everywhere', () => {
  assert.equal(Store.matchesAppearOn([], 'anything.test'), true);
  assert.equal(Store.matchesAppearOn(null, 'anything.test'), true);
  assert.equal(Store.matchesAppearOn(['your.site'], 'www.your.site'), true);
  assert.equal(Store.matchesAppearOn(['your.site'], 'other.site'), false);
});

test('hostKey lowercases and strips www', () => {
  assert.equal(Store.hostKey('WWW.Example.COM'), 'example.com');
  assert.equal(Store.hostKey('example.com'), 'example.com');
  assert.equal(Store.hostKey(''), '');
});

test('defaults and missing per-site bar start collapsed at the default position', () => {
  assert.equal(Store.defaults().bar.collapsed, true);
  assert.deepEqual(Store.normalizeBar(null), { collapsed: true, x: null, y: null });
  assert.deepEqual(Store.normalizeBar({ x: 5 }), { collapsed: true, x: 5, y: null });
  assert.deepEqual(Store.normalizeBar({ collapsed: false, x: 5, y: 6 }), { collapsed: false, x: 5, y: 6 });
  assert.deepEqual(Store.barForSite(Store.normalizeState({}), 'new.test'), { collapsed: true, x: null, y: null });
  // The legacy global bar never leaks onto a host with no barBySite entry.
  assert.deepEqual(
    Store.barForSite(Store.normalizeState({ bar: { collapsed: false, x: 40, y: 50 } }), 'new.test'),
    { collapsed: true, x: null, y: null }
  );
});

test('sortSites orders Manga, Anime, Novel then A-Z by label', () => {
  const sites = [
    { id: 'n1', url: 'https://novel-b.site/', type: 'novel' },
    { id: 'm2', url: 'https://zeta.site/', type: 'manga' },
    { id: 'a2', url: 'https://naruto.site/', type: 'anime' },
    { id: 'm1', url: 'https://alpha.site/', type: 'manga' },
    { id: 'a1', url: 'https://bleach.site/', type: 'anime' },
    { id: 'n2', url: 'https://novel-a.site/', type: 'novel' }
  ];
  assert.deepEqual(Store.sortSites(sites).map(s => s.id), ['m1', 'm2', 'a1', 'a2', 'n2', 'n1']);
  const state = Store.normalizeState({ sites });
  assert.deepEqual(state.sites.map(s => s.id), ['m1', 'm2', 'a1', 'a2', 'n2', 'n1']);
  assert.deepEqual(Store.sortSites(null), []);
});

test('normalizeState loads legacy bar and per-site barBySite overrides', () => {
  const legacy = Store.normalizeState({
    sites: [{ id: 's1', url: 'example.com', type: 'novel' }],
    appearOn: ['www.example.org'],
    bar: { collapsed: true, x: '120', y: null }
  });
  assert.deepEqual(legacy.appearOn, ['example.org']);
  assert.deepEqual(legacy.bar, { collapsed: true, x: 120, y: null });
  // No per-site entry for example.com: start collapsed at the default spot.
  assert.deepEqual(Store.barForSite(legacy, 'www.example.com'), { collapsed: true, x: null, y: null });

  const next = Store.normalizeState({
    bar: { collapsed: false, x: 99, y: 99 },
    barBySite: {
      'WWW.Example.com': { collapsed: true, x: 50, y: 70 },
      'other.test': { collapsed: false, x: 5, y: 6 }
    }
  });
  assert.deepEqual(Store.barForSite(next, 'example.com'), { collapsed: true, x: 50, y: 70 });
  assert.deepEqual(Store.barForSite(next, 'www.example.com'), { collapsed: true, x: 50, y: 70 });
  assert.deepEqual(Store.barForSite(next, 'other.test'), { collapsed: false, x: 5, y: 6 });
  assert.deepEqual(Store.barForSite(next, 'new.site'), { collapsed: true, x: null, y: null });
  assert.deepEqual(Store.normalizeBarBySite(null), {});
  assert.deepEqual(Store.normalizeBarBySite({ '': { collapsed: true } }), {});
});

// --- sync-file schema --------------------------------------------------------

test('sync schema round-trips the whole state with metadata and sorted sites', () => {
  const state = Store.normalizeState({
    sites: [
      { id: 'n1', url: 'https://novel-b.test/', type: 'novel' },
      { id: 'm2', url: 'https://zeta.test/', type: 'manga' },
      { id: 'a1', url: 'https://alpha.test/', type: 'anime' }
    ],
    appearOn: ['your.site'],
    barBySite: { 'your.site': { collapsed: false, x: 30, y: 40 } }
  });
  const text = Sync.serializeState(state, '2026-12-30T12:00:00.000Z');
  assert.ok(text.endsWith('\n'));
  const raw = JSON.parse(text);
  assert.equal(raw.app, 'LemonDash');
  assert.equal(raw.format, 1);
  assert.equal(raw.updatedAt, '2026-12-30T12:00:00.000Z');
  assert.deepEqual(raw.sites.map(s => s.id), ['m2', 'a1', 'n1']);
  assert.deepEqual(raw.appearOn, ['your.site']);
  assert.deepEqual(raw.barBySite['your.site'], { collapsed: false, x: 30, y: 40 });
  const parsed = Sync.parseState(text);
  assert.equal(parsed.ok, true);
  assert.equal(Sync.sameState(parsed.state, state), true);
});

test('sync schema accepts a bare hand-written state object and normalizes it', () => {
  const parsed = Sync.parseState('{"sites":[{"url":"www.your.site","type":"novel"}],"appearOn":["www.Your.Site"]}');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.state.sites.length, 1);
  assert.equal(parsed.state.sites[0].url, 'https://www.your.site/');
  assert.equal(parsed.state.sites[0].type, 'novel');
  assert.deepEqual(parsed.state.appearOn, ['your.site']);
  assert.equal(parsed.state.sites[0].id.length > 0, true);
  assert.equal(Sync.sameState({ sites: [{ id: 'x', url: 'https://a.test/', type: 'manga' }] },
    { sites: [{ id: 'x', url: 'https://a.test/', type: 'manga' }], appearOn: [] }), true);
  assert.equal(Sync.sameState({ sites: [{ url: 'https://a.test/', type: 'manga' }] },
    { sites: [{ url: 'https://a.test/', type: 'anime' }] }), false);
});

test('sync schema rejects broken JSON and wrong shapes instead of clearing state', () => {
  for (const bad of ['', '   ', '{bad', '[]', '"text"', '{}', '{"app":"LemonDash"}',
    '{"sites":{}}', '{"appearOn":"x"}', '{"bar":[]}', '{"barBySite":[]}']) {
    const parsed = Sync.parseState(bad);
    assert.equal(parsed.ok, false, JSON.stringify(bad));
    assert.ok(parsed.error && parsed.error.length > 0);
  }
  assert.equal(Sync.parseState('\uFEFF{"sites":[]}').ok, true);
});

// --- ghost title -------------------------------------------------------------

test('chooseGhostTitle rejects branded/generic homepage candidates', () => {
  const picked = Title.chooseGhostTitle({
    siteName: 'YourSite',
    hostname: 'yoursite.com',
    jsonLd: [],
    breadcrumbLast: '',
    ogTitle: 'YourSite',
    twitterTitle: '',
    h1s: [{ text: 'YourSite', inChrome: false }],
    urlQuery: '',
    docTitle: 'YourSite - Read Manga Online Free'
  });
  assert.equal(picked, null);
  assert.equal(Title.chooseGhostTitle({ docTitle: 'Search Results for naruto' }), null);
  assert.equal(Title.chooseGhostTitle({ docTitle: '' }), null);
});

test('chooseGhostTitle prefers a JSON-LD entity name over other candidates', () => {
  const picked = Title.chooseGhostTitle({
    siteName: 'Brand',
    hostname: 'brand.com',
    jsonLd: [
      { type: 'WebSite', name: 'Brand' },
      { type: 'ComicSeries', name: 'Chainsaw Man' }
    ],
    breadcrumbLast: 'Breadcrumb',
    ogTitle: 'Other',
    twitterTitle: 'Other',
    h1s: [{ text: 'Other H1', inChrome: false }],
    docTitle: 'Other Title'
  });
  assert.equal(picked, 'Chainsaw Man');
});

test('chooseGhostTitle falls back to breadcrumb, then cleaned og/h1', () => {
  assert.equal(
    Title.chooseGhostTitle({
      siteName: 'Brand',
      hostname: 'brand.com',
      jsonLd: [],
      breadcrumbLast: 'One Piece',
      ogTitle: 'Brand - One Piece'
    }),
    'One Piece'
  );
  assert.equal(
    Title.chooseGhostTitle({
      siteName: 'Brand',
      hostname: 'brand.com',
      jsonLd: [],
      ogTitle: 'Naruto | Manga | Brand',
      h1s: []
    }),
    'Naruto'
  );
});

test('cleanSuffixed strips title tails without harming plain titles', () => {
  assert.equal(Title.cleanSuffixed('Some Title | Category | Brand', ['brand']), 'Some Title');
  assert.equal(Title.cleanSuffixed('Some Title - Brand', ['brand']), 'Some Title');
  assert.equal(Title.cleanSuffixed('Some Title - Other', ['brand']), 'Some Title - Other');
  assert.equal(Title.cleanSuffixed('Some Title', ['brand']), 'Some Title');
});

// --- search discovery --------------------------------------------------------

test('findSearchField scores search fields, rejects blocked ones, falls back to lone field', () => {
  const search = { name: 'q', type: 'text', placeholder: 'Search titles', formAction: '/search', formMethod: 'get', hasForm: true };
  const newsletter = { name: 'email', type: 'email', placeholder: 'Newsletter signup' };
  assert.equal(Discovery.findSearchField([newsletter, search]), search);
  assert.equal(Discovery.findSearchField([{ type: 'text', name: 'comment', placeholder: 'Comment' }]), null);
  const lone = { type: 'text', name: 'title' };
  assert.equal(Discovery.findSearchField([lone]), lone);
  assert.equal(Discovery.findSearchField([{ type: 'text', name: 'a' }, { type: 'text', name: 'b' }]), null);
  assert.equal(Discovery.findSearchField([{ type: 'search', name: 's' }]).name, 's');
});

test('buildSearchUrl builds GET URLs relative to the final page URL with hidden fields', () => {
  const field = { name: 'q', formAction: '/search', formMethod: 'get' };
  const url = new URL(Discovery.buildSearchUrl(
    'https://your.site/en/sub/',
    field,
    [{ name: 'token', value: 'abc' }, { name: 'q', value: 'ignored' }],
    'naruto'
  ));
  assert.equal(url.origin + url.pathname, 'https://your.site/search');
  assert.equal(url.searchParams.get('token'), 'abc');
  assert.equal(url.searchParams.get('q'), 'naruto');

  const emptyAction = new URL(Discovery.buildSearchUrl(
    'https://your.site/redirected/home/',
    { name: 'q', formAction: '', formMethod: 'get' },
    [],
    'one piece'
  ));
  assert.equal(emptyAction.pathname, '/redirected/home/');
  assert.equal(emptyAction.searchParams.get('q'), 'one piece');

  assert.equal(Discovery.buildSearchUrl('https://your.site/', { name: 'q', formMethod: 'post' }, [], 'x'), null);
  assert.equal(Discovery.buildSearchUrl('https://your.site/', { name: '', formMethod: 'get', formAction: '' }, [], 'x'), null);
  const unnamed = new URL(Discovery.buildSearchUrl(
    'https://your.site/', { name: '', formMethod: 'get', formAction: '' }, [], 'x', 's'
  ));
  assert.equal(unnamed.searchParams.get('s'), 'x');
});

test('buildPostSearch builds form-encoded POST bodies', () => {
  const field = { name: 'search', formAction: '/find', formMethod: 'POST' };
  assert.equal(Discovery.isPostForm(field), true);
  assert.equal(Discovery.isPostForm({ formMethod: 'get' }), false);
  const post = Discovery.buildPostSearch(
    'https://your.site/', field, [{ name: 'csrf', value: 'zzz' }, { name: 'search', value: 'ignored' }], 'naruto'
  );
  assert.equal(post.url, 'https://your.site/find');
  assert.equal(post.body, 'csrf=zzz&search=naruto');
  assert.equal(post.param, 'search');
  const unnamed = Discovery.buildPostSearch(
    'https://your.site/', { name: '', formAction: '/find', formMethod: 'post' }, [], 'x', 'query'
  );
  assert.equal(unnamed.body, 'query=x');
});

test('paramCandidates orders observed link params first, then conventions', () => {
  const action = 'https://your.site/search';
  const links = [
    { href: 'https://your.site/search?keyword=abc' },
    { href: 'https://your.site/search?q=def' },
    { href: 'https://your.site/other?q=zzz' }
  ];
  assert.deepEqual(Discovery.paramCandidates(links, action), ['q', 'keyword', 'query', 'search', 's', 'k']);
  assert.deepEqual(Discovery.paramCandidates([], ''), []);
});

test('findSearchLinkParam picks a search-looking link and builds its URL', () => {
  const params = Discovery.findSearchLinkParam([
    { href: 'https://your.site/other?q=x' },
    { href: 'https://your.site/search?query=abc' }
  ]);
  assert.deepEqual(params, { base: 'https://your.site/search', param: 'query' });
  assert.equal(Discovery.buildLinkSearchUrl(params, 'one piece'), 'https://your.site/search?query=one+piece');
  assert.equal(Discovery.findSearchLinkParam([{ href: 'https://your.site/about' }]), null);
});

test('extractResults filters chrome/nav/chapters, merges covers and newest, keeps order', () => {
  const links = [
    { href: 'https://your.site/', text: 'Home', imgAlt: '', imgInside: false, image: '', cardText: '' },
    { href: 'https://your.site/search?q=naruto', text: 'Search', imgAlt: '', imgInside: false, image: '', cardText: '' },
    { href: 'https://your.site/home', text: 'Home', imgAlt: '', imgInside: false, image: '', cardText: '' },
    { href: 'https://your.site/manga/naruto', text: 'Naruto', imgAlt: '', imgInside: false, image: '', cardText: 'Naruto' },
    { href: 'https://your.site/manga/naruto', text: '', imgAlt: 'Cover for Naruto', imgInside: true, image: 'https://your.site/covers/naruto.jpg', cardText: 'TV 2002 220 Naruto' },
    { href: 'https://your.site/manga/chapter-12', text: 'Chapter 12', imgAlt: '', imgInside: false, image: '', cardText: '' },
    { href: 'https://other.site/manga/naruto', text: 'Naruto', imgAlt: '', imgInside: true, image: 'https://other.site/x.jpg', cardText: '' },
    { href: 'https://your.site/manga/one-piece', text: 'One Piece', imgAlt: '', imgInside: false, image: '', cardText: 'Ch. 1100' }
  ];
  const results = Discovery.extractResults(links, {
    baseUrl: 'https://your.site/',
    homeUrl: 'https://your.site/',
    searchUrl: 'https://your.site/search?q=naruto',
    query: 'naruto',
    stripParams: ['q'],
    type: 'anime'
  });
  assert.equal(results.length, 2);
  assert.equal(results[0].title, 'Naruto');
  assert.equal(results[0].url, 'https://your.site/manga/naruto');
  assert.equal(results[0].image, 'https://your.site/covers/naruto.jpg');
  assert.equal(results[0].newest, 'Eps 220');
  assert.equal(results[1].title, 'One Piece');
  assert.equal(results[1].newest, 'Ch. 1100');
});

test('extractResults borrows a cover image from a textless poster anchor', () => {
  const results = Discovery.extractResults([
    { href: 'https://your.site/title/abc', text: 'Some Title', imgAlt: '', imgInside: false, image: '', cardText: '' },
    { href: 'https://your.site/title/abc', text: '', imgAlt: '', imgInside: true, image: 'https://your.site/poster.jpg', cardText: '' }
  ], {
    baseUrl: 'https://your.site/',
    homeUrl: 'https://your.site/',
    searchUrl: 'https://your.site/search?q=some',
    query: 'some'
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].title, 'Some Title');
  assert.equal(results[0].image, 'https://your.site/poster.jpg');
});

test('parseNewest reads chapters/episodes and ignores years and ratings', () => {
  assert.equal(Discovery.parseNewest('Chapter 1147'), 'Ch. 1147');
  assert.equal(Discovery.parseNewest('Latest: Episode 20'), 'Eps 20');
  assert.equal(Discovery.parseNewest('Ch. 12 and Ch. 14.5'), 'Ch. 14.5');
  assert.equal(Discovery.parseNewest('TV 2002 220 Naruto', 'anime'), 'Eps 220');
  assert.equal(Discovery.parseNewest('Released 2023 rating 8.5'), '');
  assert.equal(Discovery.parseNewest('Latest: 7'), 'Ch. 7');
  assert.equal(Discovery.parseNewest('Latest: 7', 'anime'), 'Eps 7');
});

test('titleFromAlt extracts titles from cover alt text', () => {
  assert.equal(Discovery.titleFromAlt('Cover for Naruto'), 'Naruto');
  assert.equal(Discovery.titleFromAlt('Cover image for the manga called One Piece'), 'One Piece');
  assert.equal(Discovery.titleFromAlt('Cover of Solo Leveling'), 'Solo Leveling');
  assert.equal(Discovery.titleFromAlt('Cover'), '');
  assert.equal(Discovery.titleFromAlt(''), '');
});

test('singleResult cleans URL and resolves image against the final page', () => {
  const one = Discovery.singleResult('Naruto', 'https://your.site/manga/naruto#top', ['q'], '/covers/naruto.jpg');
  assert.deepEqual(one, [{
    title: 'Naruto',
    url: 'https://your.site/manga/naruto',
    image: 'https://your.site/covers/naruto.jpg',
    newest: ''
  }]);
  assert.deepEqual(Discovery.singleResult('', 'https://your.site/manga/naruto', [], ''), []);
});

// --- static invariants -------------------------------------------------------

const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));

test('manifest version is two digits and matches AGENTS.md', () => {
  assert.match(manifest.version, /^\d+\.\d+$/);
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.ok(agents.includes('currently `' + manifest.version + '`'), 'AGENTS.md version is out of sync');
});

test('manifest permissions stay minimal and referenced files exist', () => {
  assert.deepEqual([...manifest.permissions].sort(), ['offscreen', 'scripting', 'storage', 'tabs']);
  assert.deepEqual(manifest.host_permissions, ['<all_urls>']);
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.ok(existsSync(join(ext, manifest.background.service_worker)));
  for (const script of manifest.content_scripts[0].js) {
    assert.ok(existsSync(join(ext, script)), 'missing content script ' + script);
  }
  for (const icon of Object.values(manifest.icons)) {
    assert.ok(existsSync(join(ext, icon)), 'missing icon ' + icon);
  }
  for (const page of ['results/results.html', 'results/results.css', 'results/results.js',
    'shared/storage.js', 'shared/title_detect.js', 'shared/search_watch.js',
    'shared/sync_schema.js', 'shared/sync_file_store.js',
    'sync/sync.html', 'sync/sync.css', 'sync/sync.js',
    'offscreen/offscreen.html', 'offscreen/offscreen.js']) {
    assert.ok(existsSync(join(ext, page)), 'missing ' + page);
  }
  assert.ok(existsSync(join(root, 'tools/e2e.mjs')), 'missing tools/e2e.mjs');
});

test('version is read from the manifest in both settings panels', () => {
  const bar = readFileSync(join(ext, 'content/bar.js'), 'utf8');
  const results = readFileSync(join(ext, 'results/results.js'), 'utf8');
  assert.ok(bar.includes("chrome.runtime.getManifest().version"));
  assert.ok(results.includes("chrome.runtime.getManifest().version"));
  const files = ['content/bar.js', 'results/results.js', 'results/results.html', 'shared/storage.js',
    'shared/sync_schema.js', 'shared/sync_file_store.js', 'shared/search_discovery.js',
    'shared/title_detect.js', 'shared/search_watch.js', 'background.js',
    'sync/sync.html', 'sync/sync.js', 'offscreen/offscreen.html', 'offscreen/offscreen.js'];
  for (const file of files) {
    assert.equal(readFileSync(join(ext, file), 'utf8').includes(manifest.version), false, file + ' hardcodes the version');
  }
  assert.ok(bar.includes('releases/latest'));
  assert.ok(readFileSync(join(ext, 'results/results.html'), 'utf8').includes('releases/latest'));
});

test('sync file is wired through both panels, the worker and the offscreen engine', () => {
  const bar = readFileSync(join(ext, 'content/bar.js'), 'utf8');
  const results = readFileSync(join(ext, 'results/results.js'), 'utf8');
  const html = readFileSync(join(ext, 'results/results.html'), 'utf8');
  const bg = readFileSync(join(ext, 'background.js'), 'utf8');
  const page = readFileSync(join(ext, 'sync/sync.js'), 'utf8');
  const engine = readFileSync(join(ext, 'offscreen/offscreen.js'), 'utf8');
  assert.ok(bar.includes("type: 'ld-open-sync'") && bar.includes('ld-sync-file'));
  assert.ok(results.includes("type: 'ld-open-sync'") && html.includes('id="syncFileBtn"'));
  assert.ok(bg.includes("message.type === 'ld-open-sync'"));
  assert.ok(bg.includes('chrome.offscreen.createDocument'));
  assert.ok(page.includes('showSaveFilePicker') && page.includes('showOpenFilePicker'));
  assert.ok(page.includes("type: 'ld-sync-now'"));
  assert.ok(engine.includes('setInterval') && engine.includes("'ld-sync-now'"));
  assert.ok(engine.includes('createWritable'));
});

test('saved-site favicons fall back to the background resolver', () => {
  const bar = readFileSync(join(ext, 'content/bar.js'), 'utf8');
  const results = readFileSync(join(ext, 'results/results.js'), 'utf8');
  const bg = readFileSync(join(ext, 'background.js'), 'utf8');
  assert.ok(bar.includes("type: 'ld-favicon'"));
  assert.ok(results.includes("type: 'ld-favicon'"));
  assert.ok(bg.includes("message.type === 'ld-favicon'"));
  assert.ok(bg.includes('parseFaviconHrefs'));
  assert.ok(bg.includes("return 'image/x-icon'"));
});

test('results page keeps no per-section cap or More button', () => {
  const js = readFileSync(join(ext, 'results/results.js'), 'utf8');
  const css = readFileSync(join(ext, 'results/results.css'), 'utf8');
  assert.equal(/\bSECTION_CAP\b/.test(js), false);
  assert.equal(/\bld-more\b/.test(js), false);
  assert.equal(/\bld-more\b/.test(css), false);
  assert.ok(css.includes('repeat(4, minmax(0, 1fr))'));
});

test('selftest and browser E2E script are documented in AGENTS.md and README.md', () => {
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  assert.ok(agents.includes('tools/selftest.mjs'));
  assert.ok(readme.includes('tools\\selftest.mjs'));
  assert.ok(agents.includes('tools/e2e.mjs'));
  assert.ok(readme.includes('tools\\e2e.mjs'));
});

if (failures.length) {
  console.log('\n' + failures.length + ' FAILURE(S), ' + passed + ' passed');
  process.exit(1);
}
console.log('\nSELFTEST ALL PASS (' + passed + ' tests)');
