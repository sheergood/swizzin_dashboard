"""Class names and ids that ad blockers hide.

Brave Shields, uBlock Origin and AdBlock hide page elements by name with generic rules from lists like
EasyList (e.g. `##.ad-panel`, `##[class^="ad-"]`). The App Dashboard's Application Control once used
`ad-` names, and with Brave's Shields on its table simply wasn't there. No panel markup, stylesheet or
script may use such a name for a class or an id."""
import os
import re
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
# ad-panel, ads-list, advert-x, sponsor-row, adbanner, and ids such as adPanel / adRows / adP-<tab>
RISKY = re.compile(r"(?<![A-Za-z0-9_-])(?:ad|ads|advert|adverts|advertisement|sponsor|sponsored|adbanner|adbox|adslot|adunit)"
                   r"(?:[-_][A-Za-z]|(?<=ad)[A-Z][a-z-])")


def sources():
    for sub, exts in (("static/js", (".js",)), ("static/css", (".css",)), ("templates", (".html",))):
        d = os.path.join(ROOT, sub)
        for name in sorted(os.listdir(d)):
            if name.endswith(exts):
                yield os.path.join(sub, name), os.path.join(d, name)


class AdBlockerNames(unittest.TestCase):
    def test_no_class_or_id_an_ad_blocker_hides(self):
        found = []
        for rel, path in sources():
            with open(path, encoding="utf-8") as f:
                for n, line in enumerate(f, 1):
                    for m in RISKY.finditer(line):
                        found.append("{}:{}: {}".format(rel, n, line[m.start():m.start() + 24].strip()))
        self.assertEqual(found, [], "names ad blockers hide (rename them):\n" + "\n".join(found[:20]))

    def test_the_rule_catches_what_it_should(self):
        for bad in ('class="ad-panel"', 'id="adRows"', ".ads-list {", 'class="sponsor-box"', "#advert-top", '"adP-" + id', "#adD-row"):
            self.assertTrue(RISKY.search(bad), bad)
        for ok in ('class="ac-panel"', "address", "admin", "added", "load-more", "head-row", 'id="addApp"', "badge-x"):
            self.assertFalse(RISKY.search(ok), ok)


if __name__ == "__main__":
    unittest.main()
