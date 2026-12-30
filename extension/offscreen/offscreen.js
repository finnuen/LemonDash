// Hidden document that owns the two-way JSON file sync while a file is linked.
// Offscreen documents only have chrome.runtime (not chrome.storage), so the
// service worker owns chrome.storage and relays:
//  - local state changes arrive as ld-sync-local-changed, are debounced, then
//    written to the file;
//  - the file is checked every couple of seconds for external edits, which are
//    parsed and handed to the worker (ld-sync-apply) to save through storage.js;
//  - invalid JSON is reported through the sync status record and never
//    overwrites local data.
// Local edits and external edits are last-write-wins; our own applies are
// recognized by state key so they do not bounce back into the file.
(function () {
  'use strict';

  var store = window.LemonDashStore;
  var Sync = window.LemonDashSync;
  var Files = window.LemonDashSyncFileStore;
  if (!store || !Sync || !Files) return;

  var POLL_MS = 2000;
  var PUSH_DEBOUNCE_MS = 250;

  var stopped = false;
  var handle = null;
  var lastKnownText = '';
  var lastSyncedKey = '';
  var initialized = false;
  var pushTimer = null;
  var queue = Promise.resolve();

  function logError(where, err) {
    console.error('[LemonDash sync] ' + where + ': ' + (err && err.message ? err.message : err));
  }

  function stateKey(state) {
    return JSON.stringify(store.normalizeState(state));
  }

  function sendToWorker(message) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(message, function (reply) {
          if (chrome.runtime.lastError) resolve(null);
          else resolve(reply || null);
        });
      } catch (err) {
        resolve(null);
      }
    });
  }

  function setStatus(patch) {
    return sendToWorker({ type: 'ld-sync-status', patch: patch || {} });
  }

  async function getLocalState() {
    var reply = await sendToWorker({ type: 'ld-sync-get-state' });
    if (!reply || reply.ok === false || !reply.state) {
      throw new Error('Could not read local LemonDash state.');
    }
    return store.normalizeState(reply.state);
  }

  async function applyLocalState(state) {
    var reply = await sendToWorker({ type: 'ld-sync-apply', state: state });
    if (!reply || reply.ok === false) {
      throw new Error(reply && reply.error ? reply.error : 'Could not apply the sync file.');
    }
    return reply.state ? store.normalizeState(reply.state) : store.normalizeState(state);
  }

  function enqueue(task) {
    var run = queue.then(task);
    queue = run.catch(function (err) {
      logError('queue', err);
      return setStatus({ state: 'error', error: String(err && err.message ? err.message : err) });
    });
    return run;
  }

  async function syncedStatus() {
    return setStatus({
      linked: true,
      fileName: handle && handle.name ? handle.name : '',
      state: 'synced',
      error: '',
      lastSyncedAt: new Date().toISOString()
    });
  }

  async function permissionGranted() {
    if (!handle) return false;
    try {
      return (await handle.queryPermission({ mode: 'readwrite' })) === 'granted';
    } catch (err) {
      return false;
    }
  }

  async function readFileText() {
    var file = await handle.getFile();
    return file.text();
  }

  async function applyRemoteText(text) {
    var parsed = Sync.parseState(text);
    if (!parsed.ok) {
      await setStatus({ state: 'error', error: parsed.error });
      return false;
    }
    lastSyncedKey = stateKey(parsed.state);
    await applyLocalState(parsed.state);
    lastKnownText = text;
    await Files.setLastKnownText(text);
    await syncedStatus();
    return true;
  }

  async function pushLocalState(local) {
    var key = stateKey(local);
    var text = Sync.serializeState(local);
    await setStatus({ state: 'syncing', error: '' });
    var writable = await handle.createWritable();
    try {
      await writable.write(text);
      await writable.close();
    } catch (err) {
      try { await writable.abort(); } catch (abortErr) {}
      throw err;
    }
    lastKnownText = text;
    lastSyncedKey = key;
    await Files.setLastKnownText(text);
    await syncedStatus();
  }

  async function pushNow() {
    if (stopped || !handle) return;
    if (!(await permissionGranted())) {
      await setStatus({ state: 'permission', error: 'Reconnect the file to allow writing.' });
      return;
    }
    var local = await getLocalState();
    if (stateKey(local) === lastSyncedKey && lastKnownText) {
      await syncedStatus();
      return;
    }
    await pushLocalState(local);
  }

  async function reconcile() {
    if (stopped || !handle) return;
    if (!(await permissionGranted())) {
      await setStatus({ state: 'permission', error: 'Reconnect the file to allow writing.' });
      return;
    }
    var text;
    try {
      text = await readFileText();
    } catch (err) {
      await setStatus({ state: 'error', error: 'The sync file is no longer readable.' });
      return;
    }
    if (text !== lastKnownText) {
      await applyRemoteText(text);
      return;
    }
    var local = await getLocalState();
    var localKey = stateKey(local);
    if (lastKnownText) {
      var parsed = Sync.parseState(lastKnownText);
      if (parsed.ok && stateKey(parsed.state) === localKey) {
        lastSyncedKey = localKey;
        await syncedStatus();
        return;
      }
    }
    // No usable last-known snapshot (or the local state changed while the
    // engine was not running): write the local state into the file.
    await pushLocalState(local);
  }

  async function poll() {
    if (stopped || !handle || !initialized) return;
    if (!(await permissionGranted())) {
      await setStatus({ state: 'permission', error: 'Reconnect the file to allow writing.' });
      return;
    }
    var text;
    try {
      text = await readFileText();
    } catch (err) {
      await setStatus({ state: 'error', error: 'The sync file is no longer readable.' });
      return;
    }
    if (text === lastKnownText) return;
    await applyRemoteText(text);
  }

  async function tick() {
    if (stopped || !handle) return;
    if (!initialized) {
      if (!(await permissionGranted())) {
        await setStatus({ state: 'permission', error: 'Reconnect the file to allow writing.' });
        return;
      }
      initialized = true;
      await enqueue(reconcile);
      return;
    }
    await enqueue(poll);
  }

  chrome.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
    if (!message || typeof message.type !== 'string') return undefined;
    if (message.type === 'ld-sync-local-changed') {
      if (stopped || !handle || message.state == null) return undefined;
      var incoming;
      try {
        incoming = stateKey(message.state);
      } catch (err) {
        return undefined;
      }
      if (incoming === lastSyncedKey) return undefined;
      clearTimeout(pushTimer);
      pushTimer = setTimeout(function () {
        enqueue(pushNow).catch(function (err) { logError('push', err); });
      }, PUSH_DEBOUNCE_MS);
      return undefined;
    }
    if (message.type !== 'ld-sync-now') return undefined;
    enqueue(async function () {
      if (stopped || !handle) return;
      if (!initialized) {
        if (!(await permissionGranted())) {
          await setStatus({ state: 'permission', error: 'Reconnect the file to allow writing.' });
          return;
        }
        initialized = true;
        await reconcile();
      } else {
        await poll();
        await pushNow();
      }
    }).then(
      function () { sendResponse({ ok: true }); },
      function (err) { sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }); }
    );
    return true;
  });

  (async function boot() {
    try {
      handle = await Files.getHandle();
    } catch (err) {
      logError('read handle', err);
      handle = null;
    }
    if (!handle || stopped) {
      await setStatus({ linked: false, fileName: '', state: 'unlinked', error: '' });
      return;
    }
    lastKnownText = await Files.getLastKnownText();
    await setStatus({
      linked: true,
      fileName: handle.name || '',
      state: 'syncing',
      error: ''
    });
    await tick();
    if (stopped) return;
    setInterval(function () {
      tick().catch(function (err) { logError('tick', err); });
    }, POLL_MS);
  })().catch(function (err) { logError('boot', err); });
})();
