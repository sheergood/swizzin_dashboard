/* Users (System Dashboard): who can sign in to the panel (its htpasswd logins) with their role, when each was
   last seen and, with quotas, their disk use; the server's own people accounts (uid >= 1000); and who used
   the panel lately. From /api/users (core/users.py). Last seen is noted at most once a minute per user and
   holds only the time: no addresses. */
(() => {
  "use strict";
  const S = window.SWZ, { esc, fmt, icon, ui } = S;
  if (!S.admin) return;
  const API = S.url("api/users");
  const PER = 25;
  const st = { el: null, data: null, timer: 0, dq: "", sq: "", dp: 0, sp: 0, loading: false };
  const q = (sel) => st.el && st.el.querySelector(sel);

  const KPI = [
    { id: "dash", label: "Dashboard users", icon: "dashboard", tone: "blue", info: "Logins that can sign in to this panel (the panel's htpasswd file)." },
    { id: "sys", label: "System accounts", icon: "server", tone: "violet", info: "Accounts on the server for people (user id 1000 and up). Service accounts like www-data aren't counted." },
    { id: "admins", label: "Panel admins", icon: "shield", tone: "amber", info: "Logins that see every page and can control the server from the panel. On a shared server only the owner is an admin." },
    { id: "active", label: "Active today", icon: "pulse", tone: "green", info: "Dashboard users seen in the last 24 hours." },
  ];
  function kpiHTML(k) {
    return `<section class="glass kpi tone-${k.tone}" data-span="3" id="us-${k.id}" aria-labelledby="us-${k.id}-l">
      <div class="kpi-top"><span class="kpi-ico" aria-hidden="true">${icon(k.icon, 17)}</span><span class="kpi-label" id="us-${k.id}-l">${esc(k.label)}</span>${ui.info(k.info, k.label)}</div>
      <div class="kpi-val"><b class="kpi-num">–</b></div><div class="kpi-sub us-s1">&nbsp;</div></section>`;
  }
  const seen = (t) => (t ? `<span title="${esc(new Date(t * 1000).toLocaleString())}">${esc(fmt.agoTs(t))}</span>` : `<span class="muted">never</span>`);
  function quotaHTML(qt) {
    if (!qt) return `<span class="muted">no quota</span>`;
    const p = Math.min(100, (qt.used / qt.limit) * 100), lv = S.lvl(p, 85, 95);
    return `<span class="us-q" title="${esc(fmt.bytes(qt.used))} of ${esc(fmt.bytes(qt.limit))} on ${esc(qt.fs)}"><span class="us-qbar ${lv}" aria-hidden="true"><i style="width:${p.toFixed(1)}%"></i></span>`
      + `<span>${esc(fmt.bytes(qt.used, 0))} / ${esc(fmt.bytes(qt.limit, 0))}</span>${qt.over ? ` <span class="sy-tag warn">over</span>` : ""}</span>`;
  }
  function pager(id, page, total) {
    const pages = Math.max(1, Math.ceil(total / PER));
    if (total <= PER) return `<div class="sy-pager"><span>${total} shown</span></div>`;
    return `<div class="sy-pager" data-pager="${id}"><span>${page * PER + 1}–${Math.min(total, (page + 1) * PER)} of ${total}</span>`
      + `<button type="button" class="sy-ib" data-pg="-1" aria-label="Previous page" ${page <= 0 ? "disabled" : ""}>${icon("back", 15)}</button>`
      + `<span>Page ${page + 1} of ${pages}</span>`
      + `<button type="button" class="sy-ib" data-pg="1" aria-label="Next page" ${page >= pages - 1 ? "disabled" : ""}>${icon("forward", 15)}</button></div>`;
  }

  function paint() {
    const d = st.data; if (!d || !st.el) return;
    const c = d.counts || {};
    const set = (id, n, sub) => { const k = q("#us-" + id); if (!k) return; ui.tween(k.querySelector(".kpi-num"), n); k.querySelector(".us-s1").innerHTML = sub || "&nbsp;"; };
    set("dash", c.dashboard, d.shared ? "Shared server" : "Every login is an admin");
    set("sys", c.system, `${c.login || 0} can log in to a shell`);
    set("admins", c.admins, d.admin_user ? `Owner <b>${esc(d.admin_user)}</b>` : "&nbsp;");
    set("active", c.active_24h, `of ${c.dashboard || 0} in the last 24 h`);

    // dashboard users
    const dq = st.dq.trim().toLowerCase(), dl = d.dashboard.filter((u) => !dq || u.name.toLowerCase().includes(dq));
    st.dp = Math.min(st.dp, Math.max(0, Math.ceil(dl.length / PER) - 1));
    const dRows = dl.slice(st.dp * PER, st.dp * PER + PER).map((u) => `<tr><td><b>${esc(u.name)}</b>${u.name === S.user ? ` <span class="sy-tag acc">you</span>` : ""}${u.owner ? ` <span class="sy-tag">owner</span>` : ""}</td>`
      + `<td><span class="sy-tag ${u.role === "admin" ? "good" : ""}">${u.role === "admin" ? "Admin" : "User"}</span></td>`
      + `<td>${seen(u.last_seen)}</td><td>${u.system ? "Yes" : `<span class="muted">No</span>`}</td>${d.quota ? `<td>${quotaHTML(u.quota)}</td>` : ""}</tr>`).join("");
    q("#usDash").innerHTML = d.dashboard.length ? `<div class="sy-tablewrap"><table class="sy-table"><thead><tr><th scope="col">User</th><th scope="col">Role</th>`
      + `<th scope="col">Last seen ${ui.info("A signed-in page or request, noted at most once a minute. Only the time is kept, never the address.", "Last seen")}</th>`
      + `<th scope="col">System account</th>${d.quota ? `<th scope="col">Disk quota</th>` : ""}</tr></thead><tbody>`
      + (dRows || `<tr><td colspan="5" class="muted">No login matches “${esc(st.dq)}”.</td></tr>`) + `</tbody></table></div>` + pager("d", st.dp, dl.length)
      : `<div class="sy-empty"><b>No panel logins found</b>The panel's htpasswd file has no entries it can read.</div>`;

    // recent
    q("#usRecent").innerHTML = d.recent.length ? `<ul class="sy-act-list">${d.recent.map((r) => `<li><span class="sy-dot ${Date.now() / 1000 - r.t < 900 ? "ok" : "off"}" aria-hidden="true"></span>`
      + `<span class="a"><b>${esc(r.name)}</b>${r.name === S.user ? " <small>(you)</small>" : ""}</span><time datetime="${new Date(r.t * 1000).toISOString()}" title="${esc(new Date(r.t * 1000).toLocaleString())}">${esc(fmt.agoTs(r.t))}</time></li>`).join("")}</ul>`
      : `<div class="sy-empty"><b>No one seen yet</b>The panel starts noting sign-ins from now on.</div>`;

    // system accounts
    const sq = st.sq.trim().toLowerCase(), sl = d.system.filter((a) => !sq || (a.name + " " + a.home + " " + a.uid).toLowerCase().includes(sq));
    st.sp = Math.min(st.sp, Math.max(0, Math.ceil(sl.length / PER) - 1));
    const sRows = sl.slice(st.sp * PER, st.sp * PER + PER).map((a) => `<tr><td><b>${esc(a.name)}</b></td><td class="num mono">${a.uid}</td>`
      + `<td class="mono">${esc(a.home)}</td><td class="mono">${esc(a.shell)}</td><td>${a.login ? "Yes" : `<span class="muted">No</span>`}</td>`
      + `<td>${a.panel ? `<span class="sy-tag good">Yes</span>` : `<span class="muted">No</span>`}</td></tr>`).join("");
    q("#usSys").innerHTML = d.system.length ? `<div class="sy-tablewrap"><table class="sy-table"><thead><tr><th scope="col">Account</th><th scope="col" class="num">UID</th>`
      + `<th scope="col">Home</th><th scope="col">Shell</th><th scope="col">Shell login ${ui.info("No when the shell is nologin or false: the account can't log in over SSH.", "Shell login")}</th><th scope="col">Panel login</th></tr></thead><tbody>`
      + (sRows || `<tr><td colspan="6" class="muted">No account matches “${esc(st.sq)}”.</td></tr>`) + `</tbody></table></div>` + pager("s", st.sp, sl.length)
      : `<div class="sy-empty"><b>No people accounts</b>The server has no accounts with a user id of 1000 or more.</div>`;
    ["#usDashCard", "#usRecentCard", "#usSysCard"].forEach((id) => ui.setStamp(q(id).stampEl, d.t));
    S.pages.setMeta("users", `${c.dashboard} dashboard · ${c.system} system${d.quota ? " · quotas on" : ""}`);
  }

  async function load() {
    if (st.loading) return;
    st.loading = true;
    try { st.data = await S.getJSON(API); paint(); }
    catch (e) {
      if (!st.data) ["#usDash", "#usSys", "#usRecent"].forEach((id) => { q(id).innerHTML = `<div class="sy-empty"><b>Couldn't load the users</b>${esc(e.message)}</div>`; });
    } finally { st.loading = false; }
  }

  function render(el) {
    st.el = el;
    el.insertAdjacentHTML("beforeend", KPI.map(kpiHTML).join(""));
    const dash = ui.card({ id: "usDashCard", span: 8, icon: "dashboard", tone: "blue", title: "Dashboard users", subtitle: "Logins for this panel, with role and last activity",
      info: "The panel's logins (its htpasswd file, the same list swizzin's box adduser and chpasswd change). Admins see every page and can control the server.",
      tools: `<label class="sy-search">${icon("search", 15)}<span class="sr">Search dashboard users</span><input type="search" id="usDq" placeholder="Search users" autocomplete="off"></label>` });
    dash.body.innerHTML = `<div id="usDash"><div class="sy-skel"></div><div class="sy-skel"></div><div class="sy-skel"></div></div>`;
    const rec = ui.card({ id: "usRecentCard", span: 4, icon: "pulse", tone: "green", title: "Recent dashboard users", subtitle: "Who used the panel lately",
      info: "Newest first. Green: seen in the last 15 minutes." });
    rec.body.innerHTML = `<div id="usRecent"><div class="sy-skel"></div><div class="sy-skel"></div></div>`;
    const sys = ui.card({ id: "usSysCard", span: 12, icon: "server", tone: "violet", title: "System accounts", subtitle: "People accounts on the server (user id 1000 and up)",
      info: "From /etc/passwd. Each swizzin user has one; Panel login says whether it can also sign in here.",
      tools: `<label class="sy-search">${icon("search", 15)}<span class="sr">Search system accounts</span><input type="search" id="usSq" placeholder="Search accounts" autocomplete="off"></label>` });
    sys.body.innerHTML = `<div id="usSys"><div class="sy-skel"></div><div class="sy-skel"></div></div>
      <p class="sy-note us-note">Last seen is noted when a user opens or uses the panel, at most once a minute, and keeps only the time: no addresses, no browsers.</p>`;
    el.appendChild(dash); el.appendChild(rec); el.appendChild(sys);
    q("#usDq").addEventListener("input", (e) => { st.dq = e.target.value; st.dp = 0; paint(); });
    q("#usSq").addEventListener("input", (e) => { st.sq = e.target.value; st.sp = 0; paint(); });
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-pg]"); if (!b) return;
      const which = b.closest("[data-pager]").dataset.pager;
      if (which === "d") st.dp += +b.dataset.pg; else st.sp += +b.dataset.pg;
      paint();
      const nb = q(`[data-pager="${which}"] [data-pg="${b.dataset.pg}"]`); if (nb && !nb.disabled) nb.focus();
    });
  }

  S.bus.on("refresh", () => { if (S.pages.current() === "users") load(); });
  S.pages.register({
    id: "users", group: "system", order: 86, icon: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.3-6 6.5-6s5.9 2.4 6.5 6"/><circle cx="17" cy="9" r="2.6"/><path d="M16.5 14c2.6.1 4.5 2 5 5"/>',
    title: "Users", subtitle: "Who can sign in to the panel, the server's own accounts, and who used the panel lately.",
    render,
    onShow() { load(); clearInterval(st.timer); st.timer = setInterval(() => { if (!document.hidden) load(); }, 60000); },
    onHide() { clearInterval(st.timer); },
  });
})();
