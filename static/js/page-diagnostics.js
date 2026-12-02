/* Diagnostics (System Dashboard), four tabs: Report and Data sources (this file), Inventory (page-inventory.js)
   and Logs (page-logs.js). #/diagnostics/<tab>; the old #/system, #/inventory and #/logs/<name> are aliases.
   Report: the server's report from /api/diagnostics (core/diag.py) in collapsible groups — Application, System,
   Services, Health, Audit, and with Advanced also Packages, Kernel and sysctl, Mounts and Recent panel errors.
   Copy, .txt, .json and Bundle (.zip) are the same report with IP addresses and user names taken out. Beside it:
   Quick actions (refresh, copy, logs, updates, restart, shut down) and the panel's latest actions from its audit
   log. Data sources: the background collectors and how fresh their data is (the template's card, glass.js). */
(() => {
  "use strict";
  const S = window.SWZ, { esc, fmt, icon, ui, store, bus } = S, P = S.pages;
  if (!S.admin) return;
  const API = S.url("api/diagnostics");
  const st = { el: null, data: null, adv: store.get("diag.adv", "0") === "1", open: null, loading: false, seq: 0 };
  const DEFAULT_OPEN = ["application"];
  const STATE_WORD = { ok: "OK", warn: "Watch", crit: "Problem", off: "Off" };
  const q = (sel) => st.el && st.el.querySelector(sel);
  try { st.open = new Set(JSON.parse(store.get("diag.open", "null")) || DEFAULT_OPEN); } catch (_) { st.open = new Set(DEFAULT_OPEN); }
  const saveOpen = () => store.set("diag.open", JSON.stringify([...st.open]));
  const qs = (extra) => `${API}?advanced=${st.adv ? 1 : 0}${extra || ""}`;

  /* ------------------------------------------------------------ drawing */
  function rowsHTML(g) {
    if (g.id === "audit" && (g.entries || []).length) {
      return `<div class="sy-tablewrap"><table class="sy-table sy-audit"><thead><tr><th>When</th><th>User</th><th>Action</th><th>Target</th><th>Result</th></tr></thead><tbody>`
        + g.entries.map((e) => {
          const cls = { ok: "good", started: "good", failed: "crit", refused: "warn" }[e.result] || "";
          return `<tr><td class="muted" title="${esc(new Date(e.t * 1000).toLocaleString())}">${esc(fmt.agoTs(e.t))}</td><td><b>${esc(e.user)}</b></td>`
            + `<td class="mono">${esc(e.action)}</td><td class="wrap">${esc(e.target || "")}${e.detail ? `<br><small class="muted">${esc(e.detail)}</small>` : ""}</td>`
            + `<td class="res"><span class="sy-tag ${cls}">${esc(e.result)}</span></td></tr>`;
        }).join("") + `</tbody></table></div>`;
    }
    return `<dl class="sy-rows">${g.rows.map((r) => {
      const s = r.state, word = s === "warn" || s === "crit" ? `<span class="w ${s}">${STATE_WORD[s]}</span>` : "";
      return `<dt>${s ? `<span class="sy-dot ${esc(s)}" aria-hidden="true"></span>` : ""}<span>${esc(r.k)}</span>${r.info ? ui.info(r.info, r.k) : ""}</dt>`
        + `<dd>${s ? `<span class="sr">${STATE_WORD[s] || ""}: </span>` : ""}${esc(r.v)}${word}</dd>`;
    }).join("")}</dl>`;
  }
  function groupsHTML(d) {
    return d.groups.map((g) => {
      const open = st.open.has(g.id), id = "dg-g-" + g.id;
      const n = g.id === "audit" ? (g.entries || []).length : g.rows.length;
      const meta = g.problems ? `<span class="sy-tag ${g.rows.some((r) => r.state === "crit") ? "crit" : "warn"}">${g.problems} to look at</span>`
        : `<span class="n">${n} ${g.id === "audit" ? (n === 1 ? "entry" : "entries") : n === 1 ? "item" : "items"}</span>`;
      return `<div class="sy-grp" data-g="${esc(g.id)}"><button type="button" class="sy-grp-h" aria-expanded="${open}" aria-controls="${id}">`
        + `<span>${esc(g.title)}</span><span class="grow"></span>${meta}<span class="chev" aria-hidden="true">${icon("chevron", 16)}</span></button>`
        + `<div class="sy-grp-b" id="${id}"${open ? "" : " hidden"}>${rowsHTML(g)}</div></div>`;
    }).join("");
  }
  function paint() {
    const box = q("#dgGroups"), d = st.data; if (!box) return;
    if (!d) return;
    const had = box.contains(document.activeElement) && document.activeElement.closest(".sy-grp");
    const focusG = had ? had.dataset.g : null;
    box.innerHTML = groupsHTML(d);
    if (focusG) { const b = box.querySelector(`[data-g="${focusG}"] .sy-grp-h`); if (b) b.focus({ preventScroll: true }); }
    ui.setStamp(st.el.querySelector("#dgCard").stampEl, d.t);
    paintToggle();
    const probs = d.groups.reduce((a, g) => a + (g.problems || 0), 0);
    st.meta = `${d.groups.length} groups${probs ? ` · ${probs} to look at` : " · nothing to look at"}${d.advanced ? " · full detail" : ""}`;
    if (P.tabNow("diagnostics") === "report") P.setMeta("diagnostics", st.meta);
    paintActivity(d);
  }
  function paintToggle() {
    const all = st.data ? st.data.groups.every((g) => st.open.has(g.id)) : false, b = q("#dgCollapse");
    if (!b) return;
    b.setAttribute("aria-label", all ? "Collapse every group" : "Expand every group");
    b.title = b.getAttribute("aria-label");
    b.classList.toggle("flip", all);
  }
  function paintActivity(d) {
    const box = q("#dgActs"); if (!box) return;
    const g = d.groups.find((x) => x.id === "audit"), list = ((g && g.entries) || []).slice(0, 6);
    box.innerHTML = list.length ? `<ul class="sy-act-list">${list.map((e) => {
      const lv = { ok: "ok", started: "ok", failed: "crit", refused: "warn" }[e.result] || "off";
      return `<li><span class="sy-dot ${lv}" aria-hidden="true"></span><span class="a"><b>${esc(e.user)}</b> ${esc(e.action)} <small>${esc(e.target || "")} · ${esc(e.result)}</small></span>`
        + `<time datetime="${new Date(e.t * 1000).toISOString()}" title="${esc(new Date(e.t * 1000).toLocaleString())}">${esc(fmt.agoTs(e.t))}</time></li>`;
    }).join("")}</ul>` : `<div class="sy-empty"><b>Nothing recorded yet</b>Restarts, package upgrades and other server actions from the panel show here, with who did them.</div>`;
  }

  async function load(fresh) {
    if (st.loading) return;
    st.loading = true;
    const seq = ++st.seq, b = q("#dgRefresh");
    if (b) b.classList.add("spin");
    try {
      const d = await S.getJSON(qs(fresh ? "&fresh=1" : ""));
      if (seq === st.seq) { st.data = d; paint(); }
    } catch (e) {
      if (!st.data) q("#dgGroups").innerHTML = `<div class="sy-empty"><b>The report couldn't be loaded</b>${esc(e.message)}. The rest of the panel still works; try Refresh.</div>`;
      else S.toast("Couldn't refresh the diagnostics: " + e.message);
    } finally {
      st.loading = false;
      if (b) b.classList.remove("spin");
    }
  }
  function setAdv(on) {
    st.adv = on; store.set("diag.adv", on ? "1" : "0");
    const sw = q("#dgAdv"); if (sw) sw.setAttribute("aria-checked", String(on));
    q("#dgCard").setSub(on ? "Full detail: packages, kernel, mounts and the panel's recent errors too" : "The panel, the server and its services, for troubleshooting");
    paintLinks();
    load();
  }
  function paintLinks() {
    const a = st.adv ? 1 : 0;
    q("#dgTxt").href = `${API}?format=txt&download=1&advanced=${a}`;
    q("#dgJson").href = `${API}?format=json&download=1&advanced=${a}`;
    q("#dgZip").href = `${API}?format=zip&advanced=${a}`;
  }
  async function copy(btn) {
    btn.disabled = true;
    const fetchText = async () => {
      const r = await fetch(qs("&format=txt"), { credentials: "same-origin", headers: { "X-Requested-With": "XMLHttpRequest" } });
      if (!r.ok) throw new Error(String(r.status));
      return r.text();
    };
    let ok = false;
    try {
      if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": fetchText().then((t) => new Blob([t], { type: "text/plain" })) })]);
        ok = true;
      } else ok = await S.copyText(await fetchText());
    } catch (_) {
      try { ok = await S.copyText(await fetchText()); } catch (e) { ok = false; }
    }
    btn.disabled = false;
    S.toast(ok ? "Diagnostics copied: no IP addresses or user names" : "Couldn't copy here: use .txt instead");
  }

  /* ------------------------------------------------------------ the page */
  function render(el) {
    st.el = el;
    const card = ui.card({ id: "dgCard", span: 7, icon: "pulse", tone: "blue", title: "Diagnostics",
      subtitle: st.adv ? "Full detail: packages, kernel, mounts and the panel's recent errors too" : "The panel, the server and its services, for troubleshooting",
      info: "Everything here is read without root. Services come from systemd, the data sources from the collectors' files. Advanced adds package versions, the kernel command line, mounts, sysctl settings and the panel's own recent warnings.",
      tools: `<button type="button" class="sy-switch" role="switch" id="dgAdv" aria-checked="${st.adv}"><i aria-hidden="true"></i><span>Advanced</span></button>`
        + `<button type="button" class="sy-ib" id="dgRefresh" aria-label="Refresh the report" title="Refresh the report">${icon("refresh", 16)}</button>`
        + `<button type="button" class="sy-ib" id="dgCollapse" aria-label="Expand every group" title="Expand every group">${icon("chevron", 16)}</button>` });
    card.body.innerHTML = `<div id="dgGroups" aria-live="off"><div class="sy-skel"></div><div class="sy-skel"></div><div class="sy-skel"></div><div class="sy-skel"></div></div>
      <div class="dg-foot">
        <button type="button" class="sy-btn" id="dgCopy">${icon("copy", 15)}<span>Copy</span></button>
        <a class="sy-btn" id="dgTxt" download>${icon("logs", 15)}<span>.txt</span></a>
        <a class="sy-btn" id="dgJson" download>${icon("logs", 15)}<span>.json</span></a>
        <a class="sy-btn" id="dgZip" download title="A .zip with the text, the JSON and the panel's recent log lines">${icon("layers", 15)}<span>Bundle</span></a>
        <span class="sep" aria-hidden="true"></span>
        <button type="button" class="sy-btn" id="dgFull" title="Advanced on and every group open">${icon("shield", 15)}<span>Full detail</span></button>
        <p class="sy-note">Copy, .txt, .json and Bundle leave out IP addresses and user names (the host name stays), so they're safe to paste in a support request.</p>
      </div>`;
    const side = document.createElement("div");
    side.className = "dg-side"; side.dataset.span = "5";
    const qa = ui.card({ id: "dgQuick", icon: "dashboard", tone: "violet", title: "Quick actions", subtitle: "Common server operations", stamp: false });
    const QA = [["refresh", "refresh", "Refresh all"], ["copy", "copy", "Copy diagnostics"], ["logs", "logs", "View logs"], ["updates", "download", "Check updates"],
      ["reboot", "refresh", "Reboot server"], ["poweroff", "alert", "Shut down server"]];
    qa.body.innerHTML = `<div class="sy-qa-grid">${QA.map(([id, ic, label]) => `<button type="button" class="sy-qa${id === "poweroff" ? " danger" : ""}" data-qa="${id}">${icon(ic, 17)}<span>${label}</span></button>`).join("")}</div>`;
    const acts = ui.card({ id: "dgActivity", icon: "shield", tone: "teal", title: "Recent panel actions", subtitle: "From the panel's audit log", stamp: false,
      info: "Server actions taken from the panel (restarts, package upgrades and others), who took them and how they went. The full list is in the Audit group." });
    acts.body.innerHTML = `<div id="dgActs"><div class="sy-skel"></div><div class="sy-skel"></div></div>`;
    side.appendChild(qa); side.appendChild(acts);
    el.appendChild(card); el.appendChild(side);
    paintLinks();

    card.addEventListener("click", (e) => {
      const h = e.target.closest(".sy-grp-h");
      if (h) {
        const g = h.parentElement.dataset.g, open = h.getAttribute("aria-expanded") !== "true";
        h.setAttribute("aria-expanded", String(open));
        h.nextElementSibling.hidden = !open;
        if (open) st.open.add(g); else st.open.delete(g);
        saveOpen(); paintToggle();
      }
    });
    q("#dgAdv").addEventListener("click", () => setAdv(!st.adv));
    q("#dgRefresh").addEventListener("click", () => load(true));
    q("#dgCollapse").addEventListener("click", () => {
      if (!st.data) return;
      const all = st.data.groups.every((g) => st.open.has(g.id));
      st.open = new Set(all ? [] : st.data.groups.map((g) => g.id));
      saveOpen(); paint();
    });
    q("#dgCopy").addEventListener("click", (e) => copy(e.currentTarget));
    q("#dgFull").addEventListener("click", () => {
      st.open = new Set(["application", "system", "services", "health", "audit", "packages", "kernel", "mounts", "errors"]);
      saveOpen();
      if (!st.adv) setAdv(true); else paint();
    });
    qa.addEventListener("click", (e) => {
      const b = e.target.closest("[data-qa]"); if (!b) return;
      quick(b.dataset.qa, b);
    });
  }
  async function quick(id, b) {
    if (id === "refresh") { if (S.refresh) S.refresh(); else load(true); }
    else if (id === "copy") { b.disabled = true; try { await (S.copyDiag ? S.copyDiag() : copy(b)); } finally { b.disabled = false; } }
    else if (id === "logs") S.go("diagnostics", { arg: "logs" });
    else if (id === "updates") {
      S.go("updates");
      const c = document.getElementById("updCheck");          // the app updates card's own Check now (glass.js)
      if (c && !c.disabled && !c.closest("[hidden]")) c.click();
      bus.emit("apt-check");                                   // the system packages card lists again
    } else if ((id === "reboot" || id === "poweroff") && S.power) S.power.ask(id);
  }

  bus.on("power", () => { if (P.tabNow("diagnostics") === "report") setTimeout(() => load(), 300); });
  bus.on("refresh", () => { if (P.tabNow("diagnostics") === "report" && !st.loading) load(true); });
  P.tab("diagnostics", {
    id: "report", title: "Report", order: 10, icon: "pulse", hint: "the shareable report, quick actions, recent panel actions",
    render,
    onShow() { if (st.meta) P.setMeta("diagnostics", st.meta); load(); },
    commands: () => [
      { label: "Diagnostics: full detail", run() { S.go("diagnostics", { arg: "report" }); setTimeout(() => { const b = q("#dgFull"); if (b) b.click(); }, 50); }, hint: "advanced, every group open" },
      { label: "Download diagnostics bundle (.zip)", run() { location.href = `${API}?format=zip&advanced=${st.adv ? 1 : 0}`; }, hint: "no IP addresses or user names" },
      { label: "Restart the server", run() { if (S.power) S.power.ask("reboot"); }, hint: "asks first, in 1 minute" },
      { label: "Shut down the server", run() { if (S.power) S.power.ask("poweroff"); }, hint: "asks first, in 1 minute" },
    ],
  });

  /* ------------------------------------------------------------ Data sources tab
     The template's Data sources card (glass.js fills it from /api/health every 30 s) moves into the tab. */
  function sourcesMeta() {
    const h = (bus.last("health") || {}).data;
    if (P.tabNow("diagnostics") === "sources") P.setMeta("diagnostics", h ? `Checked ${fmt.agoTs(h.t)} · from /api/health` : "Checking…");
  }
  P.tab("diagnostics", {
    id: "sources", title: "Data sources", order: 30, icon: "gauge", hint: "the background collectors and how fresh their data is",
    render(el) {
      const c = document.getElementById("srcCard");
      if (c) { c.removeAttribute("data-section"); c.classList.remove("off-section"); el.appendChild(c); }
      bus.on("health", sourcesMeta);
    },
    onShow() { sourcesMeta(); },
  });

  P.register(Object.assign({
    id: "diagnostics", group: "system", order: 90, icon: "pulse", title: "Diagnostics",
    subtitle: "The report to troubleshoot or share, what the server runs, how fresh the panel's data is, and the logs.",
  }, P.tabbed("diagnostics", { label: "Diagnostics", first: "report" })));
})();
