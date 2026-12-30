# AGENTS.md

Guide for anyone (human or AI agent) modifying **LemonDash**. Read this before changing code.

## What this is

A Manifest V3 Chromium extension: a free-floating bar (Shadow DOM, injected
into every page's top frame) that filters saved sites while you type and runs
a unified, Lemonary-Browse-style title search across all saved sites on
submit. On a title page the input shows that page's title as a ghost
placeholder prefill.

## Build and run

```powershell
node tools\selftest.mjs
powershell -ExecutionPolicy Bypass -File tools\build.ps1
node tools\e2e.mjs
```

`tools/selftest.mjs` is the fast pass/fail check (Node, no dependencies): it
exercises the pure storage, sync-schema, ghost-title and search-discovery logic
plus static manifest/doc invariants, and is the thing to run before and after
any edit.

`tools/e2e.mjs` is the saved browser check (Node, no npm packages, local Edge
or `LEMONDASH_BROWSER`): it loads `build/LemonDash` in a throwaway headless
profile against a local fixture site and drives the results page, settings
panels, floating bar in Shadow DOM, sorting, favicons, per-site drag/collapse
memory, and the two-way JSON sync file through the offscreen engine. It recycles
its throwaway profile when done.

Writes `build/LemonDash_v<version>.zip` and the unpacked mirror
`build/LemonDash/` (refresh the *Load unpacked* folder this way, then Reload
on the extensions page). Version lives only in `extension/manifest.json`
(currently `1.1`; bump the second digit by hand on each prompt that changes
the program — same convention as the other browser extensions here, no
auto-bump). The settings panels read the version from
`chrome.runtime.getManifest()` beside a *Releases* link, so nothing hardcodes
it a second time.

Manual check: load `build/LemonDash` unpacked, open a title page on
`your.site` (the maintainer's test site) — the ghost prefill shows its title;
press the search button without clicking the input and the results tab opens
searching that title; click the input and the ghost hides, typing starts
empty. The bar must also survive drag/reload/navigation with position and
collapsed state intact. In the gear panel: a saved site's address edits
inline and auto-saves (no Edit button), Manga/Anime/Novel pills save on click,
Remove deletes, and "Appear on" with a non-matching host hides the bar on
the current page until the pattern is removed. `Sync file…` opens the sync
page: export to a `.json` file or open an existing one, edit local settings and
watch the file update, edit the file and watch local settings update, then
*Stop syncing* to unlink.

## Files

| File | Role |
| --- | --- |
| `extension/manifest.json` | MV3 definition: content scripts, permissions, icons |
| `extension/shared/storage.js` | Single door for state: `chrome.storage.local` record `{sites[{id,url,type}], appearOn[], bar{collapsed,x,y}, barBySite{hostKey:{collapsed,x,y}}}`, normalize/load/save, `hostKey`/`barForSite` per-site memory, `sortSites` (Manga→Anime→Novel, A–Z inside each type), `siteLabel`, host-pattern matching |
| `extension/shared/title_detect.js` | Ghost-title candidates (DOM gather) + pure `chooseGhostTitle` chooser |
| `extension/shared/search_discovery.js` | Pure generic search: field scoring ported from Lemonary's `search_watch.js` (names, labels, form hints), GET/POST search building (incl. unnamed-field parameter trials), result-link extraction |
| `extension/shared/search_watch.js` | Live-page search discovery ported from Lemonary, injected in the main world by the background rendered fallback; defines `window.__lemondashSearch` (shadow roots, labels, toggle controls, same-tab form submit) |
| `extension/shared/sync_schema.js` | Pure sync-file format (v1): `serializeState` writes the whole normalized state plus `app`/`format`/`updatedAt`; `parseState` accepts that wrapper or a bare state object and rejects malformed JSON/shapes instead of clearing state; `sameState` compares normalized state |
| `extension/shared/sync_file_store.js` | Browser-side sync metadata: IndexedDB holds the picked `FileSystemFileHandle` + last known text; `chrome.storage.local` holds the small status record (`lemondash.sync.v1`: linked, fileName, state, error, lastSyncedAt) |
| `extension/sync/sync.html` / `.css` / `.js` | Visible sync page opened from either settings panel (`Sync file…`): picks/creates the JSON file with `showSaveFilePicker`/`showOpenFilePicker` (user gesture required), stores the handle, writes/imports the whole state, shows status, `Sync now`, `Reconnect file` when permission needs re-granting, and `Stop syncing` |
| `extension/offscreen/offscreen.html` / `.js` | Hidden offscreen document that owns the linked file: debounced writes on local `chrome.storage` changes, 2s polling for external file edits (applied via `storage.js`), self-write echo suppressed by last known text/state key, invalid JSON reported in status without touching local data; last-write-wins |
| `extension/content/bar.js` | The floating bar in Shadow DOM: expand/collapse, grip drag handle, dropdown filter, gear panel (Appear on + inline-editable sites + `Sync file…`), ghost state |
| `extension/background.js` | Service worker: opens/reuses the single results tab, opens sites in new tabs, rendered-tab search fallback (late-mount polling, re-inject after navigation, SPA settle wait), thumbnail fetch proxy (`ld-fetch-image`, multi-strategy + content sniffing), favicon resolver (`ld-favicon`: home HTML `<link rel="icon">` + conventional paths, cached per origin), sync engine lifecycle (`ld-open-sync`, `ld-sync-restart`, `ld-sync-stop`, `ensureSyncEngine` via `chrome.offscreen`) |
| `extension/results/results.html` / `.css` / `.js` | Unified results page: fetches each saved site, discovers its search form, extracts results, renders Lemonary Library standard-mode cover cards as separate Manga, Anime and Novel sections in static equal side-by-side columns (each column four thumbnails across, 160px max width) with failures fallback; gear beside the search button toggles a dropdown settings panel anchored under the gear, mirroring the bar's (keep the two in sync) |
| `extension/icons/` | Generated PNGs — do not hand-edit; run `tools/make-icon.ps1` |
| `tools/build.ps1` | Zip (forward-slash entries) + unpacked mirror, verifies counts |
| `tools/make-icon.ps1` | Builds the icon PNGs from `tools/icon-source.jpg` (crop + white-to-transparent keying) |
| `tools/selftest.mjs` | Node pass/fail checks for the pure logic, sync schema, manifest version sync, permissions and build invariants |
| `tools/e2e.mjs` | Saved headless-Edge/CDP end-to-end check against `build/LemonDash` (local fixture site, two-way sync via offscreen engine, UI panel/bar checks); recycles its temp profile |

No bundler, dependency, or test framework. `extension/` is loaded as-is.
Shared scripts attach to `LemonDashStore` / `LemonDashTitle` / `LemonDashSearch`
and also `module.exports`, so `tools/selftest.mjs` exercises the pure
chooser/discovery/storage functions from Node. Boot order in `content/bar.js`:
mount the host, start ghost detection, then `store.load()` → apply visibility,
collapsed state, viewport metrics, saved position, site list, appear-on list.
Panel/dropdown surfaces open only after that; storage changes resync live.

## Rules (don't break these)

1. **No site-specific selectors, anywhere.** Search discovery and title
   detection are generic scoring over forms, headings, and metadata — the
   same contract as Lemonary's `search_watch.js`. A site that cannot be
   searched generically gets the *Open in browser* fallback, not a selector.
2. **Effective query is `typed.trim() || ghostTitle`, everywhere.** The ghost
   is placeholder text plus the retained `detectedTitle`, never the input's
   value. Focusing the input hides the ghost (generic placeholder shows);
   blurring with an empty field restores it. Typing always wins. Refreshing
   detection must never overwrite typed text.
2b. **Sites are address-only.** No name field anywhere: `normalizeSite`
   drops any stored name, display labels come from `siteLabel(url)`, and
   typing filters on the address. Saved links are sorted in `storage.js`
   (`sortSites`): by type Manga, Anime, Novel in that order, then A to Z by
   label inside each type — the bar panel, results panel and dropdown all
   read the normalized order. Type is a Manga/Anime/Novel pill radio
   both in the add form and per saved-site row. Results group by type in
   that order as static equal-width columns side by side (Manga, Anime,
   Novel) when more than one type is present, filling the uncapped,
   left-aligned page width; under 900px columns stack. Each column's card
   grid is exactly four thumbnails across (`repeat(4, minmax(0, 1fr))`)
   with a 160px max thumbnail width (`.ld-grid` max-width 670px, left
   aligned), so three categories put 12 thumbnails on a screen row and a
   lone category never stretches its cards — no per-category
   weighting or auto-fill column count. Every result found is rendered: no
   `More...` button and no per-section cap. Cover URLs come from lazy-load
   attributes, srcsets and card siblings (skipping placeholder images);
   thumbnails load directly first and fall back once to the worker's
   `ld-fetch-image` proxy (returns a data URL) when a site rejects the
   hotlink. Results-page settings panel pills re-render their rows on click,
   so the outside-click dismisser uses `e.composedPath()` — clicking a
   category pill must never close the panel.
3. **The grip handle is a drag handle, not a button**, and expand/collapse
   pivots on it (right edge stays fixed across the toggle). The gear panel
   and dropdown are absolutely positioned overlays anchored to the bar, never
   part of its layout box: opening, closing or dismissing them must not change
   the bar's rect, `liveBar.x/y`, or write per-site state. Only a drag, the
   reset button, or an explicit expand/collapse toggle may write position; an
   overlay only repositions itself (below the bar, or above when there is more
   room) and follows the bar on resize or drag. The collapsed pill keeps the
   expanded bar's padding and height
   (no vertical size jump on collapse — do not shrink `.ld-bar` padding in
   `.ld-collapsed`); the bar uses asymmetric padding `4px 3px 4px 6px` so
   the grip's visible right and top gaps match exactly. Position and
   collapsed state are remembered per site: `barBySite[hostKey(hostname)]`
   in `chrome.storage.local` (via `store.barForSite()`). A host with no entry
   always starts collapsed at the default top-right position
   (`normalizeBar` defaults `collapsed` to true, while an explicit stored
   `false` stays expanded); the legacy global `state.bar` is kept for old
   records/exported JSON but is never copied onto a new host. Drag/collapse/
   reset on one site must never move another site's bar. Saved-site favicons try
   `/favicon.ico` directly, then the worker's `ld-favicon` resolver so sites
   with non-standard `<link rel="icon">` paths still get their real icon.
   The gear panel closes when
   it loses focus — a
   `pointerdown` anywhere outside the host, focus moving into the page, or
   the window blurring all dismiss it (use `e.composedPath()` so clicks on
   re-rendered shadow-DOM pills count as inside). The results-page settings
   panel mirrors this: outside click, focus moving out, window blur and Esc
   close it; clicking a category pill must keep it open. Drag starts on
   `pointerdown` (the gesture itself), tracks/ends on `window` pointer events
   (capture may be unavailable), position uses
   `document.documentElement.clientWidth/clientHeight` (excludes page
   scrollbars, 12px right/bottom clearance) and saves on `pointerup`. All
   actual button actions bind to `click` (release), never `mousedown`. Both
   settings panels show the manifest version beside a *Releases* link.
4. **Submit opens exactly one results tab, reused.** Background finds an
   existing `results/results.html` tab and reloads it with a fresh `?q=&t=`;
   it never stacks tabs. Tapping a filtered site or a result opens a new tab.
   The toolbar action opens a blank results tab (no query; the entry point
   when Appear-on hides the bar on the current site).
4b. **Search order per site: fetch first, rendered second, pipelined.**
   Each site chains fetch → rendered independently; the fetch path handles
   both GET and POST forms. Rendered searches run through a semaphore pool
   (cap 3 live tabs, queued beyond) in the results page. The background
   retries a discarded/timed-out tab once, polls briefly for a late-mounted
   search box, re-injects its helper after toggle/navigation, neutralizes
   `target="_blank"` forms, and waits for SPA result links as well as URL
   navigation. Both failure reasons are shown together. Initial `matches`
   still injects the content script everywhere — the "Appear on" gate is
   `matchesAppearOn` inside `bar.js` (empty list = everywhere).
5. **State goes through `shared/storage.js` only.** Sites and bar state are
   one normalized record; surfaces must not invent their own keys. The sync
   file serializes/parses that same record through `sync_schema.js` and writes
   imported changes only via `store.save()`; malformed or partially invalid
   JSON must never wipe local data.
6. **Shadow DOM isolation for the bar.** Page CSS/JS must not be able to
   break the bar, and bar key/pointer events stop propagating into the page.
   Top frame only; http/https only.
7. **Minimal permissions.** `storage`, `tabs`, `scripting`, `offscreen`,
   `<all_urls>` host access (`scripting` is required by the rendered-tab
   fallback to inject `search_watch.js` and the extraction helpers; `offscreen`
   keeps the user-linked JSON sync file updated while the settings pages are
   closed). No analytics, no remote code.
8. **Two-way JSON sync is local-only.** The picker runs only on the visible
   `sync/sync.html` page (File System Access API needs a user gesture); the
   offscreen document reads/writes the remembered handle. The file holds
   everything (`sites`, `appearOn`, `bar`, `barBySite`) and is stored in
   extension-origin IndexedDB, never uploaded. Local edits push after a short
   debounce; external edits are polled every 2s and applied through
   `storage.js`; self-writes are ignored via last known text/state key. After
   a browser restart the handle may need its write permission re-granted via
   `Reconnect file`; the status record surfaces this in the sync page.

## Recipes

- **Add a field to a saved site** (e.g. a note): field in `normalizeSite` +
  defaults in `storage.js` → control in the gear row/form in
  `content/bar.js` wired to auto-save on change (rows have no Edit/Save
  buttons; the address input and type pills both persist immediately) →
  render where needed in `bar.js` / `results/results.js`. Keep old records
  loading: normalization must tolerate the field being absent.
- **Change ghost-title priority**: candidate order and rejection rules live
  in `chooseGhostTitle` (`title_detect.js`); DOM gathering changes go in
  `gatherCandidates`. Add fixtures to `tools/selftest.mjs` — homepage
  candidates must reject (brand-led/generic), a title page's JSON-LD entity
  name must win.
- **Test a pure logic change**: extend `tools/selftest.mjs` and run
  `node tools\selftest.mjs`; keep it dependency-free and under a few
  seconds. Browser-only behavior is checked by `tools/e2e.mjs` (rebuild first
  with `tools\build.ps1`, then run `node tools\e2e.mjs`).
- **Tune search discovery**: scoring/thresholds in `search_discovery.js`
  (`scoreField`, `findSearchField`, `extractResults` filters). Keep the
  Lemonary invariants: results must come from the search page (a redirect to
  a title page is the single-result case), cover+title duplicate links dedupe
  by URL, chapter links are not titles. The DOM adapters in
  `results/results.js` (`fieldDescriptors`, `linkDescriptors`,
  `imageFromImgEl`) and the self-contained copies in `extension/background.js`
  (`extractLinksInPage`, `detectTitleInPage`) must stay in sync for labels,
  lazy-image attributes and card-scoped covers.

## Known limitations

- Search is fetch-first (GET and POST forms) with a rendered-tab fallback;
  sites that defeat both (login walls, challenge pages, a saved address whose
  domain has moved to a notice page) show "Couldn't search" → *Open in
  browser* with both stage reasons. Rendered search drives JS/SPA/delayed/
  toggle boxes the fetch path cannot, at the cost of a background tab per
  such site.
- SPA title changes are picked up by a 1s URL/title poll plus a `<head>`
  observer; history hooks in the isolated world cannot see page-world
  `pushState`.
- Page capture-phase key listeners can still observe typing in the bar
  (events are composed); bubble-phase page handlers do not receive them.
- JSON sync uses the File System Access API on the sync page and a hidden
  offscreen document for continuous access; Chromium may require the file's
  write permission to be re-granted after a browser restart (`Reconnect
  file`). Sync is last-write-wins; simultaneous edits in two places can
  overwrite each other. External edits are detected by 2s polling, not
  filesystem notifications.

## Do not edit

- `build/` output (regenerated by `tools/build.ps1`).
- `extension/icons/*.png` (regenerated by `tools/make-icon.ps1`).
