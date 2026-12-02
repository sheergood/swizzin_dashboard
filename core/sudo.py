"""Running swizzin's root helpers (/etc/swizzin/scripts/panel-*) the one way the panel may: `sudo -n`.

The helpers check every argument themselves and answer with one exit code:
  0 ok, 1 failed (one user-facing line on stderr), 2 bad request (refused), 3 not available here, 4 busy.
`sudo -n` itself exits 1 with "sudo: a password is required" (or similar) until `box update` has written
the panel's rule for a helper: that is reported as REFUSED, never as the helper failing.
Nothing here raises: a helper that can't be run comes back as (127, "", reason).
"""
import re
import subprocess as sp

REFUSED = "Run box update on the server to enable this"
_SUDO_SAYS = re.compile(r"^sudo: |a password is required|a terminal is required|is not allowed to execute|"
                        r"may not run sudo|not in the sudoers|command not found", re.I | re.M)


def command(cfg, key, helper):
    """['sudo', '-n', helper], or the fake a test or dev runner put in cfg[key] (a list)."""
    fake = (cfg or {}).get(key)
    return list(fake) if fake else ["sudo", "-n", helper]


def run(cmd, args, timeout=30):
    """(returncode, stdout, stderr) as text; 124 on a timeout, 127 when it can't be started."""
    try:
        p = sp.run(list(cmd) + list(args), stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.PIPE, timeout=timeout,
                   universal_newlines=True)
        return p.returncode, p.stdout or "", p.stderr or ""
    except sp.TimeoutExpired:
        return 124, "", "timed out after {} s".format(timeout)
    except (OSError, ValueError, sp.SubprocessError, sp.TimeoutExpired) as e:
        return 127, "", str(e)


def refused(rc, err):
    """True when sudo (not the helper) said no: the rule isn't there yet, or the helper isn't installed."""
    if rc == 127:
        return True
    return rc == 1 and bool(_SUDO_SAYS.search(err or "")) and not re.search(r"panel-[a-z0-9-]+: ", err or "")


def message(rc, err, what="This"):
    """A sentence for the admin from a helper's exit code and its stderr line."""
    if rc == 0:
        return ""
    if refused(rc, err):
        return REFUSED
    line = ""
    for ln in (err or "").splitlines():
        if ln.strip():
            line = ln.strip()
    line = re.sub(r"^panel-[a-z0-9-]+: ", "", line)[:240]
    line = line[:1].upper() + line[1:] if line else ""
    if rc == 124:
        return "{} took too long and was stopped".format(what)
    if rc == 2:
        return "The server refused this request" + (": " + line if line and not line.startswith("Usage") else "")
    if rc == 3:
        return line or "Not available on this server"
    if rc == 4:
        return line or "The server is busy with something else; try again in a few minutes"
    if rc == 1 and line:
        return line
    return "{} failed (exit {}){}".format(what, rc, ": " + line if line else "")
