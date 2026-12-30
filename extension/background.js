// LemonDash service worker: tab management + rendered search fallback.
//  - 'ld-submit-search': open (or reuse) ONE results tab so searches never
//    stack up tabs. The search itself runs in the results page, which can
//    fetch saved sites under host_permissions.
//  - 'ld-open-tab': open a site/result in a new tab.
//  - 'ld-rendered-search': Lemonary-style live-page search for sites whose
//    search only works in a real rendered page (JS/SPA/toggle search boxes
//    that a fetch cannot drive). Opens the site in an inactive tab, types
//    the query with shared/search_watch.js in the main world, waits for
//    navigation, extracts result links from the live DOM, closes the tab.
'use strict';

importScripts('shared/storage.js', 'shared/sync_file_store.js');

var RESULTS_PAGE = 'results/results.html';
var SYNC_PAGE = 'sync/sync.html';
var OFFSCREEN_PAGE = 'offscreen/offscreen.html';
var RENDERED_LOAD_TIMEOUT_MS = 20000;
var RENDERED_SETTLE_TIMEOUT_MS = 10000;

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

async function openOrReuseResults(query) {
  var base = chrome.runtime.getURL(RESULTS_PAGE);
  var targetUrl = query
    ? base + '?q=' + encodeURIComponent(query) + '&t=' + Date.now()
    : base + '?t=' + Date.now();

  var tabs = await chrome.tabs.query({});
  var existing = null;
  for (var i = 0; i < tabs.length; i++) {
    var tab = tabs[i];
    if (tab.url && tab.url.indexOf(base) === 0) {
      if (!existing || (tab.lastAccessed || 0) > (existing.lastAccessed || 0)) existing = tab;
    }
  }

  if (existing) {
    await chrome.tabs.update(existing.id, { url: targetUrl, active: true });
    if (existing.windowId != null) {
      await chrome.windows.update(existing.windowId, { focused: true });
    }
    return existing.id;
  }
  var created = await chrome.tabs.create({ url: targetUrl, active: true });
  return created.id;
}

// The sync-file page is a single reusable extension tab, opened from either
// settings panel's "Sync file…" button.
async function openOrReuseSync() {
  var base = chrome.runtime.getURL(SYNC_PAGE);
  var tabs = await chrome.tabs.query({});
  var existing = null;
  for (var i = 0; i < tabs.length; i++) {
    var tab = tabs[i];
    if (tab.url && tab.url.indexOf(base) === 0) {
      if (!existing || (tab.lastAccessed || 0) > (existing.lastAccessed || 0)) existing = tab;
    }
  }
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    if (existing.windowId != null) {
      await chrome.windows.update(existing.windowId, { focused: true });
    }
    return existing.id;
  }
  var created = await chrome.tabs.create({ url: base, active: true });
  return created.id;
}

// Toolbar button: open (or reuse) a blank results tab, ready to type.
// Works even on sites where the floating bar itself is not appearing.
chrome.action.onClicked.addListener(function () {
  openOrReuseResults('').catch(function (err) {
    console.error('[LemonDash] open blank results: ' + err);
  });
});

// --- optional JSON sync file ---------------------------------------------------
// The offscreen document does the continuous file work; the worker only
// creates it when a handle is linked and restarts/closes it on request.

async function syncOffscreenContexts() {
  try {
    return await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_PAGE)]
    });
  } catch (err) {
    return [];
  }
}

async function closeSyncEngine() {
  try {
    var contexts = await syncOffscreenContexts();
    if (contexts.length) await chrome.offscreen.closeDocument();
  } catch (err) {
    console.error('[LemonDash] close sync engine: ' + err);
  }
}

async function ensureSyncEngine(forceRestart) {
  var handle = null;
  try {
    handle = await LemonDashSyncFileStore.getHandle();
  } catch (err) {
    handle = null;
  }
  if (!handle) {
    await closeSyncEngine();
    return;
  }
  if (forceRestart) await closeSyncEngine();
  var contexts = await syncOffscreenContexts();
  if (contexts.length) return;
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PAGE,
      reasons: ['WORKERS'],
      justification: 'Keep the user-linked LemonDash JSON sync file updated in the background.'
    });
  } catch (err) {
    if (!/single offscreen|already exists/i.test(String(err))) {
      console.error('[LemonDash] create sync engine: ' + err);
    }
  }
}

chrome.runtime.onInstalled.addListener(function () {
  ensureSyncEngine(false).catch(function (err) { console.error('[LemonDash] sync startup: ' + err); });
});
chrome.runtime.onStartup.addListener(function () {
  ensureSyncEngine(false).catch(function (err) { console.error('[LemonDash] sync startup: ' + err); });
});
chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'local' || !changes[LemonDashStore.KEY]) return;
  ensureSyncEngine(false).then(function () {
    // Offscreen documents have no chrome.storage, so relay local changes to
    // the sync engine; its lastSyncedKey check ignores our own remote applies.
    try {
      chrome.runtime.sendMessage({
        type: 'ld-sync-local-changed',
        state: changes[LemonDashStore.KEY].newValue
      }, function () {
        if (chrome.runtime.lastError) { /* no offscreen engine listening */ }
      });
    } catch (err) {}
  }).catch(function (err) { console.error('[LemonDash] sync wake: ' + err); });
});
ensureSyncEngine(false).catch(function (err) { console.error('[LemonDash] sync boot: ' + err); });

// --- rendered search ----------------------------------------------------------

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var done = false;
    function finish(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (err) reject(err); else resolve();
    }
    function onUpdated(id, info) {
      if (id === tabId && info.status === 'complete') finish(null);
    }
    var timer = setTimeout(function () {
      finish(new Error('rendered: page load timed out'));
    }, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then(function (tab) {
      if (tab && tab.status === 'complete') finish(null);
    }).catch(function () {});
  });
}

// Poll until the tab settles after submit: a URL navigation completes, or a
// same-page SPA search renders new query-matching links (resolved quietly on
// timeout, since SPA searches may legitimately never navigate).
async function waitForSearchSettled(tabId, beforeUrl, timeoutMs, baselineSet, query) {
  var start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      var tab = await chrome.tabs.get(tabId);
      if (tab && tab.url && tab.url !== beforeUrl && tab.status === 'complete') return tab;
      if (tab && tab.status === 'complete' && Date.now() - start > 900) {
        var links = (await executeInTab(tabId, extractLinksInPage)) || [];
        var hasNew = links.some(function (link) { return !baselineSet.has(link.href); });
        if (hasNew && linksReady(links, baselineSet, query)) return tab;
      }
    } catch (e) {
      return null;
    }
    await sleep(400);
  }
  try { return await chrome.tabs.get(tabId); } catch (e) { return null; }
}

// Self-contained functions for chrome.scripting.executeScript (world MAIN).
// They must not close over service-worker scope.
function extractLinksInPage() {
  var PLACEHOLDER = /(?:^|[-_.])(?:spacer|blank|empty|pixel|transparent|placeholder|placeholder[-_]?img|loading|loader|preloader|dummy|no[-_]?image|noimage)(?:[-_.]|$)|^1x1\.|^lazy\.(?:gif|png|jpe?g|webp|svg)$|^gr[ae]y\.(?:gif|png)$/i;
  function norm(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
  function looksReal(raw) {
    var text = norm(raw);
    if (!text) return false;
    if (/^(?:data:|about:|javascript:|blob:)/i.test(text)) return false;
    var pathname = text;
    try { pathname = new URL(text, 'https://placeholder.invalid/').pathname; } catch (e) {}
    var name = pathname.split('/').filter(Boolean).pop() || '';
    return !PLACEHOLDER.test(name);
  }
  function cssUrl(value) {
    var m = String(value || '').match(/url\(\s*(['"]?)([^'")]+)\1\s*\)/i);
    return m ? m[2] : '';
  }
  function srcsetUrls(srcset) {
    var out = [];
    String(srcset || '').split(',').forEach(function (part) {
      var bits = part.trim().split(/\s+/);
      if (!bits[0]) return;
      var weight = 1;
      var m = (bits[1] || '').match(/^([\d.]+)([wx])$/i);
      if (m) weight = parseFloat(m[1]) * (m[2].toLowerCase() === 'x' ? 1000 : 1);
      out.push({ url: bits[0], weight: weight });
    });
    out.sort(function (a, b) { return b.weight - a.weight; });
    return out.map(function (entry) { return entry.url; });
  }
  function imageFromImg(img) {
    if (!img) return '';
    var candidates = [];
    function add(raw) {
      var text = norm(raw);
      if (text) candidates.push(text);
    }
    var lazyFirst = [
      'data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-original-src',
      'data-actualsrc', 'data-url', 'data-image', 'data-image-src', 'data-cover',
      'data-thumb', 'data-echo', 'data-lazyload', 'data-src-large', 'data-hi-res',
      'data-highres', 'data-full-src', 'data-pin-media'
    ];
    lazyFirst.forEach(function (name) { add(img.getAttribute(name)); });
    if (img.attributes) {
      var skip = {
        'data-srcset': true, 'data-lazy-srcset': true, 'data-original-set': true,
        'data-sizes': true, 'data-id': true, 'data-index': true, 'data-title': true,
        'data-alt': true, 'data-caption': true, 'data-name': true, 'data-slug': true,
        'data-type': true, 'data-width': true, 'data-height': true, 'data-size': true
      };
      for (var ai = 0; ai < img.attributes.length; ai++) {
        var attr = img.attributes[ai];
        var an = String(attr.name || '').toLowerCase();
        if (an.indexOf('data-') !== 0 || skip[an] || lazyFirst.indexOf(an) !== -1) continue;
        var av = norm(attr.value);
        if (!av) continue;
        if (/srcset/i.test(an)) srcsetUrls(av).forEach(add);
        else if (/^(?:https?:)?\/\/|^\//.test(av) || /^url\(/i.test(av)) add(cssUrl(av) || av);
      }
    }
    srcsetUrls(img.getAttribute('srcset') || '').forEach(add);
    srcsetUrls(img.getAttribute('data-srcset') || '').forEach(add);
    var picture = img.closest ? img.closest('picture') : null;
    if (picture) {
      var sources = picture.querySelectorAll('source');
      for (var si = 0; si < sources.length; si++) {
        srcsetUrls(sources[si].getAttribute('srcset') || '').forEach(add);
        srcsetUrls(sources[si].getAttribute('data-srcset') || '').forEach(add);
      }
    }
    add(img.currentSrc || '');
    add(img.getAttribute('src'));
    var inlineBg = img.getAttribute('style') || '';
    if (inlineBg) add(cssUrl(inlineBg));
    for (var ci = 0; ci < candidates.length; ci++) {
      if (!looksReal(candidates[ci])) continue;
      try {
        var resolved = new URL(candidates[ci], location.href);
        if (resolved.protocol === 'http:' || resolved.protocol === 'https:') return resolved.toString();
      } catch (e) {}
    }
    return '';
  }
  function iconish(img) {
    var w = parseInt(img.getAttribute('width') || '0', 10);
    var h = parseInt(img.getAttribute('height') || '0', 10);
    if ((w && w <= 48) || (h && h <= 48)) return true;
    var meta = [
      img.getAttribute('class') || '', img.getAttribute('id') || '',
      img.getAttribute('alt') || '', img.getAttribute('src') || ''
    ].join(' ');
    return /(?:^|[\s_-])(?:icon|logo|avatar|badge|star|rating|flag|sprite|emoji|favicon)(?:[\s_-]|$)/i.test(meta);
  }
  function imageFromScope(a) {
    var scope = a.closest ? a.closest('li, article') : null;
    if (!scope) {
      scope = a.parentElement;
      if (scope && scope.querySelectorAll('a[href]').length > 3) return '';
    }
    if (!scope) return '';
    var imgs = scope.querySelectorAll('img');
    if (imgs.length > 4) return '';
    for (var i = 0; i < imgs.length; i++) {
      if (iconish(imgs[i])) continue;
      var found = imageFromImg(imgs[i]);
      if (found) return found;
    }
    var bg = scope.querySelector ? scope.querySelector('[style*="background"]') : null;
    if (bg) {
      var bgUrl = cssUrl(bg.getAttribute('style') || '');
      if (bgUrl && looksReal(bgUrl)) {
        try { return new URL(bgUrl, location.href).toString(); } catch (e) {}
      }
    }
    return '';
  }
  function collectAnchors() {
    var out = [];
    function walk(root) {
      if (!root || !root.querySelectorAll) return;
      var list = root.querySelectorAll('a[href]');
      for (var i = 0; i < list.length; i++) {
        var a = list[i];
        if (a.closest && (a.closest('#lemondash-host') || a.closest('header, nav, footer'))) continue;
        out.push(a);
      }
      var all = root.querySelectorAll('*');
      for (var j = 0; j < all.length; j++) {
        var el = all[j];
        if (el.id === 'lemondash-host') continue;
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    }
    walk(document);
    return out;
  }
  var out = [];
  var anchors = collectAnchors();
  for (var i = 0; i < anchors.length; i++) {
    var a = anchors[i];
    var imgs = a.querySelectorAll('img');
    var image = '';
    var imgAlt = '';
    for (var ii = 0; ii < imgs.length; ii++) {
      if (!imgAlt) imgAlt = imgs[ii].getAttribute('alt') || imgs[ii].getAttribute('title') || '';
      if (!image) image = imageFromImg(imgs[ii]);
      if (image && imgAlt) break;
    }
    if (!image) image = imageFromScope(a);
    if (!image) {
      var styleEl = a.querySelector('[style*="background"]') || (a.getAttribute('style') ? a : null);
      if (styleEl) {
        var bgUrl = cssUrl(styleEl.getAttribute('style') || '');
        if (bgUrl && looksReal(bgUrl)) {
          try { image = new URL(bgUrl, location.href).toString(); } catch (e) {}
        }
      }
    }
    var cardEl = a.closest ? (a.closest('li,article') || a.parentElement) : a.parentElement;
    var cardText = cardEl ? norm(cardEl.innerText || cardEl.textContent || '').slice(0, 300) : '';
    var text = norm(a.innerText || a.textContent || '') ||
      norm(a.getAttribute('aria-label') || a.getAttribute('title') || '');
    out.push({
      href: a.href,
      text: text,
      imgAlt: imgAlt,
      imgInside: imgs.length > 0 || !!image,
      image: image,
      cardText: cardText
    });
  }
  return out;
}

function detectTitleInPage() {
  try {
    var title = null;
    var titlePage = false;
    if (window.LemonDashTitle) {
      var cands = window.LemonDashTitle.gatherCandidates(document, location);
      title = window.LemonDashTitle.chooseGhostTitle(cands);
      var entityTypes = ['book', 'comicseries', 'comicbook', 'graphicnovel', 'movie', 'tvseries', 'tvepisode'];
      var hasEntity = (cands.jsonLd || []).some(function (entry) {
        return entityTypes.indexOf(String(entry.type || '').toLowerCase()) !== -1 &&
          entry.name && entry.name === title;
      });
      var hasMainH1 = (cands.h1s || []).some(function (h) {
        return !h.inChrome && h.text && h.text === title;
      });
      var searchishPath = /search|browse|results/i.test(location.pathname || '');
      titlePage = hasEntity || (hasMainH1 && !searchishPath);
    }
    var image = '';
    var metaSelectors = [
      'meta[property="og:image"]',
      'meta[property="og:image:secure_url"]',
      'meta[name="twitter:image"]',
      'meta[name="twitter:image:src"]',
      'meta[itemprop="image"]',
      'link[rel="image_src"]'
    ];
    for (var mi = 0; mi < metaSelectors.length && !image; mi++) {
      var meta = document.querySelector(metaSelectors[mi]);
      if (!meta) continue;
      var raw = meta.getAttribute('content') || meta.getAttribute('href') || '';
      try { image = raw ? new URL(raw, location.href).toString() : ''; } catch (e) {}
    }
    if (!image) {
      // Last resort: the largest actually-loaded image on the page (title
      // pages that declare no social image still show their cover).
      var best = '';
      var bestArea = 0;
      var imgs = document.querySelectorAll('img');
      for (var i = 0; i < imgs.length; i++) {
        var im = imgs[i];
        if (im.closest && im.closest('#lemondash-host')) continue;
        if (!im.complete || !im.naturalWidth) continue;
        var src = im.currentSrc || im.getAttribute('src') || '';
        if (!src || src.indexOf('data:') === 0) continue;
        var area = im.naturalWidth * (im.naturalHeight || 0);
        if (area > bestArea) { bestArea = area; best = src; }
      }
      if (best) {
        try { image = new URL(best, location.href).toString(); } catch (e) {}
      }
    }
    return { title: title || '', image: image, titlePage: titlePage };
  } catch (e) {
    return { title: '', image: '', titlePage: false };
  }
}

// Readiness for extraction: SPA result pages render their links async
// after navigation "completes", so poll until a non-baseline link actually
// mentions the query (or the deadline passes with whatever we have).
function linksReady(links, baselineSet, query) {
  var tokens = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3; });
  if (!tokens.length) {
    return links.some(function (link) { return !baselineSet.has(link.href); });
  }
  return links.some(function (link) {
    if (baselineSet.has(link.href)) return false;
    var hay = ((link.text || '') + ' ' + (link.href || '')).toLowerCase();
    return tokens.some(function (t) { return hay.indexOf(t) !== -1; });
  });
}

function iconInPage() {
  try {
    var links = document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]');
    var best = '';
    var bestScore = -1;
    for (var i = 0; i < links.length; i++) {
      var el = links[i];
      var href = el.getAttribute('href') || '';
      if (!href) continue;
      var maxSize = 0;
      (el.getAttribute('sizes') || '').split(/\s+/).forEach(function (s) {
        var n = parseInt(s, 10);
        if (n > maxSize) maxSize = n;
      });
      var score = maxSize / 10;
      if (/svg/i.test(el.getAttribute('type') || '') || /\.svg($|\?)/i.test(href)) score += 30;
      if (/\.ico($|\?)/i.test(href)) score += 5;
      if (/apple-touch/i.test(el.getAttribute('rel') || '')) score += 8;
      if (score > bestScore) {
        try {
          best = new URL(href, location.href).toString();
          bestScore = score;
        } catch (e) {}
      }
    }
    return best;
  } catch (e) {
    return '';
  }
}

async function executeInTab(tabId, func, args) {
  var results = await chrome.scripting.executeScript({
    target: { tabId: tabId },
    world: 'MAIN',
    func: func,
    args: args || []
  });
  return results && results[0] ? results[0].result : undefined;
}

async function renderedSearchAttempt(url, query) {
  var tabId = null;
  try {
    var tab = await chrome.tabs.create({ url: url, active: false });
    tabId = tab.id;
    await waitForTabComplete(tabId, RENDERED_LOAD_TIMEOUT_MS);

    try {
      await chrome.scripting.executeScript({
        target: { tabId: tabId },
        world: 'MAIN',
        files: ['shared/title_detect.js', 'shared/search_watch.js']
      });
    } catch (e) {
      throw new Error('rendered: search script could not be injected');
    }

    var homeTab = await chrome.tabs.get(tabId);
    var homeUrl = homeTab.url || url;

    // Home-page links before searching: baseline for same-page extraction.
    var baseline = [];
    try { baseline = (await executeInTab(tabId, extractLinksInPage)) || []; } catch (e) {}
    var baselineSet = new Set(baseline.map(function (link) { return link.href; }));
    var iconUrl = '';
    try { iconUrl = (await executeInTab(tabId, iconInPage)) || ''; } catch (e) {}

    var lastStatus = '';
    for (var pass = 0; pass < 12; pass++) {
      var tabNow = null;
      try { tabNow = await chrome.tabs.get(tabId); } catch (e) { throw new Error('rendered: tab closed'); }
      if (tabNow && tabNow.status === 'loading') {
        await sleep(400);
        continue;
      }
      var beforeUrl = (tabNow && tabNow.url) || homeUrl;
      // Re-inject each pass: a toggle click or form submit may navigate, and
      // navigation wipes the main-world helper even though the page reloaded
      // with a search box ready to use.
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tabId },
          world: 'MAIN',
          files: ['shared/title_detect.js', 'shared/search_watch.js']
        });
      } catch (e) {
        await sleep(400);
        continue;
      }
      var raw;
      try {
        raw = await executeInTab(tabId, function (q) { return window.__lemondashSearch(q); }, [query]);
      } catch (e) {
        await sleep(400);
        continue;
      }
      var parsed;
      try { parsed = JSON.parse(raw); } catch (e) {
        await sleep(400);
        continue;
      }
      lastStatus = parsed.status || '';
      if (lastStatus === 'typed') {
        await sleep(800);
        continue;
      }
      if (lastStatus === 'clicked') {
        await sleep(700);
        // A search-icon link may navigate to the search page; wait for it
        // to load so the next pass injects into the new page.
        try {
          var afterClick = await chrome.tabs.get(tabId);
          if (afterClick && afterClick.url && afterClick.url !== beforeUrl) {
            await waitForTabComplete(tabId, RENDERED_LOAD_TIMEOUT_MS);
          }
        } catch (e) {}
        continue;
      }
      if (lastStatus === 'notFound') {
        // SPA home pages often mount their search box after hydration; poll
        // for it instead of failing on the first pass.
        if (pass < 8) {
          await sleep(600 + pass * 150);
          continue;
        }
        break;
      }
      if (lastStatus === 'submitted') {
        await waitForSearchSettled(tabId, beforeUrl, RENDERED_SETTLE_TIMEOUT_MS, baselineSet, query);
        break;
      }
      break; // anything unexpected
    }
    if (lastStatus !== 'submitted') {
      if (lastStatus === 'notFound' || !lastStatus || lastStatus === 'clicked') {
        throw new Error('rendered: no search box found');
      }
      throw new Error('rendered: search box did not submit');
    }

    // A navigation wiped the injected globals; restore the title detector.
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tabId },
        world: 'MAIN',
        files: ['shared/title_detect.js']
      });
    } catch (e) {}

    var finalTab = await chrome.tabs.get(tabId);
    var finalUrl = finalTab.url || homeUrl;
    var navigated = false;
    try {
      navigated = new URL(finalUrl).pathname !== new URL(homeUrl).pathname;
    } catch (e) {}

    // Always extract links and (when navigated) the page title: the caller
    // decides single-result (navigated to a title page) vs link results
    // (navigated to a search page, or same-page SPA results). Poll briefly
    // for query-matching links: SPA result data arrives after navigation.
    var links = [];
    var deadline = Date.now() + 10000;
    for (;;) {
      try { links = (await executeInTab(tabId, extractLinksInPage)) || []; } catch (e) { links = []; }
      if (linksReady(links, baselineSet, query) || Date.now() > deadline) break;
      await sleep(700);
    }
    var title = '';
    var titleImage = '';
    var titlePage = false;
    if (navigated) {
      try {
        var detected = await executeInTab(tabId, detectTitleInPage);
        if (detected && typeof detected === 'object') {
          title = detected.title || '';
          titleImage = detected.image || '';
          titlePage = detected.titlePage === true;
        } else if (typeof detected === 'string') {
          title = detected;
        }
      } catch (e) {}
    }
    if (!iconUrl) {
      try { iconUrl = (await executeInTab(tabId, iconInPage)) || ''; } catch (e) {}
    }
    return {
      kind: navigated ? 'single' : 'links',
      finalUrl: finalUrl,
      title: title,
      titleImage: titleImage,
      titlePage: titlePage,
      iconUrl: iconUrl,
      links: links,
      baselineHrefs: baseline.map(function (link) { return link.href; })
    };
  } finally {
    if (tabId != null) {
      try { await chrome.tabs.remove(tabId); } catch (e) {}
    }
  }
}

// One retry for transient tab failures (discarded under memory pressure,
// load timeouts): a fresh tab usually settles cleanly. Definitive outcomes
// ("no search box found") are not retried.
async function renderedSearch(url, query) {
  try {
    return await renderedSearchAttempt(url, query);
  } catch (err) {
    var message = (err && err.message) || '';
    if (/timed out|inject|script failed|returned nothing/.test(message)) {
      return renderedSearchAttempt(url, query);
    }
    throw err;
  }
}

// Fetch a thumbnail from the worker (host permissions, no page referer) and
// hand it back as a data URL, so results-page <img> tags still show covers
// from sites that reject cross-origin hotlinks. Tries a couple of request
// shapes (with/without cookies, http→https upgrade), accepts images whose
// server mislabels the content type by sniffing magic bytes, and rejects
// HTML error pages. Bounded in size and time.
var IMAGE_FETCH_TIMEOUT_MS = 8000;
var IMAGE_FETCH_BUDGET_MS = 20000;
var IMAGE_MAX_BYTES = 8 * 1024 * 1024;

function sniffImageMime(bytes) {
  if (!bytes || bytes.length < 4) return '';
  function at(i) { return bytes[i]; }
  // ICO/CUR header: reserved 0, type 1 (icon) or 2 (cursor), count.
  if (at(0) === 0 && at(1) === 0 && (at(2) === 1 || at(2) === 2) && at(3) === 0) return 'image/x-icon';
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4E && at(3) === 0x47) return 'image/png';
  if (at(0) === 0xFF && at(1) === 0xD8 && at(2) === 0xFF) return 'image/jpeg';
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image/gif';
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
      bytes.length > 12 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return 'image/webp';
  if (at(0) === 0x42 && at(1) === 0x4D) return 'image/bmp';
  if (bytes.length > 12 && at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70) {
    var brand = String.fromCharCode(at(8), at(9), at(10), at(11)).toLowerCase();
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (brand === 'heic' || brand === 'heix' || brand === 'mif1') return 'image/heic';
  }
  // SVG served without an image type: starts with <svg or <?xml ... <svg.
  var head = '';
  var n = Math.min(bytes.length, 512);
  for (var i = 0; i < n; i++) {
    var c = at(i);
    if (c === 0) return '';
    head += String.fromCharCode(c);
  }
  var trimmed = head.replace(/^\uFEFF/, '').trim().toLowerCase();
  if (trimmed.indexOf('<svg') === 0 || (trimmed.indexOf('<?xml') === 0 && trimmed.indexOf('<svg') !== -1)) {
    return 'image/svg+xml';
  }
  return '';
}

function bytesLookLikeHtml(bytes) {
  if (!bytes || !bytes.length) return false;
  var head = '';
  var n = Math.min(bytes.length, 64);
  for (var i = 0; i < n; i++) head += String.fromCharCode(bytes[i]);
  return /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b)/i.test(head);
}

async function fetchImageOnce(targetUrl, strategy, timeoutMs) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, timeoutMs);
  try {
    var init = {
      redirect: 'follow',
      headers: { 'accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8' },
      signal: controller.signal
    };
    if (strategy.credentials) init.credentials = strategy.credentials;
    if (strategy.referrerPolicy) init.referrerPolicy = strategy.referrerPolicy;
    if (strategy.referrer) init.referrer = strategy.referrer;
    if (strategy.cache) init.cache = strategy.cache;
    var response = await fetch(targetUrl, init);
    if (!response.ok) {
      var err = new Error('HTTP ' + response.status);
      err.status = response.status;
      throw err;
    }
    var declared = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    var lengthHeader = parseInt(response.headers.get('content-length') || '0', 10);
    if (lengthHeader && lengthHeader > IMAGE_MAX_BYTES) throw new Error('image too large');
    var buffer = await response.arrayBuffer();
    if (buffer.byteLength > IMAGE_MAX_BYTES) throw new Error('image too large');
    if (!buffer.byteLength) throw new Error('empty image response');
    var bytes = new Uint8Array(buffer);
    var sniffed = sniffImageMime(bytes);
    var type = declared.indexOf('image/') === 0 ? declared : sniffed;
    if (!type) {
      if (bytesLookLikeHtml(bytes)) throw new Error('HTML instead of image');
      throw new Error('not an image: ' + (declared || 'unknown'));
    }
    if (!sniffed && bytesLookLikeHtml(bytes)) throw new Error('HTML instead of image');
    var binary = '';
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return 'data:' + type + ';base64,' + btoa(binary);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchImageAsDataUrl(url) {
  var targets = [url];
  try {
    var parsed = new URL(url);
    if (parsed.protocol === 'http:') {
      var secure = new URL(url);
      secure.protocol = 'https:';
      if (secure.toString() !== url) targets.push(secure.toString());
    }
  } catch (e) {}

  var started = Date.now();
  var lastError = null;
  for (var ti = 0; ti < targets.length; ti++) {
    var target = targets[ti];
    var origin = '';
    try { origin = new URL(target).origin + '/'; } catch (e) {}
    var strategies = [
      { credentials: 'include', referrerPolicy: 'no-referrer' },
      { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' }
    ];
    if (origin) strategies.push({ credentials: 'omit', referrerPolicy: 'origin', referrer: origin });
    for (var si = 0; si < strategies.length; si++) {
      var remaining = IMAGE_FETCH_BUDGET_MS - (Date.now() - started);
      if (remaining < 800) break;
      try {
        return await fetchImageOnce(target, strategies[si], Math.min(IMAGE_FETCH_TIMEOUT_MS, remaining));
      } catch (err) {
        lastError = err;
        // 404 is definitive for this URL; move straight to the next target.
        if (err && err.status === 404) break;
      }
    }
  }
  throw lastError || new Error('image fetch failed');
}

// Resolve a saved site's favicon to a data URL. Many sites serve no
// /favicon.ico at all and declare an icon at an arbitrary path in their home
// page HTML (for example /assets/uploads/<hash>.png or /images/icons/icon.svg);
// the injected bar runs on pages whose CSP/CORS can block direct icons, so the
// worker fetches the home page, reads its <link rel="icon"> candidates, tries
// those first, then conventional paths. Cached per origin for the worker's
// lifetime.
var FAVICON_FETCH_TIMEOUT_MS = 4000;
var FAVICON_BUDGET_MS = 9000;
var FAVICON_MAX_HTML_CHARS = 500000;
var faviconCache = new Map();

function parseFaviconHrefs(html, baseUrl) {
  var found = [];
  var re = /<link\b[^>]*>/gi;
  var match;
  while ((match = re.exec(String(html || '')))) {
    var tag = match[0];
    var relMatch = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    var rel = relMatch ? (relMatch[1] || relMatch[2] || relMatch[3] || '') : '';
    if (!/(^|\s)(?:shortcut\s+)?icon(?:\s|$)|(^|\s)apple-touch-icon(?:-precomposed)?(?:\s|$)/i.test(rel)) continue;
    var hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    var href = hrefMatch ? (hrefMatch[1] || hrefMatch[2] || hrefMatch[3] || '') : '';
    if (!href) continue;
    href = href.replace(/&amp;/g, '&').trim();
    if (!href || /^data:/i.test(href)) continue;
    var abs = '';
    try { abs = new URL(href, baseUrl).toString(); } catch (e) { continue; }
    var score = /apple-touch-icon/i.test(rel) ? 1 : 0;
    if (!found.some(function (entry) { return entry.href === abs; })) found.push({ href: abs, score: score, order: found.length });
  }
  found.sort(function (a, b) { return a.score - b.score || a.order - b.order; });
  return found.map(function (entry) { return entry.href; });
}

async function fetchSiteHomeHtml(url, timeoutMs) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, timeoutMs);
  try {
    var response = await fetch(url, {
      redirect: 'follow',
      credentials: 'omit',
      headers: { 'accept': 'text/html,application/xhtml+xml' },
      signal: controller.signal
    });
    if (!response.ok) return null;
    var type = String(response.headers.get('content-type') || '').toLowerCase();
    if (type && type.indexOf('html') === -1) return null;
    var text = await response.text();
    return { text: text.slice(0, FAVICON_MAX_HTML_CHARS), finalUrl: response.url || url };
  } catch (err) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFaviconForSite(siteUrl) {
  var origin = '';
  try {
    var parsed = new URL(siteUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    origin = parsed.origin;
  } catch (err) {
    return null;
  }
  if (faviconCache.has(origin)) return faviconCache.get(origin);
  var task = (async function () {
    var started = Date.now();
    var candidates = [];
    function push(raw) {
      if (raw && candidates.indexOf(raw) === -1) candidates.push(raw);
    }
    var home = await fetchSiteHomeHtml(origin + '/', Math.min(FAVICON_FETCH_TIMEOUT_MS, FAVICON_BUDGET_MS));
    if (home) parseFaviconHrefs(home.text, home.finalUrl).forEach(push);
    ['/favicon.ico', '/favicon.png', '/favicon.svg', '/apple-touch-icon.png'].forEach(function (p) { push(origin + p); });
    var strategies = [
      { credentials: 'omit', referrerPolicy: 'no-referrer' },
      { credentials: 'include', referrerPolicy: 'no-referrer' }
    ];
    for (var ci = 0; ci < candidates.length; ci++) {
      for (var si = 0; si < strategies.length; si++) {
        var remaining = FAVICON_BUDGET_MS - (Date.now() - started);
        if (remaining < 600) return null;
        try {
          return await fetchImageOnce(candidates[ci], strategies[si], Math.min(FAVICON_FETCH_TIMEOUT_MS, remaining));
        } catch (err) {
          if (err && err.status === 404) break;
        }
      }
    }
    return null;
  })().catch(function () { return null; });
  faviconCache.set(origin, task);
  return task;
}

// --- messages -------------------------------------------------------------------

chrome.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
  if (!message || typeof message.type !== 'string') return undefined;

  if (message.type === 'ld-submit-search') {
    var query = String(message.query || '').trim();
    if (!query) { sendResponse({ ok: false, error: 'empty query' }); return undefined; }
    openOrReuseResults(query).then(
      function (tabId) { sendResponse({ ok: true, tabId: tabId }); },
      function (err) { sendResponse({ ok: false, error: String(err) }); }
    );
    return true; // async response
  }

  if (message.type === 'ld-open-tab') {
    var url = String(message.url || '');
    if (!/^https?:\/\//i.test(url)) { sendResponse({ ok: false }); return undefined; }
    chrome.tabs.create({ url: url, active: true }).then(
      function () { sendResponse({ ok: true }); },
      function () { sendResponse({ ok: false }); }
    );
    return true;
  }

  if (message.type === 'ld-open-sync') {
    openOrReuseSync().then(
      function (tabId) { sendResponse({ ok: true, tabId: tabId }); },
      function (err) { sendResponse({ ok: false, error: String(err) }); }
    );
    return true;
  }

  if (message.type === 'ld-sync-restart') {
    ensureSyncEngine(true).then(
      function () { sendResponse({ ok: true }); },
      function (err) { sendResponse({ ok: false, error: String(err) }); }
    );
    return true;
  }

  if (message.type === 'ld-sync-stop') {
    closeSyncEngine().then(
      function () { return LemonDashSyncFileStore.setStatus(LemonDashSyncFileStore.defaultStatus()); }
    ).then(
      function () { sendResponse({ ok: true }); },
      function (err) { sendResponse({ ok: false, error: String(err) }); }
    );
    return true;
  }

  if (message.type === 'ld-sync-get-state') {
    LemonDashStore.load().then(
      function (state) { sendResponse({ ok: true, state: state }); },
      function (err) { sendResponse({ ok: false, error: String(err) }); }
    );
    return true;
  }

  if (message.type === 'ld-sync-apply') {
    LemonDashStore.save(message.state).then(
      function (state) { sendResponse({ ok: true, state: state }); },
      function (err) { sendResponse({ ok: false, error: String(err) }); }
    );
    return true;
  }

  if (message.type === 'ld-sync-status') {
    LemonDashSyncFileStore.setStatus(message.patch || {}).then(
      function (status) { sendResponse({ ok: true, status: status }); },
      function (err) { sendResponse({ ok: false, error: String(err) }); }
    );
    return true;
  }

  if (message.type === 'ld-fetch-image') {
    var imageUrl = String(message.url || '');
    if (!/^https?:\/\//i.test(imageUrl)) { sendResponse({ ok: false }); return undefined; }
    fetchImageAsDataUrl(imageUrl).then(
      function (dataUrl) { sendResponse({ ok: true, dataUrl: dataUrl }); },
      function (err) { sendResponse({ ok: false, error: (err && err.message) ? err.message : 'image fetch failed' }); }
    );
    return true;
  }

  if (message.type === 'ld-favicon') {
    var faviconSite = String(message.url || '');
    if (!/^https?:\/\//i.test(faviconSite)) { sendResponse({ ok: false }); return undefined; }
    fetchFaviconForSite(faviconSite).then(
      function (dataUrl) {
        if (dataUrl) sendResponse({ ok: true, dataUrl: dataUrl });
        else sendResponse({ ok: false });
      },
      function () { sendResponse({ ok: false }); }
    );
    return true;
  }

  if (message.type === 'ld-rendered-search') {
    var siteUrl = String(message.url || '');
    var renderedQuery = String(message.query || '').trim();
    if (!/^https?:\/\//i.test(siteUrl) || !renderedQuery) {
      sendResponse({ ok: false, error: 'rendered: bad request' });
      return undefined;
    }
    renderedSearch(siteUrl, renderedQuery).then(
      function (result) { sendResponse({ ok: true, result: result }); },
      function (err) {
        sendResponse({ ok: false, error: (err && err.message) ? err.message : 'rendered: failed' });
      }
    );
    return true;
  }

  return undefined;
});
