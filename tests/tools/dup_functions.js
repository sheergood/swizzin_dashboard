// Fails when a function name is declared twice where the second silently replaces the first:
//  - twice in one script (inside one scope the later declaration wins everywhere; that's how the Security card
//    once showed "updated 20785 d ago"), or
//  - at the top level of two scripts (both land on window, and the page's last script wins).
// Page scripts are IIFEs that only expose what they register (static/js/README.md), so the second case should
// never happen. Usage: node tests/tools/dup_functions.js static/js/*.js
const fs = require("fs");
let bad = 0;
const globals = new Map();
for (const file of process.argv.slice(2)) {
  const seen = new Map();
  fs.readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    const m = line.match(/^(\s*)(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/);
    if (!m) return;
    const name = m[2];
    if (seen.has(name)) { console.error(`${file}:${i + 1}: function ${name} is already declared on line ${seen.get(name)}`); bad++; }
    else seen.set(name, i + 1);
    if (m[1] === "") {
      if (globals.has(name)) { console.error(`${file}:${i + 1}: global function ${name} is also declared in ${globals.get(name)}`); bad++; }
      else globals.set(name, `${file}:${i + 1}`);
    }
  });
}
process.exit(bad ? 1 : 0);
