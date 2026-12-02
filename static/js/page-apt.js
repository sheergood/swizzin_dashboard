/* Updates page: the "System packages" card — Debian/Ubuntu packages with an update waiting (name, installed →
   new version, where it comes from, security), searchable and paged; Refresh list (apt-get update, minutes, in
   the background); Update packages (apt-get upgrade as its own job, never removes a package) with its log
   live; and a notice when a restart is needed to finish. From /api/apt (core/apt.py, swizzin's panel-apt).
   The card sits under the app updates card; the Updates page itself is registered in pages.js. */
(() => {
  "use strict";
  const S = window.SWZ, { esc, fmt, icon, ui, bus } = S, P = S.pages;
  if (!S.admin) return;
  const API = S.url("api/apt");
  const PER = 20;
  const st = { card: null, data: null, timer: 0, q: "", page: 0, sec: false, loading: false, logOpen: null, fastUntil: 0 };
  const q = (sel) => st.card && st.card.querySelector(sel);
  const JOB = { running: ["warn", "Upgrading"], done: ["good", "Finished"], failed: ["crit", "Failed"], interrupted: ["crit", "Interrupted"], unknown: ["", "Unknown"] };

  const busy = (d) => !!d && ((d.refresh && d.refresh.state === "running") || (d.job && d.job.state === "running"));

  function headHTML(d) {
    const n = d.count, sec = d.security;
    const pill = !d.available ? "" : n ? `<span class="sy-count warn">${n} pending</span>` : `<span class="sy-count good">Up to date</span>`;
    return pill + (sec ? ` <span class="sy-tag crit" title="From a security repository">${sec} security</span>` : "");
  }
  function jobHTML(d) {
    const j = d.job;
    if (!j) return "";
    const [cls, word] = JOB[j.state] || JOB.unknown;
    const logOpen = st.logOpen == null ? j.state === "running" : st.logOpen;
    const recent = j.state === "running" || !j.finished || Date.now() / 1000 - j.finished < 3 * 86400;
    if (!recent) return "";
    const when = j.state === "running" ? `started ${fmt.agoTs(j.started)}` : j.finished ? `${fmt.agoTs(j.finished)}` : j.started ? `started ${fmt.agoTs(j.started)}` : "";
    const meta = [when, j.by ? `by ${j.by}` : "", j.packages ? `${j.packages} package${j.packages === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
    return `<div class="apt-job ${cls}"><div class="apt-job-h"><span class="sy-dot ${cls === "good" ? "ok" : cls}" aria-hidden="true"></span>`
      + `<b>${j.state === "running" ? "Upgrading system packages…" : `Last upgrade: ${esc(word.toLowerCase())}`}</b>`
      + `<span class="muted">${esc(meta)}</span><span class="grow"></span>`
      + `<button type="button" class="sy-btn" id="aptLogBtn" aria-expanded="${logOpen}" aria-controls="aptLog">${icon("logs", 14)}<span>${logOpen ? "Hide output" : "Show output"}</span></button>`
      + `<a class="sy-btn" href="#/diagnostics/logs/apt-upgrade">${icon("forward", 14)}<span>Log viewer</span></a></div>`
      + (j.message ? `<p class="apt-job-msg">${esc(j.message)}</p>` : "")
      + `<pre class="sy-log apt-log" id="aptLog" tabindex="0" aria-label="Upgrade output"${logOpen ? "" : " hidden"}>${esc(d.log || (j.state === "running" ? "Waiting for output…" : "The log is empty or can't be read."))}</pre></div>`;
  }
  function noticesHTML(d) {
    let h = "";
    if (d.reboot_required) {
      const p = d.reboot_required.packages || [];
      h += `<div class="sy-msg warn">${icon("alert", 18)}<div class="grow"><b>A restart is needed to finish installing updates</b>`
        + `<p>${p.length ? `Waiting on ${esc(p.slice(0, 4).join(", "))}${p.length > 4 ? ` and ${p.length - 4} more` : ""}. ` : ""}Since ${esc(fmt.agoTs(d.reboot_required.since))}.</p></div>`
        + `<button type="button" class="sy-btn" id="aptReboot">${icon("refresh", 14)}<span>Restart…</span></button></div>`;
    }
    if (d.refresh && d.refresh.state === "running") {
      h += `<div class="sy-msg" role="status"><span class="apt-spin" aria-hidden="true">${icon("refresh", 18)}</span><div class="grow"><b>Refreshing the package lists</b><p>apt-get update is running on the server, started ${esc(fmt.agoTs(d.refresh.started))}. It can take a few minutes; the list updates when it's done.</p></div></div>`;
    } else if (d.refresh && d.refresh.state === "failed" && Date.now() / 1000 - (d.refresh.finished || 0) < 3600) {
      h += `<div class="sy-msg crit">${icon("alert", 18)}<div class="grow"><b>Refreshing the lists failed</b><p>${esc(d.refresh.message || "")}</p></div></div>`;
    }
    if (!d.supported && d.available) {
      h += `<div class="sy-msg">${icon("info", 18)}<div class="grow"><b>Refreshing and upgrading from the panel need box update</b>`
        + `<p>The list below is read without root. Run <code>box update</code> on the server to let the panel refresh it and upgrade packages.</p></div></div>`;
    }
    return h;
  }
  function tableHTML(d) {
    if (!d.available) {
      return `<div class="sy-empty"><b>The package list couldn't be read</b>${esc(d.error || "apt didn't answer.")}</div>`;
    }
    if (!d.count) {
      return `<div class="sy-empty"><b>Every system package is up to date</b>As of the lists refreshed ${esc(d.last_refresh ? fmt.agoTs(d.last_refresh) : "–")}. Refresh the list to check again.</div>`;
    }
    const term = st.q.trim().toLowerCase();
    const list = d.packages.filter((p) => (!st.sec || p.security) && (!term || (p.name + " " + p.origin).toLowerCase().includes(term)));
    const pages = Math.max(1, Math.ceil(list.length / PER));
    st.page = Math.min(st.page, pages - 1);
    const rows = list.slice(st.page * PER, st.page * PER + PER).map((p) => `<tr><td><b class="sy-mono">${esc(p.name)}</b>${p.arch && p.arch !== "all" ? ` <small class="muted">${esc(p.arch)}</small>` : ""}</td>`
      + `<td class="mono muted">${esc(p.from)}</td><td class="mono"><span class="apt-arrow" aria-hidden="true">→</span> ${esc(p.to)}</td>`
      + `<td class="muted">${esc(p.origin.split(",").join(", "))}</td><td>${p.security ? `<span class="sy-tag crit">Security</span>` : ""}</td></tr>`).join("");
    return `<div class="sy-tablewrap"><table class="sy-table"><thead><tr><th scope="col">Package</th><th scope="col">Installed</th><th scope="col">New</th>`
      + `<th scope="col">From ${ui.info("The repositories offering the new version (release, then the pocket: updates, security, backports).", "From")}</th><th scope="col"><span class="sr">Security</span></th></tr></thead>`
      + `<tbody>${rows || `<tr><td colspan="5" class="muted">No package matches.</td></tr>`}</tbody></table></div>`
      + `<div class="sy-pager"><span>${list.length ? `${st.page * PER + 1}–${Math.min(list.length, (st.page + 1) * PER)} of ${list.length}` : "0"}${list.length !== d.count ? ` (of ${d.count})` : ""}</span>`
      + (pages > 1 ? `<button type="button" class="sy-ib" data-apg="-1" aria-label="Previous page" ${st.page <= 0 ? "disabled" : ""}>${icon("back", 15)}</button><span>Page ${st.page + 1} of ${pages}</span>`
        + `<button type="button" class="sy-ib" data-apg="1" aria-label="Next page" ${st.page >= pages - 1 ? "disabled" : ""}>${icon("forward", 15)}</button>` : "") + `</div>`;
  }
  function paint() {
    const d = st.data, c = st.card; if (!d || !c) return;
    q("#aptHead").innerHTML = headHTML(d);
    const running = busy(d), can = d.supported && d.available;
    const rb = q("#aptRefresh"), ub = q("#aptUpgrade");
    rb.disabled = running || !d.supported; ub.disabled = running || !can || !d.count;
    rb.title = !d.supported ? "Run box update on the server to enable this" : running ? "Busy: wait for the current job" : "Download the newest package lists (apt-get update)";
    ub.title = !d.supported ? "Run box update on the server to enable this" : !d.count ? "Nothing to upgrade" : running ? "Busy: wait for the current job" : `Upgrade ${d.count} package${d.count === 1 ? "" : "s"}`;
    ub.querySelector("span").textContent = d.count && can ? `Update ${d.count} package${d.count === 1 ? "" : "s"}` : "Update packages";
    q("#aptNotices").innerHTML = noticesHTML(d);
    const log = q("#aptLog"), stick = log && log.scrollHeight - log.scrollTop - log.clientHeight < 30;
    const jh = jobHTML(d), jb = q("#aptJob");
    if (jb.dataset.sig !== jh) {
      jb.dataset.sig = jh; const had = document.activeElement && document.activeElement.id; jb.innerHTML = jh;
      if (had === "aptLogBtn" && q("#aptLogBtn")) q("#aptLogBtn").focus();
    }
    const nl = q("#aptLog"); if (nl && (stick || !log)) nl.scrollTop = nl.scrollHeight;
    const had = c.querySelector(".sy-search input") === document.activeElement;
    q("#aptTable").innerHTML = tableHTML(d);
    q("#aptBar").hidden = !d.count;
    if (had) c.querySelector(".sy-search input").focus();
    q("#aptLast").textContent = d.last_refresh ? `Lists refreshed ${fmt.agoTs(d.last_refresh)}` : "";
    ui.setStamp(c.stampEl, d.t);
    bus.emit("apt", d);
  }
  function schedule() {
    clearTimeout(st.timer);
    if (P.current() !== "updates") return;
    st.timer = setTimeout(() => load(), busy(st.data) || Date.now() < st.fastUntil ? 2000 : 120000);
  }
  async function load(fresh) {
    if (st.loading) return;
    st.loading = true;
    try {
      const d = await S.getJSON(`${API}?log=1${fresh ? "&fresh=1" : ""}`);
      const prev = st.data || {}, was = (x) => x && x.state === "running";
      st.data = d; paint();
      if (was(prev.job) && !was(d.job)) S.toast(d.job.state === "done" ? "System packages upgraded" : "The upgrade ended: " + (d.job.message || d.job.state));
      else if (was(prev.refresh) && !was(d.refresh)) S.toast(d.refresh.message || "Package lists refreshed");
    } catch (e) {
      if (!st.data) q("#aptTable").innerHTML = `<div class="sy-empty"><b>Couldn't load the system packages</b>${esc(e.message)}</div>`;
    } finally { st.loading = false; schedule(); }
  }
  async function post(body, btn) {
    if (btn) btn.disabled = true;
    try {
      const d = await S.postJSON(API, body);
      st.data = d; paint();
      if (d.ok) st.fastUntil = Date.now() + 20000;          // the job's state file may lag a moment behind
      S.toast(d.message || (d.ok ? "Started" : "Couldn't start it"));
    } catch (e) { S.toast(e.message || "Couldn't reach the panel"); if (btn) btn.disabled = false; }
    schedule();
  }
  async function refreshList(btn) {
    const ok = await S.confirm({ title: "Refresh the package lists?", confirm: "Refresh",
      html: `<p>Runs <code>apt-get update</code> on the server as root: it downloads the newest package lists from your repositories. Nothing is installed or changed.</p><p>It usually takes under a minute; up to a few on a slow mirror.</p>` });
    if (ok) post({ action: "refresh" }, btn);
  }
  async function upgrade(btn) {
    const d = st.data; if (!d || !d.count) return;
    const n = d.count, names = d.packages.slice(0, 10).map((p) => p.name);
    const ok = await S.confirm({ title: `Upgrade ${n} system package${n === 1 ? "" : "s"}?`, confirm: `Upgrade ${n} package${n === 1 ? "" : "s"}`,
      html: `<p>Runs <code>apt-get upgrade</code> on the server as its own job: it installs the new versions, <b>never removes a package</b> and keeps your edited config files.</p>`
        + `<p class="apt-dlg-list"><span class="sy-mono">${esc(names.join(", "))}</span>${n > names.length ? ` and ${n - names.length} more` : ""}${d.security ? ` · ${d.security} security update${d.security === 1 ? "" : "s"}` : ""}</p>`
        + `<p>Services may restart while it runs (usually a few minutes). Restarts and other upgrades wait until it's done; you can follow its output here.</p>` });
    if (ok) { st.logOpen = true; post({ action: "upgrade", count: n }, btn); }
  }
  function mount() {
    if (st.card) return;
    const c = ui.card({ id: "aptCard", span: 12, icon: "download", tone: "amber", title: "System packages",
      subtitle: "Updates waiting for the server's own packages (APT)",
      info: "Debian or Ubuntu packages with a newer version in your repositories. Update runs apt-get upgrade: it never removes packages and never does a release upgrade. Apps installed by swizzin update on the app updates card above.",
      tools: `<span class="apt-head" id="aptHead"></span>`
        + `<button type="button" class="sy-btn" id="aptRefresh">${icon("refresh", 15)}<span>Refresh list</span></button>`
        + `<button type="button" class="sy-btn go" id="aptUpgrade" disabled>${icon("download", 15)}<span>Update packages</span></button>` });
    c.body.innerHTML = `<div class="apt-notices" id="aptNotices"></div><div id="aptJob"></div>
      <div class="sy-bar" id="aptBar" hidden><label class="sy-search">${icon("search", 15)}<span class="sr">Search packages</span><input type="search" placeholder="Search packages" autocomplete="off"></label>
        <button type="button" class="sy-switch" role="switch" id="aptSec" aria-checked="false"><i aria-hidden="true"></i><span>Security only</span></button><span class="grow"></span><span class="sy-note" id="aptLast"></span></div>
      <div id="aptTable"><div class="sy-skel"></div><div class="sy-skel"></div><div class="sy-skel"></div></div>`;
    const anchor = document.getElementById("updCard"), grid = document.getElementById("grid");
    if (anchor && anchor.parentElement === grid) {
      c.dataset.section = "updates"; c.classList.toggle("off-section", P.current() !== "updates"); anchor.after(c);
    } else { const box = document.getElementById("page-updates"); if (!box) return; box.appendChild(c); }
    st.card = c;
    q("#aptRefresh").addEventListener("click", (e) => refreshList(e.currentTarget));
    q("#aptUpgrade").addEventListener("click", (e) => upgrade(e.currentTarget));
    q(".sy-search input").addEventListener("input", (e) => { st.q = e.target.value; st.page = 0; paint(); });
    q("#aptSec").addEventListener("click", (e) => { st.sec = !st.sec; e.currentTarget.setAttribute("aria-checked", String(st.sec)); st.page = 0; paint(); });
    c.addEventListener("click", (e) => {
      const pg = e.target.closest("[data-apg]");
      if (pg) { st.page += +pg.dataset.apg; paint(); const nb = q(`[data-apg="${pg.dataset.apg}"]`); if (nb && !nb.disabled) nb.focus(); return; }
      if (e.target.closest("#aptLogBtn")) { st.logOpen = q("#aptLogBtn").getAttribute("aria-expanded") !== "true"; q("#aptJob").dataset.sig = ""; paint(); return; }
      if (e.target.closest("#aptReboot") && S.power) S.power.ask("reboot");
    });
  }
  bus.on("boot", mount);
  P.onShow("updates", () => { mount(); load(); });
  P.onHide("updates", () => clearTimeout(st.timer));
  bus.on("refresh", () => { if (P.current() === "updates") load(true); });
  bus.on("apt-check", () => { mount(); load(true); });
})();
