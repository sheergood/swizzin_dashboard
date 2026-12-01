<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/swizzin-logo-light.png">
  <img src=".github/assets/swizzin-logo.png" alt="swizzin" width="220">
</picture></p>

<h1 align="center">swizzin panel · sheergood fork</h1>

<p align="center">
  <a href="https://github.com/sheergood/swizzin_dashboard/actions/workflows/ci.yml"><img src="https://github.com/sheergood/swizzin_dashboard/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a>
  <img src="https://img.shields.io/badge/tests-unit%20%C2%B7%20smoke%20%C2%B7%20JS%20checks-4c9a2a" alt="unit, smoke and JavaScript checks">
  <img src="https://img.shields.io/badge/python-3.8%20%7C%203.10%20%7C%203.12-3776ab?logo=python&logoColor=white" alt="tested on Python 3.8, 3.10 and 3.12">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/sheergood/swizzin_dashboard" alt="GPL-3.0"></a>
  <img src="https://img.shields.io/github/last-commit/sheergood/swizzin_dashboard/master" alt="last commit">
</p>

The web panel for [sheergood/swizzin](https://github.com/sheergood/swizzin). It's a rebuilt fork of
[liaralabs/swizzin_dashboard](https://github.com/liaralabs/swizzin_dashboard), written in Python
(Flask) with plain JavaScript and no build step. It has light, dark and auto themes; Auto follows the sun.

<p align="center"><img src=".github/assets/panel-apps.webp" alt="Applications card: every app's state, updates, history, rollback and holds" width="100%"></p>

<table><tr>
<td width="50%"><img src=".github/assets/panel-disk-dark.webp" alt="Memory and storage card, dark theme: disk over 30 days, growth forecast and what's using the disk"></td>
<td width="50%"><img src=".github/assets/panel-disk-light.webp" alt="The same card in the light theme"></td>
</tr></table>

<p align="center"><sub>Sample data, dark and light themes.</sub></p>

## What it shows

- **Server:** CPU, memory, network throughput, Plex now playing, and the media queue.
- **Telemetry history:** CPU (user, system, iowait…) and load, memory and swap, network and disk I/O
  from 5 minutes to 30 days, with live charts, zoom, earlier/later and CSV download. Kept by swizzin's
  metrics collector (5-second samples).
- **Drives and storage:** SMART health, wear and live I/O, and disk use over 30 days with a "full in
  about" forecast and a breakdown of what's using the disk.
- **Temperatures:** CPU, chipset, board, memory, drives, network and, on servers with a management
  controller (Dell, HPE, Supermicro), its air, power-supply and other sensors; now and over 1 hour to
  30 days, with real lowest and highest readings.
- **Network:** throughput over time, the interface (link speed, MTU, addresses), and data transferred
  by hour, day and month and the busiest days, from vnstat.
- **Network performance:** speed tests from the server to M-Lab, by hand or every few hours, with live
  gauges, a console, and the history of every test (CSV). M-Lab publishes every result, including the
  server's IP address.
- **Security:** fail2ban bans by country, addresses failing right now, and recent bans.
- **Applications:** start, stop and restart. Updates (one at a time or all) come with release
  notes, a history of every change, one-step rollback, and holding an app at its version.
- **Processes** and per-user **quota**.

The classic panel is still at `/classic`.

## Install

The panel comes with the swizzin fork:

```bash
sudo box install panel    # new install
sudo box update           # existing install: brings the panel up to date
```

Things only root can read (SMART, fail2ban, disk scans, updates) are collected by small timers
that swizzin installs; the panel itself runs as the unprivileged `swizzin` user.

Settings live in `/opt/swizzin/swizzin.cfg`; run `systemctl restart panel` after changing them.
Errors are in `journalctl -u panel`.

Working on the front end? Each page is its own `static/js/page-<name>.js`; the conventions are in
[static/js/README.md](static/js/README.md).

## Code quality

Every push runs [CI](https://github.com/sheergood/swizzin_dashboard/actions/workflows/ci.yml):
- unit tests for the collectors' readers, updates, rollback/hold/history and the disk forecast maths;
- a smoke test that boots the panel and calls every page and API, including the security checks
  (login, same-site requests, path tricks);
- a JavaScript syntax and duplicate-function check.

## More

- [CHANGELOG.md](CHANGELOG.md): every change, newest first.
- [sheergood/swizzin FORK.md](https://github.com/sheergood/swizzin/blob/master/FORK.md): how the fork
  works and how upstream updates are taken in.

Problems go to [this repository's issues](https://github.com/sheergood/swizzin_dashboard/issues).

## Credits and licence

The original dashboard is by [liara](https://github.com/liaralabs) and its contributors. This fork is
maintained by [sheergood](https://github.com/sheergood). Both are free software under the
[GNU GPL v3](LICENSE); the fork's changes are under the same licence.
