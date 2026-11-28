# swizzin panel · sheergood fork

The web panel for [sheergood/swizzin](https://github.com/sheergood/swizzin). It's a rebuilt fork of
[liaralabs/swizzin_dashboard](https://github.com/liaralabs/swizzin_dashboard), written in Python
(Flask) with plain JavaScript and no build step. It has light, dark and auto themes; Auto follows the sun.

## What it shows

- **Server:** CPU, memory, network throughput, Plex now playing, and the media queue.
- **Drives and storage:** SMART health, wear and live I/O, and disk use over 30 days with a "full in
  about" forecast and a breakdown of what's using the disk.
- **Traffic:** today, the last 7 days, the month and all time, from vnstat.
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

## More

- [CHANGELOG.md](CHANGELOG.md): every change, newest first.
- [sheergood/swizzin FORK.md](https://github.com/sheergood/swizzin/blob/master/FORK.md): how the fork
  works and how upstream updates are taken in.

Problems go to [this repository's issues](https://github.com/sheergood/swizzin_dashboard/issues).

## Credits and licence

The original dashboard is by [liara](https://github.com/liaralabs) and its contributors. This fork is
maintained by [sheergood](https://github.com/sheergood). Both are free software under the
[GNU GPL v3](LICENSE); the fork's changes are under the same licence.
