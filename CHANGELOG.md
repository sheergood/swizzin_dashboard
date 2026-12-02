# Changelog — sheergood/swizzin_dashboard

Fork of [liaralabs/swizzin_dashboard](https://github.com/liaralabs/swizzin_dashboard), tuned for
seedbox servers. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [sheergood-46] — Dec 2 2026

Needs swizzin sheergood-30 on the server (`box update`). Until then, Install apps shows each app's command as before
and says to run `box update`.

### Added
- **Install apps from the panel.** Application Control's **Install apps** tab has an **Install** button for every
  app swizzin's installer can set up without a terminal: 49 of them, including Sonarr, Radarr, Prowlarr, Jackett,
  autobrr, SABnzbd, Plex, Jellyfin and Emby.
  - **Choices in the dialog:** the dialog asks for anything the installer would otherwise ask: qBittorrent, Deluge or
    rTorrent's version, where Transmission comes from, an optional Plex claim token, and whether to disable a media
    app that can't run next to it.
  - **Needs:** an app that needs another one first says so (ruTorrent needs rTorrent and nginx).
  - **Over SSH:** apps whose installer asks things only a terminal can answer (Let's Encrypt, Nextcloud, quota, …)
    keep their `box install` command and say why.
- **Remove apps from the panel.**
  - **Where:** an app under Applications has **Remove** in its expanded row. Other installed apps have it on their
    catalogue card, so each app has one Remove.
  - **The dialog:** you type the app's name to confirm. It lists what goes (the program, its service and web address,
    and anything that needs it, such as ruTorrent with rTorrent) and what stays (your downloads and media).
- **Removed apps' settings are kept for 14 days.** Before swizzin's remove script runs, the app's settings and data
  are kept on the server.
  - **Put back:** after installing it again, **Put back** restores them: from the job's result, or from **Settings
    kept from removed apps** on the Install apps tab, which also has **Delete now**.
  - **Where they're kept:** the copy uses hard links on the same disk, so it takes no extra space while the app's own
    files are still there.
- **Follow it live.** An install or removal runs on the server as its own job, one at a time, and keeps going if you
  close the page or the panel restarts.
  - **The console:** above Application Control's tabs, visible from every tab, it shows what swizzin's script prints
    as it goes, with **Cancel** while it runs and the result after. Coming back to the page picks up a running job.
  - **Cancel:** stops the job, and any package change it cut short is finished, so apt keeps working.
- Every install, removal, cancel, put-back and delete is recorded in the panel's audit log with who did it.

### For developers
- `core/boxjobs.py` reads the helper `sudo -n /etc/swizzin/scripts/panel-box` and its state in `/var/lib/swizzin/box`.
  - **Routes:** `/api/box`, `/api/box/plan`, `/api/box/log` and `POST /api/box/action` (admin only, same-site XHR).
  - **Plex claim token:** sent to the helper on stdin, never on its command line.
- The shared confirm dialog can hold a form: `read(dialog)` returns its values.

## [sheergood-45] — Dec 2 2026

### Fixed
- **Application Control counted held apps as updates.** An app held at its version (see Updates) showed an *Update*
  tag and was counted under the **Updates** filter, so the card said 3 while the Updates page, the menu badge and
  Needs attention said 2. A held app now shows *Held* and isn't counted, as on the Updates page.
- **One slow program could break a whole page.** The panel runs under eventlet, which swaps the class Python's
  `subprocess` timeouts are caught by. So a command that timed out (for example `java -version` taking more than 3
  seconds on a busy server) wasn't caught and turned the request into an error: the Inventory page went blank. Every
  place that runs a program now catches its timeout, and a test keeps it that way.

### Changed
- **The menu has two headings instead of one.** **System** has what the server is doing (CPU & Memory, Storage,
  Hardware, Network) and **Administration** what keeps it running (Updates, Fail2Ban, Users, Diagnostics). The
  addresses are the same.
- **Each figure and each button has one place.** What showed twice was removed from the copy that added nothing:
  - The page header keeps **Refresh**. *Copy diagnostics* is on Diagnostics (and in Ctrl+K); the *Updates* button's
    count is the one next to Updates in the menu, in the Alerts bell and in Needs attention.
  - **The theme** is picked in your user menu (Auto, Light, Dark). The second switch in the top bar is gone: it was
    hidden on phones anyway.
  - **Speed tests run on Network, Speed tests only.** The **Specs** popover shows the last result (or the test that's
    running) with a link there, and lists the drives in one row: the first three, then how many more (Copy still
    gives them all). Network, Traffic no longer has a Speed test line.
  - **Dashboard:** *Network live* and *Last speed test* are one **Network** card: down, up and the last speed test,
    with links to Traffic and Speed tests. The interface, port speed and since-boot totals are on Network, Traffic,
    and today's traffic is the *Today* figure above.
  - **CPU & Memory:** the *Processor* card is now **Per-core load** (with the core temperatures). Its package
    temperature, fastest core and iowait figures were the CPU tile's, and its *Memory right now* was the memory tile
    and the Memory & swap chart. The processor's model, cores and threads are on Hardware (*Processor details →*).
  - **Hardware:** the CPU card's subtitle no longer repeats the model in its first row.
  - **Storage:** the Disk I/O chart has no figures under it any more. Read, write and how busy each disk is right now
    are on the Drives card above.
  - **Diagnostics:** the **Report** tab has the report, **Server power** (restart and shut down: the rest of *Quick
    actions* was Refresh, Copy, the Logs tab and Updates' Check now again), **Data sources** (what was its own tab)
    and **Recent panel actions** (now with *Show all*). The report on screen no longer repeats the audit log or the
    collectors; Copy, .txt, .json and Bundle still have both. The Inventory tab no longer lists the apps' versions:
    Application Control and Updates show them.
  - **Streaming, Now playing:** the number of streams and the library totals show once, in the stats strip (the line
    under the title says whether Plex answers). The GPU chip opens Hardware.
  - **Users:** *Recent dashboard users* is gone. **Dashboard users** shows the most recently seen first, with a green
    dot for the last 15 minutes.
- **Ctrl+K** starts, stops and restarts apps the way Application Control does: it asks first, and **Stop** only stops
  the app. It no longer turns off start at boot, which is still the row's *Start at boot* switch.
- Application Control's **Packages** tab is now **Install apps**, so it doesn't read like Updates' *System packages*.
- The Alerts bell and Needs attention name their links the same way (*Applications →* for an app that isn't running).
- **Old links still work:** `#/sources` and `#/diagnostics/sources` open Diagnostics' Report at Data sources;
  `#/packages` and `#/dashboard/packages` open Install apps.

### For developers
- Menu group `admin` (core.js); `SWZ.pages.linkTitle(address)` gives a link's words. `SWZ.appControl.commands()`
  adds the Services commands for admins (glass.js keeps them for a shared server's other users). The Specs popover
  and the Dashboard only read `GET /api/speedtest`; nothing in the UI posts to it. `SWZ.telemetry.diskFooter`, the
  Processor card's stat row and memory bars, and the `diagBtn` / `topUpd` header buttons were removed.

## [sheergood-44] — Dec 2 2026

### Changed
- **App uptime is now part of Application Control.** The table has a **Last 24 h** column: one bar per hour
  (green running, amber down part of the hour, red down most of it, grey stopped on purpose or no samples) and the
  share of the day each app was up. Hover a bar for that hour's minutes. Sort by it to put the apps that went down
  first. The header line counts the apps up less than 99% of the last 24 hours. Open a row for the larger strip.
- The separate **App uptime** card on the Dashboard is gone: it showed the same strips again.

## [sheergood-43] — Dec 2 2026

### Fixed
- **Application Control was empty in Brave** (and with uBlock Origin, AdBlock, and similar blockers). The table, Downloads
  and Packages tabs used class names and ids starting with `ad-`, and ad blockers hide anything named like an advert.
  With Brave Shields on, the card showed its header and nothing else. These names are renamed in Application Control
  and in Streaming's Watch history, and a test now stops any page from using a name an ad blocker would hide.

## [sheergood-42] — Dec 2 2026

### Changed
- **One Dashboard.** The Overview and the App Dashboard are now one home page, **Dashboard**, and the menu
  starts with it. Top to bottom:
  - the time / IP / weather bar;
  - the **CPU and memory** gauges (from the App Dashboard) beside the Disk, Swap, Today and This month figures. The
    gauges take the place of the Overview's CPU and Memory figures;
  - Server health and Needs attention;
  - Network live and the last speed test;
  - **Application Control**, with three tabs: **Applications** (every app with its filters, search, sorting, pages,
    details, start / stop / restart, version and update, address, CPU and memory, and its last 24 hours),
    **Downloads** (what was the Media queue page: Sonarr and Radarr's queues and what's coming up; the tab shows
    how many are in the queue) and **Packages** (what was Package Management);
  - **App uptime**.
- **Removed from the Dashboard:** *Applications at a glance* (Application Control lists the same apps) and *Plex now
  playing* (Streaming shows it in full). The App Dashboard's Downloads and Storage cards are gone too: the Downloads
  tab has the queue, and the Storage page has the disks and quotas.
- **Streaming** is one page with three tabs: **Now playing** (the active streams, the stats strip, the GPU and the
  media servers), **Recently added** and **Watch history** (what was its own page). Tabs are in the address:
  `#/streaming/now`, `#/streaming/recent`, `#/streaming/history`.
- The menu: **Dashboard**, then the System Dashboard (CPU & Memory, Storage, Hardware, Network, Fail2Ban, Updates,
  Users, Diagnostics), then **Streaming**. The App Dashboard group is gone.
- On a shared server, the other users' Dashboard shows their apps and, with quotas, their disk, as before; their
  separate Apps and Storage pages became that one page.
- **Old links still work:** `#/overview` opens the Dashboard; `#/apps`, `#/applications` and `#/services`
  Application Control's Applications tab; `#/packages` its Packages tab; `#/media` its Downloads tab;
  `#/plex` Streaming's Now playing; `#/watch-history` Streaming's Watch history. `#/dashboard/stopped` (or
  `running`, `updates`) opens Applications with that filter. Needs attention's link for an app that isn't running
  now reads *Applications →* and opens that tab.
- The Downloads tab's small print (client, time left, air times) is easier to read: it was too faint.

### For developers
- page-overview.js is page-dashboard.js (page id `dashboard`; `overview` is an alias). page-apps.js now draws only
  the Application Control card and hands it to the Dashboard as `SWZ.appControl`; the Media queue renderer moved
  there from glass.js, which only loads `/api/media` and emits `media`. The Plex card, the glance card and their
  code and styles were removed (`/api/plex` stays for anything else that reads it).
- Menu groups: `home` (Dashboard), `system`, `streaming`; a group with `flat: true` shows its pages without a heading.
- page-streaming.js registers one tabbed page (`P.tab` / `P.tabbed`) instead of two pages.

## [sheergood-41] — Dec 2 2026

### Changed
- **The System Dashboard has nine pages instead of fifteen**, and each card is on one page only. Nothing was
  removed: what used to show two or three times now has one place.
  - **Overview:** the time / IP / weather bar, the figures at the top (click a label: CPU, memory and swap open
    CPU & Memory, disk opens Storage, today and this month open Network), Server health, Needs attention,
    Network live, the last speed test (with *Speed tests →*), Applications at a glance and Plex now playing.
    The CPU, Memory and Data sources cards left the Overview: the figures, CPU & Memory and Diagnostics show
    the same and more.
  - **CPU & Memory:** the live tiles, the CPU and Memory & swap history charts (5 minutes to 30 days, with
    pause, earlier / later, zoom, full screen and CSV), per-core load, memory right now and the processes.
    The 3-minute CPU chart went (the history chart shows the same live) and the GPU moved to Hardware.
  - **Storage** (was Storage & RAID): filesystems, then **RAID arrays** in full (what the Software RAID page
    showed: each mdadm array and ZFS pool, its health, rebuild progress, speed and time left, and every member
    disk with temperature, age and SMART; now also each array's live read and write; one line when the server
    has no arrays), drives, disk space over time, **Disk I/O history** (from Telemetry History) and your quota.
    The short arrays list inside the Drives card went. The menu shows the arrays badge on Storage.
  - **Hardware** (was Hardware Health): platform, CPU and memory, the notices, then **Temperatures** (what the
    Thermals page showed: every sensor with its history; the processor cores are one row there, since the CPU
    column lists each core) and the GPU.
  - **Network** has two tabs: **Traffic** (throughput history, live, interface, totals and vnStat's tables) and
    **Speed tests** (what Network Performance showed: run a test, the schedule and the history). Speed tests
    run there (and from Specs in the top bar, the same test).
  - **Fail2Ban**, **Updates** and **Users** are unchanged.
  - **Diagnostics** has four tabs: **Report** (the report, Copy / .txt / .json / Bundle / Full detail, quick
    actions and recent panel actions), **Inventory** (what the server is and runs: the host, the panel's and
    swizzin's release, the OS, the kernel and every program's version, once; the board and BIOS are on
    Hardware), **Data sources** (the background collectors and how fresh their data is) and **Logs** (the log
    viewer).
  - Gone from the menu, with their content in the pages above: Telemetry History, Software RAID, Thermals,
    Network Performance, Logs and System Inventory.
- **Old links still work** and open the right place: `#/raid` the RAID arrays on Storage, `#/thermals` the
  temperatures on Hardware, `#/telemetry` CPU & Memory, `#/netperf` Network's Speed tests, `#/logs` and
  `#/logs/<name>` Diagnostics' Logs with that log, `#/system` and `#/inventory` Diagnostics' Inventory; the
  older ones (`#/security`, `#/services`, `#/plex`, `#/cpu`, …) too. Tabs are in the address
  (`#/network/speed`, `#/diagnostics/logs`), so a tab can be bookmarked; the last one you used opens next time.
- Needs attention and the Alerts bell send an array problem to Storage's RAID arrays, a temperature to
  Hardware's Temperatures and a late data source to Diagnostics' Data sources.
- Ctrl+K: *Go to Network: Speed tests* and the other tabs, *RAID arrays*, *Temperatures*, and *CPU & memory
  history: last …* (in place of the Telemetry ranges).

### Fixed
- The time, IP address and weather bar sits at the top of the Overview again (it had slipped below the health
  cards).

### For developers
- `SWZ.pages.tab()` / `SWZ.pages.tabbed()` for pages made of tabs, `SWZ.pages.tabNow()`, and aliases that point
  at a tab or section (`alias("netperf", "network/speed")`); see static/js/README.md.
- `SWZ.telemetry` (the standard history panels) moved to chart.js; page-telemetry.js and page-raid.js are gone
  (the arrays are in page-storage.js). Cards no page showed any more (the old network tile and chart, the 7-day
  traffic bars, the old speed test card) were removed with their code.
- core/health.py: attention items for arrays use the section `raid` and a late collector `sources` (both
  aliases), so their links land on the right section.

## [sheergood-40] — Dec 1 2026

Needs swizzin **sheergood-28** on the server (`box update`) for the history charts, the fail2ban record and every
button that changes the server (fail2ban changes, system package updates, page cache, CPU governor, restart and
power-off). Without it those parts say so and the rest works.

### Hardware Health
- **New page: Hardware Health** (System Dashboard), in three columns (one under the other on a phone):
  - **Platform:** bare metal, virtual machine (and which hypervisor) or container; system and board vendor,
    product, family, chassis, board revision, BIOS vendor, version and date, and firmware release. Serial
    numbers aren't shown (only root can read them).
  - **CPU:** model, microcode, cores and threads online, the frequency governor and power profile with a
    **Change** button (it asks first; hidden on servers without frequency scaling, which is most VPSes),
    package and per-core temperatures, fans, thermal throttle events (since boot, and how many in the last 15
    minutes), known CPU vulnerabilities (mitigated, vulnerable, unknown, with the full list) and kernel crash
    dumps.
  - **Memory:** what the kernel sees and what's installed, memory marked corrupted, ECC and its error counts,
    DIMM temperatures, the modules (slot, size, type, speed, maker, part), and **Drop page cache** (asks first,
    then says how much was freed).
  - **Notices** at the top for anything that needs a look: throttling right now, a vulnerable CPU, memory
    errors, corrupted memory, crash dumps, a sensor past its limit. Each can be dismissed for now or hidden for
    good (remembered for your login, on any browser); "Hidden notices" brings them back.
- Changing the governor or power profile and dropping the page cache use swizzin's `panel-power` helper; until
  `box update` sets it up, the page says so.

### Software RAID
- **New page: Software RAID** (System Dashboard): one card per mdadm array and ZFS pool with its level,
  health (Healthy, Degraded, Critical when one more failure would lose data, Failed) and what it's doing
  (Active, Rebuilding, Resync, Checking…), where it's mounted (also through LVM), its size and active disks.
  Each member disk shows its state, temperature, age and SMART verdict, with reallocated or pending sectors
  called out; a rebuild, resync or scrub shows progress, speed and time left. Empty slots are listed too.
- A member's name opens that drive's SMART detail on Storage & RAID, and Storage links back. The menu shows a
  badge when an array is degraded or rebuilding.
### Diagnostics, Users, Logs, System Inventory, system packages, restart
- **Diagnostics** (new page): one report about the panel and the server, in groups you open and close —
  *Application* (panel and swizzin release and commit, Python and its libraries, when the panel started, its
  memory, how it's set up, its data folder), *System* (OS, kernel, CPU, memory, swap, load, each disk, uptime,
  virtualization, time sync and time zone, the hardware), *Services* (nginx, the panel, fail2ban, PHP and every
  swizzin timer with its last run and whether that run failed; how fresh each collector's data is), *Health*
  and *Audit*. **Advanced** adds package versions, the kernel command line, sysctl settings, mounts and the
  panel's own recent warnings. Copy, **.txt**, **.json** and **Bundle** (a .zip with both and the panel's recent
  log lines) leave out IP addresses and user names; **Full detail** turns Advanced on and opens everything.
  "Copy diagnostics" in the top bar and in Ctrl+K now copies this same report.
- **Quick actions** on Diagnostics: refresh everything, copy diagnostics, view logs, check for updates,
  restart or shut down the server. Next to them, the panel's latest actions from its new audit log.
- **Restart and shut down** from the panel: you type the server's host name to confirm, the server goes down
  one minute later (anyone logged in gets a warning naming you), and a banner on every page says when, with
  **Cancel**. A restart scheduled from a shell shows the banner too. Refused while a package or app upgrade runs.
- **System packages** on the Updates page: the Debian/Ubuntu packages with an update waiting (installed and
  new version, repository, security updates marked), searchable and paged, with **Refresh list** (apt-get
  update, in the background) and **Update packages** (apt-get upgrade as its own job: never removes a package,
  keeps your config files) with its output live. Says when a restart is needed to finish, and which packages
  are waiting on it. An upgrade cut off by a restart shows as interrupted.
- **Users** (new page): the panel's logins with their role, when each was last seen and, on a shared server
  with quotas, their disk use; the server's own accounts (user id 1000 and up) with their shell and whether
  they can sign in to the panel; who used the panel lately. Last seen keeps only the time, at most once a
  minute: no addresses.
- **Logs** (new page): the panel's own warnings, the system packages upgrade, APT history, dpkg, failed panel
  logins and each app upgrade's output, with follow mode, a filter, wrap, copy and save. `#/logs/apt-upgrade`
  opens one directly.
- **System Inventory** gains a **Software** card: OS, kernel and the version of nginx, PHP, Python, sqlite3,
  fail2ban, vnStat, smartmontools, FFmpeg, MediaInfo, Mono, .NET, Java, Node.js, Docker, Redis, MariaDB,
  rclone, WireGuard, OpenSSL, OpenSSH, git, curl, systemd, sudo, quota tools, mdadm and ZFS, or "Not
  installed". Checked every 10 minutes, or now with its refresh button.
- Restarting, shutting down, refreshing and upgrading packages need `box update` on the server once (it adds
  the panel's permission for swizzin's new panel-power and panel-apt helpers); until then the buttons say so
  and the package list is still read without root.
### Network Performance
- **New page: Network Performance** (System Dashboard, next to Network). Speed tests from the server to M-Lab,
  by hand or on a schedule, and the history of every test.
  - **Run a speed test:** pick the test server (Auto lets M-Lab's locate service choose the nearest; the list
    shows the servers it offers right now), press *Run test now* and watch three gauges fill as it runs:
    download and upload in Mbit/s and latency in ms. A line says what it's doing (connecting, download, upload,
    done), and a console underneath shows every step with the time (Copy, Hide, Clear). After the test: the
    server, its city, when it ran, who started it, how much data it moved.
  - **Scheduled tests:** switch them on, choose every how many hours (0 = manual only, up to 168) and how many
    days of results to keep (0 = forever). The card shows the last and the next run and whether the panel's
    scheduler is running. The schedule counts from the last test of any kind, so a test you run by hand moves
    the next scheduled one back; tests never overlap; a panel restart keeps the plan, and a run missed while
    the panel was down happens two minutes after it's back. Shortening the retention asks before it deletes.
  - **History:** download and upload, latency and jitter over 7 days to all time, and a table of every test
    (failed ones too, with why) with paging, a Manual / Scheduled filter and CSV download of the whole history.
  - Figures at the top: the last download, upload, latency and jitter with the 30-day medians, the best
    download of the month and how many tests ran. Before the first test, the page says so.
  - Jitter is new: how much the round-trip time moves between the M-Lab server's readings during the download.
  - The page says plainly where the tests go: M-Lab (Measurement Lab) publishes every result, including the
    server's IP address. Nothing runs unless you press the button or turn on the schedule.
- The Overview's speed test card and Ctrl+K "Run speed test" open Network Performance. The test in Specs and on
  System Inventory is the same test and lands in the same history.

### Network
- **Network throughput** over 5 minutes to 30 days with the Telemetry toolbar (pause, earlier / later, zoom,
  CSV, full screen), live every 2 seconds up to an hour. Under it, three columns:
  - *Live throughput:* received, sent and total, in bytes and bits per second and as a share of the port; since
    boot; errors and drops.
  - *Interface:* name and state, link speed and duplex, MTU, MAC, IPv4 and IPv6 addresses and the gateway
    (hidden until you press *Show addresses*), driver, TCP congestion control, where the numbers come from, and
    the last speed test.
  - *Traffic totals* from vnStat: today received and sent, yesterday, this month, last month, all time.
- **Data transferred** (vnStat): hourly for the last 24 hours, daily for 30 days, monthly for 12 months and the
  top days, each as a chart and a table with totals, averages and a bar per row. Times are the server's.
- The 3-minute chart, the 7-day bars and the speed test card left the Network page (the new cards show the same
  and more).

### For developers (Network)
- `GET /api/netperf` (state, schedule, `?page=&per=&trigger=`, `?only=run`, `?chart=7d|30d|90d|365d|all`,
  `?servers=1`), `POST /api/netperf` (`run`, `schedule`), `GET /api/netperf/history.csv`, `GET /api/netinfo`.
- `core/netperf.py` (history in `netperf.sqlite3`, schedule in `netperf.json`, next to `speedtest.json`; one
  scheduler per server through a lock file, started by `python swizzin.py` and `wsgi.py`), `core/netinfo.py`.
  `core/speedtest.py` takes a server and a trigger, keeps a console and holds a run lock across processes.
- TimeChart: units `mbps` and `ms`, and `points: true` for readings at uneven times (dots, no gap breaks).
### App Dashboard
- **App Dashboard** replaces the Applications page (`#/services` still opens it). At the top:
  - **Storage**: space used of the total, a usage bar, free space and the filesystem (pick another from the
    list); with swizzin's quota installed, a **Quota** tab with every user's quota.
  - **CPU and memory** gauges, live every 2 seconds, with temperature, threads, load and memory used.
  - **Downloads**: what Sonarr and Radarr are downloading, by download client, with the installed clients and
    whether they're running. "View all" opens the new **Media queue** page. (The panel can't sign in to the
    torrent and Usenet clients themselves, so downloads you add there directly aren't counted.)
- **Application Control**: every installed app in one table, with its category (Media servers, Media
  management, Download clients, Indexers…), Running / Stopped / Failed, the version from the update check and
  an Update mark, its address (port and path, hidden until you show it, with copy), and the memory and CPU its
  service uses. Start, stop, restart and open in a new tab; each asks first. Filter by All / Running / Stopped
  / Updates (with counts), search, sort, and 10, 25 or 50 per page. Open a row for its last 24 hours, CPU,
  memory, file cache and processes, when it was last (re)started and how often systemd restarted it, Start at
  boot, and its update status with a link to Updates.
- **Package Management**: every app swizzin can install, installed or available, by category, with the exact
  `sudo box install <app>` to copy. Installing stays in a terminal on the server: the panel never runs it.
- A red count next to App Dashboard in the menu when an app that should start at boot isn't running.

### Streaming Dashboard
- **Streaming Dashboard**: live active, playing, paused and transcoding streams and the bandwidth, the GPU's
  clock and load, and whether Plex, Jellyfin and Emby are installed and answering. Your Plex libraries' movies,
  series and episodes (and music), each library on request.
- **Now playing** cards: title, who, on which device, local or remote, quality, direct play / direct stream /
  transcode (and why), progress and time left. "No active streams" when nobody's watching.
- **Recently added** from every Plex library, newest first; "Show all" opens the whole list.
- **Watch history**: the last 7 or 30 days of plays from Plex's own history: plays per day, who watched,
  the most played title and the busiest day, and every play with search.
- Jellyfin and Emby keep their API keys in their own databases, which the panel can't read, so they show as
  up (with their version) or not, and their streams stay in their own apps. Posters aren't shown: the panel
  doesn't pass Plex's artwork through.

### For developers
- `/api/apps/overview?filter=all|running|stopped|updates&q=&sort=name|status|category|version|cpu|mem&desc=1&page=&per=10|25|50`,
  `/api/apps/catalogue`, `/api/streaming` and `/api/streaming?history=1&days=1..30` (admin only;
  `core/appdash.py`, `core/streaming.py`, tests in `tests/test_appdash.py`). CPU and memory per app come from
  the service's cgroup (`/sys/fs/cgroup`, v2 or v1), no root needed. Start / stop / restart stay on
  `/apps/service`.
- `SWZ.pages.title()` follows page aliases; glass.js announces `media` (the `/api/media` answer) on the bus.
### Fail2Ban Protection
- **Fail2Ban Protection is its own page now** (`#/fail2ban`; `#/security` still opens it), replacing the Security card.
  At the top: whether fail2ban is protecting the server, when swizzin's collector last reported (Live while it's
  under 5 minutes old), a 24 h / 7 d / 30 d window for every windowed figure, and **Configure**.
- **Permanent record** (all-time, never resets): how many different addresses fail2ban has ever banned, the
  permanent bans in force, and the date of the first ban recorded. It comes from swizzin's new ban record, which
  keeps every ban even after fail2ban forgets it.
- **Live & recent activity**: banned right now, bans in the window, the busiest jail and the number of different
  addresses, each with ⓘ saying what it counts.
- **Active bans**: every address banned right now with its country and flag, jail, when it was banned (point at it
  for the exact time), when the ban ends (or *permanent*), the failures behind it, and **Unban**. Search by the
  start of an address, a country (its name in your language, or its code) or a jail; 10, 25 or 50 rows a page.
  The search and paging run on the server, so a server with thousands of bans stays quick.
- **Bans by country** (different addresses per country in the window, with the leading country's share),
  **Top blocked IPs** (most bans in the window, searchable and paged), **Access-vector breakdown** (bans per jail in
  the window next to what each jail blocks now; pick a jail to open its settings) and **Ban events** (per hour for
  24 hours, per day in your own time zone for 7 and 30 days, stacked by jail).
- **Jails**: every jail with banned / failing now, bans in the window, since fail2ban started and all-time, ban
  time, find time and max retry in plain units ("1 h", "permanent"), filter and backend.
- **Configure**: change a jail's ban time, find time and max retry (checked as you type: 1 minute to 365 days, or
  permanent; 1 to 100 failures), add addresses or networks to the never-ban list for the web jails and SSH (or remove them)
  (networks no wider than /8, or /32 for IPv6), and ban an address in a jail by hand. Every change asks first;
  fail2ban checks the new settings and reloads only that jail, and the old ones come back if it doesn't accept them.
  An unban or a ban shows straight away, before the collector's next run.
- The panel never bans the address you're using it from (it reads it from nginx's headers, trusted only from the
  server itself), and says which address that is.
- Clear messages instead of an empty page when fail2ban isn't installed or isn't running, when swizzin's collector
  isn't there yet or is too old for this page (run `box update`), when the ban record is busy, and when the panel
  isn't allowed to make changes yet (`box update` adds the rule for swizzin's `panel-f2b` helper).
- For developers: `/api/f2b?range=24h|7d|30d&tz=`, `/api/f2b/active?q=&cc=&page=&per=`,
  `/api/f2b/top?range=&q=&cc=&page=&per=`, `/api/f2b/ignore` and `POST /api/f2b/action`
  (`unban`, `ban`, `set`, `ignore_add`, `ignore_remove`); logic in `core/f2b.py`, tests in `tests/test_f2b.py`.

## [sheergood-39] — Dec 1 2026

### Added
- **New layout.** A slim icon rail on the left (Dashboard, and Apps for opening your apps) and, next to it,
  the pages in groups: *App Dashboard* (Applications) and *System Dashboard* (Overview, CPU & Memory,
  Telemetry History, Storage & RAID, Thermals, Network, Fail2Ban Protection, Updates, System Inventory).
  Each group folds away with its arrow, and the panel remembers. The menu can be hidden to leave only the
  rail (the button at the bottom); a rail button then opens the menu over the page. On a phone the rail and
  menu slide in from ☰. Every address still works (`#/storage`, `#/security`, …); `#/fail2ban` opens
  Fail2Ban Protection.
- **Telemetry History:** CPU usage split into user, system, iowait, steal and other, with the peak and the
  1, 5 and 15-minute load (and a line at your thread count); memory used and cached against the total, and
  swap; network received and sent, with the live rate, the interface and vnStat's totals under it; disk read
  and write across the physical disks, with the busiest disks now. Each card has:
  - a range: 5 minutes, 15 minutes, 1 hour, 6 hours, 24 hours, 7 days or 30 days;
  - ⏸ to stop it moving, ‹ › to go back or forward one window, and zoom in or out (half or twice the
    range), with "Back to live";
  - a pointer (or the arrow keys) that shows every value at that moment, and legend entries that hide or
    show a line;
  - CSV download of what's shown, and full screen.

  Up to an hour, the chart moves live every 2 seconds. Short spikes stay visible on long ranges as a
  lighter peak band. The history comes from swizzin's new metrics collector (5-second samples, kept 48 hours
  in full, 30 days by the minute and 400 days by the hour); until `box update` installs it, the page says so.
- **CPU & Memory** (was Performance) starts with the same CPU and memory charts, at 15 minutes.
- **Overview:**
  - A row of figures: CPU, memory, the fullest disk, swap, today's traffic and this month's, each with what
    it's made of underneath (load and threads, available memory, free space, down and up).
  - Cards for the last speed test, the network right now (down, up, share of the port, interface) and the
    data sources.
  - CPU and memory detail: model, cores and threads, clock speed, temperature, iowait, load, uptime; used,
    cache, available and swap; each with its last 15 minutes.
  - Under the title: when the numbers were updated, and how old the health check, the history and vnStat's
    figures are.
- **Alerts** (the bell in the top bar): a dot when something is a problem or to watch, and the list of what
  needs attention, each opening its page.
- **Theme switch** in the top bar (Auto, Light, Dark), as well as in the menu.
- ⓘ next to figures and charts explains what they mean, and cards say when they were last updated.

### Changed
- Refresh, Copy diagnostics and Updates moved from the top bar to the page heading, next to the Live mark.
- Ctrl+K lists the pages by group and can set every Telemetry chart to a range.
- The disk figure leaves out filesystems mounted read-only (an ISO is always "full"), and counts full the
  way `df` and the health check do.
- The CPU, memory and load rings, the network tile, the 3-minute throughput chart and the full data sources
  list left the Overview (its new cards show the same); they're on CPU & Memory, Network and System Inventory.

### For developers
- Each page is its own `static/js/page-<name>.js` (and `static/css/page-<name>.css`), linked automatically
  and registered with `SWZ.pages.register(...)`; shared helpers, a chart component and the conventions are
  in `static/js/README.md`. CI checks every script's syntax.
- `/api/metrics?range=5m…30d&series=cpu,load,mem,swap,net,disk&end=` (admin only).

## [sheergood-38] — Dec 1 2026

### Added
- **Pages.** The panel is split into pages, listed under "Monitor" at the top of the sidebar: Overview,
  Services, Performance, Storage, Thermals, Network, Security, Updates and System. Each has a heading that says
  what's on it. The page is in the address (`#/storage`), so Back, Forward, reload and bookmarks land on it, and
  Ctrl+K has a "Go to" entry for each page. A glass highlight slides to the page you pick; it works in the narrow
  sidebar (icons, with the name on hover) and in the phone menu, which closes once you pick.
- **Server health** (Overview): a score out of 100 and a line per area: CPU, memory, drives, RAID, disk space,
  temperatures, services and fail2ban. Each says OK, Watch, Problem or No data, and opens its page. The rules are
  written out at the top of `core/health.py`. In short:
  - Problem: a drive whose own SMART check says FAILED, a degraded or inactive array, a filesystem 95% full or
    full within 30 days, a sensor at its limit, or 95% of memory in use.
  - Watch: reallocated, pending or uncorrectable sectors, SSD wear of 90% or more, an array rebuilding or
    resyncing, full within 90 days, a sensor within 10°C of its limit, 90% of memory in use, a 15-minute load of
    twice the threads, an app that's enabled but not running, or fail2ban not running.
  - Things the panel can't see (no SMART on a virtual machine, no sensors, no RAID) show as "No data" and never
    lower the score. Updates never lower it either.
- **Needs attention** (Overview): every problem and warning, worst first, with what it is and a button to the page
  with the details. Waiting updates and a recent restart are listed as notes.
- **Data sources** (Overview and System): each background collector (SMART, temperatures, disk history, disk
  scan, fail2ban, host info, the update check and vnStat), when it last ran and how often it should. One that's
  more than 3 runs late is marked late and listed under Needs attention, with the timer to check. A collector
  that isn't installed isn't listed.
- **Applications at a glance** (Overview): every app as a small tile with its state; a click opens the app.
- **Updates page:** the updates waiting, the apps you've held and the ones that are up to date, each with the
  same Update, Release, roll back and hold buttons and dialog as the app cards, and the update history below
  them. The ⋯ dialog's History button opens it filtered to that app.
- **System page:** an inventory (host name, OS, kernel, board, BIOS, when the server started, the panel's and
  swizzin's release and commit, Python, and each app's version from the update check), the hardware list from
  Specs, and Diagnostics.
- **Copy diagnostics** (top bar, System page, Ctrl+K): a plain-text summary of the versions, health, what needs
  attention, the data sources and the specifications, for a support request. IP addresses and user names are
  left out; the host name stays. It works on plain http too.
- **Speed test** on the Network page, as well as in Specs and Ctrl+K: the same test and result.
- **Top bar:** a Live mark with the server's time (it says "Paused" when numbers stop arriving), Refresh (every
  card at once), Copy diagnostics and Updates with the number waiting.
- `/api/health` (admin only), cached for 20 seconds.

### Changed
- Cards rise into place when a page opens, numbers count to their new value, and a card lifts a little with a
  soft sheen when you point at it. All of it stops with "reduce motion" or with Ambient motion off in the menu.
- Applications: Check now, Update all and History moved to the Updates page; the card links there with the
  number of updates waiting.
- The sidebar's "Dashboard" link is replaced by the page list.
- Processes and Plex only refresh while their page is open, as before when their card was scrolled out of view.
- Users on a shared server see Overview, Apps and (with quotas) Storage.

### Fixed
- Data transferred: the top value of the 7-day chart no longer overlaps the "Last 7 days" heading.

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
