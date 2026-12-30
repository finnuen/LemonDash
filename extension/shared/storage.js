// LemonDash state: the single door for settings and saved sites.
// One record in chrome.storage.local:
//   { sites: [{id, url, type}], appearOn: [hostPattern],
//     bar: {collapsed, x, y}, barBySite: {hostKey: {collapsed, x, y}} }
// The floating bar remembers its position and collapsed state per hostname in
// barBySite via hostKey()/barForSite(). A host with no entry starts collapsed
// at the default position; the legacy global `bar` is kept so old records and
// exported JSON still load, but it is never copied onto a new host.
// Every surface (floating bar, results page, background) goes through here.
// Sites have no name: the address is the identity, and siteLabel(url)
// derives the display label from it. Records saved by older versions may
// carry a name field; normalization drops it.
(function (global) {
  'use strict';

  var KEY = 'lemondash.state.v1';
  var SITE_TYPES = ['manga', 'anime', 'novel'];

  function defaults() {
    return { sites: [], appearOn: [], bar: { collapsed: true, x: null, y: null }, barBySite: {} };
  }

  function normalizeUrl(input) {
    var text = String(input || '').trim();
    if (!text) return null;
    if (!/^https?:\/\//i.test(text)) text = 'https://' + text;
    try {
      var url = new URL(text);
      url.hash = '';
      return url.toString();
    } catch (e) {
      return null;
    }
  }

  function normalizeSite(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    var url = normalizeUrl(raw.url);
    if (!url) return null;
    return {
      id: String(raw.id || ('s' + Date.now().toString(36) + '-' + index)),
      url: url,
      type: (raw.type === 'anime' || raw.type === 'novel') ? raw.type : 'manga'
    };
  }

  function siteTypeRank(type) {
    var rank = SITE_TYPES.indexOf(type);
    return rank === -1 ? SITE_TYPES.length : rank;
  }

  // Saved links are listed Manga -> Anime -> Novel, and A to Z by label
  // (address) inside each type. Every surface reads the normalized state, so
  // sorting here keeps the bar panel, results panel and dropdown in step.
  function sortSites(sites) {
    return (Array.isArray(sites) ? sites.slice() : []).sort(function (a, b) {
      var ta = siteTypeRank(a && a.type);
      var tb = siteTypeRank(b && b.type);
      if (ta !== tb) return ta - tb;
      var la = siteLabel(a && a.url).toLowerCase();
      var lb = siteLabel(b && b.url).toLowerCase();
      if (la < lb) return -1;
      if (la > lb) return 1;
      var ua = String((a && a.url) || '');
      var ub = String((b && b.url) || '');
      return ua < ub ? -1 : (ua > ub ? 1 : 0);
    });
  }

  // Display label for a saved site: hostname (www stripped), plus the path
  // when it is more than the root.
  function siteLabel(url) {
    var normalized = normalizeUrl(url);
    if (!normalized) return String(url || '');
    try {
      var parsed = new URL(normalized);
      var host = parsed.hostname.replace(/^www\./, '');
      var path = parsed.pathname.replace(/\/+$/, '');
      return path ? host + path : host;
    } catch (e) {
      return normalized;
    }
  }

  var HOST_LABELS_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

  // Accepts "your.site", "*.your.site", "*", a full URL (hostname is taken),
  // or a host with a path (path dropped). Returns the stored pattern or null.
  function normalizePattern(input) {
    var text = String(input || '').trim().toLowerCase();
    if (!text || /\s/.test(text)) return null;
    if (text === '*') return '*';
    var wildcard = false;
    if (text.indexOf('*.') === 0) {
      wildcard = true;
      text = text.slice(2);
    }
    var host = text;
    if (text.indexOf('://') !== -1 || text.indexOf('/') !== -1) {
      var normalized = normalizeUrl(text);
      if (!normalized) return null;
      try { host = new URL(normalized).hostname; } catch (e) { return null; }
    }
    host = host.replace(/^www\./, '');
    if (!HOST_LABELS_RE.test(host)) return null;
    // A lone label is only credible as a real host when it is "localhost"
    // or carries a dot; anything else is almost certainly a typo'd word.
    if (host.indexOf('.') === -1 && host !== 'localhost') return null;
    return wildcard ? '*.' + host : host;
  }

  function normalizeAppearOn(raw) {
    var out = [];
    if (!Array.isArray(raw)) return out;
    raw.forEach(function (entry) {
      var pattern = normalizePattern(entry);
      if (pattern && out.indexOf(pattern) === -1) out.push(pattern);
    });
    return out;
  }

  // "*.your.site" matches the apex and any subdomain; "*" matches all;
  // anything else is an exact hostname match. A leading "www." is ignored on
  // both sides: normalizePattern strips it from stored patterns, so a page on
  // www.your.site must still match a "your.site" pattern.
  function hostMatches(pattern, hostname) {
    var host = String(hostname || '').toLowerCase().replace(/^www\./, '');
    if (!host || !pattern) return false;
    if (pattern === '*') return true;
    var p = String(pattern).toLowerCase();
    if (p.indexOf('*.') === 0) {
      var base = p.slice(2).replace(/^www\./, '');
      return host === base || host.slice(-(base.length + 1)) === '.' + base;
    }
    return host === p.replace(/^www\./, '');
  }

  function matchesAppearOn(appearOn, hostname) {
    if (!appearOn || !appearOn.length) return true; // empty list = everywhere
    for (var i = 0; i < appearOn.length; i++) {
      if (hostMatches(appearOn[i], hostname)) return true;
    }
    return false;
  }

  function finiteOrNull(value) {
    if (value == null || value === '') return null; // Number(null) is 0, not "unset"
    var n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  // Per-site bar memory is keyed by hostname (lowercase, www stripped) so
  // your.site and www.your.site share a remembered position.
  function hostKey(hostname) {
    return String(hostname || '').trim().toLowerCase().replace(/^www\./, '');
  }

  // New hosts start collapsed; an explicit stored false (the user expanded
  // the bar on that host) is kept.
  function normalizeBar(raw) {
    if (!raw || typeof raw !== 'object') return { collapsed: true, x: null, y: null };
    return {
      collapsed: raw.collapsed !== false,
      x: finiteOrNull(raw.x),
      y: finiteOrNull(raw.y)
    };
  }

  function normalizeBarBySite(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.keys(raw).forEach(function (key) {
      var host = hostKey(key);
      if (!host) return;
      out[host] = normalizeBar(raw[key]);
    });
    return out;
  }

  // The live bar state for one host: its own remembered entry when present,
  // otherwise the default (collapsed, default position). The legacy global
  // `bar` is deliberately ignored for hosts without an entry. Returns a fresh
  // copy.
  function barForSite(state, hostname) {
    var key = hostKey(hostname);
    var map = state && state.barBySite;
    if (key && map && Object.prototype.hasOwnProperty.call(map, key) && map[key]) {
      return normalizeBar(map[key]);
    }
    return normalizeBar(null);
  }

  function normalizeState(raw) {
    var state = defaults();
    if (!raw || typeof raw !== 'object') return state;
    if (Array.isArray(raw.sites)) {
      state.sites = sortSites(raw.sites.map(normalizeSite).filter(Boolean));
    }
    state.appearOn = normalizeAppearOn(raw.appearOn);
    state.bar = normalizeBar(raw.bar);
    state.barBySite = normalizeBarBySite(raw.barBySite);
    return state;
  }

  async function load() {
    var result = await chrome.storage.local.get(KEY);
    return normalizeState(result ? result[KEY] : null);
  }

  async function save(state) {
    var normalized = normalizeState(state);
    await chrome.storage.local.set({ [KEY]: normalized });
    return normalized;
  }

  async function update(mutator) {
    var state = await load();
    mutator(state);
    return save(state);
  }

  var api = {
    KEY: KEY,
    defaults: defaults,
    normalizeUrl: normalizeUrl,
    normalizeSite: normalizeSite,
    siteLabel: siteLabel,
    sortSites: sortSites,
    normalizePattern: normalizePattern,
    normalizeAppearOn: normalizeAppearOn,
    hostMatches: hostMatches,
    matchesAppearOn: matchesAppearOn,
    hostKey: hostKey,
    normalizeBar: normalizeBar,
    normalizeBarBySite: normalizeBarBySite,
    barForSite: barForSite,
    normalizeState: normalizeState,
    load: load,
    save: save,
    update: update
  };

  global.LemonDashStore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
