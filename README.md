Direct download latest

load unpacked  :  https://github.com/finnuen/LemonDash/releases/latest/download/LemonDash.zip

# LemonDash

![LemonDash searching "one piece" across saved Manga, Anime and Novel sites](docs/screenshot.png)

A free-floating search bar for Chromium browsers. Filter your saved sites as you
type, or search a title across all of them at once — or press search on a title
page to use that page's title.

## Install

Unzip the downloaded `LemonDash.zip`, open your browser's extensions page,
enable *Developer mode*, choose *Load unpacked*, and select the unzipped
`LemonDash` folder. To update, replace the folder's contents and press *Reload*.
To build it yourself: `powershell -ExecutionPolicy Bypass -File tools\build.ps1`
and load `build/LemonDash`.

## Use it

- **Bar:** starts collapsed at the top-right on each new site. Drag the grip to
  move, `<` to expand. Position and collapsed state are remembered per site.
- **Search:** type to filter saved sites, click one to open it, or press search
  to search them all in one reused results tab (Manga, Anime and Novel columns).
- **Ghost title:** on a title page the input prefills that page's title; typing
  always wins.
- **Gear:** edit saved site addresses inline, pick Manga/Anime/Novel pills,
  remove rows, set *Appear on* patterns, and manage the optional sync file. The
  results page gear opens the same panel.
- **Toolbar button:** opens a blank results tab, handy when the bar is hidden by
  *Appear on*.

Saved sites and bar state live in `chrome.storage.local`. Nothing leaves your
machine except the search requests sent to your saved sites.

## Optional JSON sync

`Sync file…` links a `.json` file on your machine. The file holds everything —
sites and types, *Appear on*, and per-site bar layout — and syncs both ways:
local changes write to it, file edits update LemonDash. Invalid JSON is reported
without touching your data; *Reconnect file* re-grants permission after a
restart and *Stop syncing* unlinks it. Everything stays local.

## Build and test

```powershell
node tools\selftest.mjs
powershell -ExecutionPolicy Bypass -File tools\build.ps1
node tools\e2e.mjs
```

`selftest.mjs` checks the pure logic and invariants; `e2e.mjs` runs the headless
Edge browser check against `build/LemonDash`. The build writes
`build/LemonDash_v<version>.zip` and refreshes `build/LemonDash`. `-SkipIcons`
reuses the existing icons.

## Limits

Search fetches each site's own search page first and falls back to a live tab
for JavaScript-only sites. Login walls and challenge pages land under
"Couldn't search" with an *Open in browser* link.
