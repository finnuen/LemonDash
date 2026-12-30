// LemonDash sync-file format (pure, no browser APIs).
// A linked JSON file holds the whole normalized state record plus a little
// metadata so it can be hand-edited:
//   {
//     "app": "LemonDash",
//     "format": 1,
//     "updatedAt": "2026-...",
//     "sites": [{ "id": "...", "url": "https://...", "type": "manga" }],
//     "appearOn": ["your.site"],
//     "bar": { "collapsed": true, "x": null, "y": null },
//     "barBySite": { "your.site": { "collapsed": true, "x": 100, "y": 12 } }
//   }
// Parsing accepts that wrapper or a bare state object, normalizes through
// storage.js (sorting sites, dropping invalid entries), and rejects malformed
// shapes rather than treating a typo as "clear everything".
(function (global) {
  'use strict';

  var store = global.LemonDashStore ||
    (typeof require === 'function' ? require('./storage.js') : null);
  var FORMAT = 1;
  var KNOWN_KEYS = ['sites', 'appearOn', 'bar', 'barBySite'];

  function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  function buildPayload(state, updatedAt) {
    var normalized = store.normalizeState(state);
    return {
      app: 'LemonDash',
      format: FORMAT,
      updatedAt: updatedAt || new Date().toISOString(),
      sites: normalized.sites,
      appearOn: normalized.appearOn,
      bar: normalized.bar,
      barBySite: normalized.barBySite
    };
  }

  function serializeState(state, updatedAt) {
    return JSON.stringify(buildPayload(state, updatedAt), null, 2) + '\n';
  }

  function parseState(text) {
    if (typeof text !== 'string' || !text.replace(/^\uFEFF/, '').trim()) {
      return { ok: false, error: 'The sync file is empty.' };
    }
    var raw;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (err) {
      return { ok: false, error: 'The sync file is not valid JSON.' };
    }
    if (!isPlainObject(raw)) {
      return { ok: false, error: 'The sync file must contain a JSON object.' };
    }
    var hasKnown = KNOWN_KEYS.some(function (key) {
      return Object.prototype.hasOwnProperty.call(raw, key);
    });
    if (!hasKnown) {
      return { ok: false, error: 'The JSON has no sites, appearOn, bar or barBySite.' };
    }
    if (Object.prototype.hasOwnProperty.call(raw, 'sites') && !Array.isArray(raw.sites)) {
      return { ok: false, error: 'sites must be a list.' };
    }
    if (Object.prototype.hasOwnProperty.call(raw, 'appearOn') && !Array.isArray(raw.appearOn)) {
      return { ok: false, error: 'appearOn must be a list.' };
    }
    if (Object.prototype.hasOwnProperty.call(raw, 'bar') && !isPlainObject(raw.bar)) {
      return { ok: false, error: 'bar must be an object.' };
    }
    if (Object.prototype.hasOwnProperty.call(raw, 'barBySite') && !isPlainObject(raw.barBySite)) {
      return { ok: false, error: 'barBySite must be an object.' };
    }
    return { ok: true, state: store.normalizeState(raw) };
  }

  function sameState(a, b) {
    return JSON.stringify(store.normalizeState(a)) === JSON.stringify(store.normalizeState(b));
  }

  var api = {
    FORMAT: FORMAT,
    buildPayload: buildPayload,
    serializeState: serializeState,
    parseState: parseState,
    sameState: sameState
  };

  global.LemonDashSync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
