/* Diagnostics, Inventory tab (#/diagnostics/inventory; #/system and #/inventory are aliases): what the server is
   and runs, in one list, each version once. At the top the server's identity from glass.js (host name, when it
   started, the panel's and swizzin's release: renderInventory), then the operating system, the kernel and the
   version of each core program (nginx, PHP, Python, sqlite3, fail2ban, vnStat, smartmontools, FFmpeg, Mono / .NET,
   Docker, Redis, rclone, …) or "Not installed", from /api/inventory (core/inventory.py: each program asked for its
   version without root, kept 10 minutes). The board, BIOS and firmware are on Hardware; each app's version in
   Application Control and on Updates. The tab itself is drawn by page-diagnostics.js. */
(() => {
  "use strict";
  const S = window.SWZ, { esc, icon, ui, bus } = S, P = S.pages;
  if (!S.admin) return;
  const API = S.url("api/inventory");
  const st = { card: null, data: null, loading: false, missing: S.store.get("inv.missing", "1") === "1" };

  function paint() {
    const d = st.data, c = st.card; if (!d || !c) return;
    const items = d.items || [], have = items.filter((i) => i.installed), none = items.filter((i) => !i.installed);
    const row = (i) => [i.label, i.installed ? (i.version ? `<b class="sy-mono">${esc(i.version)}</b>` : `<span class="muted" title="${esc(i.path || "")}">installed, version not reported</span>`)
      : `<span class="muted">Not installed</span>`, i.info + (i.path ? ` (${i.path})` : "")];
    c.body.querySelector("#invOs").innerHTML = ui.kv([
      ["OS", `<b>${esc(d.os || "–")}</b>`],
      ["Kernel", `<span class="sy-mono">${esc(d.kernel || "–")}</span>${d.arch ? ` <span class="muted">${esc(d.arch)}</span>` : ""}`],
    ]);
    c.body.querySelector("#invList").innerHTML = ui.kv(have.map(row).concat(st.missing ? none.map(row) : []));
    const t = c.querySelector("#invMissing");
    t.setAttribute("aria-checked", String(st.missing));
    c.body.querySelector("#invNote").textContent = `${have.length} of ${items.length} found · asked in ${d.took} s · kept 10 minutes`;
    ui.setStamp(c.stampEl, d.t);
    meta();
  }
  function meta() {
    if (P.tabNow("diagnostics") !== "inventory") return;
    P.setMeta("diagnostics", st.data ? `Versions checked ${S.fmt.agoTs(st.data.t)} · kept 10 minutes` : "Checking the versions…");
  }
  async function load(fresh) {
    if (st.loading || !st.card) return;
    st.loading = true;
    const b = st.card.querySelector("#invRefresh");
    b.classList.add("spin"); b.disabled = true;
    try { st.data = await S.getJSON(API + (fresh ? "?fresh=1" : "")); paint(); }
    catch (e) { if (!st.data) st.card.body.querySelector("#invList").innerHTML = `<div class="sy-empty"><b>Couldn't read the software list</b>${esc(e.message)}</div>`; else S.toast("Couldn't refresh: " + e.message); }
    finally { st.loading = false; b.classList.remove("spin"); b.disabled = false; }
  }
  function render(el) {
    const c = ui.card({ id: "invCard", span: 12, icon: "layers", tone: "teal", title: "Inventory", subtitle: "What this server is and what it runs",
      info: "Each program is asked for its version the way it answers without root, with a 3-second limit. Not installed: it isn't on the server's PATH.",
      tools: `<a class="pill pop-mini" href="#/hardware">Hardware →</a><button type="button" class="sy-ib" id="invRefresh" aria-label="Check the versions again" title="Check the versions again">${icon("refresh", 16)}</button>` });
    c.body.innerHTML = `<div class="specs inv" id="inventory"><div class="empty">Loading…</div></div>
      <div class="sub-head"><span>Software</span></div>
      <div id="invOs"></div><div class="inv-sw" id="invList"><div class="sy-skel"></div><div class="sy-skel"></div><div class="sy-skel"></div></div>
      <div class="inv-foot"><span class="sy-note" id="invNote"></span><button type="button" class="sy-switch" role="switch" id="invMissing" aria-checked="${st.missing}"><i aria-hidden="true"></i><span>Show not installed</span></button></div>`;
    el.appendChild(c);
    st.card = c;
    c.querySelector("#invRefresh").addEventListener("click", () => load(true));
    c.querySelector("#invMissing").addEventListener("click", () => { st.missing = !st.missing; S.store.set("inv.missing", st.missing ? "1" : "0"); paint(); });
  }
  bus.on("refresh", () => { if (P.tabNow("diagnostics") === "inventory") load(true); });
  P.tab("diagnostics", {
    id: "inventory", title: "Inventory", order: 20, icon: "server", hint: "what the server is and runs: every version, once",
    render,
    onShow() {
      if (S.renderInventory) S.renderInventory();
      meta();
      if (!st.data || Date.now() / 1000 - st.data.t > 600) load();
    },
  });
})();
