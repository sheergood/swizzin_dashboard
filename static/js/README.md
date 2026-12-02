# Panel front end: modules and conventions

Plain browser JavaScript: no bundler, no CDN, no runtime dependencies. Every script is an IIFE that talks to
the others only through `window.SWZ`.

## Load order (templates/index.html)

| Script | What it is |
|---|---|
| inline `window.SWZ = {...}` | data from the server: `admin`, `quota`, `user`, `root` (URL base), `apps` (installed apps), `api` (URLs) |
| `core.js` | shared helpers, the page registry, the event bus, the confirm dialog |
| `chart.js` | `SWZ.TimeChart` (SVG time-series chart), `SWZ.MetricPanel` (card + telemetry toolbar) and `SWZ.telemetry` (the standard history panels) |
| `shell.js` | navigation (icon rail + grouped menus), router, page header, Alerts bell, theme switch |
| `pages.js` | registers the pages without a script of their own (Updates) and the old addresses (aliases) |
| `page-*.js` | **one file per page**, linked automatically (see below) |
| `sky.js`, `wxicons.js`, `glass.js` | the sky theme, weather icons, and the template's cards |

The shell boots on `DOMContentLoaded`, after every script has registered its pages.

## Adding a page

1. Create `static/js/page-<name>.js` (and, if it needs styles, `static/css/page-<name>.css`). `swizzin.py`
   (`_page_modules`) links every `page-*.js` and its css by itself, so **don't edit index.html**.
2. Register it:

```js
(() => {
  "use strict";
  const S = window.SWZ, { esc, fmt, ui, bus } = S;
  if (!S.admin) return;                       // admin pages: the registry ignores them for other users anyway
  let timer;
  S.pages.register({
    id: "fail2ban-detail",                      // the address: #/fail2ban-detail ; /[a-z][a-z0-9-]*/
    group: "admin",                             // "home" | "system" | "admin" | "streaming" (or SWZ.pages.group({...}))
    order: 75,                                  // position in its group (see pages.js for the current numbers)
    icon: "shield",                             // a name from SWZ.ICONS (core.js) or raw <path> markup
    title: "Fail2Ban Protection",
    subtitle: "One line saying what's on the page.",
    render(el) {                                // once, the first time the page opens; el is a 12-column grid
      const card = ui.card({ id: "f2bSummary", span: 12, icon: "shield", tone: "green",
        title: "Summary", subtitle: "Bans in the last 24 hours", info: "What these numbers are." });
      el.appendChild(card);
      card.body.innerHTML = ui.kv([["Banned now", "12", "Addresses blocked at this moment."]]);
    },
    onShow(el, arg) { /* start polling; arg is "x" for #/fail2ban-detail/x */ },
    onHide(el) { clearTimeout(timer); },        // stop polling: nothing runs for a page that isn't open
    commands: () => [{ label: "Unban an address", run() { S.go("fail2ban-detail"); }, hint: "fail2ban" }],  // Ctrl+K
  });
})();
```

The menu, Ctrl+K "Go to" entries and the header come from the registry. A group with no page isn't shown; a group
registered with `flat: true` (`home`: the Dashboard, `streaming`) lists its pages without a heading.
Old addresses can be kept working with `SWZ.pages.alias("old", "new")`, also at a tab or section of the new
page: `alias("netperf", "network/speed")`; whatever followed the old address is passed on (`#/logs/x` opens
`#/diagnostics/logs/x`). `SWZ.go(id, {arg, target})` opens a page from code (`id` may be `"page/detail"` or an
old address); links are plain `<a href="#/id">` or `<a href="#/id/detail">` (the detail is `onShow`'s `arg`).

Cards already in index.html show on the pages listed in their `data-section="dashboard network"`. A page
module may also put its container where it wants with `<div data-page-slot="<id>"></div>` in the template
(Dashboard, CPU & Memory, Storage and Hardware do), otherwise it goes after the template's cards. A module card
that must sit between template cards can be inserted into `#grid` with its own `data-section` in `render`
(the Dashboard's Network card and Application Control; Storage's Disk I/O).

**Tabbed pages** (Network, Diagnostics, Streaming): each tab can live in its own module.

```js
P.tab("network", { id: "speed", title: "Speed tests", order: 20, icon: "speed",
  render(el) { /* el is a 12-column grid */ }, onShow(el, arg) {}, onHide(el) {}, commands: () => [] });
P.register(Object.assign({ id: "network", group: "system", order: 60, icon: "network", title: "Network" },
  P.tabbed("network", { label: "Network", first: "traffic" })));
```

`#/network/speed[/more]` opens a tab (`onShow` gets `more`); without one the tab used last in this browser opens.
`P.tabNow("network")` is the open tab while the page is shown: check it before `P.setMeta`. A Ctrl+K jump to a
card on a closed tab opens the tab first.

The menu is the **Dashboard** (status bar, CPU and memory gauges and figures, health, Network (down, up, the last
speed test), Application Control with its Applications / Downloads / Install apps tabs and each app's last 24 hours),
**System** (CPU & Memory, Storage, Hardware, Network (Traffic, Speed tests)), **Administration** (Updates, Fail2Ban,
Users, Diagnostics (Report with Server power and Data sources, Inventory, Logs)) and **Streaming** (Now playing,
Recently added, Watch history). Each card is on one page only, and each figure or control on one card: the
Dashboard's summaries link to the page with the details. Speed tests run only on Network, Speed tests (the Specs
popover and the Dashboard show the last one); a link's words come from `SWZ.pages.linkTitle(address)`.

Application Control's tabs are inside its card (page-apps.js, `SWZ.appControl`), not page tabs: the Dashboard
passes its address on (`#/dashboard/downloads`, or a filter: `#/dashboard/stopped`) and the card scrolls into view.

## Shared helpers (`window.SWZ`)

- `$(id)`, `esc(s)` (always escape server text), `css("--var")`, `calm()` (true with reduce motion or Ambient
  motion off: skip animation), `store.get/set` (localStorage, `swz.` prefix, never throws).
- `fmt`: `bytes`, `rate` (bytes/s), `bits` (Mbit/s), `pct`, `num`, `load`, `dur`, `ago(sec)`, `agoTs(unix)`,
  `time(unix)`, `mhz`, `temp`. `lvl(v, warn, crit)` → `"good" | "warn" | "crit"`.
- `getJSON(url)` / `postJSON(url, body)`: send `X-Requested-With` (the server refuses POSTs without it), reload
  on 401, reject with the server's own `error` text. `url("api/x")` honours the panel's URL base; known URLs
  are in `SWZ.api` (add yours in index.html's `api` block, or use `url()`).
- `bus.on(name, fn)` → unsubscribe function, `bus.emit`, `bus.last(name)` → `{t, data}`. glass.js emits
  `live` (/api/live, every 2 s), `system`, `storage`, `traffic`, `health`, `speedtest`, `status`, `updates`,
  `media` (/api/media, every minute);
  the shell emits `page`, `boot`, `refresh` (the header's Refresh button). **Listen instead of polling the
  same endpoint again.**
- `toast(msg)`, `tip.show(html, x, y)` / `tip.near(html, el)` / `tip.hide()`.
- `ui.info(text, label)` → an ⓘ button whose explanation shows on hover, focus or tap. Put one on every
  figure that isn't obvious.
- `ui.card({id, span, title, subtitle, info, icon, tone, tools, stamp})` → `<section class="glass card">`
  with `.body`, `.stampEl` (use `ui.setStamp(card.stampEl, unixTime)` for "Updated x ago", kept current by
  itself) and `.setSub(text)`.
- `ui.kv([[label, valueHTML, info?], ...])` → a key/value list; `ui.empty(text)`; `ui.tween(el, value, fmt)`.
- `confirm({title, body | html, confirm, danger, typeToConfirm})` → `Promise<boolean>`. **Every root action
  asks here first**; reboot / power off use `typeToConfirm: hostName`.
- `nav.badge(pageId, n, label, level)` puts a count next to a page in the menu.
- `pages.setMeta(pageId, text)` sets the freshness line under the page title.
- `icon(name, size)` → an inline SVG from `SWZ.ICONS`.

## Charts (`chart.js`)

```js
const ch = new SWZ.TimeChart(el, {
  id: "f2b-bans",                 // remembers which legend entries are switched off
  label: "Bans per hour",         // for screen readers
  unit: "count",                  // "pct" | "bytes" | "rate" (bytes/s) | "load" | "count" | "mbps" | "ms"
  height: 200, max: null,         // a fixed top (100 for pct), or null to scale
  stacked: false, legend: true, compact: false,
  points: false,                  // separate readings at uneven times (speed tests): dots, no gap breaks, no "averages"
  when: null,                     // (t, i) => tooltip title, e.g. "14:00–15:00" for an hourly total
  series: [{ key: "bans", name: "Bans", color: "--c1", type: "area", peak: null, dash: false, info: "…" }],
  refLines: [{ value: 16, label: "16 threads" }],
});
ch.setData({ t: [unix...], data: { bans: [...] }, step: 3600 }, [start, end]);
ch.append(unixTime, { bans: 3 }, [start, end]);   // live point; drops what fell out of the window
ch.message("History isn't available yet");       // overlay, null to clear
```

Time axis ticks are in the browser's time zone; gaps longer than 2.6 × step break the line; pointer and
arrow keys show a crosshair and a tooltip with every series. `ch.csv()` gives the data shown.

`SWZ.MetricPanel` is a card with the toolbar (pause, earlier/later by one window, zoom ×½/×2, 5m…30d,
"Updated x ago", CSV, full screen) over one or more TimeCharts fed from `/api/metrics`; `SWZ.telemetry.panel
("cpu" | "mem" | "net" | "disk", overrides)` builds the standard ones (chart.js). Call `.start()` in
`onShow` and `.stop()` in `onHide`.

## CSS tokens (core.css, glass.css)

- Text: `--ink` (primary), `--ink-2` (secondary, ≥ 4.5:1 on every glass), `--ink-3` (decoration only).
  Lines: `--line`, `--grid`, `--grid-strong`; tints `rgba(var(--hl), .06)`.
- Status: `--good`, `--warn`, `--serious`, `--crit` (always with a word or icon, never colour alone).
- Series: `--c1`…`--c7` (validated categorical palette, light and dark steps; assign in order), named roles
  `--c-user --c-system --c-iowait --c-steal --c-other --c-used --c-cache --c-read --c-write --c-load1/5/15`,
  network `--s1` (down) `--s2` (up). Tones for icon chips: `.tone-blue|violet|amber|teal|green|pink|orange`.
- Shapes: `.glass` + `.card` (+ `data-span="2|3|4|5|6|7|8|12"`), `.kpi`, `.pill`, `.pill.pop-mini`, `.seg`,
  `.badge.good|warn|crit`, `.empty`, `.sub-head`, `.muted`, `.sr` (screen-reader only).
- Every theme (Auto sky, Light, Dark) must work: use the tokens, and check light text against
  `html[data-theme="light"]`. Motion stops for `html[data-motion="off"]` and `prefers-reduced-motion`.

## Adding an API route

1. Logic as pure functions in `core/<name>.py` (Python 3.6: no walrus, no dataclasses; CI runs vermin).
   Read files the swizzin side writes defensively: missing, old or half-written must give a clear
   `{"available": false, "message": "… run box update"}`, never an exception.
2. Route in `swizzin.py`: `@app.route('/api/x')`, `@htpasswd.required`, `@_api` (admin only, JSON errors).
   POSTs check `_same_site_xhr()` first; root actions go through a helper in `/etc/swizzin/scripts/` via sudo.
3. Unit tests in `tests/test_core.py` (stdlib unittest, temp files, no root, no network).
4. Smoke entries in `tests/smoke.py` (status 200, shape, refused without auth / XHR).
5. CI locally: `python -m compileall -q swizzin.py core`, `vermin --no-tips -t=3.6- --violations swizzin.py core/*.py`,
   `for f in static/js/*.js; do node --check "$f"; done`, `node tests/tools/dup_functions.js static/js/*.js`,
   `python -m unittest tests.test_core -v`, `mkdir -p /install && python tests/smoke.py` (from a clone without
   a `swizzin.cfg`).
