// Unified search results page. Opened (or reused) by the background worker
// whenever the floating bar submits. Reads ?q=, loads the saved sites, and
// searches every one of them in parallel using generic discovery:
//   fetch home -> find the search-looking form -> GET its results page ->
//   extract result links generically.
// Sites whose search only works rendered (JS/SPA/toggle boxes) fall back to
// a live-tab search via the background worker. A site that fails both paths
// lands under "Couldn't search" with an Open in browser fallback, with both
// failure reasons shown, mirroring Lemonary's Browse search contract.
(function () {
  'use strict';

  var store = window.LemonDashStore;
  var Title = window.LemonDashTitle;
  var Discovery = window.LemonDashSearch;
  if (!store || !Discovery) return;

  var form = document.getElementById('searchForm');
  var input = document.getElementById('queryInput');
  var statusLine = document.getElementById('statusLine');
  var progressList = document.getElementById('progressList');
  var sectionsEl = document.getElementById('resultsSections');
  var failuresSection = document.getElementById('failuresSection');
  var failuresList = document.getElementById('failuresList');
  var emptyNote = document.getElementById('emptyNote');
  var settingsBtn = document.getElementById('settingsBtn');
  var settingsPanel = document.getElementById('settingsPanel');
  var appearChipsEl = document.getElementById('appearChips');
  var appearInput = document.getElementById('appearInput');
  var appearError = document.getElementById('appearError');
  var addFormEl = document.getElementById('addForm');
  var addUrlInput = document.getElementById('addUrl');
  var addPillsEl = document.getElementById('addPills');
  var addError = document.getElementById('addError');
  var siteRowsEl = document.getElementById('siteRows');
  var versionLabel = document.getElementById('versionLabel');

  var SITE_TYPES = ['manga', 'anime', 'novel'];
  var TYPE_LABELS = { manga: 'Manga', anime: 'Anime', novel: 'Novel' };
  var RENDERED_POOL_SIZE = 3; // live-tab workers at once, like Lemonary's pool
  var FETCH_TIMEOUT_MS = 15000;

  var runToken = 0;
  var currentController = null;
  var run = null; // {query, sites, statusById, results, failures}

  function normText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  async function fetchText(url, runSignal, options) {
    options = options || {};
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(new Error('timed out')); }, FETCH_TIMEOUT_MS);
    if (runSignal) {
      if (runSignal.aborted) controller.abort(runSignal.reason);
      else runSignal.addEventListener('abort', function () { controller.abort(runSignal.reason); }, { once: true });
    }
    try {
      var method = String(options.method || 'GET').toUpperCase();
      var init = {
        method: method,
        credentials: 'include',
        redirect: 'follow',
        headers: { 'accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' }
      };
      if (method !== 'GET' && method !== 'HEAD') {
        init.headers['content-type'] = 'application/x-www-form-urlencoded';
        init.body = options.body || '';
      }
      var response = await fetch(url, init);
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var text = await response.text();
      return { text: text, finalUrl: response.url || url };
    } finally {
      clearTimeout(timer);
    }
  }

  function parseHtml(text) {
    return new DOMParser().parseFromString(text, 'text/html');
  }

  // --- DOM adapters: fetched document -> plain descriptors -------------------
  function fieldLabelText(el, doc) {
    var parts = [];
    try {
      if (el.labels && el.labels.length) {
        for (var li = 0; li < el.labels.length; li++) parts.push(el.labels[li].textContent || '');
      }
    } catch (e) {}
    var labelledBy = el.getAttribute('aria-labelledby') || '';
    if (labelledBy) {
      labelledBy.split(/\s+/).forEach(function (id) {
        if (!id) return;
        try {
          var ref = doc.getElementById(id);
          if (ref) parts.push(ref.textContent || '');
        } catch (e) {}
      });
    }
    if (!parts.length) {
      var wrap = el.closest ? el.closest('label') : null;
      if (wrap) parts.push(wrap.textContent || '');
    }
    return normText(parts.join(' '));
  }

  function fieldDescriptors(doc) {
    var out = [];
    var els = doc.querySelectorAll('input, textarea');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var formEl = el.form || (el.closest ? el.closest('form') : null);
      var hidden = [];
      var formLabel = '';
      if (formEl) {
        var formParts = [
          formEl.getAttribute('aria-label') || '',
          formEl.getAttribute('title') || '',
          formEl.getAttribute('name') || '',
          formEl.id || '',
          typeof formEl.className === 'string' ? formEl.className : '',
          formEl.getAttribute('role') || ''
        ];
        var formBtns = formEl.querySelectorAll('button, input[type="submit"], input[type="image"]');
        for (var bi = 0; bi < formBtns.length; bi++) {
          var btn = formBtns[bi];
          formParts.push(
            btn.getAttribute('aria-label') || '', btn.getAttribute('title') || '',
            btn.getAttribute('value') || '', normText(btn.textContent || '')
          );
        }
        formLabel = normText(formParts.join(' '));
        var hiddenEls = formEl.querySelectorAll('input[type="hidden"]');
        for (var j = 0; j < hiddenEls.length; j++) {
          hidden.push({
            name: hiddenEls[j].getAttribute('name') || '',
            value: hiddenEls[j].getAttribute('value') || ''
          });
        }
      }
      out.push({
        tagName: el.tagName,
        type: el.getAttribute('type') || '',
        name: el.getAttribute('name') || '',
        id: el.id || '',
        placeholder: el.getAttribute('placeholder') || '',
        ariaLabel: el.getAttribute('aria-label') || '',
        title: el.getAttribute('title') || '',
        labelText: fieldLabelText(el, doc),
        className: typeof el.className === 'string' ? el.className : '',
        disabled: !!el.disabled,
        readOnly: !!el.readOnly,
        enterKeyHint: el.getAttribute('enterkeyhint') || '',
        inTopHalf: false, // a static document has no layout
        hasForm: !!formEl,
        formAction: formEl ? (formEl.getAttribute('action') || '') : null,
        formMethod: formEl ? (formEl.getAttribute('method') || '') : '',
        formId: formEl ? (formEl.id || '') : '',
        formClass: formEl && typeof formEl.className === 'string' ? formEl.className : '',
        formRole: formEl ? (formEl.getAttribute('role') || '') : '',
        formLabel: formLabel,
        hiddenFields: hidden
      });
    }
    return out;
  }

  // Cover URL candidates are tried in priority order: lazy-load attributes
  // first (src is often a spacer/placeholder until the image nears the
  // viewport, which an inactive tab or a parsed document never triggers),
  // then the largest srcset entry, then src, then CSS background images.
  var IMG_PLACEHOLDER_NAME = /(?:^|[-_.])(?:spacer|blank|empty|pixel|transparent|placeholder|placeholder[-_]?img|loading|loader|preloader|dummy|no[-_]?image|noimage)(?:[-_.]|$)|^1x1\.|^lazy\.(?:gif|png|jpe?g|webp|svg)$|^gr[ae]y\.(?:gif|png)$/i;

  function imageUrlLooksReal(raw) {
    var text = normText(raw);
    if (!text) return false;
    if (/^(?:data:|about:|javascript:|blob:)/i.test(text)) return false;
    var pathname = text;
    try { pathname = new URL(text, 'https://placeholder.invalid/').pathname; } catch (e) {}
    var name = pathname.split('/').filter(Boolean).pop() || '';
    if (IMG_PLACEHOLDER_NAME.test(name)) return false;
    return true;
  }

  function srcsetCandidates(srcset) {
    var out = [];
    String(srcset || '').split(',').forEach(function (part) {
      var bits = part.trim().split(/\s+/);
      if (!bits[0]) return;
      var weight = 1;
      var desc = bits[1] || '';
      var m = desc.match(/^([\d.]+)([wx])$/i);
      if (m) weight = parseFloat(m[1]) * (m[2].toLowerCase() === 'x' ? 1000 : 1);
      out.push({ url: bits[0], weight: weight });
    });
    out.sort(function (a, b) { return b.weight - a.weight; });
    return out.map(function (entry) { return entry.url; });
  }

  function cssBackgroundUrl(value) {
    var m = String(value || '').match(/url\(\s*(['"]?)([^'")]+)\1\s*\)/i);
    return m ? m[2] : '';
  }

  function imageCandidateUrls(img) {
    if (!img) return [];
    var candidates = [];
    function add(raw) {
      if (raw == null) return;
      var text = normText(raw);
      if (text) candidates.push(text);
    }
    if (img.attributes) {
      var lazyFirst = [
        'data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-original-src',
        'data-actualsrc', 'data-url', 'data-image', 'data-image-src', 'data-cover',
        'data-thumb', 'data-echo', 'data-lazyload', 'data-src-large', 'data-hi-res',
        'data-highres', 'data-full-src', 'data-pin-media'
      ];
      lazyFirst.forEach(function (name) { add(img.getAttribute(name)); });
      // Any other data-* attribute that carries an image URL (srcset-like
      // or plain), so lazy-load plugins with custom attribute names work.
      var lazyNames = {
        'data-srcset': true, 'data-lazy-srcset': true, 'data-original-set': true,
        'data-sizes': true, 'data-id': true, 'data-index': true, 'data-title': true,
        'data-alt': true, 'data-caption': true, 'data-name': true, 'data-slug': true,
        'data-type': true, 'data-width': true, 'data-height': true, 'data-size': true
      };
      for (var ai = 0; ai < img.attributes.length; ai++) {
        var attr = img.attributes[ai];
        var an = String(attr.name || '').toLowerCase();
        if (an.indexOf('data-') !== 0 || lazyNames[an]) continue;
        if (img.getAttribute(an) && lazyFirst.indexOf(an) === -1) {
          var av = normText(attr.value);
          if (/srcset/i.test(an)) srcsetCandidates(av).forEach(add);
          else if (/^(?:https?:)?\/\/|^\//.test(av) || /^url\(/i.test(av)) add(cssBackgroundUrl(av) || av);
        }
      }
    }
    srcsetCandidates(img.getAttribute('srcset') || '').forEach(add);
    srcsetCandidates(img.getAttribute('data-srcset') || '').forEach(add);
    var picture = img.closest ? img.closest('picture') : null;
    if (picture) {
      var sources = picture.querySelectorAll('source');
      for (var si = 0; si < sources.length; si++) {
        var src = sources[si];
        srcsetCandidates(src.getAttribute('srcset') || '').forEach(add);
        srcsetCandidates(src.getAttribute('data-srcset') || '').forEach(add);
      }
    } else if (img.parentElement && img.parentElement.querySelector) {
      var source = img.parentElement.querySelector('source[srcset]');
      if (source) srcsetCandidates(source.getAttribute('srcset') || '').forEach(add);
    }
    add(img.getAttribute('src'));
    var inlineBg = img.getAttribute('style') || '';
    if (inlineBg) add(cssBackgroundUrl(inlineBg));
    return candidates;
  }

  function imageFromImgEl(img, baseUrl) {
    if (!img) return '';
    var candidates = imageCandidateUrls(img);
    for (var i = 0; i < candidates.length; i++) {
      if (!imageUrlLooksReal(candidates[i])) continue;
      try {
        var resolved = new URL(candidates[i], baseUrl);
        if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
        return resolved.toString();
      } catch (e) {}
    }
    return '';
  }

  function imgLooksLikeIcon(img) {
    if (!img) return true;
    var w = parseInt(img.getAttribute('width') || '0', 10);
    var h = parseInt(img.getAttribute('height') || '0', 10);
    if ((w && w <= 48) || (h && h <= 48)) return true;
    var meta = [
      img.getAttribute('class') || '', img.getAttribute('id') || '',
      img.getAttribute('alt') || '', img.getAttribute('src') || ''
    ].join(' ');
    return /(?:^|[\s_-])(?:icon|logo|avatar|badge|star|rating|flag|sprite|emoji|favicon)(?:[\s_-]|$)/i.test(meta);
  }

  // A card's cover may sit beside the title anchor (sibling div) rather
  // than inside it. Borrow the first non-icon image from the card scope,
  // but only when the scope is small enough to be one card.
  function imageFromCardScope(el, baseUrl) {
    var scope = el.closest ? el.closest('li, article') : null;
    if (!scope) {
      scope = el.parentElement;
      if (scope && scope.querySelectorAll('a[href]').length > 3) return '';
    }
    if (!scope) return '';
    var imgs = scope.querySelectorAll('img');
    if (imgs.length > 4) return '';
    for (var i = 0; i < imgs.length; i++) {
      if (imgLooksLikeIcon(imgs[i])) continue;
      var found = imageFromImgEl(imgs[i], baseUrl);
      if (found) return found;
    }
    var bg = scope.querySelector ? scope.querySelector('[style*="background"]') : null;
    if (bg) {
      var bgUrl = cssBackgroundUrl(bg.getAttribute('style') || '');
      if (bgUrl && imageUrlLooksReal(bgUrl)) {
        try { return new URL(bgUrl, baseUrl).toString(); } catch (e) {}
      }
    }
    return '';
  }

  // The site's declared icon (<link rel="icon">), best candidate wins.
  // Many sites serve no /favicon.ico at all.
  function iconFromDoc(doc, baseUrl) {
    var links = doc.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]');
    var best = '';
    var bestScore = -1;
    for (var i = 0; i < links.length; i++) {
      var el = links[i];
      var href = el.getAttribute('href') || '';
      if (!href) continue;
      var sizes = el.getAttribute('sizes') || '';
      var maxSize = 0;
      sizes.split(/\s+/).forEach(function (s) {
        var n = parseInt(s, 10);
        if (n > maxSize) maxSize = n;
      });
      var score = maxSize / 10;
      if (/svg/i.test(el.getAttribute('type') || '') || /\.svg($|\?)/i.test(href)) score += 30;
      if (/\.ico($|\?)/i.test(href)) score += 5;
      if (/apple-touch/i.test(el.getAttribute('rel') || '')) score += 8;
      if (score > bestScore) {
        try {
          best = new URL(href, baseUrl).toString();
          bestScore = score;
        } catch (e) {}
      }
    }
    return best;
  }

  function linkDescriptors(doc, baseUrl) {
    var out = [];
    var els = doc.querySelectorAll('a[href]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      // Results never live in site chrome; nav/header/footer links are noise.
      // (Search *fields* are not filtered this way: forms often sit in headers.)
      if (el.closest && el.closest('header, nav, footer')) continue;
      var href = el.getAttribute('href') || '';
      try { href = new URL(href, baseUrl).toString(); } catch (e) { continue; }
      var imgs = el.querySelectorAll('img');
      var image = '';
      var imgAlt = '';
      for (var ii = 0; ii < imgs.length; ii++) {
        if (!imgAlt) imgAlt = imgs[ii].getAttribute('alt') || imgs[ii].getAttribute('title') || '';
        if (!image) image = imageFromImgEl(imgs[ii], baseUrl);
        if (image && imgAlt) break;
      }
      var cardEl = el.closest ? (el.closest('li,article') || el.parentElement) : el.parentElement;
      if (!image) image = imageFromCardScope(el, baseUrl);
      if (!image) {
        var styleEl = el.querySelector('[style*="background"]') ||
          (el.getAttribute('style') ? el : null);
        if (styleEl) {
          var inlineBg = cssBackgroundUrl(styleEl.getAttribute('style') || '');
          if (inlineBg && imageUrlLooksReal(inlineBg)) {
            try { image = new URL(inlineBg, baseUrl).toString(); } catch (e) {}
          }
        }
      }
      var text = normText(el.textContent || '') ||
        normText(el.getAttribute('aria-label') || el.getAttribute('title') || '');
      var cardText = cardEl ? normText(cardEl.textContent || '').slice(0, 300) : '';
      out.push({
        href: href,
        text: text,
        imgAlt: imgAlt,
        imgInside: imgs.length > 0 || !!image,
        image: image,
        cardText: cardText
      });
    }
    return out;
  }

  async function searchSite(site, query, signal) {
    var home = await fetchText(site.url, signal);
    var homeDoc = parseHtml(home.text);
    site._icon = iconFromDoc(homeDoc, home.finalUrl) || site._icon || '';
    var homeLinks = linkDescriptors(homeDoc, home.finalUrl);

    // Candidate search URLs, most likely first. A named field submits
    // directly; an unnamed field (JS-driven search box, name="") trials
    // query-parameter names until one returns results; no field at all
    // falls back to a search-looking link's own parameter.
    var candidates = [];
    var field = Discovery.findSearchField(fieldDescriptors(homeDoc));
    var isPost = !!(field && Discovery.isPostForm(field));
    if (field && field.name) {
      if (isPost) {
        var post = Discovery.buildPostSearch(home.finalUrl, field, field.hiddenFields, query);
        if (post) candidates.push({ url: post.url, method: 'POST', body: post.body, strip: [field.name] });
      } else {
        var namedUrl = Discovery.buildSearchUrl(home.finalUrl, field, field.hiddenFields, query);
        if (namedUrl) candidates.push({ url: namedUrl, strip: [field.name] });
      }
    } else if (field && field.formAction) {
      var actionAbs = null;
      try { actionAbs = new URL(field.formAction, home.finalUrl).toString(); } catch (e) {}
      if (actionAbs) {
        Discovery.paramCandidates(homeLinks, actionAbs).slice(0, 4).forEach(function (param) {
          if (isPost) {
            var postTrial = Discovery.buildPostSearch(home.finalUrl, field, field.hiddenFields, query, param);
            if (postTrial) candidates.push({ url: postTrial.url, method: 'POST', body: postTrial.body, strip: [param] });
          } else {
            var url = Discovery.buildSearchUrl(home.finalUrl, field, field.hiddenFields, query, param);
            if (url) candidates.push({ url: url, strip: [param] });
          }
        });
      }
    }
    if (!candidates.length) {
      var linkParam = Discovery.findSearchLinkParam(homeLinks);
      if (linkParam) {
        var linkUrl = Discovery.buildLinkSearchUrl(linkParam, query);
        if (linkUrl) candidates.push({ url: linkUrl, strip: [linkParam.param] });
      }
    }
    if (!candidates.length) throw new Error('no search box found');

    var lastError = null;
    for (var c = 0; c < candidates.length; c++) {
      var candidate = candidates[c];
      var stripParams = ['single_result_redirect'].concat(candidate.strip);
      try {
        var found = await fetchText(candidate.url, signal, {
          method: candidate.method || 'GET',
          body: candidate.body || ''
        });
        var foundDoc = parseHtml(found.text);

        var finalUrl = new URL(found.finalUrl);
        var wantedUrl = new URL(candidate.url);
        if (finalUrl.pathname !== wantedUrl.pathname) {
          // Exact/single match redirected to the work's own page: that page
          // is the one result (its detected title, our ghost logic reused).
          var ghost = null;
          var ghostImage = '';
          if (Title) {
            var ghostCands = Title.gatherCandidates(foundDoc, finalUrl);
            ghost = Title.chooseGhostTitle(ghostCands);
            ghostImage = ghostCands.ogImage || '';
          }
          var single = Discovery.singleResult(ghost, found.finalUrl, stripParams, ghostImage);
          if (single.length) return single;
          lastError = new Error('search led to another page');
          continue;
        }

        var results = Discovery.extractResults(linkDescriptors(foundDoc, found.finalUrl), {
          baseUrl: found.finalUrl,
          homeUrl: site.url,
          searchUrl: candidate.url,
          query: query,
          stripParams: stripParams,
          type: site.type
        });
        if (results.length) return results;
        lastError = new Error('no results found');
      } catch (err) {
        if (signal && signal.aborted) throw err;
        lastError = err;
      }
    }
    throw lastError || new Error('no results found');
  }

  // --- rendering --------------------------------------------------------------
  function setStatus(siteId, status, extra) {
    if (!run) return;
    run.statusById[siteId] = Object.assign({ status: status }, extra || {});
  }

  function renderProgress() {
    progressList.textContent = '';
    if (!run) return;
    run.sites.forEach(function (site) {
      var state = run.statusById[site.id] || { status: 'pending' };
      var chip = document.createElement('span');
      chip.className = 'ld-chip ld-' + state.status;
      var dot = document.createElement('span');
      dot.className = 'ld-dot';
      var label = document.createElement('span');
      label.textContent = store.siteLabel(site.url) +
        (state.status === 'done' ? ' \u00b7 ' + (state.count || 0) : '') +
        (state.status === 'failed' ? ' \u00b7 failed' : '') +
        (state.note ? ' \u00b7 ' + state.note : '');
      chip.appendChild(dot);
      chip.appendChild(label);
      progressList.appendChild(chip);
    });
  }

  function blendBySite(results) {
    var buckets = new Map();
    var order = [];
    results.forEach(function (r) {
      if (!buckets.has(r.siteId)) { buckets.set(r.siteId, []); order.push(r.siteId); }
      buckets.get(r.siteId).push(r);
    });
    run.sites.forEach(function (site) {
      if (buckets.has(site.id) && order.indexOf(site.id) === -1) order.push(site.id);
    });
    var out = [];
    var index = 0;
    var progressed = true;
    while (progressed) {
      progressed = false;
      order.forEach(function (siteId) {
        var bucket = buckets.get(siteId);
        if (index < bucket.length) { out.push(bucket[index]); progressed = true; }
      });
      index++;
    }
    return out;
  }

  // Favicon with fallbacks: the site's declared icon first (found while
  // searching it), then the conventional paths, then the worker's favicon
  // resolver (which reads the site's declared <link rel="icon"> for sites
  // that serve no /favicon.ico at all).
  function makeFavicon(siteUrl, iconUrl, className, onFail) {
    var fav = document.createElement('img');
    if (className) fav.className = className;
    fav.alt = '';
    var candidates = [];
    function push(raw) {
      if (raw && candidates.indexOf(raw) === -1) candidates.push(raw);
    }
    push(iconUrl || '');
    try {
      var origin = new URL(siteUrl).origin;
      push(origin + '/favicon.ico');
      push(origin + '/favicon.png');
      push(origin + '/favicon.svg');
      push(origin + '/apple-touch-icon.png');
    } catch (e) {}
    if (!candidates.length) return fav;
    var idx = 0;
    var proxyTried = false;
    function finish() {
      if (typeof onFail === 'function') onFail();
      else fav.remove();
    }
    function tryProxy() {
      if (proxyTried) { finish(); return; }
      proxyTried = true;
      try {
        chrome.runtime.sendMessage({ type: 'ld-favicon', url: siteUrl }, function (reply) {
          if (chrome.runtime.lastError || !reply || !reply.ok || !reply.dataUrl) { finish(); return; }
          fav.src = reply.dataUrl;
        });
      } catch (err) {
        finish();
      }
    }
    fav.src = candidates[0];
    fav.addEventListener('error', function () {
      idx++;
      if (idx < candidates.length) fav.src = candidates[idx];
      else tryProxy();
    });
    return fav;
  }

  // Lemonary Library standard-mode card: portrait cover (0.68 ratio) with a
  // translucent site badge pill top-left, then the title below clamped to
  // two lines and a muted subtitle line.
  function resultCard(result) {
    var card = document.createElement('a');
    card.className = 'ld-lib-card';
    card.href = result.url;
    card.target = '_blank';
    card.rel = 'noopener';
    card.title = result.title;

    var cover = document.createElement('div');
    cover.className = 'ld-cover';

    var placeholder = document.createElement('div');
    placeholder.className = 'ld-cover-ph';
    placeholder.appendChild(makeFavicon(result.siteUrl, result.icon, 'ld-cover-ph-icon'));
    var initial = document.createElement('span');
    var initialMatch = normText(result.title).match(/[A-Za-z0-9]/);
    initial.textContent = initialMatch ? initialMatch[0].toUpperCase() : '?';
    placeholder.appendChild(initial);
    cover.appendChild(placeholder);

    if (result.image) {
      var coverImg = document.createElement('img');
      coverImg.className = 'ld-cover-img';
      coverImg.alt = '';
      coverImg.loading = 'lazy';
      // Direct hotlinks are blocked by some sites (hotlink protection,
      // referer checks). Try the extension worker's fetch once before
      // giving up and leaving the placeholder visible.
      var triedProxy = false;
      coverImg.addEventListener('error', function () {
        if (triedProxy) { coverImg.remove(); return; }
        triedProxy = true;
        try {
          chrome.runtime.sendMessage({ type: 'ld-fetch-image', url: result.image }, function (reply) {
            if (chrome.runtime.lastError || !reply || !reply.ok || !reply.dataUrl) {
              coverImg.remove();
              return;
            }
            coverImg.src = reply.dataUrl;
          });
        } catch (err) {
          coverImg.remove();
        }
      });
      coverImg.src = result.image;
      cover.appendChild(coverImg);
    }

    var badge = document.createElement('span');
    badge.className = 'ld-site-badge';
    badge.appendChild(makeFavicon(result.siteUrl, result.icon, 'ld-badge-icon'));
    var badgeText = document.createElement('span');
    badgeText.className = 'ld-badge-text';
    badgeText.textContent = result.siteName;
    badge.appendChild(badgeText);
    cover.appendChild(badge);

    var title = document.createElement('div');
    title.className = 'ld-lib-title';
    title.textContent = result.title;
    var subtitle = document.createElement('div');
    subtitle.className = 'ld-lib-sub';
    subtitle.textContent = result.newest ? ('Latest: ' + result.newest) : result.siteName;

    card.appendChild(cover);
    card.appendChild(title);
    card.appendChild(subtitle);
    return card;
  }

  function renderResults() {
    sectionsEl.textContent = '';
    failuresList.textContent = '';
    if (!run) return;

    var seen = new Set();
    var deduped = [];
    run.results.forEach(function (r) {
      var key = r.url + '|' + normText(r.title).toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      deduped.push(r);
    });

    var presentCount = SITE_TYPES.filter(function (type) {
      return deduped.some(function (r) { return r.siteType === type; });
    }).length;
    // Static equal columns: Manga, Anime, Novel side by side (one column
    // when only one type has results). Each column's grid is a fixed four
    // thumbnails across, so three categories show 12 thumbnails per row.
    sectionsEl.classList.toggle('ld-cols', presentCount > 1);
    sectionsEl.classList.toggle('ld-two', presentCount === 2);
    sectionsEl.classList.toggle('ld-three', presentCount >= 3);

    SITE_TYPES.forEach(function (type) {
      var inSection = deduped.filter(function (r) { return r.siteType === type; });
      if (!inSection.length) return;
      var blended = blendBySite(inSection);
      var section = document.createElement('section');
      var heading = document.createElement('h2');
      heading.textContent = TYPE_LABELS[type];
      section.appendChild(heading);
      var grid = document.createElement('div');
      grid.className = 'ld-grid';
      blended.forEach(function (r) { grid.appendChild(resultCard(r)); });
      section.appendChild(grid);
      sectionsEl.appendChild(section);
    });

    if (run.failures.length) {
      failuresSection.hidden = false;
      run.failures.forEach(function (failure) {
        var row = document.createElement('div');
        row.className = 'ld-fail-row';
        var name = document.createElement('span');
        name.className = 'ld-fail-name';
        name.textContent = store.siteLabel(failure.site.url);
        var why = document.createElement('span');
        why.className = 'ld-fail-why';
        why.textContent = failure.reason || '';
        var open = document.createElement('a');
        open.className = 'ld-open';
        open.href = failure.site.url;
        open.target = '_blank';
        open.rel = 'noopener';
        open.textContent = 'Open in browser';
        row.appendChild(name);
        row.appendChild(why);
        row.appendChild(open);
        failuresList.appendChild(row);
      });
    } else {
      failuresSection.hidden = true;
    }

    var pending = run.sites.filter(function (s) {
      var st = (run.statusById[s.id] || {}).status;
      return st === 'pending' || st === 'running';
    }).length;
    var finished = pending === 0 && run.sites.length > 0;
    if (finished && !deduped.length) {
      emptyNote.hidden = false;
      emptyNote.textContent = 'No results for \u201c' + run.query + '\u201d. Sites that could not be searched are listed below.';
    } else {
      emptyNote.hidden = true;
    }
    if (!run.sites.length) {
      statusLine.textContent = 'No saved sites yet \u2014 open any page and use \u2699 on the LemonDash bar to add one.';
    } else if (pending > 0) {
      statusLine.textContent = 'Searching sites\u2026';
    } else {
      statusLine.textContent = deduped.length
        ? deduped.length + ' result' + (deduped.length === 1 ? '' : 's') + ' for \u201c' + run.query + '\u201d'
        : 'Search finished with no results.';
    }
  }

  function renderAll() {
    renderProgress();
    renderResults();
  }

  var RENDERED_STRIP_PARAMS = ['single_result_redirect', 'q', 'query', 'search', 'keyword', 's', 'k'];

  // Ask the background worker to search the site in a rendered tab and turn
  // its raw outcome into results with the same pure extraction core.
  async function renderedFallback(site, query) {
    var response = await chrome.runtime.sendMessage({
      type: 'ld-rendered-search',
      url: site.url,
      query: query
    });
    if (!response || !response.ok || !response.result) {
      throw new Error((response && response.error) || 'rendered: failed');
    }
    var result = response.result;
    if (result.iconUrl) site._icon = result.iconUrl;
    var extracted = Discovery.extractResults(result.links || [], {
      baseUrl: result.finalUrl,
      homeUrl: site.url,
      searchUrl: result.finalUrl,
      query: query,
      stripParams: RENDERED_STRIP_PARAMS,
      type: site.type,
      // Home-baseline exclusion only applies when the search stayed on the
      // home page; after a navigation the destination page is the results.
      excludeUrls: result.kind === 'links' ? (result.baselineHrefs || []) : []
    });
    function buildSingle() {
      var single = Discovery.singleResult(result.title, result.finalUrl, RENDERED_STRIP_PARAMS, result.titleImage || '');
      if (single.length) {
        var singleNewest = Discovery.parseNewest(
          (result.links || []).map(function (l) { return l.cardText || l.text || ''; }).join(' '),
          site.type
        );
        if (singleNewest) single[0].newest = singleNewest;
      }
      return single;
    }
    var isSearchPath = false;
    try { isSearchPath = /search/i.test(new URL(result.finalUrl).pathname); } catch (e) {}
    if (isSearchPath) {
      if (extracted.length) return extracted;
      throw new Error('rendered: no results extracted');
    }
    // Genuine title page (detected in-page via entity/main heading): the
    // page itself is the one result, whatever related links it also has.
    if (result.kind === 'single' && result.title && result.titlePage) {
      var titleSingle = buildSingle();
      if (titleSingle.length) return titleSingle;
      if (extracted.length) return extracted;
      throw new Error('rendered: no title on destination page');
    }
    // Navigated somewhere that is not a title page (e.g. results served
    // from /browse?q=...): the extracted link list wins over treating the
    // destination as a single result.
    if (extracted.length) return extracted;
    if (result.kind === 'single' && result.title) {
      var fallbackSingle = buildSingle();
      if (fallbackSingle.length) return fallbackSingle;
    }
    throw new Error('rendered: no results extracted');
  }

  async function runSearch(query) {
    var token = ++runToken;
    if (currentController) currentController.abort();
    var controller = new AbortController();
    currentController = controller;

    run = {
      query: query,
      sites: [],
      statusById: {},
      results: [],
      failures: []
    };
    input.value = query;
    statusLine.textContent = 'Searching sites\u2026';
    renderAll();

    var sites = [];
    try {
      sites = (await store.load()).sites;
    } catch (err) {
      console.error('[LemonDash] load sites: ' + err);
    }
    if (token !== runToken) return;
    run.sites = sites;
    sites.forEach(function (site) { setStatus(site.id, 'pending'); });
    renderAll();
    if (!sites.length) return;

    function addResults(site, results) {
      results.forEach(function (r) {
        run.results.push({
          title: r.title,
          url: r.url,
          image: r.image || '',
          newest: r.newest || '',
          icon: site._icon || '',
          siteId: site.id,
          siteName: store.siteLabel(site.url),
          siteType: site.type,
          siteUrl: site.url
        });
      });
      setStatus(site.id, 'done', { count: results.length });
    }

    // Pipelined per site: fetch first; the moment a site's fetch fails it
    // queues for a rendered slot (pool cap mirrors Lemonary's 3 workers),
    // so fast failures start live tabs while slow fetches still run.
    var renderedActive = 0;
    var renderedQueue = [];
    function acquireRendered() {
      return new Promise(function (resolve) {
        if (renderedActive < RENDERED_POOL_SIZE) {
          renderedActive++;
          resolve();
        } else {
          renderedQueue.push(resolve);
        }
      });
    }
    function releaseRendered() {
      var next = renderedQueue.shift();
      if (next) next(); // slot transfers, renderedActive unchanged
      else renderedActive--;
    }

    await Promise.all(sites.map(async function (site) {
      setStatus(site.id, 'running');
      renderProgress();

      var results = null;
      var firstError = null;
      try {
        results = await searchSite(site, query, controller.signal);
      } catch (err) {
        if (token !== runToken || controller.signal.aborted) return;
        firstError = err;
      }

      if (!results) {
        setStatus(site.id, 'running', { note: 'live tab pending' });
        if (token === runToken) renderAll();
        await acquireRendered();
        if (token !== runToken || controller.signal.aborted) {
          releaseRendered();
          return;
        }
        setStatus(site.id, 'running', { note: 'in live tab' });
        renderAll();
        try {
          results = await renderedFallback(site, query);
        } catch (err) {
          releaseRendered();
          if (token !== runToken || controller.signal.aborted) return;
          var firstReason = firstError && firstError.message ? firstError.message : String(firstError);
          var renderedReason = err && err.message ? err.message : String(err);
          run.failures.push({
            site: site,
            reason: firstReason + ' \u00b7 ' + renderedReason
          });
          setStatus(site.id, 'failed');
          renderAll();
          return;
        }
        releaseRendered();
      }

      if (token !== runToken) return;
      addResults(site, results);
      renderAll();
    }));
  }

  // --- settings panel (gear beside the search button) ---------------------
  // Mirrors the floating bar's gear panel: Appear-on patterns plus inline-
  // editable address-only site rows, all through the same storage door.
  // Keep the two in sync (see AGENTS.md). There is no "+ this site" here:
  // an extension page has no site context to learn from.
  var settingsState = null;
  var settingsAddType = 'manga';

  function buildPills(container, value, onPick, small) {
    container.textContent = '';
    SITE_TYPES.forEach(function (type) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ld-pill' + (small ? ' ld-pill-small' : '') + (value === type ? ' ld-selected' : '');
      btn.textContent = TYPE_LABELS[type];
      btn.dataset.type = type;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', value === type ? 'true' : 'false');
      btn.addEventListener('click', function () { onPick(type); });
      container.appendChild(btn);
    });
  }

  function renderAddPills() {
    buildPills(addPillsEl, settingsAddType, function (type) {
      settingsAddType = type;
      renderAddPills();
    }, false);
  }
  renderAddPills();

  async function saveSettings(mutator) {
    settingsState = await store.update(mutator);
    renderAppearChips();
    renderSiteRows();
    return settingsState;
  }

  function renderAppearChips() {
    appearChipsEl.textContent = '';
    var patterns = settingsState ? settingsState.appearOn : [];
    if (!patterns.length) {
      var empty = document.createElement('span');
      empty.className = 'ld-appear-empty';
      empty.textContent = 'Every site';
      appearChipsEl.appendChild(empty);
      return;
    }
    patterns.forEach(function (pattern) {
      var chip = document.createElement('span');
      chip.className = 'ld-appear-chip';
      var label = document.createElement('span');
      label.textContent = pattern;
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ld-appear-x';
      remove.textContent = '\u00d7';
      remove.dataset.pattern = pattern;
      remove.title = 'Remove ' + pattern;
      remove.setAttribute('aria-label', 'Remove ' + pattern);
      chip.appendChild(label);
      chip.appendChild(remove);
      appearChipsEl.appendChild(chip);
    });
  }

  function renderSiteRows() {
    siteRowsEl.textContent = '';
    var sites = settingsState ? settingsState.sites : [];
    if (!sites.length) {
      var empty = document.createElement('div');
      empty.className = 'ld-empty';
      empty.textContent = 'No saved sites yet. Add one above.';
      siteRowsEl.appendChild(empty);
      return;
    }
    sites.forEach(function (site) {
      var row = document.createElement('div');
      row.className = 'ld-mgmt-row';
      row.dataset.siteId = site.id;

      var openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'ld-open-site';
      openBtn.title = 'Open site';
      openBtn.setAttribute('aria-label', 'Open site');
      openBtn.appendChild(makeFavicon(site.url, '', '', function () { openBtn.textContent = '\u2197'; }));

      var addr = document.createElement('input');
      addr.type = 'text';
      addr.className = 'ld-addr ld-addr-input';
      addr.value = site.url;
      addr.spellcheck = false;
      addr.autocomplete = 'off';
      addr.title = site.url;
      addr.setAttribute('aria-label', 'Site address');

      var pills = document.createElement('div');
      pills.className = 'ld-pills';
      pills.setAttribute('role', 'radiogroup');
      pills.setAttribute('aria-label', 'Site type');
      buildPills(pills, site.type, function (type) {
        saveSettings(function (state) {
          var fresh = state.sites.filter(function (s) { return s.id === site.id; })[0];
          if (fresh) fresh.type = type;
        }).catch(function (err) { console.error('[LemonDash] save pill: ' + err); });
      }, true);

      var removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'ld-mini';
      removeBtn.textContent = 'Remove';
      removeBtn.dataset.action = 'remove';

      row.appendChild(openBtn);
      row.appendChild(addr);
      row.appendChild(pills);
      row.appendChild(removeBtn);
      siteRowsEl.appendChild(row);
    });
  }

  async function loadSettings() {
    settingsState = await store.load();
    renderAppearChips();
    renderSiteRows();
  }

  // Saved sites are normalized (and sorted) by storage.js.

  function addAppearPattern(raw) {
    var pattern = store.normalizePattern(raw);
    if (!pattern) {
      appearError.textContent = 'Use a domain like your.site or *.your.site';
      return Promise.resolve(false);
    }
    if (settingsState && settingsState.appearOn.indexOf(pattern) !== -1) {
      appearError.textContent = 'Already in the list.';
      return Promise.resolve(false);
    }
    appearError.textContent = '';
    return saveSettings(function (state) {
      if (state.appearOn.indexOf(pattern) === -1) state.appearOn.push(pattern);
    }).then(function () { return true; });
  }

  // Anchor the dropdown directly under the gear: right edges aligned, top 8px
  // below the gear, clamped to 8px viewport margins. The header is sticky and
  // is the panel's positioned ancestor, so coordinates are header-relative.
  function positionSettingsPanel() {
    if (settingsPanel.hidden) return;
    var header = settingsBtn.closest('.ld-top');
    var hr = header.getBoundingClientRect();
    var gr = settingsBtn.getBoundingClientRect();
    var pw = settingsPanel.offsetWidth;
    var left = gr.right - hr.left - pw;
    var maxLeft = Math.max(8, hr.width - pw - 8);
    settingsPanel.style.left = Math.max(8, Math.min(left, maxLeft)) + 'px';
    settingsPanel.style.top = (gr.bottom - hr.top + 8) + 'px';
  }

  function closeSettingsPanel(restoreFocus) {
    if (settingsPanel.hidden) return;
    settingsPanel.hidden = true;
    settingsBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus) settingsBtn.focus();
  }

  function settingsEventInside(e) {
    // Use the dispatch-time path: clicking a pill re-renders its row (and the
    // add-form pills) synchronously, detaching e.target before the event
    // reaches document. contains(e.target) would then be false and dismiss
    // the panel. composedPath still knows the click came from inside it.
    var path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (path.indexOf(settingsPanel) !== -1 || path.indexOf(settingsBtn) !== -1) return true;
    return settingsPanel.contains(e.target) || settingsBtn.contains(e.target);
  }

  settingsBtn.addEventListener('click', function () {
    var opening = settingsPanel.hidden;
    settingsPanel.hidden = !opening;
    settingsBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
    if (opening) {
      positionSettingsPanel();
      loadSettings().catch(function (err) { console.error('[LemonDash] load settings: ' + err); });
    }
  });
  window.addEventListener('resize', positionSettingsPanel);
  // Dropdown dismissal (mirrors the floating bar's panel): outside click,
  // keyboard focus moving out of the panel, the window losing focus, or Esc
  // closes without moving the results underneath.
  document.addEventListener('click', function (e) {
    if (settingsPanel.hidden || settingsEventInside(e)) return;
    closeSettingsPanel(false);
  });
  document.addEventListener('focusin', function (e) {
    if (settingsPanel.hidden || settingsEventInside(e)) return;
    closeSettingsPanel(false);
  }, true);
  window.addEventListener('blur', function () {
    closeSettingsPanel(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || settingsPanel.hidden) return;
    closeSettingsPanel(true);
  });
  document.getElementById('closeSettingsBtn').addEventListener('click', function () {
    closeSettingsPanel(false);
  });
  document.getElementById('syncFileBtn').addEventListener('click', function () {
    try {
      var sent = chrome.runtime.sendMessage({ type: 'ld-open-sync' });
      if (sent && sent.catch) sent.catch(function () {});
    } catch (err) {
      console.error('[LemonDash] open sync page: ' + err);
    }
  });
  try {
    versionLabel.textContent = 'v' + chrome.runtime.getManifest().version;
  } catch (err) { /* extension runtime unavailable (static preview) */ }
  document.getElementById('appearAddBtn').addEventListener('click', function () {
    addAppearPattern(appearInput.value).then(function (added) {
      if (added) appearInput.value = '';
    });
  });
  appearInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      addAppearPattern(appearInput.value).then(function (added) {
        if (added) appearInput.value = '';
      });
    }
  });
  settingsPanel.addEventListener('click', function (e) {
    var removeChip = e.target.closest('.ld-appear-x');
    if (removeChip) {
      var pattern = removeChip.dataset.pattern;
      saveSettings(function (state) {
        state.appearOn = state.appearOn.filter(function (p) { return p !== pattern; });
      }).catch(function (err) { console.error('[LemonDash] remove pattern: ' + err); });
      return;
    }
    var row = e.target.closest('.ld-mgmt-row');
    if (!row || !settingsState) return;
    var site = settingsState.sites.filter(function (s) { return s.id === row.dataset.siteId; })[0];
    if (!site) return;
    if (e.target.closest('.ld-open-site')) {
      try {
        var sent = chrome.runtime.sendMessage({ type: 'ld-open-tab', url: site.url });
        if (sent && sent.catch) sent.catch(function () {});
      } catch (err) { window.open(site.url, '_blank', 'noopener'); }
      return;
    }
    if (e.target.closest('[data-action="remove"]')) {
      var siteId = site.id;
      saveSettings(function (state) {
        state.sites = state.sites.filter(function (s) { return s.id !== siteId; });
      }).catch(function (err) { console.error('[LemonDash] remove site: ' + err); });
    }
  });
  siteRowsEl.addEventListener('change', function (e) {
    var addr = e.target.closest('.ld-addr-input');
    if (!addr || !settingsState) return;
    var row = e.target.closest('.ld-mgmt-row');
    var site = settingsState.sites.filter(function (s) { return s.id === row.dataset.siteId; })[0];
    if (!site) return;
    var url = store.normalizeUrl(addr.value);
    var duplicate = url && settingsState.sites.some(function (s) { return s.id !== site.id && s.url === url; });
    if (!url || duplicate) {
      addr.classList.add('ld-invalid');
      addr.value = site.url;
      setTimeout(function () { addr.classList.remove('ld-invalid'); }, 1200);
      return;
    }
    if (url !== site.url) {
      var siteId = site.id;
      saveSettings(function (state) {
        var fresh = state.sites.filter(function (s) { return s.id === siteId; })[0];
        if (fresh) fresh.url = url;
      }).catch(function (err) { console.error('[LemonDash] save address: ' + err); });
    }
  });
  siteRowsEl.addEventListener('keydown', function (e) {
    var addr = e.target.closest('.ld-addr-input');
    if (!addr) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      addr.blur();
    } else if (e.key === 'Escape' && settingsState) {
      var row = e.target.closest('.ld-mgmt-row');
      var site = settingsState.sites.filter(function (s) { return s.id === row.dataset.siteId; })[0];
      if (site) addr.value = site.url;
      addr.blur();
    }
  });
  addFormEl.addEventListener('submit', function (e) {
    e.preventDefault();
    addError.textContent = '';
    var url = store.normalizeUrl(addUrlInput.value);
    if (!url) {
      addError.textContent = 'Enter a valid address, e.g. https://your.site/';
      return;
    }
    if (settingsState && settingsState.sites.some(function (s) { return s.url === url; })) {
      addError.textContent = 'That site is already saved.';
      return;
    }
    var entry = { id: 's' + Date.now().toString(36), url: url, type: settingsAddType };
    saveSettings(function (state) {
      if (!state.sites.some(function (s) { return s.url === url; })) state.sites.push(entry);
    }).then(function () {
      addUrlInput.value = '';
      settingsAddType = 'manga';
      renderAddPills();
    }).catch(function (err) { console.error('[LemonDash] add site: ' + err); });
  });
  document.getElementById('resetPosBtn').addEventListener('click', function () {
    saveSettings(function (state) {
      state.bar.x = null;
      state.bar.y = null;
      if (state.barBySite) {
        Object.keys(state.barBySite).forEach(function (host) {
          state.barBySite[host].x = null;
          state.barBySite[host].y = null;
        });
      }
    }).catch(function (err) { console.error('[LemonDash] reset position: ' + err); });
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var query = input.value.trim();
    if (!query) return;
    try {
      history.replaceState(null, '', '?q=' + encodeURIComponent(query));
    } catch (err) {}
    runSearch(query);
  });

  window.addEventListener('pagehide', function () {
    if (currentController) currentController.abort();
  });

  var initialQuery = '';
  try {
    initialQuery = new URLSearchParams(location.search).get('q') || '';
  } catch (err) {}
  if (initialQuery.trim()) {
    runSearch(initialQuery.trim());
  } else {
    statusLine.textContent = 'Type a title above to search every saved site.';
    input.focus(); // blank results page (toolbar button): ready to type
  }
})();
