/* System Inventory: the "Software" card — the operating system, the kernel and the version of each core
   program (nginx, PHP, Python, sqlite3, fail2ban, vnStat, smartmontools, FFmpeg, Mono / .NET, Docker, Redis,
   rclone, …), or "Not installed". From /api/inventory (core/inventory.py: each program asked for its version
   without root, kept 10 minutes). The card sits on the System Inventory page beside the template's Inventory
   card; the page itself is registered in pages.js. */
(() => {
  "use strict";
  const S = window.SWZ, { esc, fmt, icon, ui, bus } = S, P = S.pages;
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
  function mount() {
    if (st.card) return;
    const c = ui.card({ id: "invSwCard", span: 5, icon: "layers", tone: "teal", title: "Software", subtitle: "OS and core software versions",
      info: "Each program is asked for its version the way it answers without root, with a 3-second limit. Not installed: it isn't on the server's PATH.",
      tools: `<button type="button" class="sy-ib" id="invRefresh" aria-label="Check the versions again" title="Check the versions again">${icon("refresh", 16)}</button>` });
    c.dataset.section = "system";
    c.body.innerHTML = `<div id="invOs"></div><div class="inv-sw" id="invList"><div class="sy-skel"></div><div class="sy-skel"></div><div class="sy-skel"></div></div>
      <div class="inv-foot"><span class="sy-note" id="invNote"></span><button type="button" class="sy-switch" role="switch" id="invMissing" aria-checked="${st.missing}"><i aria-hidden="true"></i><span>Show not installed</span></button></div>`;
    // beside the Inventory card when the template has it; otherwise in the page's own container
    const anchor = document.getElementById("invCard"), grid = document.getElementById("grid");
    if (anchor && anchor.parentElement === grid) { c.classList.toggle("off-section", P.current() !== "system"); anchor.after(c); }
    else { const box = document.getElementById("page-system"); if (!box) return; c.removeAttribute("data-section"); box.appendChild(c); }
    st.card = c;
    c.querySelector("#invRefresh").addEventListener("click", () => load(true));
    c.querySelector("#invMissing").addEventListener("click", () => { st.missing = !st.missing; S.store.set("inv.missing", st.missing ? "1" : "0"); paint(); });
  }
  bus.on("boot", mount);
  P.onShow("system", () => { mount(); if (!st.data || Date.now() / 1000 - st.data.t > 600) load(); });
  bus.on("refresh", () => { if (P.current() === "system") load(true); });
})();
