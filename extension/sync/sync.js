// Sync-file page: the visible place where the user picks the JSON file (the
// File System Access picker needs a user gesture on a visible extension page)
// and sees the background sync status. Actual continuous reading/writing is
// done by offscreen/offscreen.js.
(function () {
  'use strict';

  var store = window.LemonDashStore;
  var Sync = window.LemonDashSync;
  var Files = window.LemonDashSyncFileStore;
  if (!store || !Sync || !Files) return;

  var unlinkedCard = document.getElementById('unlinkedCard');
  var linkedCard = document.getElementById('linkedCard');
  var exportBtn = document.getElementById('exportBtn');
  var openBtn = document.getElementById('openBtn');
  var syncNowBtn = document.getElementById('syncNowBtn');
  var reconnectBtn = document.getElementById('reconnectBtn');
  var stopBtn = document.getElementById('stopBtn');
  var fileName = document.getElementById('fileName');
  var syncState = document.getElementById('syncState');
  var syncError = document.getElementById('syncError');
  var lastSyncNote = document.getElementById('lastSyncNote');
  var pageError = document.getElementById('pageError');

  var currentHandle = null;
  var currentStatus = Files.defaultStatus();

  var PICKER_TYPES = [{
    description: 'LemonDash JSON',
    accept: { 'application/json': ['.json'] }
  }];

  function showError(message) {
    pageError.textContent = message || '';
    pageError.hidden = !message;
  }

  function formatTime(iso) {
    if (!iso) return '';
    try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch (e) { return iso; }
  }

  function send(message) {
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

  function restartEngine() {
    return send({ type: 'ld-sync-restart' });
  }

  function render() {
    var linked = !!(currentHandle && currentStatus.linked);
    unlinkedCard.hidden = linked;
    linkedCard.hidden = !linked;
    if (!linked) {
      syncError.hidden = true;
      lastSyncNote.textContent = '';
      return;
    }
    fileName.textContent = currentStatus.fileName || currentHandle.name || 'lemon.json';
    fileName.title = fileName.textContent;
    var state = currentStatus.state || 'syncing';
    syncState.className = 'ld-sync-state' + (state === 'synced' ? ' ld-ok' : (state === 'error' || state === 'permission' ? ' ld-bad' : ''));
    if (state === 'synced') {
      syncState.textContent = currentStatus.lastSyncedAt
        ? 'Synced at ' + formatTime(currentStatus.lastSyncedAt)
        : 'Synced';
    } else if (state === 'syncing') {
      syncState.textContent = 'Syncing\u2026';
    } else if (state === 'permission') {
      syncState.textContent = 'Waiting for permission';
    } else {
      syncState.textContent = 'Needs attention';
    }
    var error = currentStatus.error || '';
    syncError.textContent = error;
    syncError.hidden = !error;
    reconnectBtn.hidden = state !== 'permission';
    lastSyncNote.textContent = 'Changes in LemonDash are written to this file automatically, and edits saved in the file update LemonDash.';
  }

  async function refresh() {
    try {
      currentHandle = await Files.getHandle();
    } catch (err) {
      currentHandle = null;
    }
    currentStatus = await Files.getStatus();
    if (!currentHandle) currentStatus = Files.defaultStatus();
    render();
  }

  async function rememberLinkedFile(handle, text, syncedNow) {
    await Files.setHandle(handle);
    await Files.setLastKnownText(text);
    await Files.setStatus({
      linked: true,
      fileName: handle.name || 'lemon.json',
      state: 'syncing',
      error: '',
      lastSyncedAt: syncedNow ? new Date().toISOString() : ''
    });
    currentHandle = handle;
    currentStatus = await Files.getStatus();
    render();
    await restartEngine();
    await refresh();
  }

  async function writeAll(handle, text) {
    var writable = await handle.createWritable();
    try {
      await writable.write(text);
      await writable.close();
    } catch (err) {
      try { await writable.abort(); } catch (abortErr) {}
      throw err;
    }
  }

  async function ensureWritePermission(handle) {
    var permission = await handle.queryPermission({ mode: 'readwrite' });
    if (permission !== 'granted') permission = await handle.requestPermission({ mode: 'readwrite' });
    if (permission !== 'granted') throw new Error('Write permission for the file was not granted.');
  }

  async function chooseSaveFile() {
    if (typeof window.showSaveFilePicker !== 'function') {
      throw new Error('This browser does not offer a file picker for extensions.');
    }
    return window.showSaveFilePicker({
      suggestedName: 'lemondash.json',
      types: PICKER_TYPES
    });
  }

  async function chooseOpenFile() {
    if (typeof window.showOpenFilePicker !== 'function') {
      throw new Error('This browser does not offer a file picker for extensions.');
    }
    var handles = await window.showOpenFilePicker({
      multiple: false,
      types: PICKER_TYPES
    });
    return handles && handles[0];
  }

  exportBtn.addEventListener('click', async function () {
    showError('');
    exportBtn.disabled = true;
    try {
      var handle = await chooseSaveFile();
      await ensureWritePermission(handle);
      var state = await store.load();
      var text = Sync.serializeState(state);
      await writeAll(handle, text);
      await rememberLinkedFile(handle, text, true);
      var reply = await send({ type: 'ld-sync-now' });
      if (reply && reply.ok === false) showError(reply.error || 'Could not start syncing.');
    } catch (err) {
      if (!err || err.name !== 'AbortError') showError((err && err.message) || String(err));
    } finally {
      exportBtn.disabled = false;
    }
  });

  openBtn.addEventListener('click', async function () {
    showError('');
    openBtn.disabled = true;
    try {
      var handle = await chooseOpenFile();
      if (!handle) return;
      await ensureWritePermission(handle);
      var file = await handle.getFile();
      var text = await file.text();
      var parsed = Sync.parseState(text);
      if (!parsed.ok) throw new Error(parsed.error);
      await store.save(parsed.state);
      await rememberLinkedFile(handle, text, true);
    } catch (err) {
      if (!err || err.name !== 'AbortError') showError((err && err.message) || String(err));
    } finally {
      openBtn.disabled = false;
    }
  });

  syncNowBtn.addEventListener('click', async function () {
    showError('');
    syncNowBtn.disabled = true;
    try {
      var reply = await send({ type: 'ld-sync-now' });
      if (reply && reply.ok === false) showError(reply.error || 'Sync failed.');
      await refresh();
    } finally {
      syncNowBtn.disabled = false;
    }
  });

  reconnectBtn.addEventListener('click', async function () {
    showError('');
    if (!currentHandle) { await refresh(); return; }
    try {
      var permission = await currentHandle.requestPermission({ mode: 'readwrite' });
      if (permission !== 'granted') throw new Error('Write permission for the file was not granted.');
      await Files.setStatus({ state: 'syncing', error: '' });
      await restartEngine();
      await refresh();
    } catch (err) {
      showError((err && err.message) || String(err));
    }
  });

  stopBtn.addEventListener('click', async function () {
    showError('');
    stopBtn.disabled = true;
    try {
      await Files.clearHandle();
      await send({ type: 'ld-sync-stop' });
      await Files.setStatus(Files.defaultStatus());
      currentHandle = null;
      await refresh();
    } finally {
      stopBtn.disabled = false;
    }
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && changes[Files.STATUS_KEY]) refresh();
  });

  refresh().catch(function (err) { showError((err && err.message) || String(err)); });
})();
