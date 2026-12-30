// Page-title detection for the floating bar's ghost prefill.
//
// The pure chooser (chooseGhostTitle) takes plain candidate strings so it can
// be unit-tested in Node with fixtures. gatherCandidates() is the thin DOM
// adapter the content script (live page) and the results page (fetched page)
// share. No site-specific selectors: JSON-LD entity name, Open Graph title,
// main <h1>, breadcrumbs, then the cleaned document title.
(function (global) {
  'use strict';

  var ENTITY_TYPES = [
    'book', 'comicseries', 'comicbook', 'graphicnovel', 'movie',
    'tvseries', 'tvepisode', 'article', 'newsarticle', 'blogposting'
  ];

  var GENERIC_EXACT = {
    '': true, 'home': true, 'homepage': true, 'search': true,
    'search results': true, 'results': true, 'browse': true,
    'library': true, 'login': true, 'log in': true, 'sign in': true,
    'sign up': true, 'register': true, 'menu': true, 'manga': true,
    'anime': true, 'comics': true, 'books': true, 'movies': true,
    'loading': true, 'untitled': true, 'welcome': true
  };

  function normText(value) {
    return String(value || '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#0?39;|&apos;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normKey(value) {
    return normText(value).toLowerCase().replace(/[.!?]+$/, '').trim();
  }

  function brandKeys(siteName, hostname) {
    var keys = [];
    var site = normKey(siteName);
    if (site) keys.push(site);
    var host = String(hostname || '').toLowerCase().replace(/^www\./, '');
    var label = host.split('.')[0];
    if (label && label.length >= 3) keys.push(label);
    return keys;
  }

  function isBrandLed(text, brands) {
    var key = normKey(text);
    for (var i = 0; i < brands.length; i++) {
      var brand = brands[i];
      if (key === brand) return true;
      if (key.indexOf(brand + ' - ') === 0) return true;
      if (key.indexOf(brand + ' | ') === 0) return true;
      if (key.indexOf(brand + ': ') === 0) return true;
      if (key.indexOf(brand + ' \u2013 ') === 0) return true;
      if (key.indexOf(brand + ' \u2014 ') === 0) return true;
    }
    return false;
  }

  function acceptable(text, brands) {
    var value = normText(text);
    if (value.length < 2 || value.length > 160) return null;
    if (GENERIC_EXACT[normKey(value)]) return null;
    if (isBrandLed(value, brands)) return null;
    // Generic listing/search pages, not a work's title.
    if (/^search (manga|anime|comic|novel|book|movie|results?|for)\b/i.test(value)) return null;
    if (/^(browse|read|watch) (manga|anime|comics?|online)\b/i.test(value)) return null;
    return value;
  }

  // "Some Title | Category | Brand" -> "Some Title"; strips a trailing
  // "- Brand" and generic "read online free" tails. Safe on plain titles:
  // only a separator followed by more text is ever removed.
  function cleanSuffixed(value, brands) {
    var text = normText(value);
    if (!text) return text;
    if (text.indexOf(' | ') !== -1) {
      var first = normText(text.split(' | ')[0]);
      if (first.length >= 2 && !isBrandLed(first, brands)) return first;
      return text;
    }
    for (var i = 0; i < brands.length; i++) {
      var esc = brands[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var re = new RegExp('\\s+[-\\u2013\\u2014]\\s+' + esc + '\\s*$', 'i');
      if (re.test(text)) {
        text = normText(text.replace(re, ''));
        break;
      }
    }
    text = normText(text.replace(/[\s\-\u2013\u2014\u00b7|]+(read|watch)[^|]*\b(online|free|hd)\b[^|]*$/i, ''));
    return text;
  }

  function chooseGhostTitle(cands) {
    cands = cands || {};
    var brands = brandKeys(cands.siteName, cands.hostname);
    var i, picked;

    var jsonLd = Array.isArray(cands.jsonLd) ? cands.jsonLd.slice() : [];
    jsonLd.sort(function (a, b) {
      var ai = ENTITY_TYPES.indexOf(normKey(a && a.type));
      var bi = ENTITY_TYPES.indexOf(normKey(b && b.type));
      ai = ai === -1 ? 99 : ai;
      bi = bi === -1 ? 99 : bi;
      return ai - bi;
    });
    for (i = 0; i < jsonLd.length; i++) {
      if (!jsonLd[i]) continue;
      var type = normKey(jsonLd[i].type);
      if (ENTITY_TYPES.indexOf(type) === -1) continue;
      picked = acceptable(jsonLd[i].name, brands);
      if (picked) return picked;
    }

    picked = acceptable(cands.breadcrumbLast, brands);
    if (picked) return picked;

    picked = acceptable(cleanSuffixed(cands.ogTitle, brands), brands);
    if (picked) return picked;

    picked = acceptable(cleanSuffixed(cands.twitterTitle, brands), brands);
    if (picked) return picked;

    var h1s = Array.isArray(cands.h1s) ? cands.h1s.slice() : [];
    h1s.sort(function (a, b) {
      var ac = a && a.inChrome ? 1 : 0;
      var bc = b && b.inChrome ? 1 : 0;
      return ac - bc;
    });
    for (i = 0; i < h1s.length; i++) {
      picked = acceptable(h1s[i] && h1s[i].text, brands);
      if (picked) return picked;
    }

    picked = acceptable(cands.urlQuery, brands);
    if (picked) return picked;

    var docTitle = normText(cands.docTitle);
    if (!/^search results?\b/i.test(docTitle)) {
      picked = acceptable(cleanSuffixed(docTitle, brands), brands);
      if (picked) return picked;
    }
    return null;
  }

  function metaContent(doc, attr, value) {
    var el = doc.querySelector('meta[' + attr + '="' + value + '"]');
    return el ? normText(el.getAttribute('content')) : '';
  }

  function collectJsonLd(doc) {
    var out = [];
    var scripts = doc.querySelectorAll('script[type="application/ld+json"]');
    function visit(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (Array.isArray(node['@graph'])) node['@graph'].forEach(visit);
      var type = node['@type'];
      if (Array.isArray(type)) type = type[0];
      var name = node.name || node.headline || '';
      if (type && name) out.push({ type: String(type), name: normText(name) });
      if (node.itemListElement) {
        var list = node.itemListElement;
        if (Array.isArray(list) && normKey(type) === 'breadcrumbList' && list.length) {
          var last = list[list.length - 1];
          if (last && last.name) out.push({ type: '__breadcrumbLast', name: normText(last.name) });
        }
      }
    }
    for (var i = 0; i < scripts.length; i++) {
      try { visit(JSON.parse(scripts[i].textContent || '')); } catch (e) { /* not JSON-LD */ }
    }
    return out;
  }

  function gatherCandidates(doc, loc) {
    var jsonLd = collectJsonLd(doc);
    var breadcrumbLast = '';
    for (var i = 0; i < jsonLd.length; i++) {
      if (jsonLd[i].type === '__breadcrumbLast') breadcrumbLast = jsonLd[i].name;
    }
    var navLinks = doc.querySelectorAll('nav[aria-label*="breadcrumb" i] a, [aria-label="Breadcrumb"] a');
    if (navLinks.length) breadcrumbLast = normText(navLinks[navLinks.length - 1].textContent);

    var h1s = [];
    var h1Els = doc.querySelectorAll('h1');
    for (var j = 0; j < h1Els.length; j++) {
      var el = h1Els[j];
      var inChrome = !!(el.closest && el.closest('header, nav, [role="banner"], [role="navigation"]'));
      h1s.push({ text: normText(el.textContent), inChrome: inChrome });
    }

    var urlQuery = '';
    var search = (loc && loc.search) || '';
    try {
      var params = new URLSearchParams(search);
      var names = ['q', 'query', 'search', 'keyword', 's', 'k'];
      for (var k = 0; k < names.length; k++) {
        var v = params.get(names[k]);
        if (v && v.trim()) { urlQuery = v; break; }
      }
    } catch (e) { /* no query string */ }

    return {
      jsonLd: jsonLd,
      breadcrumbLast: breadcrumbLast,
      ogTitle: metaContent(doc, 'property', 'og:title'),
      ogImage: metaContent(doc, 'property', 'og:image'),
      twitterTitle: metaContent(doc, 'name', 'twitter:title'),
      h1s: h1s,
      urlQuery: urlQuery,
      docTitle: normText(doc.title || ''),
      siteName: metaContent(doc, 'property', 'og:site_name'),
      hostname: (loc && loc.hostname) || (doc.location && doc.location.hostname) || ''
    };
  }

  function detectPageTitle(doc, loc) {
    return chooseGhostTitle(gatherCandidates(doc, loc || (doc && doc.location) || {}));
  }

  var api = {
    normText: normText,
    cleanSuffixed: cleanSuffixed,
    chooseGhostTitle: chooseGhostTitle,
    gatherCandidates: gatherCandidates,
    detectPageTitle: detectPageTitle
  };
  global.LemonDashTitle = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
