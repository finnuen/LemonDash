// The free-floating LemonDash bar, injected into every page's top frame.
// Layout mirrors the design sketch:
//   expanded:  > | [ input ] [search] [gear] [grip]
//   collapsed: < | [search] [gear] [grip]   (only the input collapses away)
// `>`/`<` expand/collapse, the grip is a click-drag handle (never a button),
// and the gear opens settings + saved-site management under the bar. Sites
// are address-only: no name field, rows edit inline and auto-save, and the
// type is a Manga/Anime/Novel pill radio. "Appear on" lists host patterns the bar
// may appear on (empty = everywhere). Everything lives in a Shadow DOM so
// page CSS/JS cannot break the bar (or vice versa).
// The input's placeholder is a ghost prefill: the current page's title when
// the page looks like a title page. Searching with nothing typed searches
// the ghost; clicking into the field hides it and typing starts empty.
// Effective query is always typed.trim() || ghostTitle.
(function () {
  'use strict';

  var HOST_ID = 'lemondash-host';
  var DEFAULT_PLACEHOLDER = 'Search sites or titles';
  var RELEASES_URL = 'https://github.com/finnuen/LemonDash/releases/latest';
  var store = window.LemonDashStore;
  if (!store) return;

  function logError(where, err) {
    console.error('[LemonDash] ' + where + ': ' + (err && err.message ? err.message : err));
  }

  if (window.__lemondashBar && window.__lemondashBar.dispose) {
    try { window.__lemondashBar.dispose(); } catch (e) {}
  }

  var CSS = [
    ':host{position:fixed;z-index:2147483647;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;}',
    '.ld-root{--ld-ink:#20202a;--ld-ink-deep:#17171f;--ld-line:#3a3a48;--ld-lav:#c9c3ff;--ld-lavsoft:#3a3560;--ld-onlav:#34343e;--ld-text:#eceae5;--ld-muted:#a5a3b3;--ld-faint:#777587;--ld-danger:#ff9c9c;position:relative;width:min(520px,calc(100vw - 16px));color:var(--ld-text);display:flex;flex-direction:column;}',
    '.ld-root.ld-collapsed{width:auto;}',
    '.ld-root.ld-collapsed .ld-bar{align-self:flex-end;}',
    '.ld-bar{display:flex;align-items:center;gap:4px;background:var(--ld-ink);border:1px solid var(--ld-line);border-radius:12px;padding:4px 3px 4px 6px;box-shadow:0 8px 26px rgba(0,0,0,.45);box-sizing:border-box;min-height:40px;}',
    '.ld-root.ld-collapsed .ld-collapsed-hide{display:none !important;}',
    '.ld-chevron{flex:0 0 auto;width:26px;height:28px;display:flex;align-items:center;justify-content:center;background:none;border:none;color:var(--ld-text);font-size:20px;line-height:1;cursor:pointer;border-radius:8px;padding:0;}',
    '.ld-chevron:hover{background:rgba(201,195,255,.10);}',
    '.ld-divider{flex:0 0 auto;width:1px;height:20px;background:var(--ld-line);}',
    '.ld-inputwrap{flex:1 1 auto;display:flex;align-items:center;min-width:110px;background:var(--ld-ink-deep);border:1px solid var(--ld-line);border-radius:8px;padding:0 4px 0 10px;height:28px;}',
    '.ld-inputwrap:focus-within{border-color:var(--ld-lav);}',
    '.ld-input{flex:1 1 auto;min-width:0;background:none;border:none;outline:none;color:var(--ld-text);font-size:13px;height:26px;padding:0;}',
    '.ld-input::placeholder{color:var(--ld-faint);}',
    '.ld-clear{flex:0 0 auto;width:20px;height:20px;display:none;align-items:center;justify-content:center;background:none;border:none;color:var(--ld-muted);font-size:14px;cursor:pointer;border-radius:5px;padding:0;}',
    '.ld-clear.ld-show{display:flex;}',
    '.ld-clear:hover{color:var(--ld-text);}',
    '.ld-search{flex:0 0 auto;width:28px;height:28px;display:flex;align-items:center;justify-content:center;background:var(--ld-lavsoft);border:1px solid var(--ld-lav);border-radius:8px;color:var(--ld-lav);cursor:pointer;padding:0;}',
    '.ld-search:hover{background:#474071;}',
    '.ld-gear{flex:0 0 auto;width:26px;height:28px;display:flex;align-items:center;justify-content:center;background:none;border:none;color:var(--ld-muted);font-size:16px;cursor:pointer;border-radius:8px;padding:0;}',
    '.ld-gear:hover{color:var(--ld-lav);background:rgba(201,195,255,.10);}',
    '.ld-drag{flex:0 0 auto;width:26px;height:28px;display:flex;align-items:center;justify-content:center;color:var(--ld-faint);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;border-radius:8px;}',
    '.ld-drag:hover{color:var(--ld-muted);}',
    '.ld-drag:active{cursor:grabbing;}',
    '.ld-dropdown,.ld-panel{position:absolute;left:0;top:calc(100% + 6px);box-sizing:border-box;width:min(520px,calc(100vw - 16px));background:var(--ld-ink);border:1px solid var(--ld-line);border-radius:12px;box-shadow:0 8px 26px rgba(0,0,0,.45);max-height:52vh;overflow:auto;padding:4px;scrollbar-gutter:stable;}',
    '.ld-dropdown[hidden],.ld-panel[hidden]{display:none;}',
    '.ld-site-row{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:none;border:none;color:var(--ld-text);padding:6px 8px;border-radius:8px;cursor:pointer;font-size:13px;font-family:inherit;}',
    '.ld-site-row:hover,.ld-site-row:focus-visible{background:rgba(201,195,255,.10);outline:none;}',
    '.ld-site-row img{width:14px;height:14px;flex:0 0 auto;border-radius:3px;}',
    '.ld-site-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.ld-site-meta{flex:0 0 auto;color:var(--ld-faint);font-size:11.5px;}',
    '.ld-empty{color:var(--ld-muted);font-size:12.5px;padding:8px;}',
    '.ld-panel h3{margin:8px 6px 6px;font-size:11px;font-weight:600;color:var(--ld-muted);text-transform:uppercase;letter-spacing:.08em;}',
    '.ld-appear{padding:2px 6px 0;}',
    '.ld-appear-head{display:flex;align-items:baseline;gap:8px;font-size:12.5px;color:var(--ld-text);}',
    '.ld-appear-hint{color:var(--ld-faint);font-size:11px;}',
    '.ld-appear-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;}',
    '.ld-appear-empty{color:var(--ld-faint);font-size:12px;}',
    '.ld-appear-chip{display:inline-flex;align-items:center;gap:5px;background:var(--ld-lavsoft);color:var(--ld-lav);border-radius:999px;padding:2px 4px 2px 10px;font-size:12px;}',
    '.ld-appear-x{background:none;border:none;color:var(--ld-lav);font-size:14px;line-height:1;cursor:pointer;padding:1px 5px;border-radius:999px;}',
    '.ld-appear-x:hover{background:rgba(201,195,255,.25);}',
    '.ld-appear-add{display:flex;gap:6px;margin-top:7px;}',
    '.ld-appear-input{flex:1 1 auto;min-width:0;background:var(--ld-ink-deep);border:1px solid var(--ld-line);border-radius:7px;color:var(--ld-text);font-size:12.5px;padding:5px 8px;outline:none;font-family:inherit;}',
    '.ld-appear-input:focus{border-color:var(--ld-lav);}',
    '.ld-appear-error{color:var(--ld-danger);font-size:11.5px;min-height:14px;margin-top:3px;}',
    '.ld-add-row{display:flex;align-items:center;gap:6px;margin:0 6px;}',
    '.ld-add-row .ld-f-url{flex:1 1 auto;min-width:110px;background:var(--ld-ink-deep);border:1px solid var(--ld-line);border-radius:7px;color:var(--ld-text);font-size:13px;padding:5px 8px;outline:none;font-family:inherit;}',
    '.ld-add-row .ld-f-url:focus{border-color:var(--ld-lav);} ',
    '.ld-add-row .ld-pills{flex:0 0 auto;}',
    '.ld-add-row .ld-btn{flex:0 0 auto;}',
    '.ld-pills{display:flex;gap:5px;}',
    '.ld-pill{border:1px solid var(--ld-line);background:var(--ld-ink-deep);color:var(--ld-muted);border-radius:999px;padding:3px 11px;font-size:12px;cursor:pointer;font-family:inherit;}',
    '.ld-pill:hover{color:var(--ld-text);}',
    '.ld-pill.ld-selected{background:var(--ld-lav);border-color:var(--ld-lav);color:var(--ld-onlav);font-weight:600;}',
    '.ld-pill-small{padding:1px 8px;font-size:11px;}',
    '.ld-form-error{color:var(--ld-danger);font-size:11.5px;min-height:14px;margin:2px 6px 0;}',
    '.ld-btn{background:var(--ld-lav);border:none;color:var(--ld-onlav);font-weight:600;font-size:12px;border-radius:8px;padding:5px 12px;cursor:pointer;font-family:inherit;}',
    '.ld-btn:hover{background:#d8d2ff;}',
    '.ld-btn-ghost{background:rgba(201,195,255,.10);border:1px solid var(--ld-line);color:var(--ld-text);font-size:12px;border-radius:8px;padding:5px 10px;cursor:pointer;font-family:inherit;}',
    '.ld-btn-ghost:hover{border-color:var(--ld-lav);}',
    '.ld-mgmt-row{display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:8px;}',
    '.ld-mgmt-row:hover{background:rgba(201,195,255,.06);}',
    '.ld-open-site{flex:0 0 auto;width:24px;height:24px;display:flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;border-radius:6px;padding:0;color:var(--ld-lav);font-size:13px;}',
    '.ld-open-site:hover{background:rgba(201,195,255,.12);}',
    '.ld-open-site img{width:14px;height:14px;border-radius:3px;}',
    '.ld-addr{flex:1 1 auto;min-width:0;background:none;border:1px solid transparent;color:var(--ld-lav);font-size:12.5px;padding:4px 6px;border-radius:7px;outline:none;font-family:inherit;text-overflow:ellipsis;}',
    '.ld-addr:hover{text-decoration:underline;}',
    '.ld-addr:focus{background:var(--ld-ink-deep);border-color:var(--ld-line);color:var(--ld-text);text-decoration:none;}',
    '.ld-addr.ld-invalid{border-color:var(--ld-danger);color:var(--ld-danger);}',
    '.ld-mini{background:none;border:1px solid var(--ld-line);color:var(--ld-muted);font-size:11.5px;border-radius:7px;padding:3px 8px;cursor:pointer;font-family:inherit;flex:0 0 auto;}',
    '.ld-mini:hover{color:var(--ld-danger);border-color:var(--ld-danger);}',
    '.ld-panel-footer{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:8px 0 2px;border-top:1px solid var(--ld-line);padding:8px 20px 2px 6px;}',
    '.ld-panel-meta{margin-left:auto;display:inline-flex;align-items:center;gap:8px;color:var(--ld-faint);font-size:11.5px;white-space:nowrap;}',
    '.ld-release-link{background:none;border:none;padding:0;color:var(--ld-lav);font:inherit;cursor:pointer;text-decoration:none;}',
    '.ld-release-link:hover{text-decoration:underline;}'
  ].join('\n');

  var GRIP_SVG =
    '<svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">' +
    '<circle cx="2.5" cy="2.5" r="1.5"></circle><circle cx="7.5" cy="2.5" r="1.5"></circle>' +
    '<circle cx="2.5" cy="8" r="1.5"></circle><circle cx="7.5" cy="8" r="1.5"></circle>' +
    '<circle cx="2.5" cy="13.5" r="1.5"></circle><circle cx="7.5" cy="13.5" r="1.5"></circle>' +
    '</svg>';

  var host = document.createElement('div');
  host.id = HOST_ID;
  host.style.left = '12px';
  host.style.top = '12px';
  host.style.display = 'none'; // revealed once state loads and Appear-on matches
  var shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML =
    '<style>' + CSS + '</style>' +
    '<div class="ld-root">' +
      '<div class="ld-bar">' +
        '<button type="button" class="ld-chevron" title="Collapse" aria-label="Collapse bar">&rsaquo;</button>' +
        '<div class="ld-divider"></div>' +
        '<div class="ld-inputwrap ld-collapsed-hide">' +
          '<input class="ld-input" type="text" autocomplete="off" spellcheck="false" placeholder="' + DEFAULT_PLACEHOLDER + '" aria-label="Search sites or titles">' +
          '<button type="button" class="ld-clear" title="Clear" aria-label="Clear search">&times;</button>' +
        '</div>' +
        '<button type="button" class="ld-search" title="Search" aria-label="Search">' +
          '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"></circle><line x1="15.5" y1="15.5" x2="21" y2="21"></line></svg>' +
        '</button>' +
        '<button type="button" class="ld-gear" title="Settings and saved sites" aria-label="Settings and saved sites">&#9881;</button>' +
        '<div class="ld-drag" title="Drag to move" aria-label="Drag to move">' + GRIP_SVG + '</div>' +
      '</div>' +
      '<div class="ld-dropdown" hidden></div>' +
      '<div class="ld-panel" hidden>' +
        '<div class="ld-appear">' +
          '<div class="ld-appear-head"><span>Appear on:</span><span class="ld-appear-hint">empty = every site</span></div>' +
          '<div class="ld-appear-chips"></div>' +
          '<div class="ld-appear-add">' +
            '<input class="ld-appear-input" type="text" autocomplete="off" spellcheck="false" placeholder="your.site or *.your.site" aria-label="Host pattern to appear on">' +
            '<button type="button" class="ld-btn-ghost ld-appear-addbtn">Add</button>' +
            '<button type="button" class="ld-btn-ghost ld-appear-current">+ this site</button>' +
          '</div>' +
          '<div class="ld-appear-error"></div>' +
        '</div>' +
        '<h3>Saved sites</h3>' +
        '<form class="ld-add-form ld-add-row">' +
          '<input class="ld-f-url" type="text" autocomplete="off" placeholder="https://your.site/" aria-label="Site address">' +
          '<div class="ld-pills ld-f-pills" role="radiogroup" aria-label="Site type"></div>' +
          '<button type="submit" class="ld-btn">Add site</button>' +
        '</form>' +
        '<div class="ld-form-error"></div>' +
        '<div class="ld-site-list"></div>' +
        '<div class="ld-panel-footer">' +
          '<button type="button" class="ld-btn-ghost ld-sync-file">Sync file\u2026</button>' +
          '<button type="button" class="ld-btn-ghost ld-reset-pos">Reset bar position</button>' +
          '<button type="button" class="ld-btn-ghost ld-close-panel">Close</button>' +
          '<span class="ld-panel-meta">' +
            '<span class="ld-version"></span>' +
            '<button type="button" class="ld-release-link">Releases</button>' +
          '</span>' +
        '</div>' +
      '</div>' +
    '</div>';

  function q(selector) { return shadow.querySelector(selector); }
  var root = q('.ld-root');
  var bar = q('.ld-bar');
  var chevronBtn = q('.ld-chevron');
  var input = q('.ld-input');
  var clearBtn = q('.ld-clear');
  var searchBtn = q('.ld-search');
  var gearBtn = q('.ld-gear');
  var dropdown = q('.ld-dropdown');
  var panel = q('.ld-panel');
  var siteListEl = q('.ld-site-list');
  var addForm = q('.ld-add-form');
  var urlField = q('.ld-f-url');
  var formError = q('.ld-form-error');
  var addPillsEl = q('.ld-f-pills');
  var appearChipsEl = q('.ld-appear-chips');
  var appearInput = q('.ld-appear-input');
  var appearError = q('.ld-appear-error');
  try {
    q('.ld-version').textContent = 'v' + chrome.runtime.getManifest().version;
  } catch (err) { /* extension runtime unavailable (static preview) */ }

  var state = store.defaults();
  // Per-site bar memory: position and collapsed state are keyed by hostname
  // in state.barBySite; a host with no entry starts collapsed at the default
  // position (the legacy global `state.bar` is not copied onto new hosts).
  // liveBar is the current host's live values.
  var siteKey = store.hostKey(location.hostname);
  var liveBar = store.normalizeBar(null);
  var detectedTitle = null;
  var addType = 'manga';
  var disposed = false;

  // The layout viewport minus page scrollbars: window.innerWidth includes
  // the page's vertical scrollbar, so placing from it puts the bar under
  // the scrollbar at the right edge.
  function contentSize() {
    var de = document.documentElement;
    return {
      w: de.clientWidth || window.innerWidth,
      h: de.clientHeight || window.innerHeight
    };
  }

  function applyViewportMetrics() {
    var size = contentSize();
    root.style.maxWidth = Math.max(120, size.w - 16) + 'px';
  }

  function clampPosition(x, y) {
    var rect = host.getBoundingClientRect();
    var size = contentSize();
    var maxX = Math.max(4, size.w - rect.width - 12);
    var maxY = Math.max(4, size.h - rect.height - 12);
    return {
      x: Math.min(Math.max(x, 4), maxX),
      y: Math.min(Math.max(y, 4), maxY)
    };
  }

  function placeDefault() {
    var rect = host.getBoundingClientRect();
    var size = contentSize();
    var x = Math.max(8, size.w - rect.width - 12);
    var y = 12;
    host.style.left = x + 'px';
    host.style.top = y + 'px';
    positionSurfaces();
  }

  function applySavedPosition() {
    if (host.style.display === 'none') return;
    if (liveBar.x != null && liveBar.y != null) {
      var clamped = clampPosition(liveBar.x, liveBar.y);
      host.style.left = clamped.x + 'px';
      host.style.top = clamped.y + 'px';
    } else {
      placeDefault();
    }
    positionSurfaces();
  }

  function persist() {
    state.barBySite[siteKey] = {
      collapsed: liveBar.collapsed,
      x: liveBar.x,
      y: liveBar.y
    };
    return store.save({
      sites: state.sites,
      appearOn: state.appearOn,
      bar: state.bar,
      barBySite: state.barBySite
    }).then(function (saved) {
      state.sites = saved.sites;
      state.appearOn = saved.appearOn;
      state.bar = saved.bar;
      state.barBySite = saved.barBySite;
      var mine = store.barForSite(saved, location.hostname);
      liveBar.collapsed = mine.collapsed;
      liveBar.x = mine.x;
      liveBar.y = mine.y;
      return saved;
    }).catch(function (err) { logError('save state', err); });
  }

  function applyVisibility() {
    var show = store.matchesAppearOn(state.appearOn, location.hostname);
    host.style.display = show ? '' : 'none';
  }

  function applyCollapsed() {
    root.classList.toggle('ld-collapsed', liveBar.collapsed);
    chevronBtn.innerHTML = liveBar.collapsed ? '&lsaquo;' : '&rsaquo;';
    chevronBtn.title = liveBar.collapsed ? 'Expand' : 'Collapse';
    chevronBtn.setAttribute('aria-label', liveBar.collapsed ? 'Expand bar' : 'Collapse bar');
    // Collapse affects only the bar row: an open dropdown/panel below it
    // stays open (and usable) while the bar is a pill. The pill keeps the
    // same height as the expanded bar (no vertical jump on toggle).
  }

  function refreshGhost() {
    try {
      detectedTitle = window.LemonDashTitle
        ? window.LemonDashTitle.detectPageTitle(document, location)
        : null;
    } catch (err) {
      logError('detect page title', err);
      detectedTitle = null;
    }
    if (!input.value && shadow.activeElement !== input) {
      input.placeholder = detectedTitle || DEFAULT_PLACEHOLDER;
    }
  }

  function effectiveQuery() {
    var typed = input.value.trim();
    return typed || detectedTitle || '';
  }

  function filteredSites(text) {
    var qText = String(text || '').trim().toLowerCase();
    if (!qText) return state.sites.slice();
    return state.sites.filter(function (site) {
      return site.url.toLowerCase().indexOf(qText) !== -1 ||
        store.siteLabel(site.url).toLowerCase().indexOf(qText) !== -1;
    });
  }

  function openTab(url) {
    try {
      var sent = chrome.runtime.sendMessage({ type: 'ld-open-tab', url: url });
      if (sent && sent.catch) sent.catch(function () {});
    } catch (err) {
      logError('open tab', err);
      window.open(url, '_blank', 'noopener');
    }
  }

  // Favicons: try the conventional /favicon.ico first, then ask the worker
  // (which reads the site's declared <link rel="icon"> and tries conventional
  // paths), so sites with non-standard icon locations still show their icon.
  var faviconCache = {};
  function requestFavicon(siteUrl) {
    var key = String(siteUrl || '');
    if (!faviconCache[key]) {
      faviconCache[key] = new Promise(function (resolve) {
        try {
          var sent = chrome.runtime.sendMessage({ type: 'ld-favicon', url: key }, function (reply) {
            if (chrome.runtime.lastError || !reply || !reply.ok || !reply.dataUrl) resolve('');
            else resolve(reply.dataUrl);
          });
          if (sent && sent.catch) sent.catch(function () { resolve(''); });
        } catch (err) {
          resolve('');
        }
      });
    }
    return faviconCache[key];
  }

  function attachFavicon(img, siteUrl, onFail) {
    img.alt = '';
    var proxyTried = false;
    function finish() {
      if (typeof onFail === 'function') onFail();
      else if (img.parentNode) img.parentNode.removeChild(img);
    }
    function tryProxy() {
      if (proxyTried) { finish(); return; }
      proxyTried = true;
      requestFavicon(siteUrl).then(function (dataUrl) {
        if (disposed) return;
        if (dataUrl) img.src = dataUrl;
        else finish();
      });
    }
    img.addEventListener('error', tryProxy);
    try {
      img.src = new URL('/favicon.ico', siteUrl).toString();
    } catch (err) {
      tryProxy();
    }
  }

  function renderDropdown() {
    dropdown.textContent = '';
    var sites = filteredSites(input.value);
    if (!state.sites.length) {
      var empty = document.createElement('div');
      empty.className = 'ld-empty';
      empty.textContent = 'No saved sites yet \u2014 open \u2699 to add one.';
      dropdown.appendChild(empty);
      return;
    }
    if (!sites.length) {
      var none = document.createElement('div');
      none.className = 'ld-empty';
      none.textContent = 'No sites match that search.';
      dropdown.appendChild(none);
      return;
    }
    sites.forEach(function (site) {
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'ld-site-row';
      row.dataset.siteId = site.id;
      var fav = document.createElement('img');
      attachFavicon(fav, site.url);
      var name = document.createElement('span');
      name.className = 'ld-site-name';
      name.textContent = store.siteLabel(site.url);
      var meta = document.createElement('span');
      meta.className = 'ld-site-meta';
      meta.textContent = site.type === 'anime' ? 'Anime' : (site.type === 'novel' ? 'Novel' : 'Manga');
      row.appendChild(fav);
      row.appendChild(name);
      row.appendChild(meta);
      row.title = site.url;
      dropdown.appendChild(row);
    });
  }

  // Panels are overlays anchored to the bar, not part of its layout box, so
  // opening or closing one never changes the bar's size or position. Only the
  // overlay is fitted to the viewport (and flipped above the bar when there is
  // more room there).
  function positionSurface(surface) {
    if (!surface || surface.hidden) return;
    var rect = root.getBoundingClientRect();
    var size = contentSize();
    var margin = 4;
    var gap = 6;
    var width = Math.min(520, Math.max(120, size.w - margin * 2));
    surface.style.width = width + 'px';
    var left = rect.right - width;
    left = Math.min(Math.max(left, margin), Math.max(margin, size.w - margin - width));
    surface.style.left = (left - rect.left) + 'px';
    var below = size.h - rect.bottom - gap - margin;
    var above = rect.top - gap - margin;
    var desired = Math.round(size.h * 0.52);
    var openAbove = below < Math.min(desired, 160) && above > below;
    var available = openAbove ? above : below;
    surface.style.maxHeight = Math.max(40, Math.min(desired, available)) + 'px';
    if (openAbove) {
      surface.style.top = 'auto';
      surface.style.bottom = (rect.height + gap) + 'px';
    } else {
      surface.style.bottom = 'auto';
      surface.style.top = (rect.height + gap) + 'px';
    }
  }

  function positionSurfaces() {
    positionSurface(dropdown);
    positionSurface(panel);
  }

  function showDropdown() {
    if (liveBar.collapsed) return;
    hidePanel();
    renderDropdown();
    dropdown.hidden = false;
    positionSurface(dropdown);
  }

  function hideDropdown() { dropdown.hidden = true; }
  function hidePanel() { panel.hidden = true; }

  function buildPills(container, value, onPick, small) {
    container.textContent = '';
    ['manga', 'anime', 'novel'].forEach(function (type) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ld-pill' + (small ? ' ld-pill-small' : '') + (value === type ? ' ld-selected' : '');
      btn.textContent = type === 'anime' ? 'Anime' : (type === 'novel' ? 'Novel' : 'Manga');
      btn.dataset.type = type;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', value === type ? 'true' : 'false');
      btn.addEventListener('click', function () { onPick(type); });
      container.appendChild(btn);
    });
  }

  function renderSiteList() {
    siteListEl.textContent = '';
    if (!state.sites.length) {
      var empty = document.createElement('div');
      empty.className = 'ld-empty';
      empty.textContent = 'No saved sites yet. Add one above.';
      siteListEl.appendChild(empty);
      return;
    }
    state.sites.forEach(function (site) {
      var row = document.createElement('div');
      row.className = 'ld-mgmt-row';
      row.dataset.siteId = site.id;

      var openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'ld-open-site';
      openBtn.title = 'Open site';
      openBtn.setAttribute('aria-label', 'Open site');
      var fav = document.createElement('img');
      attachFavicon(fav, site.url, function () { openBtn.textContent = '\u2197'; });
      openBtn.appendChild(fav);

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
        // Look up fresh: persist() replaces state.sites with normalized
        // copies, so this row's captured object can be stale.
        var fresh = state.sites.filter(function (s) { return s.id === site.id; })[0];
        if (!fresh || fresh.type === type) return;
        fresh.type = type;
        persist().then(renderSiteList);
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
      siteListEl.appendChild(row);
    });
  }

  function renderAppear() {
    appearChipsEl.textContent = '';
    if (!state.appearOn.length) {
      var empty = document.createElement('span');
      empty.className = 'ld-appear-empty';
      empty.textContent = 'Every site';
      appearChipsEl.appendChild(empty);
      return;
    }
    state.appearOn.forEach(function (pattern) {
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

  function addAppearPattern(raw) {
    var pattern = store.normalizePattern(raw);
    if (!pattern) {
      appearError.textContent = 'Use a domain like your.site or *.your.site';
      return false;
    }
    if (state.appearOn.indexOf(pattern) !== -1) {
      appearError.textContent = 'Already in the list.';
      return false;
    }
    state.appearOn.push(pattern);
    appearError.textContent = '';
    persist().then(function () {
      renderAppear();
      applyVisibility();
      applySavedPosition();
    });
    return true;
  }

  function submitSearch() {
    var query = effectiveQuery();
    if (!query) return;
    hideDropdown();
    hidePanel();
    try {
      var sent = chrome.runtime.sendMessage({ type: 'ld-submit-search', query: query });
      if (sent && sent.catch) sent.catch(function (err) { logError('submit search', err); });
    } catch (err) {
      logError('submit search', err);
    }
  }

  // --- ghost prefill: focus hides it, blur restores it ---------------------
  input.addEventListener('focus', function () {
    input.placeholder = DEFAULT_PLACEHOLDER;
    if (!liveBar.collapsed) showDropdown();
  });
  input.addEventListener('blur', function () {
    setTimeout(function () {
      if (disposed) return;
      if (shadow.activeElement !== input) {
        hideDropdown();
        refreshGhost();
      }
    }, 0);
  });
  input.addEventListener('input', function () {
    clearBtn.classList.toggle('ld-show', !!input.value);
    if (!liveBar.collapsed) showDropdown();
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitSearch();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (!dropdown.hidden || !panel.hidden) {
        hideDropdown();
        hidePanel();
      } else if (input.value) {
        input.value = '';
        clearBtn.classList.remove('ld-show');
        renderDropdown();
      } else {
        input.blur();
      }
    } else if (e.key === 'ArrowDown' && dropdown.hidden === false) {
      var first = dropdown.querySelector('.ld-site-row');
      if (first) { e.preventDefault(); first.focus(); }
    }
  });
  clearBtn.addEventListener('click', function () {
    input.value = '';
    clearBtn.classList.remove('ld-show');
    renderDropdown();
    input.focus();
  });
  searchBtn.addEventListener('click', submitSearch);

  chevronBtn.addEventListener('click', function () {
    // Pivot on the drag handle: keep the bar's right (grip) edge fixed
    // across the expand/collapse width change instead of jumping by the
    // left edge. Viewport clamping still wins at the screen edges. With
    // the panel/dropdown open the root width is pinned by that surface and
    // the pill aligns right, so the grip stays put and the panel does too;
    // the width is unchanged, so the host left is unchanged as well. The
    // bar height is identical in both states (same padding), so collapsing
    // does not change its vertical size either.
    var oldRight = host.getBoundingClientRect().right;
    liveBar.collapsed = !liveBar.collapsed;
    applyCollapsed();
    var newWidth = host.getBoundingClientRect().width;
    var topNow = parseFloat(host.style.top || '12');
    var clamped = clampPosition(oldRight - newWidth, isFinite(topNow) ? topNow : 12);
    liveBar.x = clamped.x;
    liveBar.y = clamped.y;
    host.style.left = clamped.x + 'px';
    host.style.top = clamped.y + 'px';
    positionSurfaces();
    persist();
  });

  gearBtn.addEventListener('click', function () {
    if (panel.hidden) {
      hideDropdown();
      renderSiteList();
      renderAppear();
      panel.hidden = false;
      positionSurface(panel);
    } else {
      hidePanel();
    }
  });

  // The settings panel closes when it loses focus: a press anywhere outside
  // the bar, or keyboard focus moving to the page, dismisses it. Use the
  // composed path so clicks on shadow-DOM pills (which may re-render their
  // row synchronously) still count as inside.
  function eventInsideBar(e) {
    var path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (path.indexOf(host) !== -1) return true;
    return host.contains(e.target);
  }
  function dismissPanelOnOutside(e) {
    if (panel.hidden || eventInsideBar(e)) return;
    hidePanel();
  }
  function dismissPanelOnWindowBlur() {
    if (!panel.hidden) hidePanel();
  }
  document.addEventListener('pointerdown', dismissPanelOnOutside, true);
  document.addEventListener('focusin', dismissPanelOnOutside, true);
  window.addEventListener('blur', dismissPanelOnWindowBlur);

  dropdown.addEventListener('pointerdown', function (e) {
    e.preventDefault(); // keep input focus so the click lands before blur hides us
  });
  dropdown.addEventListener('click', function (e) {
    var row = e.target.closest('.ld-site-row');
    if (!row) return;
    var site = state.sites.filter(function (s) { return s.id === row.dataset.siteId; })[0];
    if (site) openTab(site.url);
    hideDropdown();
  });

  // --- add-site form (address + type pills) ---------------------------------
  function renderAddPills() {
    buildPills(addPillsEl, addType, function (type) {
      addType = type;
      renderAddPills();
    }, false);
  }
  renderAddPills();

  addForm.addEventListener('submit', function (e) {
    e.preventDefault();
    formError.textContent = '';
    var url = store.normalizeUrl(urlField.value);
    if (!url) {
      formError.textContent = 'Enter a valid address, e.g. https://your.site/';
      return;
    }
    if (state.sites.some(function (s) { return s.url === url; })) {
      formError.textContent = 'That site is already saved.';
      return;
    }
    state.sites.push({
      id: 's' + Date.now().toString(36),
      url: url,
      type: addType
    });
    persist().then(function () {
      urlField.value = '';
      formError.textContent = '';
      addType = 'manga';
      renderAddPills();
      renderSiteList();
      if (!dropdown.hidden) renderDropdown();
    });
  });

  // --- saved-site rows: inline edit (auto-save), pills, open, remove -------
  siteListEl.addEventListener('click', function (e) {
    var row = e.target.closest('.ld-mgmt-row');
    if (!row) return;
    var site = state.sites.filter(function (s) { return s.id === row.dataset.siteId; })[0];
    if (!site) return;
    if (e.target.closest('.ld-open-site')) {
      openTab(site.url);
      return;
    }
    if (e.target.closest('[data-action="remove"]')) {
      state.sites = state.sites.filter(function (s) { return s.id !== site.id; });
      persist().then(function () {
        renderSiteList();
        if (!dropdown.hidden) renderDropdown();
      });
    }
  });

  siteListEl.addEventListener('change', function (e) {
    var addr = e.target.closest('.ld-addr-input');
    if (!addr) return;
    var row = e.target.closest('.ld-mgmt-row');
    var site = state.sites.filter(function (s) { return s.id === row.dataset.siteId; })[0];
    if (!site) return;
    var url = store.normalizeUrl(addr.value);
    var duplicate = url && state.sites.some(function (s) { return s.id !== site.id && s.url === url; });
    if (!url || duplicate) {
      addr.classList.add('ld-invalid');
      addr.value = site.url;
      setTimeout(function () { addr.classList.remove('ld-invalid'); }, 1200);
      return;
    }
    if (url !== site.url) {
      site.url = url;
      addr.value = url;
      addr.title = url;
      persist().then(function () {
        if (!dropdown.hidden) renderDropdown();
      });
    }
  });

  siteListEl.addEventListener('keydown', function (e) {
    var addr = e.target.closest('.ld-addr-input');
    if (!addr) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      addr.blur(); // blur fires change -> auto-save
    } else if (e.key === 'Escape') {
      var row = e.target.closest('.ld-mgmt-row');
      var site = state.sites.filter(function (s) { return s.id === row.dataset.siteId; })[0];
      if (site) addr.value = site.url;
      addr.blur();
    }
  });

  // --- Appear on --------------------------------------------------------------
  q('.ld-appear-addbtn').addEventListener('click', function () {
    if (addAppearPattern(appearInput.value)) appearInput.value = '';
  });
  appearInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (addAppearPattern(appearInput.value)) appearInput.value = '';
    }
  });
  q('.ld-appear-current').addEventListener('click', function () {
    addAppearPattern(location.hostname);
  });
  panel.addEventListener('click', function (e) {
    var remove = e.target.closest('.ld-appear-x');
    if (!remove) return;
    state.appearOn = state.appearOn.filter(function (p) { return p !== remove.dataset.pattern; });
    persist().then(function () {
      renderAppear();
      applyVisibility();
      applySavedPosition();
    });
  });

  q('.ld-reset-pos').addEventListener('click', function () {
    liveBar.x = null;
    liveBar.y = null;
    placeDefault();
    persist();
  });
  q('.ld-close-panel').addEventListener('click', hidePanel);
  q('.ld-sync-file').addEventListener('click', function () {
    try {
      var sent = chrome.runtime.sendMessage({ type: 'ld-open-sync' });
      if (sent && sent.catch) sent.catch(function (err) { logError('open sync page', err); });
    } catch (err) {
      logError('open sync page', err);
    }
  });
  q('.ld-release-link').addEventListener('click', function () {
    openTab(RELEASES_URL);
  });

  // --- dragging (the grip handle; in collapsed form, anywhere but chevron)
  var drag = null;
  bar.addEventListener('pointerdown', function (e) {
    if (e.button !== undefined && e.button !== 0) return;
    var onHandle = !!e.target.closest('.ld-drag');
    var onPill = liveBar.collapsed && !e.target.closest('button');
    if (!onHandle && !onPill) return;
    var rect = host.getBoundingClientRect();
    drag = { startX: e.clientX, startY: e.clientY, left: rect.left, top: rect.top };
    try { bar.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  });
  // Listen on window so a drag still tracks and ends if pointer capture is
  // unavailable or the pointer leaves the bar before release.
  function onDragMove(e) {
    if (!drag) return;
    var clamped = clampPosition(
      drag.left + (e.clientX - drag.startX),
      drag.top + (e.clientY - drag.startY)
    );
    liveBar.x = clamped.x;
    liveBar.y = clamped.y;
    host.style.left = clamped.x + 'px';
    host.style.top = clamped.y + 'px';
    positionSurfaces();
  }
  function endDrag() {
    if (!drag) return;
    drag = null;
    persist();
  }
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  // Keep page handlers (bubble phase) and page gestures off the bar.
  // Bubble phase on purpose: a capture-phase stop on the shadow root would
  // block the event from ever reaching the buttons/input inside (the target
  // handlers above must fire first). Page capture listeners can still
  // observe these events; that limitation is documented in AGENTS.md.
  shadow.addEventListener('keydown', function (e) { e.stopPropagation(); });
  shadow.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  shadow.addEventListener('click', function (e) { e.stopPropagation(); });

  function onResize() {
    applyViewportMetrics();
    applySavedPosition();
  }
  window.addEventListener('resize', onResize);

  function onStorageChanged(changes, area) {
    if (area !== 'local' || !changes[store.KEY]) return;
    var next = store.normalizeState(changes[store.KEY].newValue);
    var sitesChanged = JSON.stringify(next.sites) !== JSON.stringify(state.sites);
    var appearChanged = JSON.stringify(next.appearOn) !== JSON.stringify(state.appearOn);
    state.sites = next.sites;
    state.appearOn = next.appearOn;
    state.bar = next.bar;
    state.barBySite = next.barBySite;
    if (sitesChanged) {
      renderSiteList();
      if (!dropdown.hidden) renderDropdown();
    }
    if (appearChanged) {
      renderAppear();
      applyVisibility();
      applySavedPosition();
    }
    var nextSiteBar = store.barForSite(next, location.hostname);
    if (nextSiteBar.collapsed !== liveBar.collapsed) {
      liveBar.collapsed = nextSiteBar.collapsed;
      applyCollapsed();
      applySavedPosition();
    }
    if (nextSiteBar.x !== liveBar.x || nextSiteBar.y !== liveBar.y) {
      liveBar.x = nextSiteBar.x;
      liveBar.y = nextSiteBar.y;
      applySavedPosition();
    }
  }
  chrome.storage.onChanged.addListener(onStorageChanged);

  // SPA navigation: poll for URL/title changes (history hooks in the isolated
  // world cannot see page-world pushState) and self-heal if the page removes us.
  var lastLocationKey = '';
  var pollTimer = setInterval(function () {
    if (disposed) return;
    if (!host.isConnected) {
      (document.body || document.documentElement).appendChild(host);
      applyVisibility();
      applySavedPosition();
    }
    var key = location.href + '|' + document.title;
    if (key !== lastLocationKey) {
      lastLocationKey = key;
      refreshGhost();
    }
  }, 1000);

  var headObserver = null;
  if (document.head && window.MutationObserver) {
    var headTimer = null;
    headObserver = new MutationObserver(function () {
      clearTimeout(headTimer);
      headTimer = setTimeout(refreshGhost, 300);
    });
    headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  }
  window.addEventListener('popstate', refreshGhost);

  function dispose() {
    disposed = true;
    clearInterval(pollTimer);
    clearTimeout(headTimer);
    if (headObserver) headObserver.disconnect();
    document.removeEventListener('pointerdown', dismissPanelOnOutside, true);
    document.removeEventListener('focusin', dismissPanelOnOutside, true);
    window.removeEventListener('blur', dismissPanelOnWindowBlur);
    window.removeEventListener('popstate', refreshGhost);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    try { chrome.storage.onChanged.removeListener(onStorageChanged); } catch (err) {}
    if (host.parentNode) host.parentNode.removeChild(host);
  }
  window.__lemondashBar = { dispose: dispose };

  // --- boot -----------------------------------------------------------------
  (document.body || document.documentElement).appendChild(host);
  refreshGhost();
  store.load().then(function (loaded) {
    state = loaded;
    var initialBar = store.barForSite(state, location.hostname);
    liveBar.collapsed = initialBar.collapsed;
    liveBar.x = initialBar.x;
    liveBar.y = initialBar.y;
    applyVisibility();
    applyCollapsed();
    applyViewportMetrics();
    applySavedPosition();
    renderSiteList();
    renderAppear();
    refreshGhost();
  }).catch(function (err) { logError('load state', err); });
})();
