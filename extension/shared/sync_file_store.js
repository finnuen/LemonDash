// Browser-side storage for the optional JSON sync file:
//  - IndexedDB holds the FileSystemFileHandle the user picked (handles are
//    structured-cloneable) and the last text the extension wrote or read,
//    so a restarted worker/offscreen page can tell local changes from external
//    edits.
//  - chrome.storage.local holds the small status record the sync page shows.
// Pure schema work lives in sync_schema.js; this file never touches state.
(function (global) {
  'use strict';

  var DB_NAME = 'lemondash.sync';
  var DB_VERSION = 1;
  var STORE_NAME = 'kv';
  var HANDLE_KEY = 'handle';
  var LAST_TEXT_KEY = 'lastKnownText';
  var STATUS_KEY = 'lemondash.sync.v1';

  function openDb() {
    return new Promise(function (resolve, reject) {
      var request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('sync DB open failed')); };
    });
  }

  async function dbGet(key) {
    var db = await openDb();
    try {
      return await new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_NAME, 'readonly');
        var request = tx.objectStore(STORE_NAME).get(key);
        request.onsuccess = function () { resolve(request.result); };
        request.onerror = function () { reject(request.error); };
      });
    } finally {
      db.close();
    }
  }

  async function dbPut(key, value) {
    var db = await openDb();
    try {
      await new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(value, key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error || new Error('sync DB write aborted')); };
      });
    } finally {
      db.close();
    }
  }

  async function clearAll() {
    var db = await openDb();
    try {
      await new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    } finally {
      db.close();
    }
  }

  function defaultStatus() {
    return { linked: false, fileName: '', state: 'unlinked', error: '', lastSyncedAt: '' };
  }

  async function getStatus() {
    try {
      var result = await chrome.storage.local.get(STATUS_KEY);
      return Object.assign(defaultStatus(), (result && result[STATUS_KEY]) || {});
    } catch (err) {
      return defaultStatus();
    }
  }

  async function setStatus(patch) {
    var current = await getStatus();
    var next = Object.assign({}, current, patch);
    if (JSON.stringify(next) === JSON.stringify(current)) return next;
    await chrome.storage.local.set({ [STATUS_KEY]: next });
    return next;
  }

  async function getHandle() {
    var value = await dbGet(HANDLE_KEY);
    return value || null;
  }

  async function setHandle(handle) {
    await dbPut(HANDLE_KEY, handle);
  }

  async function getLastKnownText() {
    var value = await dbGet(LAST_TEXT_KEY);
    return typeof value === 'string' ? value : '';
  }

  async function setLastKnownText(text) {
    await dbPut(LAST_TEXT_KEY, String(text == null ? '' : text));
  }

  async function clearHandle() {
    await clearAll();
  }

  var api = {
    STATUS_KEY: STATUS_KEY,
    defaultStatus: defaultStatus,
    getStatus: getStatus,
    setStatus: setStatus,
    getHandle: getHandle,
    setHandle: setHandle,
    getLastKnownText: getLastKnownText,
    setLastKnownText: setLastKnownText,
    clearHandle: clearHandle
  };

  global.LemonDashSyncFileStore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
