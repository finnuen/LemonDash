// Generic per-site search discovery + result extraction, as pure functions
// over plain descriptors so they are testable in Node. The DOM adapters in
// results/results.js turn a fetched page into descriptors; everything here
// is the same scoring Lemonary's search_watch.js uses on live pages, minus
// the visibility checks a static DOMParser document cannot answer.
(function (global) {
  'use strict';

  var BAD_SUFFIX_SEGMENTS = {
    collections: true, works: true, info: true, edit: true, report: true,
    reviews: true, review: true, episodes: true, news: true
  };

  var STOPLIST_EXACT = {
    '': true, 'home': true, 'info': true, 'collections': true, 'works': true,
    'read': true, 'more': true, 'view all': true, 'see all': true,
    'sign in': true, 'log in': true, 'register': true, 'menu': true,
    'close': true, 'back': true, 'next': true, 'previous': true,
    'search': true, 'browse': true, 'chapter': true, 'chapters': true,
    'edit': true, 'report': true
  };

  function normText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function normKey(value) {
    return normText(value).toLowerCase();
  }

  function attrText(desc) {
    return [
      desc.name || '', desc.id || '', desc.placeholder || '',
      desc.ariaLabel || '', desc.title || '', desc.labelText || '',
      desc.enterKeyHint || '', desc.className || ''
    ].join(' ');
  }

  function searchLike(desc) {
    return /search|query|keyword|find|title|\bq\b/i.test(attrText(desc));
  }

  var BLOCKED_TYPES = /^(hidden|password|email|checkbox|radio|file|submit|button|image|reset|number|date|tel|url)$/;

  function isTextField(desc) {
    if (!desc || desc.disabled || desc.readOnly) return false;
    if (desc.tagName && String(desc.tagName).toUpperCase() === 'TEXTAREA') return true;
    var type = String(desc.type || 'text').toLowerCase();
    return !BLOCKED_TYPES.test(type);
  }

  function isBlocked(desc) {
    return /newsletter|subscribe|login|password|comment|review|coupon|promo/i.test(attrText(desc));
  }

  function scoreField(desc) {
    if (!isTextField(desc) || isBlocked(desc)) return -Infinity;
    var score = 0;
    var type = String(desc.type || '').toLowerCase();
    if (type === 'search') score += 100;
    if (searchLike(desc)) score += 40;
    // Short conventional search parameter names carry no keyword to match.
    if (/^(q|s|k|search|query|keyword|term|keywords)$/i.test(String(desc.name || '').trim())) score += 20;
    var formText = [
      desc.formAction || '', desc.formId || '', desc.formClass || '',
      desc.formRole || '', desc.formLabel || ''
    ].join(' ').toLowerCase();
    if (/search|query|find/.test(formText)) score += 35;
    if (String(desc.enterKeyHint || '').toLowerCase() === 'search') score += 20;
    if (desc.inTopHalf) score += 5;
    if (desc.formAction != null || desc.hasForm) score += 4;
    return score;
  }

  // Port of search_watch.js findInput(): best-scoring field at >= 40, else a
  // lone visible text field is likely the search box.
  function findSearchField(descs) {
    var best = null;
    var bestScore = -1;
    for (var i = 0; i < descs.length; i++) {
      var score = scoreField(descs[i]);
      if (score > bestScore) { bestScore = score; best = descs[i]; }
    }
    if (best && bestScore >= 40) return best;
    var fallback = null;
    var count = 0;
    for (var j = 0; j < descs.length; j++) {
      if (!isTextField(descs[j]) || isBlocked(descs[j])) continue;
      fallback = descs[j];
      count++;
    }
    return count === 1 ? fallback : null;
  }

  // paramName overrides the field name for forms whose search input has no
  // name attribute (JS-driven search boxes): the caller trials candidates
  // from paramCandidates() until one returns results.
  function buildSearchUrl(homeUrl, field, hiddenFields, query, paramName) {
    if (!field || !normText(query)) return null;
    var name = field.name || paramName || '';
    if (!name) return null;
    if (field.formMethod && String(field.formMethod).toUpperCase() !== 'GET') return null;
    var url;
    try {
      url = field.formAction ? new URL(field.formAction, homeUrl) : new URL(homeUrl);
    } catch (e) {
      return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    (hiddenFields || []).forEach(function (hidden) {
      if (hidden && hidden.name && hidden.name !== name) {
        url.searchParams.set(hidden.name, hidden.value || '');
      }
    });
    url.searchParams.set(name, query);
    return url.toString();
  }

  function isPostForm(field) {
    return !!(field && String(field.formMethod || '').trim().toLowerCase() === 'post');
  }

  // POST search forms submit their fields as a form-encoded body. The runner
  // fetches actionUrl with method POST and this body, then extracts results
  // from the response the same way as a GET search.
  function buildPostSearch(actionOrHome, field, hiddenFields, query, paramName) {
    if (!field || !normText(query)) return null;
    var name = field.name || paramName || '';
    if (!name) return null;
    var url;
    try {
      var action = field.formAction || actionOrHome;
      url = new URL(action, actionOrHome);
    } catch (e) {
      return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    var params = new URLSearchParams();
    (hiddenFields || []).forEach(function (hidden) {
      if (hidden && hidden.name && hidden.name !== name) {
        params.set(hidden.name, hidden.value || '');
      }
    });
    params.set(name, query);
    return { url: url.toString(), body: params.toString(), param: name };
  }

  // Query-parameter candidates for an unnamed search field, most likely
  // first: names already used by links to the same action path (scored),
  // then the conventional spellings. Purely a trial order — the runner
  // stops at the first candidate that actually returns results.
  function paramCandidates(links, actionUrl) {
    var actionPath;
    try { actionPath = new URL(actionUrl).pathname; } catch (e) { return []; }
    var scored = new Map();
    (links || []).forEach(function (link) {
      var url;
      try { url = new URL(link.href); } catch (e) { return; }
      if (url.pathname !== actionPath) return;
      url.searchParams.forEach(function (_value, key) {
        var score = PARAM_SCORES[key.toLowerCase()];
        if (score != null) scored.set(key, Math.max(scored.get(key) || 0, score));
      });
    });
    var out = Array.from(scored.entries())
      .sort(function (a, b) { return b[1] - a[1]; })
      .map(function (entry) { return entry[0]; });
    ['q', 'query', 'search', 'keyword', 's', 'k'].forEach(function (name) {
      if (out.indexOf(name) === -1) out.push(name);
    });
    return out;
  }

  var PARAM_SCORES = { q: 40, query: 30, search: 20, keyword: 15, s: 10, k: 5 };

  // Fallback when the home page's search box is a link/button toggle with no
  // form to submit: reuse a search-looking link's own query parameter name.
  function findSearchLinkParam(links) {
    var best = null;
    var bestScore = -Infinity;
    (links || []).forEach(function (link) {
      var url;
      try { url = new URL(link.href); } catch (e) { return; }
      var param = null;
      var paramScore = -Infinity;
      url.searchParams.forEach(function (_value, key) {
        var s = PARAM_SCORES[key.toLowerCase()];
        if (s != null && s > paramScore) { paramScore = s; param = key; }
      });
      if (!param) return;
      var score = paramScore;
      if (/search/i.test(url.pathname)) score += 50;
      if (score > bestScore) {
        bestScore = score;
        best = { base: url.origin + url.pathname, param: param };
      }
    });
    return best;
  }

  function buildLinkSearchUrl(linkParam, query) {
    if (!linkParam || !normText(query)) return null;
    var url = new URL(linkParam.base);
    url.searchParams.set(linkParam.param, query);
    return url.toString();
  }

  function cleanUrl(rawUrl, baseUrl, stripParams) {
    var url = new URL(rawUrl, baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    (stripParams || []).forEach(function (name) {
      if (name) url.searchParams.delete(name);
    });
    return url;
  }

  function normUrlKey(url) {
    var path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
    return url.origin + path + url.search;
  }

  function titleFromAlt(alt) {
    var text = normText(alt);
    if (!text) return '';
    var m = text.match(/cover(?:\s+image)?\s+for\s+(?:the\s+)?(?:manga|anime|series|book|novel|manhwa|manhua|comic|show)?\s*(?:called|:|titled)?\s*(.+)$/i);
    if (m) return normText(m[1]);
    m = text.match(/^cover\s+of\s+(.+)$/i);
    if (m) return normText(m[1]);
    if (/^(cover|image|poster|thumbnail|banner)\b/i.test(text)) return '';
    return text;
  }

  function queryTokens(query) {
    var set = {};
    normKey(query).split(/[^a-z0-9]+/).forEach(function (word) {
      if (word.length >= 3) set[word] = true;
    });
    return Object.keys(set);
  }

  function formatChapterNumber(numText) {
    var n = parseFloat(numText);
    if (!isFinite(n)) return '';
    return Number.isInteger(n) ? String(n) : String(n);
  }

  // Pulls the newest chapter/episode mention out of a result card's text:
  // "Ch. 1147", "Chapter 1147", "EP 20", "Latest: Episode 20". Only
  // keyword-adjacent numbers count, so years and ratings never leak in.
  // When several chapters are listed the largest wins (newest).
  function parseNewest(text, typeHint) {
    var t = normText(text);
    if (!t) return '';
    function kindOf(keyword) {
      return normText(keyword).toLowerCase().indexOf('ep') === 0 ? 'ep' : 'ch';
    }
    function format(kind, numText) {
      var display = formatChapterNumber(numText);
      if (!display) return '';
      return (kind === 'ep' ? 'Eps ' : 'Ch. ') + display;
    }
    var m = t.match(/(?:newest|latest)\s*[:\-]?\s*(chapters?|chs?\.?|episodes?|eps?\.?)\s*#?\s*(\d+(?:\.\d+)?)/i);
    if (m) return format(kindOf(m[1]), m[2]);
    m = t.match(/(?:newest|latest)\s*[:\-]?\s*#?\s*(\d+(?:\.\d+)?)/i);
    if (m) return format(typeHint === 'anime' ? 'ep' : 'ch', m[1]);
    // AniList-style anime cards carry the episode count bare between the
    // year and the title: "TV 2002 220 Naruto" (movies excluded: their
    // trailing 1 is a movie count, not an episode count).
    if (typeHint === 'anime') {
      m = t.match(/^(?:TV|ONA|OVA|SPECIAL)\s+\d{4}\s+(\d{1,5})\b/i);
      if (m) return format('ep', m[1]);
    }
    function collect(pattern, flags) {
      var out = [];
      var re = new RegExp(pattern, flags || 'gi');
      var mm;
      while ((mm = re.exec(t)) !== null) out.push(parseFloat(mm[1]));
      return out;
    }
    // Squashed card text glues words together ("FINISHEDCH.700"), which a
    // word boundary before CH would miss; the dotted uppercase form is
    // distinctive enough to match without one.
    var chNums = collect('(?:^|[^A-Za-z])(?:chapters?|chs?\\.?)\\s*#?\\s*(\\d+(?:\\.\\d+)?)')
      .concat(collect('CH\\.(\\d+)', 'g'));
    var epNums = collect('(?:^|[^A-Za-z])(?:episodes?|eps?\\.?|ep)\\s*#?\\s*(\\d+(?:\\.\\d+)?)');
    function maxOf(nums) { return nums.length ? String(Math.max.apply(null, nums)) : ''; }
    if (typeHint === 'anime' && epNums.length) return format('ep', maxOf(epNums));
    if (chNums.length) return format('ch', maxOf(chNums));
    if (epNums.length) return format('ep', maxOf(epNums));
    return '';
  }

  // links: [{href, text, imgAlt, imgInside, image}] in document order.
  // image is the resolved cover <img> URL when the anchor carries one.
  // opts: {baseUrl, homeUrl, searchUrl, query, stripParams, excludeUrls}
  // excludeUrls (rendered same-page search only): hrefs already present on
  // the home page before searching, so trending/home links are not mistaken
  // for results when the search never navigates.
  function extractResults(links, opts) {
    opts = opts || {};
    var baseUrl = opts.baseUrl || opts.homeUrl;
    var baseOrigin;
    try { baseOrigin = new URL(baseUrl).origin; } catch (e) { return []; }
    var homeKey = null;
    var searchKey = null;
    try { homeKey = normUrlKey(cleanUrl(opts.homeUrl, baseUrl, opts.stripParams)); } catch (e) {}
    try {
      var sUrl = cleanUrl(opts.searchUrl, baseUrl, []);
      if (sUrl) { sUrl.search = ''; searchKey = normUrlKey(sUrl); }
    } catch (e) {}

    var tokens = queryTokens(opts.query || '');
    var excludeKeys = new Set();
    (opts.excludeUrls || []).forEach(function (raw) {
      try {
        var cleaned = cleanUrl(raw, baseUrl, opts.stripParams);
        if (cleaned) excludeKeys.add(normUrlKey(cleaned));
      } catch (e) {}
    });
    var byUrl = new Map();

    // Pre-pass: cover duplicates (poster anchors with no text) are skipped
    // as title candidates below, so harvest their image/newest by URL first
    // and merge into whichever sibling candidate wins the title.
    function resolveImage(raw) {
      var text = normText(raw);
      if (!text) return '';
      try {
        var u = cleanUrl(text, baseUrl, []);
        return u ? u.toString() : '';
      } catch (e) { return ''; }
    }
    var imageByKey = new Map();
    var newestByKey = new Map();
    (links || []).forEach(function (link) {
      var key = null;
      try {
        var u = cleanUrl(link.href, baseUrl, opts.stripParams);
        if (u && u.origin === baseOrigin) key = normUrlKey(u);
      } catch (e) {}
      if (!key) return;
      if (!imageByKey.has(key)) {
        var resolved = resolveImage(link.image);
        if (resolved) imageByKey.set(key, resolved);
      }
      if (!newestByKey.has(key)) {
        var foundNewest = parseNewest(link.cardText || '', opts.type);
        if (foundNewest) newestByKey.set(key, foundNewest);
      }
    });

    (links || []).forEach(function (link, order) {
      var url;
      try { url = cleanUrl(link.href, baseUrl, opts.stripParams); } catch (e) { return; }
      if (!url || url.origin !== baseOrigin) return;
      var key = normUrlKey(url);
      if (key === homeKey || key === searchKey) return;
      if (excludeKeys.has(key)) return;

      var altTitle = titleFromAlt(link.imgAlt);
      var textTitle = normText(link.text);
      if (textTitle.indexOf(' | ') !== -1) {
        var first = normText(textTitle.split(' | ')[0]);
        if (first.length >= 2) textTitle = first;
      }
      var title = textTitle;
      if (!title || /^(cover|image)\b/i.test(title)) title = altTitle;
      if (!title || title.length < 2 || title.length > 180) return;
      if (STOPLIST_EXACT[normKey(title)]) return;
      if (/^(chapter|episode|vol\.?|volume|part)\s*\d+/i.test(title)) return;

      var newest = parseNewest(link.cardText || '', opts.type) || parseNewest(title, opts.type) ||
        newestByKey.get(key) || '';

      var segments = url.pathname.split('/').filter(Boolean);
      var lastSeg = normKey(segments.length ? segments[segments.length - 1] : '');
      var score = 0;
      if (title.length >= 3) score += 10;
      if (link.imgInside || link.imgAlt) score += 6;
      if (altTitle && altTitle !== normText(link.imgAlt)) score += 10;
      if (segments.length >= 2) score += 4;
      if (BAD_SUFFIX_SEGMENTS[lastSeg]) score -= 25;
      if (/chapter|episode/.test(lastSeg)) score -= 20;
      if (tokens.length) {
        var titleKey = normKey(title);
        var hits = tokens.filter(function (t) { return titleKey.indexOf(t) !== -1; }).length;
        if (hits === tokens.length) score += 10;
        else if (hits > 0) score += 4;
      }
      if (score < 12) return;

      var existing = byUrl.get(key);
      var image = resolveImage(link.image) || imageByKey.get(key) || '';
      if (!existing || score > existing.score ||
          (score === existing.score && title.length > existing.title.length)) {
        byUrl.set(key, {
          title: title,
          url: url.toString(),
          image: image || (existing ? existing.image : ''),
          newest: newest || (existing ? existing.newest : ''),
          score: score,
          order: existing ? existing.order : order
        });
      } else {
        if (image && !existing.image) existing.image = image;
        if (newest && !existing.newest) existing.newest = newest;
      }
    });

    return Array.from(byUrl.values())
      .sort(function (a, b) { return a.order - b.order; })
      .map(function (r) {
        return { title: r.title, url: r.url, image: r.image || '', newest: r.newest || '' };
      });
  }

  // A search that redirected to a title page (exact/single match): the page
  // itself is the one result. image is the page's og:image when known.
  function singleResult(title, finalUrl, stripParams, image) {
    var cleanTitle = normText(title);
    if (!cleanTitle) return [];
    var url;
    try { url = cleanUrl(finalUrl, finalUrl, stripParams); } catch (e) { return []; }
    if (!url) return [];
    var cleanImage = '';
    var rawImage = normText(image);
    if (rawImage) {
      try {
        var imageUrl = cleanUrl(rawImage, finalUrl, []);
        if (imageUrl) cleanImage = imageUrl.toString();
      } catch (e) {}
    }
    return [{ title: cleanTitle, url: url.toString(), image: cleanImage, newest: '' }];
  }

  var api = {
    scoreField: scoreField,
    findSearchField: findSearchField,
    buildSearchUrl: buildSearchUrl,
    isPostForm: isPostForm,
    buildPostSearch: buildPostSearch,
    paramCandidates: paramCandidates,
    findSearchLinkParam: findSearchLinkParam,
    buildLinkSearchUrl: buildLinkSearchUrl,
    extractResults: extractResults,
    parseNewest: parseNewest,
    singleResult: singleResult,
    titleFromAlt: titleFromAlt,
    cleanUrl: cleanUrl
  };
  global.LemonDashSearch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
