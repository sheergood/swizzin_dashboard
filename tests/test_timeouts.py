"""A command that times out must be caught where the code says it is.

The panel runs under eventlet, which swaps subprocess.SubprocessError for a class of its own while
subprocess.run still raises the standard subprocess.TimeoutExpired. `except (OSError, sp.SubprocessError)`
then misses a timeout, and one slow program (`java -version` on a busy machine) turned all of
/api/inventory into a 500. Every except that names SubprocessError must name TimeoutExpired too.
"""
import glob
import os
import re
import subprocess
import sys
import unittest
from unittest import mock

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, ROOT)
import core.inventory as inventory  # noqa: E402


class Timeouts(unittest.TestCase):
    def test_every_subprocess_except_names_the_timeout(self):
        bad = []
        for p in sorted(glob.glob(os.path.join(ROOT, "core", "*.py"))) + [os.path.join(ROOT, "swizzin.py")]:
            with open(p, encoding="utf-8") as f:
                for n, line in enumerate(f, 1):
                    m = re.search(r"except\s*\(([^)]*)\)", line)
                    if m and "SubprocessError" in m.group(1) and "TimeoutExpired" not in m.group(1):
                        bad.append("{}:{}: {}".format(os.path.relpath(p, ROOT), n, line.strip()))
        self.assertEqual(bad, [], "add sp.TimeoutExpired:\n" + "\n".join(bad))

    def test_a_slow_tool_is_just_unknown(self):
        """As under eventlet: SubprocessError is another class, run raises the standard TimeoutExpired."""
        class Green(Exception):
            pass
        boom = subprocess.TimeoutExpired(["java", "-version"], 3)
        with mock.patch.object(inventory.sp, "SubprocessError", Green), \
                mock.patch.object(inventory.sp, "run", side_effect=boom), \
                mock.patch.object(inventory.shutil, "which", return_value="/usr/bin/java"):
            out = inventory.probe(("java", "Java", [["java", "-version"]], r"(\d+\.\d+)", ""), "/usr/bin", 3)
        self.assertTrue(out["installed"])
        self.assertIsNone(out["version"])


if __name__ == "__main__":
    unittest.main()
