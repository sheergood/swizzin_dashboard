# Changelog — sheergood/swizzin_dashboard

Fork of [liaralabs/swizzin_dashboard](https://github.com/liaralabs/swizzin_dashboard), tuned for
seedbox servers. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [sheergood-52] — Jan 1 2027

### Fixed
- **The "Updated to …" strip clears in the rare cases sheergood-51 missed.** A version check counts as confirming an
  update when it started after the update finished; a check that ran within 5 seconds of it used to count for
  neither, so the strip waited for the 6-hourly check. A check request that fails (the server helper busy or
  erroring) is now asked for again after 5 minutes, up to three times, instead of never. And the answer that asks for
  the check already says it's checking, so the page polls every 3 seconds straight away instead of once a minute.

## [sheergood-51] — Jan 1 2027

### Fixed
- **An app's card moves on after a panel update.** After Update (or Roll back) finished, the green "Updated to …"
  strip stayed on the card until the next update check, which runs every 6 hours. The panel now asks for a check as
  soon as the update finishes, as it already did for Sonarr, Radarr, Prowlarr and Lidarr when it updates them itself,
  so the strip gives way to the plain "Up to date" line about 10 minutes later.

## [sheergood-50] — Jan 1 2027

### Added (with swizzin's sheergood-33)
- **What each app uses.**
  - **On the Applications tiles:** a quiet line under each running app, such as `3.0% CPU · 900 MiB`, refreshed with
    the tiles. CPU is a share of the whole machine; memory leaves out the file cache the kernel keeps for the app, so
    qBittorrent or Plex isn't charged for cached files. Each user sees figures for their own copies of per-user apps
    (found in `system-<app>.slice`, where systemd runs them);
    services everyone shares (Plex, for example) show figures to the admin only. This works before `box update` too:
    the panel reads the numbers systemd keeps (`/api/apps/usage`).
  - **Under the Telemetry chart, on the CPU and Memory views:** the busiest apps over the chosen range (Live to 1 y),
    ranked by their average, with each one's peak and a thin bar, then "Everything else" (what the server used beyond
    them). It counts every busy service, Docker container and logged-in user ("alice · SSH"), not only swizzin apps,
    and keeps apps that were removed since. A user's name is added only when several users run the same app
    ("qBittorrent · bob"). Admins only (`/api/metrics/apps`). Before `box update` it says per-app history starts then.

## [sheergood-49] — Jan 1 2027

### Added
- **Telemetry shows the rest of what's recorded.** swizzin's metrics collector has always stored disk throughput and
  load, and kept hourly history for 400 days; the chart now shows them:
  - **Disk:** read and write across the physical disks (no partitions, md arrays or LVM volumes counted twice),
    with the busiest moment as Peak;
  - **Load:** the 1-minute and 15-minute load averages, on a scale that reaches at least the number of CPUs, so a
    load close to it reads as a busy server at a glance;
  - **90 d and 1 y ranges,** read from the hourly history, with the time labels spaced for months.
  Both new views work on Live too, from the live readings. No change on the server: an existing history shows
  straight away.

### Fixed
- On a phone, the chart's two controls share the card's width, so every range fits without sideways scrolling.

## [sheergood-48] — Jan 1 2027

### Added (with swizzin's sheergood-32)
- **Telemetry.** One main chart on the Dashboard for CPU, memory or network over Live, 1 h, 24 h, 7 d or 30 d,
  drawn from the history swizzin's metrics collector records every 5 seconds (`/api/metrics`). It shows the figures
  Now, Average and Peak. The line is smooth and never overshoots a reading. Hover or touch shows the exact readings
  at that time, and the pointer line follows with a spring. On Live, the newest reading slides in at the right
  edge. With no history yet, the chart says how to install the collector, and Live keeps working.
- **Right now.** The Processor card now also shows the link's live rates and its totals since boot, with a thin bar
  for each core.

### Changed
- **Redesign, one material.** The glass stays, as three layers. The sky is the one light source. The panels are
  frosted, with a soft light from above, a hairline edge and a soft shadow beneath. The wells inside them are one step
  lighter.
- **Removed:**
  - the drifting colour blobs, the grain, the liquid refraction (and its setting), the specular rim and the
    pointer sheen;
  - the glossy logo drop and its breathing glow;
  - the card lift on hover and the glows on status dots;
  - the star-map lines and the shooting stars. The stars only twinkle now.
- **The light behind the glass:**
  - the sky now has one soft glow where the server's sun is: on the horizon while the sun is low, climbing
    with it, warm at dawn and dusk, pale by day and a faint indigo at night;
  - the panels use a deeper frost (30 px blur) that lets the glow through, with a fill that fades towards the
    bottom and a neutral highlight along the top edge;
  - controls, status chips, drive rows and empty states are pressed into the glass, and the selected segment is a
    small raised piece of glass inside them;
  - the light theme is frosted porcelain over morning light.
- **Figures and details:**
  - big figures (telemetry, tiles, weather, drive wear) are set at weight 400;
  - the rings lost their glow;
  - the sidebar is only as tall as its links;
  - the menus use a line chevron instead of "▾";
  - with no SMART data on any drive, the Drives card says so once in its header instead of on every row.
- **Type and spacing:** four text sizes (12, 14, 20, 32; keycaps are smaller), weights 400 to 600, sentence case with no tracked capitals,
  and spacing on an 8-point grid with 4 px half-steps.
- **Accent and navigation:** one accent, the sky blue, in every theme. The current page in the sidebar is a surface
  step with a hairline, and its rows are 36 px.
- **Motion:** one easing curve. On first load the cards fade and rise 8 px in order, 40 ms apart, and the chart
  draws in from the left. Presses scale down a little. Big figures roll digit by digit to their new value.
  "Reduce motion" (the system setting, or Motion off in the panel) turns all of it off: rings, bars, the sidebar and
  the sky's colour change at once instead of gliding.
- **Sign-in page:** the same glass, a flat logo, and a plain Sign in button. The nebula, the light sweep and the
  3D tilt are gone.

### Fixed (review)
- `/api/metrics` answers a range with non-ASCII digits (like `²m`) or an `end` of `inf` or `1e309` with its usual
  "invalid" answer instead of an error 500.
- While the history is busy, a saved answer is served only for the same window, never one from another time.
- On Live, Now, Average, Peak and the network scale count only the last 5 minutes, not readings that have left the
  chart.
- A figure written while motion was off rolls to the right value once motion is back on.
- The press scale stays still with reduced motion, and 8K screens keep their glass without live blur (or the top
  highlight).
- Axis labels keep enough decimals to tell their lines apart (1.5 MiB/s, not a second 2 MiB/s), and the memory
  axis tops out at the next binary size above the RAM, so its lines fall on round figures (0, 4, 8, 12, 16 GiB for
  15.7 GiB) instead of a rounded total labelled as if it were exact.
- File cache is the same figure in history and Live (page cache plus buffers), so the line no longer steps where
  they meet.
- Average and Peak count only readings inside the range, not the one just before it that the line starts from.
- Live follows the server's clock, so a viewer whose clock is minutes off still sees the last 5 minutes instead of
  an empty chart.
- A figure updated with motion off is read out with its new value, not the one it last rolled to.
- With swizzin's sheergood-32, long ranges (90 to 400 days) still read the hourly history after the collector
  restarts.

### Credits
- The design pass followed [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (@heydamir),
  CC BY 4.0. The chart's motion is modelled on [bklit UI](https://github.com/bklit/bklit-ui) (MIT) and rebuilt
  without a framework.

## [sheergood-47] — Dec 2 2026

### Rolled back
- **Back to sheergood-37, at the owner's request.** This is the panel as it was before the rebuild. Every file is as
  it was at `b58cb2f`, which goes with swizzin `b2f4430` (sheergood-27 plus the README beta notice; swizzin
  sheergood-31 rolls back to it at the same time).
- **What's undone:** sheergood-38 to 46. That covers the rebuilt panel and its pages, the 9 System pages, the one
  Dashboard, Streaming in tabs, Application Control, app uptime in it, the ad-blocker fix, the clean-up and installing
  apps from the panel.
- **Bringing it back:** the undone work stays in this repository's history, so it can be brought back later.

## [sheergood-37] — Dec 1 2026

### Fixed (with swizzin's sheergood-26/27)
- Drives: a disk behind a RAID controller is named after smartctl's own device type (`megaraid,0`), whether its
  SMART file has the new name swizzin writes (`hw-bus-0-megaraid-0.json`) or the old one. With two controllers,
  the name also says which one (`megaraid,0 on /dev/bus/1`); before, both controllers' disk 0 looked the same,
  and the new file names would have shown as "bus,0-megaraid-0".
- Updates: a Hold or Release that fails on the server now shows the server's reason ("Couldn't hold jellyfin:
  …") instead of "Couldn't start the hold (…)".

## [sheergood-36] — Dec 1 2026

### Changed
- **Font:** Inter now ships with the panel (static/fonts, SIL OFL 1.1) instead of being used only when the
  computer already had it, so Windows and Android see the same type as everywhere else rather than Segoe UI or
  Roboto. It's one variable file per character set (48 KB for Latin, 85 KB for accented Latin), preloaded so
  the first paint is already in Inter, and a page only downloads the set it uses.

### Fixed
- Data transferred: with no vnstat history, the message now spans the card, and the empty chart, legend and
  view tabs are hidden. The card used to stay about 250 px tall with nothing in it.
- Processes: the table says "Loading processes…" until the first list arrives, instead of being blank.
- Login: `?next=` could send you to another site after signing in (`/login?next=/%09/evil.example`; the
  browser drops the tab and reads `//evil.example`). The address is now resolved the way the browser does, and
  it's only followed when it stays on this server.
- Applications: after ↻ Restart the button kept spinning and stayed disabled until the page was reloaded.
- Updates: Escape in a log or update dialog also closed the History panel behind it, and lost keyboard focus.
  A slow log that arrived after its dialog was closed could also replace the release notes of the next one.
- Temperatures: switching range quickly (30 days, then 24 h) could chart the older, slower answer under the
  newer range's buttons and time labels.
- Ctrl+K: clicking "Show server specifications" or "Run speed test" with the mouse opened the popover and
  closed it again at once; the speed test then ran with nothing on screen. Enter already worked.
- Drives: an open drive's SMART popover closed every minute when storage refreshed, and keyboard focus on a
  drive row was lost. Both now stay. The read/write sparklines no longer get repeated samples from those
  refreshes or from opening a drive.
- Coming back to a background tab: every card refreshes straight away instead of waiting out the slower
  background timer (up to 25 minutes for traffic, place and disk use). The CPU, network, per-core and disk
  charts restart after a gap rather than drawing minutes of history as seconds.
- User menu: Escape now resets its expanded state for screen readers and puts focus back on the menu button.
- Classic dashboard: a failed request (server error, network blip, panel restart) stopped that widget for
  good; each one now keeps polling.

## [sheergood-35] — Nov 29 2026

### Changed
- Login page logo: the breathing glow around the "zz" is removed, so the mark stays crisp on the clear glass.
  The sidebar mark keeps its soft breath.

## [sheergood-34] — Nov 29 2026

### Fixed
- Login page logo: the glass was milky and blurred. It's now clear, so the card shows through it sharply:
  - almost no white fill;
  - a light blur instead of a heavy, brightened one;
  - no white inner glow;
  - the light turning inside is fainter and narrower.

  It still reads as glass from its bright rim, the light along its bottom edge and a smaller top highlight.

## [sheergood-33] — Nov 29 2026

### Changed
- Login page: the "zz" glow is now soft. It rises gently at each breath instead of the brighter neon look.

## [sheergood-32] — Nov 29 2026

### Changed
- The breathing glow now comes from the letters, not from around the logo:
  - **Login page:** the "zz" itself lights up at each breath like neon warming up. The halo around the
    whole glass disc is gone.
  - **Sidebar:** the "./" glows softly, with no light behind the whole tile. The glow copy is drawn
    bolder before it's blurred, because the strokes are too thin to give off visible light on their own.
- Same 5.2-second pace, opacity only, and still off with "reduce motion" (a faint static glow stays).

## [sheergood-31] — Nov 29 2026

### Changed
- **Login page logo:** now a drop of liquid glass instead of a solid white disc. A clear lens with a bright
  rim and a slow light caustic turning inside; the mark glows mint on the dark and sky themes and teal on
  light. A soft halo behind it breathes every 5.2 seconds. A browser without CSS masks shows the original
  logo image.
- **Sidebar logo:** a subtle breath at the same pace, a soft mint light behind the tile and a glowing copy
  of the mark fading in and out. It's kept faint on purpose because the panel stays open for hours.
- Only opacity, scale and rotation animate, so nothing repaints. Browsers pause it in background tabs,
  and it stops for anyone with "reduce motion" turned on.

## [sheergood-30] — Nov 29 2026

### Fixed
- Security card: when Memory & storage beside it is taller, "Recent bans" now grows to fill the card
  (and scrolls past that) instead of stopping at a fixed height and leaving empty space at the bottom.
  It never makes the row taller than before, and on phones it keeps its old height.

## [sheergood-29] — Nov 29 2026

### Added (needs swizzin sheergood-24 on the server, which adds swizzin-sensors.timer)
- **Temperatures card** (below Drives): every temperature the server has, now and over 1 hour,
  24 hours, 7 days or 30 days.
  - Groups: CPU, chipset, motherboard, RAM, drives, air in, air out, power supplies, network, GPU.
    Each tile shows the group's hottest sensor now and the lowest and highest in the range; a click
    hides or shows its line. The range and hidden groups are remembered.
  - The chart has one line per group: the hottest sensor of the group at each point. 1 hour shows every
    reading (every 2 minutes); 24 hours shows 10-minute averages; 7 days shows hourly averages; 30 days
    shows 3-hour averages. A time with no readings is a gap in the line, never a line drawn across it.
    Hovering shows every group's value at that time and what kind of value it is.
  - Lowest and highest are real readings, not averages: each hour keeps its own minimum and maximum,
    so a short spike still shows as the 30-day peak. A group's lowest is the coolest its line got.
  - "Show all sensors" lists each sensor with where it comes from (CPU, board chip, SMART or the
    server's controller), now, lowest, highest and the temperature it counts as hot at.
  - Hot is the sensor's own limit (its critical/max value, else a default for its kind: CPU 95, board
    80, RAM 85, HDD 60, SSD 70, NVMe 80°C); warm starts 10°C below. Both show as a word as well as a
    colour.
  - Colours come from the same colour-blind-checked palette as the disk categories, in a fixed order per
    group; groups past the seventh are grey and dashed. Light steps on the light theme, dark steps on
    dark and Auto.
  - If no reading has come in for 10 minutes the header says so (and how to check the timer), and old
    readings aren't shown as "now".
- `/api/temps?range=1h|24h|7d|30d` (admin only). The maths is in `core/temps.py`.

### Changed
- "Other sensors" moved out of Memory & storage into the Temperatures card. On a server without the
  new collector the card shows the same live readings as before, with a note to run `box update`.

### Tested
- Unit tests for every range: hottest-of-group lines, 10-minute and 3-hour averages, gaps, the hour under
  way built from the readings, real peaks kept, levels, stale readings and broken lines in the files.
- Checked against the real collector over two simulated days, including a 2-hour power-off.
- Screenshots in dark, light, Auto and on a phone, for an Intel DH67BL board and a Dell-style server.

## [sheergood-28] — Nov 29 2026

### Fixed
- **Other sensors showed a red 127°C AUXTIN** on boards whose sensor chip has an unconnected input
  (Intel DH67BL, nct6775). Board chips report 0 or 127°C for an input with nothing on it, and
  readings of 125°C or more are now dropped, like 0°C already was. Tested with the DH67BL's real values.

## [sheergood-27] — Nov 28 2026

### Docs
- README rewritten for the fork: what the panel shows, how it's installed and updated with swizzin,
  where settings and logs are, and credits to the original dashboard (GPL v3 kept).
- README: swizzin logo, CI / test / Python / licence badges, screenshots (sample data, dark and
  light) and a "Code quality" section.
- README: lighter logo on GitHub's dark theme; testing claims corrected (full test installs run weekly,
  before upstream updates and for each release, not on every push).
- Narrow update strips drop "available" (and a held app's newer version) before cutting text off.

### Added (needs swizzin sheergood-23 on the server, which adds swizzin-disk.timer)
- **Memory & storage: Disk over 30 days.** A chart of used space, with a hover line showing the
  reading at any point, and three tiles:
  - **Growing:** growth per day over the last 14 days (least-squares fit, needs 2 days of readings).
  - **Full in about:** free space divided by that growth, with the date. Turns amber under 60 days
    and red under 14. Says "Not filling" when the disk grows less than 50 MiB a day.
  - **Added this week:** used now minus 7 days ago, or since the first reading.
- **Memory & storage: What's using the disk.** A bar and a list of downloads, media libraries,
  Plex/Jellyfin data, apps and their settings, other home files, logs, system, and other (filesystem
  overhead, the swap file and files elsewhere). Each row shows its size and share of the used space,
  and a click shows its biggest folders. The categories never overlap, and with "other" they add up to
  the used space exactly. A file hard-linked into a library is counted once, as a download.
- With several filesystems, a picker chooses which one the chart and breakdown show.
- Colours come from a palette checked for colour blindness, with light steps on the light theme and
  dark steps on the dark and Auto themes. Every row also shows its name and size, so colour is never
  the only cue.
- Clear notes while there's no data yet (readings every 3 hours, scan every 6 hours), and on
  servers without the collector.

## [sheergood-26] — Nov 28 2026

### Added (needs swizzin sheergood-22 on the server; older servers keep the previous behaviour)
- **History** button next to Check now. It shows, newest first, every update, rollback and hold
  made from the panel, and every change made outside it.
  - Filter by app or show only failures.
  - Open an entry to see who did it, how long it took, why it failed, and its log.
- **Roll back** on an app's card (after an update, or from the ⋯ button). It puts back the
  previous version and its data. The confirmation says that anything changed since then is lost
  and that the app will be held afterwards.
- **Hold / Release** from the ⋯ button. A held app's card shows "Held · v…" with Release, its update
  isn't counted, and Update all skips it.
- **Hide this update** for torrent apps (qBittorrent and the others you update yourself). The
  notice stays hidden until a newer version comes out.
- The update dialog says when a copy is kept so you can roll back.

### Fixed
- **No update buttons, History or Check now on some servers.** The panel decided whether the server
  supports updates by looking for `/etc/swizzin/scripts/panel-upgrade` itself. When root's umask
  (027/077) makes `/etc/swizzin` unreadable to the panel's user, it never saw the script and hid all
  of it. Only sudo is asked now; it checks as root. If sudo refuses to list (`-l`), the command's own
  `features` answer counts. The same check made Start/Stop/Restart fall back to an old sudo rule
  that no longer exists, and that's fixed too.
- After a panel update, browsers could keep running the old JavaScript and CSS for days, because
  static files had no cache rules and browsers guess. The new buttons then didn't appear until a
  hard refresh. Every static link now carries its file's time (`?v=…`), so the first normal reload
  after an update fetches the new files.

### Changed
- Sonarr, Radarr, Prowlarr and Lidarr updates go through the server's root job (`panel-upgrade`)
  when the server supports it. The panel shows progress and the log the same way as for the other apps.

## [sheergood-25] — Nov 28 2026

### Changed
- **The upstream sync follows the same protocol as the swizzin fork** (see its FORK.md,
  "Upstream updates"; settings in `.github/upstream-sync.conf`):
  - a 7-day quarantine;
  - full CI on the merged result;
  - rollback tags `pre-sync-*` and `sync-*` on each promotion.
- Because the panel here is largely rewritten, **every upstream change waits for your approval**
  (`REVIEW_ALL=true`). To roll a server back:
  `sudo -u swizzin git -C /opt/swizzin reset --hard pre-sync-… && sudo systemctl restart panel`.
- CI tests the sync rules.

## [sheergood-24] — Nov 28 2026

### Fixed
- Right after `box update`, the panel could keep saying "run box update" for up to 5 minutes,
  because it cached the "not allowed yet" answer from sudo for as long as the "allowed" one.
  "Not allowed" is now re-checked every minute.
- Security card: the numbers in the "Failing now" list are always shown as numbers.

### Checked
- Review of the panel's update, security and app-control code. Text from outside is escaped
  before it reaches the page, including process names, IP addresses, release notes, media titles
  and Plex sessions. Every state-changing request still needs the panel's own XHR and Origin.

## [sheergood-23] — Nov 28 2026

### Fixed
- **Security card said "updated 20785 d ago"**, and ban times and the speed test's "… ago" were
  wrong too. The update feature (sheergood-19) added a second `ago()` that took a timestamp
  instead of an age in seconds, and it silently replaced the first one everywhere. The new one
  is now `agoTs()`.
  - CI now fails if a script declares the same function name twice
    (`tests/tools/dup_functions.js`).

### Added
- **Failing now: which addresses.** A "Failing now" list on the Security card shows each address
  with a failed login that hasn't reached the ban limit yet, with:
  - the country flag;
  - the jail (SSH, panel login, …);
  - "2 of 5 tries before a ban";
  - when it last failed.

  The number tile's tooltip lists them too. This needs swizzin sheergood-14's collector; until
  then the list just stays hidden.

## [sheergood-22] — Nov 28 2026

### Added
- **App updates for more apps** (needs swizzin sheergood-13):
  - Navidrome, Netronome, Emby, The Lounge, Jellyfin and Ombi are upgraded from the card through
    `panel-upgrade`. Each dialog says what happens; for Emby and Jellyfin that's a restart that
    interrupts streams.
  - Lidarr updates itself, like Sonarr, Radarr and Prowlarr.
- **All torrent apps are shown, never upgraded:** qBittorrent, rTorrent, ruTorrent, Flood,
  Transmission and qui. The card says a newer version exists; you update them yourself.

### Checked
- Unit test: the new apps get an Update button, torrent apps are refused with a clear message,
  and only the requested app reaches `panel-upgrade`.

## [sheergood-21] — Nov 28 2026

### Fixed
- **A new major version of Sonarr, Radarr or Prowlarr (e.g. Prowlarr 2.x → 3.x) couldn't be
  installed from the panel.** The panel asked for a normal update. The app refuses a major
  version unless it's asked to install it explicitly, so the job ended with "Unable to install
  major update…".
  - The card now marks it with an amber dot as a new major version.
  - Its Update dialog explains what a major version can change and has its own **Install major
    update** button. That button sends the same "install anyway" request as the app's own
    System → Updates page.
  - **Update all never includes a major version**, and the server refuses one that wasn't
    confirmed in its own dialog.
- When an app finishes without installing an update, the card shows the app's own message
  instead of adding "open … to update it" to it. The message is also kept in the update log.

### Checked
- Unit test against a fake Servarr that, like the real ones, installs a major version only when
  asked explicitly: refused without the confirmation, installed with it.
- Dialog and Update all count checked on a test panel with Prowlarr 2.6.5 → 3.1.0.

## [sheergood-20] — Nov 28 2026

### Added
- **Wrong panel passwords are logged for fail2ban.** They go to
  `/var/log/swizzin-panel/auth.log`, which swizzin sheergood-12's `swizzin-panel` jail reads.
  - Each line holds only the time and the address. The login name and anything else the visitor
    typed is never written, so nobody can make the log point at someone else's address.
  - The same address, login and password are written at most once per 10 minutes. A browser
    that keeps re-sending an old saved password after a password change counts once; only
    guessing different passwords adds up to a ban.
  - Never written: the server itself (loopback), and requests without a password (the normal
    first visit before the browser asks).
  - The log moves to `auth.log.1` at 1 MB. If the log can't be written, the login just fails as
    before.
- Security card: swizzin's jails have plain names (SSH, panel login, app login, file login,
  scanner).

### Checked
- Unit tests:
  - the line format, including a login name with a line break and an injected address;
  - repeats counted once, while guesses add up;
  - loopback, junk and IPv4-mapped addresses;
  - no log without the jail;
  - rotation.
- End to end: wrong logins at a test panel produce lines that swizzin's real fail2ban filter
  matches, and a test fail2ban server bans after 8.

## [sheergood-19] — Nov 28 2026

### Added
- **App updates on the Applications card** (admins only). Each app shows whether it's up to date
  or which version is waiting, for example `v1.52.0 → v1.53.1`; on a narrow card this shortens to
  `v1.53.1 available`. Click the version to read the release notes. Long notes scroll, and the
  server cuts them to about 4000 characters with a link to the full notes.
  - **Update** always asks first. The dialog says what will happen, including that Plex
    restarts and interrupts streams.
  - autobrr, Filebrowser, FileBrowser Quantum and Plex are upgraded by swizzin as root, through
    `panel-upgrade`. swizzin's update keeps a backup, checks the app comes back and restores it if
    not.
  - Sonarr, Radarr and Prowlarr use their own built-in updater, through their API. The panel
    waits until the new version answers and reports failures from the app's updater. If an app
    was already updated some other way, it refreshes the check instead.
  - **qBittorrent has no update button.** It only says a newer version exists, because it's
    built from source on the server.
  - Only one upgrade at a time. Every other Update button is disabled while one runs, and the
    server refuses a second one too.
  - A running upgrade shows a progress bar and a **Log** button with the last part of the output.
    A finished one says "Updated to …" or "Update failed" (with Retry).
  - **Check now** asks the server to check every app now. It also checks by itself every 6 hours,
    and pressing it again within 5 minutes is refused to stay inside GitHub's hourly limit.
    The header shows how many updates are waiting.
  - **Update all** updates the listed apps one after another and never includes qBittorrent.
  - Needs the swizzin side from sheergood/swizzin sheergood-11 (`box update`). Until then,
    autobrr, Filebrowser and Plex say to run box update; Sonarr, Radarr and Prowlarr work
    already.
- `/api/updates`: GET is admin only. POST must come from the panel's own pages (the same XHR and
  Origin check as the other buttons). Unknown actions, apps and log names are refused.

### Changed
- Sidebar items and app cards get a frosted-glass highlight on hover and for the selected item,
  in Porcelain and Obsidian, replacing the flat grey tint.

### Checked
- Unit tests:
  - root jobs: a running job, a finished one, and one that was interrupted;
  - the start grace period no longer holds "busy" after a fast job;
  - Sonarr updates against a fake Servarr: success, updater failure, and "completed but nothing
    installed", which ends as failed instead of waiting forever;
  - refusal of qBittorrent, unknown and non-local apps;
  - the check cooldown;
  - log size cap and colour-code removal.
- Smoke test: the new API's XHR guard, bad action, qBittorrent refusal and log path refusal.
- Click-through in Porcelain and Obsidian at desktop and phone widths, with no script errors:
  - single update;
  - a failed update, its log and Retry;
  - a Sonarr self-update;
  - Check now;
  - Update all.

## [sheergood-18] — Nov 28 2026

### Fixed
- Toggle switches: the hidden checkbox inside each switch was positioned against the whole card
  (same kind of bug as the stray uptime dot), so keyboard focus landed at the card's corner. It
  now sits exactly on its switch; clicks and keyboard work as before.

- Porcelain (Light): the "Filter apps / processes" fields and the segmented tabs (7 days / 24
  hours / …, CPU / Memory) used a fixed black tint that showed as flat grey blocks on white glass;
  they're white and hairline-edged now, and the search focus ring follows the theme's accent.

### Checked
- Layout sweep (`tests/tools/layout_sweep.py`) at phone, tablet, laptop, 1440p and 4K in Auto,
  Light and Dark, opening the specs popover, menu, command palette and every traffic view: no
  script errors, no sideways scrolling, nothing outside its card, nothing pinned to a card by
  mistake. Static analysis (pyflakes) of the panel's Python: no undefined names or real errors.

## [sheergood-17] — Nov 28 2026

### Fixed
- App uptime: each app's "running now" dot sits beside its name. It reused the sidebar's dot,
  which is pinned to a corner, so every row's dot piled up as one stray dot outside the card's
  bottom-right corner.

## [sheergood-16] — Nov 28 2026

### Removed
- **The other sky themes** (Teal Sky, Glacier, Aurora, Sand & Sea, Graphite, Monsoon, Lotus,
  Nordic, Ember) and the sky-theme picker in the user menu and command palette. There are now
  three themes: **Auto** (Obsidian & Porcelain, following the sun), **Light** (Porcelain) and
  **Dark** (Obsidian). A sky theme saved earlier in a browser or on the server is ignored and
  cleared; Auto/Light/Dark choices are kept.

## [sheergood-15] — Nov 28 2026

### Changed
- **Light is now Porcelain**: white frosted glass (36 px blur) over soft peach, lilac and mint
  light, graphite text, cobalt accent, deep soft shadows; the selected menu item is a white pill.
- **Dark is now Obsidian**: near-black glass (44 px blur) with an iridescent violet-to-cyan rim
  over a slow violet / teal / magenta glow; violet accent, violet-to-cyan selected item.
- **Auto's new default sky theme, "Obsidian & Porcelain"**: Obsidian at night, a violet-to-peach
  dusk and dawn, Porcelain once the sun is 6° up — following the real sun like the others. The
  nine other sky themes stay in the picker, and every theme with a pale day now uses the
  Porcelain glass by day. Contrast sweep (3 days per theme): main text at least 11.8:1 on
  Porcelain, the dark side keeps the sky engine's guarantee.
- Every theme: larger, tighter headline numbers, more open section labels, cards lift slightly on
  hover (not with reduced motion).
- Login page: Porcelain card and cobalt Sign in on Light; Obsidian card with the iridescent rim and
  violet Sign in on Dark.

## [sheergood-14] — Nov 28 2026

### Fixed
- **`/auth/check` is back, rate limited.** FileBrowser Quantum setups from before its own login
  page (Nov 27) use it, and the upgrade to the new setup rolls back to them if it fails; without
  it Quantum would have been unreachable after such a rollback. Unlike before, it is not exempt
  from rate limiting: a correct login passes freely, wrong ones are limited like the login page
  (verified: 5 wrong tries, then HTTP 429).

## [sheergood-13] — Nov 28 2026

### Removed
- **Torrent racing** card and **Alerts to Discord** (sheergood-12), on request: not needed. The
  dashboard is back to exactly what it was in sheergood-11. Leftover settings files on the server
  (including a saved Discord webhook) are deleted by the swizzin fork's `box update`.

## [sheergood-12] — Nov 28 2026

### Added
- **Torrent racing** card (qBittorrent and autobrr), read-only:
  - Live upload / download, all-time ratio, this session's totals, what's still to download against
    free disk space, and errored / stalled torrents.
  - Top uploaders right now, new torrents of the last 24 hours with their **upload in the first 10
    minutes** (only shown when the panel watched the torrent from under 10 minutes old, so the
    number is never a guess), and upload per tracker today and over 7 days.
  - autobrr: recent grabs with indexer, filter and **time from announce to grab**, plus grabbed /
    rejected totals.
  - Uses qBittorrent's incremental sync (only changes travel after the first call), every 5 s.
    Tracker names are shown by host only; passkeys never reach the page.
  - qBittorrent needs "Bypass authentication for clients on localhost" (the card says so and how,
    per user, if it's off). autobrr needs an API key whose name contains "dashboard".
- **Alerts to Discord** (user menu → Alerts to Discord, or Ctrl+K): paste a webhook, choose rules,
  send a test. Disk above 90% or full within 3 days at the last day's rate; RAID degraded /
  rebuilding / inactive and ZFS not online; SMART failing or new bad sectors; an app down 5 minutes;
  a CPU core at its high mark for 3 minutes; 30+ fail2ban bans in an hour. Each problem alerts
  once, repeats every 6 hours while it lasts and says when it's fixed. Read-only and tiny
  filesystems are ignored. The webhook is stored with mode 600 and never sent back to the browser;
  only discord.com webhook addresses are accepted, and alerts can't ping @everyone.

## [sheergood-11] — Nov 27 2026

### Added
- **Bans by country** (Security card): the last 7 days of fail2ban bans grouped by country with
  flags, and a flag on every recent ban. Countries come from api.country.is (free, no key, HTTPS,
  no request logging), looked up in the background a few at a time and cached for 30 days, so each
  address is looked up once and the page never waits on it. Private addresses are never sent, and
  nothing is looked up when `PLACE_LOOKUPS = False`.
- **App uptime, last 24 hours**: a strip per installed app, one block per hour (running, partly
  down, down, or stopped on purpose), with the uptime percentage and per-hour detail on hover. The
  panel checks every minute and keeps 48 hours on disk, so restarts don't lose the history; time
  the panel itself was down shows as "no data", never as downtime.
- **Media queue** (when Sonarr or Radarr is installed): what's downloading (progress, size left,
  time left, items needing attention) and what's coming in the next 7 days (episodes with air
  times, films' digital / disc / cinema dates). One app being down never hides the other.
- **This month / 12 months** on the Data transferred card: each day of the month (busiest day
  called out), each of the last 12 months, and a straight-line "on pace for" month total.
- **Command palette** (Ctrl+K / ⌘K, or the Search button): open any app, jump to any card, start /
  stop / restart services, switch theme or sky theme, run the speed test, copy the IP. Stop and
  restart ask for a second Enter. Fully keyboard driven and returns focus where it was.

### Fixed
- Python compatibility: replaced `datetime.utcfromtimestamp` / `utcnow`, which are deprecated and
  due to be removed; the first runs when the panel starts, so a future Python would have stopped
  the panel from starting.
- The speed test no longer leaks a file handle per run.

## [sheergood-10] — Nov 27 2026

### Added
- **Country flags.** The IP address card, its popover and the speed test's M-Lab server now show the
  country's flag. Flags are bundled SVGs (`static/img/flags`, from flag-icons 7.6.0, MIT; checked for
  scripts and external links) rather than emoji, which Windows shows as two plain letters. If a flag
  ever fails to load, the country-code chip takes its place.

## [sheergood-9] — Nov 27 2026

### Added
- **Nine sky themes for Auto**: Teal Sky (the original), Glacier, Aurora, Sand & Sea, Graphite,
  Monsoon, Lotus, Nordic and Ember, picked from swatches in the user menu. Each has its own night,
  twilight and day sky and its own accent colour, and runs the same real-sun progression as before.
  - **Text colours follow the sky.** Themes with pale days (all but Teal Sky) switch to dark text on
    white frosted glass once the sun is 6° up and back to light text for the evening: twice a day,
    never flickering. Checked by sweeping every theme through three whole days
    (`tests/tools/theme_contrast.js`): dark text at 9.8:1 or better on the light glass; light text
    keeps the original tint engine's guarantee on the dark glass.
  - The accent (navigation, toggles, selection) uses the theme's bright shade on dark glass and its
    deep shade on light glass.
- **Stars on every theme.** The linked constellation stays all day (a faint line drawing by day,
  in ink on light backgrounds) and on the Light and Dark themes too; shooting stars remain night-only.
- **Your theme follows you.** Auto/Light/Dark and the sky theme are saved on the server for your
  user (`/api/prefs`, allowlisted values only) and applied before the first paint on any browser
  you sign in from. The login page remembers the light/dark look too, so nothing flashes.

### Security
- **Password guessing was not rate limited.** The limiter exempted every request that had an
  Authorization header at all, so wrong passwords sent that way were never counted. Now only a valid
  login is exempt (checked and cached 5 min, like the dashboard's own checks).
- **Removed `/auth/check`**, the nginx single sign-on endpoint: unused since FileBrowser Quantum got
  its own login page, and it answered "right or wrong password" without any rate limit.
- **The panel now listens on 127.0.0.1 by default** (was 0.0.0.0). nginx is the way in (HTTPS, real
  client addresses for the rate limiter); before, port 8333 answered plain-HTTP logins directly and
  let anyone forge their address with X-Forwarded-For. Set `HOST` in swizzin.cfg to override.
- **Random signing secret.** Login tokens were signed with the public default secret; each install
  now generates its own (`.flask_secret`, mode 600) unless swizzin.cfg sets one.
- **Buttons can't be pressed from other sites.** App start/stop/restart, preferences and the speed
  test only accept requests from the dashboard itself (X-Requested-With, same Origin). App control
  also accepts only start/stop/restart/enable/disable and plain unit names, and on servers with the
  matching swizzin update runs through its root-owned checked wrapper instead of `sudo systemctl`.
- Netdata (every process and user on the box) is admin-only; its proxy has a timeout.
- Live stats over Socket.IO need a valid login.
- Security headers: `X-Frame-Options: SAMEORIGIN` (no clickjacking), `nosniff`,
  `Referrer-Policy: same-origin`, `no-store` on API answers.
- Plex player state is allowlisted before it reaches the page.

### Fixed
- The user menu is opaque enough to read over cards (it sits inside the glass header, where
  browsers can't blur what's behind it).

## [sheergood-8] — Nov 27 2026

### Fixed
- Speed test failed on real M-Lab servers with "bad WebSocket handshake": a typo in the fixed
  WebSocket GUID (RFC 6455) made every handshake check fail. The test server used in the tests had
  the same typo, so the tests passed anyway. Now checked against the RFC's own worked example and
  against an independent WebSocket server library, for both download and upload. The error now
  includes the server's status line to make any future failure easier to diagnose.

## [sheergood-7] — Nov 27 2026

### Added
- **Speed test in Specs (M-Lab ndt7).** A *Speed test* row under *Public bandwidth* measures the
  server's own line: download, upload and ping to the nearest M-Lab site, which M-Lab's locate service
  picks from the server's IP. Live progress while it runs; the last result (with M-Lab city and how
  long ago) is kept across restarts and included in *Copy*.
  - Runs on the server in its own process (`core/ndt7.py`, standard library only), never in your
    browser, so it measures the datacenter link and never slows the panel. About 20 s.
  - Only starts when you press the button: one test at a time, at most one every 10 minutes (a
    1 Gbit/s test moves about 2.5 GB). Admin only; the request must come from the dashboard itself
    (`X-Requested-With` header and same Origin), so another site can't trigger it with your saved login.
  - The popover says plainly that M-Lab publishes every result, including the server's IP address.
- **Per-core temperatures.** Each per-core load tile shows its core's temperature, coloured when it
  nears the CPU's own "high" mark (Intel coretemp) or 80/90 °C. Hyper-threads are matched to their
  physical core from the kernel's CPU topology (on a 4-core/8-thread Xeon, C0 and C4 share core 0),
  replacing the old guess from CPU order that paired threads with the wrong core.

### Fixed
- Specs and drive popovers: the glass rim and header no longer scroll away with the content and
  spill past the rounded corners; only the list inside scrolls.

## [sheergood-6] — Nov 27 2026

### Added
- `/auth/check`: single sign-on for apps behind nginx. nginx (auth_request) asks the panel whether the
  browser's saved swizzin login is valid — the same check the dashboard makes — so FileBrowser
  Quantum accepts you exactly when the dashboard does. Restricted to the user nginx names
  (`X-Swizzin-Require-User`); answers cached 5 min per login and htpasswd change (~2 ms per request).
- The login page returns you to where you came from (`/login?next=/fbquantum/`, same site only).

## [sheergood-5] — Nov 27 2026

### Fixed
- **Charts and text stay readable in every sky.** At golden hour and sunset the glass cards picked up
  so much orange from the sky that the orange upload bars and grey labels disappeared into them.
  - The sky engine now works out how bright the sky behind the glass can get and darkens the glass
    just enough to keep it readable, using a deep shade of the sky's own colour, so cards still glow
    rose at sunset and blue at noon instead of turning grey.
  - New text colours: secondary and muted text are lighter in Auto and Dark and darker in Light.
  - New chart colours (download blue, upload orange, teal), checked with a colour-blind-safe palette
    validator against the darkest and brightest glass each theme can produce.
  - Measured on screen (`tests/tools/contrast_audit.py`, 8 sky phases and themes): main text 8:1 or
    better, secondary 5.7:1+, muted 3.7:1+, chart colours 3.2:1+ (night, dawn, golden hour, sunset,
    dusk, noon, Light, Dark). Previously chart colours were as low as 1.0:1 at sunset.

## [sheergood-4] — Nov 27 2026

### Changed
- Header shows only the hostname and a **Specs** button; the CPU / TCP / Link / Arch chips are gone
  (all of that is in the specs popover). The user menu stays on the right.
- Popovers (specs, time, IP, weather, drives) are frosted glass again in every theme instead of
  near-opaque panels; they stay solid only where the browser can't blur (old browsers, native 8K).
- Scrollbars everywhere are slim and rounded with no arrow buttons; the specs popover no longer
  shows a horizontal scrollbar.

### Removed
- Compact layout: it left too many gaps. A saved "compact" setting is cleared automatically.

## [sheergood-3] — Nov 27 2026

### Added
- **Themes: Auto · Light · Dark.** Auto is the living sky that follows the sun. Light and Dark are
  calm, fixed themes in the style of a clean admin console (white or slate surfaces, green accent),
  still built from frosted, refracting glass. The choice is applied before first paint (no flash)
  and the login page follows it.
- **Server specs popover.** The header now reads *hostname — OS*; click it for hostname, OS, kernel,
  uptime, CPU, motherboard (with version), BIOS, RAM modules (vendor, part number, size × count,
  type and speed), drives grouped by model with their RAID arrays, Ethernet cards, public bandwidth
  and GPU/iGPU. **Copy** puts the whole list on the clipboard as text. Set `SERVER_BANDWIDTH` in
  swizzin.cfg (e.g. `"1Gbit/s unmetered and guaranteed"`) to describe your plan; RAM module details
  come from the root `swizzin-host` timer (sheergood/swizzin) and appear within an hour of `box update`.
- **Integrated graphics.** The Graphics card now recognises Intel and AMD iGPUs and only appears
  when one (or a graphics card) is enabled with a kernel driver. For Intel it shows load (from the
  GPU's idle residency, no root or intel_gpu_top needed), current/max clock, render node, PCI slot
  and driver; if Plex is installed it says whether Plex can use the iGPU for hardware transcoding and
  gives the one command to fix it if not.
- **Plex "Now playing"** card, shown only when Plex is installed: who is watching what, on which
  device, LAN or remote, progress, quality and bandwidth, and Direct play / Direct stream /
  Transcode (HW) with the reason (e.g. `video hevc → h264`, subtitles burned in). Polls the local
  Plex server every 5 s while visible; the token stays on the server. `PLEX_URL` and `PLEX_TOKEN` in
  swizzin.cfg override the defaults.
- The swizzin mark in the sidebar sits on a small drop of liquid glass tinted by the sky or theme.
- FileBrowser Quantum (`box install fbquantum`) appears in the apps list with its icon.

### Verified
- 32 unit tests (new: iGPU detection on fake sysfs for Intel i915/xe and AMD APU vs discrete, load
  maths and counter clamping, Plex session parsing and every error state, DMI junk filtering, RAM
  vendor codes, drive/RAID grouping); smoke test covers `/api/specs`, `/api/plex`, `/api/procs`.
- Layout re-checked on 30 screens (360 px phone to native 8K) in Auto, Light + Compact and Dark.

## [sheergood-2] — Nov 27 2026

### Added
- **Weekly upstream sync** (`.github/workflows/upstream-sync.yml`, Mondays 03:41 UTC): merges new
  `liaralabs/swizzin_dashboard` commits into the test branch `upstream-sync`, runs the full CI
  (Python 3.8/3.10/3.12, Python 3.6 compatibility, JS syntax, unit and smoke tests) and
  fast-forwards `master`/`custom` only if everything passes. A conflict, a failed test or an
  upstream change to a workflow file opens an issue instead and leaves every branch alone. Run it
  by hand from Actions → upstream-sync (tick *test only* to rehearse).

### Changed
- **Sign in button** is now liquid glass: a translucent, blurred pill tinted by the live sky
  (indigo at night, rose/gold at dawn and dusk, azure by day), with a specular highlight across
  the top and a soft light that follows the pointer.
- Sky menu labels are now **Auto · Light · Dark** (were Auto · Day · Night). Saved choices carry
  over unchanged.

### Fixed
- **Moon phase accuracy** — the weather icon's moon now uses Meeus' lunar formulas; the lit
  fraction is within 0.2 % of the JPL-based `ephem` library (the old approximation was off by up
  to 9 %), and waxing/waning is always right.
- Browsers without `color-mix()` (Safari < 16.2, Firefox < 113, older TV browsers) now get a plain
  sky gradient and a solid glass button instead of a blank background. Previously the whole
  `background` declaration was dropped there, because a `var()` inside an unsupported function
  does not fall back to an earlier declaration.
- The Applications list no longer depends on `replaceChildren()` (Safari < 14).

### Verified (production audit)
- **Calculations** cross-checked against `psutil` on a loaded machine: CPU total and per core,
  iowait, memory, network counters, disk read/write MB/s and busy %, per-process CPU % and the
  process count all agree. Sun elevation matches `astral` to 0.01°.
- **Unit tests** (`tests/test_core.py`, now in CI): NVMe data units (×512 000 bytes), SATA
  `Total_LBAs_Written` with 512 B and 4 KiB sectors, vendor GiB / 32 MiB counters, wear attribute
  priority, HDD attribute states; mdstat with inactive, spare, failed, `resync=PENDING`,
  `auto-read-only`, rebuilding RAID 1 and resyncing RAID 5 arrays; vnstat 1.x (KiB) and 2.x
  totals for today, yesterday, this week (from Monday), last 7 days, month, all time and the last
  24 hours; and graceful "unavailable" results for a missing vnstat, a missing or corrupt
  `/proc/mdstat`, SMART JSON or fail2ban JSON.
- **Load test**: 3 600 concurrent API requests (8 clients) with 0 errors, median 9 ms, p95 under
  100 ms; panel memory steady at ~66 MiB. Unauthenticated callers are still rate-limited (429).
- **2-hour browser soak**: DOM node count flat after the first fill, JS heap ~2.5 MiB, every
  history buffer capped, no script errors.
- Layout re-checked on 30 screens from a 360 px phone to native 8K: no clipped or off-screen
  content.

## [sheergood-1] — Nov 26 2026

### Production safety
- Every `/api/*` endpoint is wrapped: an error is logged and returned as JSON instead of taking
  the panel down; the dashboard shows "unavailable" for that card only.
- Python 3.6+ compatible (no 3.7-only `subprocess` arguments); checked by `vermin` in CI.
- `tests/smoke.py` boots the panel with a throwaway config and requests every page and API;
  it refuses to run where a real `swizzin.cfg` exists.
- CI (`.github/workflows/ci.yml`) on Python 3.8 / 3.10 / 3.12: compile, 3.6 compatibility, JS
  syntax, smoke test.

### Added
- **RAID aware** — the Drives card lists arrays above the disks:
  - **mdadm**: level, size, member map (`[UU]`/`[U_]`), each member (✓ active, ✕ failed, ◌ spare),
    health (Healthy / Checking / Rebuilding / Degraded / Inactive), check or rebuild progress with
    time left and speed, and live array read/write. Read from `/proc/mdstat`, no root needed.
  - **ZFS** pools (when `zpool` exists): health, used/size, capacity and fragmentation.
  - **Hardware RAID** controller volumes (PERC/MegaRAID/Smart Array/Adaptec/…) are labelled, and
    the physical disks behind them get SMART/wear/health via the root collector
    (`smartctl --scan-open`, `-d megaraid,N` etc.).
  - Each disk row shows which arrays it belongs to (a failed membership is marked ✗).
- **Processes (btop-style)** — top 20 programs by CPU (100 % = one core, like top/btop) or by
  memory, with PID, user, threads, CPU and RSS bars, the full command line on hover and a filter;
  `GET /api/procs`, polled every 3 s only while the card is on screen.
- **Per-core graphs** — every logical CPU gets its own 2-minute area graph with current load
  (amber at 60 %, red at 90 %); hover shows now / average / peak and the core temperature.
- **24-hour network graph** — the Data transferred card has 7 days | 24 hours | Table; the hourly
  chart shows upload and download per hour from vnstat's hourly data (vnstat 1.x and 2.x).
- **Login logo** sits on a frosted-white badge — the dark teal logo was invisible on the sky.
- **Living sky theme for the whole UI** (`static/js/sky.js`, shared by the dashboard and login):
  the background follows the sun's real elevation at the server's location (or this device's when
  📍 is on), re-evaluated every minute — night → dawn → golden hour → day → golden hour → dusk —
  with warmer sunsets than sunrises and smooth 6 s colour glides. At night a constellation fades in
  behind the glass; by day it fades out and stops drawing. Glass darkens and secondary text lightens
  as the sky brightens so everything stays readable. User menu → **Sky**: Auto, Day, Night.
  The login page reuses the last location seen by the dashboard (or a time-zone estimate).
- **Live disk I/O, btop-style** — every drive row shows an IO% meter (busy time) and live read and
  write rates with one-minute bar graphs, plus total read/write in the card header. Columns adapt to
  the card's width (container queries), dropping graphs and temperature on narrow layouts.
- **Moon phase** in the weather popover: phase name, % lit and day of the lunar cycle, with the
  netdiag icon drawn at that phase (night weather icons already show the real phase).
- **Every screen from phones to 8K** — tested on 15 viewports (360 px phones, phone landscape,
  tablets, 720p, laptops incl. HiDPI, 1080p, 1440p, 4K at 100 %/150 %, TVs, 8K at 100 %/200 %) for
  horizontal scrolling, off-screen elements, clipped text and errors:
  - 4K/5K/8K screens and TV browsers without OS scaling: the UI scales 1.5×–3× (CSS `zoom`) so it
    lays out like a ~2560 px screen; charts, tooltips and popovers are zoom-aware.
  - 8K-class screens (~33 M device pixels) use pre-blended frosted glass and a static background
    instead of live blur and animated light blobs, which made GPU tiles fail to paint.
  - Browsers without `backdrop-filter` (older TV browsers) get solid glass.
  - Phones: the top bar truncates the OS line instead of overlapping the user button; the login
    card fits/scrolls on short landscape screens; bar-chart value labels hide when too narrow.
- **Login page: constellation theme** — drifting stars that link to their neighbours and to the
  pointer, twinkling glow stars and the odd shooting star over a deep-night nebula, behind the
  frosted liquid-glass card. Pauses in background tabs, draws one still frame with reduced motion,
  and turns the refraction filter off by itself if the device can't hold ~35 fps.
- **Weather icons from netdiag** (`static/js/wxicons.js`) — all 29 Open-Meteo weather codes, day
  and night, animated, with the real moon phase at night; used in the status bar and a large
  version in the weather popover.
- **Compact drives** — one row per drive (type, model, wear % for SSD/NVMe or bad-sector count
  for HDD, temperature, health). Click a row for the full wear level or SMART attribute table,
  power-on time and live read/write in a popover.
- **Compact Memory & storage** card (tighter rows, scrolling filesystem list); it now always
  sits beside the Security card, whose ban list scrolls after ~8 entries.
- **App sidebar** like the original panel: every installed app with its icon, name and a
  running/stopped dot, opening in a new tab. A button at the bottom collapses it to icons only
  (remembered per browser); on phones it becomes a slide-in drawer opened from the ☰ button.
- **Slim status bar** replaces the three large time / IP / weather tiles: one 48 px row with the
  clock (AM/PM), public IPv4 with copy button and location, and current weather with the 📍
  toggle. Clicking a section opens a small popover with the details (date, offset from your
  time, 12/24-hour switch; IPv4 + IPv6 with copy, local IPs, provider; feels-like, high/low,
  humidity, wind, rain chance, sunrise–sunset).
- Country shown as a small code chip (e.g. `NL`) instead of a flag emoji, which Windows
  displays as plain letters.
- **Security card** — fail2ban status (protecting / not running), banned now, bans in 24 h and
  7 d, currently failing, per-jail counts and the 25 most recent bans with jail, failures, repeat
  count, time and whether the ban is still active with time left. Data comes from
  `/var/lib/swizzin/fail2ban.json` written by the root `swizzin-f2b.timer` (`GET /api/fail2ban`).
- **Clock** shows 12-hour time with AM/PM by default; click it to switch to 24-hour.
- **IP tile** shows public IPv4 and IPv6 separately, each with a copy button (interface
  addresses when they are public, otherwise ipify over the matching protocol), plus local
  addresses when they differ (NAT).
- **Weather 📍 button** switches to the browser's location (needs https; coordinates rounded to
  ~1 km and sent only to your panel, which asks Open-Meteo; place name via BigDataCloud). Click
  again to go back to the server's location; the choice is remembered per browser.
- **Login page** gets a stronger liquid-glass treatment: heavier refraction, frosted grain,
  a moving specular sweep, pointer sheen with a gentle 3D tilt and drifting glass lenses
  (motion respects `prefers-reduced-motion`).
- **Server time, IP and weather strip** above the hero tiles (`GET /api/place`, admin-only):
  - Live clock in the server's timezone (IANA name + UTC offset), with your local time and how
    far ahead/behind the server is.
  - Public IP with copy button, interface IPv4/IPv6, provider + ASN and location with flag.
  - Current weather at the server's location: conditions icon, temperature, feels-like, high/low,
    humidity, wind, chance of rain, sunrise–sunset.
  - Lookups are made by the server and cached (IP location 1 h via ipwho.is → ipinfo.io fallback;
    weather 15 min via Open-Meteo), no API keys. Configure in `swizzin.cfg`:
    `WEATHER_LAT`, `WEATHER_LON`, `WEATHER_PLACE` (fixed location), `WEATHER_UNITS = "imperial"`,
    or `PLACE_LOOKUPS = False` to never contact those services.
- **Data transferred card** — upload (▲) and download (▼) with ratio for today, yesterday, this
  week (Mon–today), last 7 days, this month and all time, plus a 7-day grouped bar chart (hover for
  exact values) with a table view. Backed by `GET /api/traffic`, which reads vnstat 1.x or 2.x
  JSON for the default interface and caches it for 60 s.
- **Drive cards by type** — SSD/NVMe cards lead with wear level (% used, life left, estimated
  remaining lifetime at the current write rate, average writes per day); HDD cards show a SMART
  attribute table (raw read errors, reallocated sectors/events, seek errors, spin retries,
  reported uncorrectable, command timeouts, pending, offline uncorrectable, CRC errors) with
  OK / Watch / Failing status per attribute and the last self-test result.
- Sizes and rates now use binary units (KiB, MiB, GiB, TiB), matching vnstat and qBittorrent.
- **Liquid-glass dashboard** (`templates/index.html`, `static/css/glass.css`, `static/js/glass.js`).
  Frosted, refracting glass panels over an animated ambient light field, with zero CDN dependencies
  (no Bootstrap, jQuery or Socket.IO client needed for the new UI).
  - Hero tiles: CPU ring, memory ring, live network rates, load average vs. thread capacity.
  - Processor card: model, cores/threads, package temperature, fastest-core clock, iowait,
    3-minute CPU history chart with hover crosshair, per-thread load heat grid.
  - Throughput card: download/upload chart (B/s and Mbps on hover), totals since boot, up/down
    ratio, link speed, TCP congestion control and qdisc.
  - Drives card: one panel per physical disk with NVMe/SSD/HDD type, model, firmware, capacity,
    SMART health verdict, endurance left (wear), temperature, power-on time, data written/read,
    available spare, unsafe shutdowns, reallocated/pending sectors and live read/write/busy %.
  - Graphics card (shown only when a GPU exists): NVIDIA via `nvidia-smi`, AMD/Intel via sysfs —
    load, VRAM, temperature, power, clocks, fan, NVENC sessions.
  - Memory & storage card: RAM split into app memory vs. reclaimable cache, swap, every mount's
    usage, and any other hwmon temperature sensors.
  - Applications grid: icon, status, open link, restart button and enable/disable switch, with
    a filter box.
  - User menu toggles for the refraction effect and ambient motion (remembered per browser);
    respects `prefers-reduced-motion`.
- **Hardware API** (`core/hardware.py`), admin-only:
  - `GET /api/system` — hostname, OS, kernel, CPU model/cores/threads, TCP CC, qdisc, link speed.
  - `GET /api/live` — CPU total/per-thread/iowait/clocks/temps, memory, per-interface rates,
    per-disk I/O, GPUs, sensors. Rates are computed between polls; no background threads.
  - `GET /api/storage` — mount usage and SMART-derived drive health.
  - SMART needs root, so the panel never calls `smartctl` itself: it reads JSON written to
    `/var/lib/swizzin/smart/` by the root `swizzin-smart.timer` (installed by the fork's
    `scripts/install/panel.sh`). Without that timer the drives card still shows live I/O.
- **Glass login page** (`templates/login.html`) with inline error messages, no CDN assets.
- `/classic` route keeps the original Bootstrap dashboard available from the user menu.

### Changed
- `/` now renders the glass dashboard; the old template moved to `templates/classic.html`.

### Fixed
- Sky menu: **Auto** could not be selected — the page root carried the same `data-sky` attribute the
  buttons used, so every click also re-applied the current phase. The root now uses
  `data-skyphase`, the buttons are scoped to the menu, and only Auto / Day / Night remain (a saved
  Dawn or Dusk falls back to Auto).
- App icons could stay blank: the grid was rebuilt every 10 s (lazy images were replaced before
  loading) and relied on inline `onerror`. Cards are now built once and updated in place, and
  every icon has the app's initial underneath that shows if the image doesn't load.
- `core/util.py`: invalid `\.` escape in the IP-mount regex (SyntaxWarning on Python 3.12+).
- `.gitignore` now excludes `__pycache__/` and the per-server `swizzin.cfg`.
