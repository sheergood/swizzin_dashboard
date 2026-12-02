/* swizzin panel shell — the navigation (icon rail + grouped menus), the router (#/<page>), the page header,
   the Alerts bell and the theme switch. Pages come from the registry (SWZ.pages.register, core.js); this
   file never needs editing to add one. Boots once every script has registered (DOMContentLoaded). */
(() => {
  "use strict";
  const S = window.SWZ, { $, esc, fmt, store, icon, bus } = S, P = S.pages;
  const html = document.documentElement;
  const grid = $("grid");
  const containers = {};
  let firstId = null;

  /* ------------------------------------------------------------ navigation
     Desktop: a slim rail of sections (Pages, Apps) and, next to it, the menu column with the pages: the
     Dashboard, the System and Administration groups, Streaming. The column can be unpinned: then only the rail stays,
     and a rail button opens the menu over the page. Phones: both slide in as a drawer from the hamburger.
     Group open/closed and the pin are remembered in this browser. */
  const RAIL = [{ id: "pages", title: "Pages", icon: "dashboard" }, { id: "apps", title: "Apps", icon: "apps" }];
  let railCur = "pages";
  const wide = () => !matchMedia("(max-width: 900px)").matches;
  const pinned = () => store.get("navpin", store.get("side", "full") === "mini" ? "0" : "1") === "1";

  function applyNav() {
    html.dataset.nav = pinned() ? "pinned" : "rail";
    const b = $("navPin");
    if (b) {
      const p = pinned();
      b.setAttribute("aria-pressed", String(p));
      b.title = p ? "Hide the menu (keep the icon rail)" : "Keep the menu open";
      b.setAttribute("aria-label", b.title);
    }
  }
  function setFlyout(open) {
    html.dataset.flyout = open ? "open" : "closed";
    document.querySelectorAll(".rail-btn[data-rail]").forEach((b) => b.setAttribute("aria-expanded", String(open && b.dataset.rail === railCur)));
  }
  function setDrawer(open) {
    html.dataset.drawer = open ? "open" : "closed";
    $("sideBackdrop").hidden = !open;
    const b = $("sideOpen"); if (b) b.setAttribute("aria-expanded", String(open));
    if (open) { const a = document.querySelector('#navPages [aria-current="page"]') || document.querySelector("#navcol a, #navcol button"); if (a) a.focus({ preventScroll: true }); }
  }
  function showRail(id) {
    railCur = id;
    document.querySelectorAll(".rail-btn[data-rail]").forEach((b) => {
      const on = b.dataset.rail === id;
      b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on));
    });
    $("navPages").hidden = id !== "pages"; $("sideApps").hidden = id !== "apps";
    $("navTitle").textContent = (RAIL.find((r) => r.id === id) || RAIL[0]).title;
    requestAnimationFrame(() => movePill(true));
  }
  function buildRail() {
    const apps = (S.apps || []).filter((p) => p.url);
    const items = RAIL.filter((r) => r.id !== "apps" || apps.length);
    $("railItems").innerHTML = items.map((r) => `<button type="button" class="rail-btn" data-rail="${r.id}" aria-pressed="false" aria-controls="navcol" title="${esc(r.title)}" aria-label="${esc(r.title)}">${icon(r.icon, 20)}<i class="rail-dot" hidden></i><span class="rail-label">${esc(r.title)}</span></button>`).join("");
    $("railItems").addEventListener("click", (e) => {
      const b = e.target.closest("[data-rail]"); if (!b) return;
      if (!wide() || pinned()) { showRail(b.dataset.rail); return; }
      const open = html.dataset.flyout === "open" && railCur === b.dataset.rail;
      showRail(b.dataset.rail); setFlyout(!open);
    });
    // installed apps, opened in a new tab (glass.js keeps the running / stopped dot current)
    const list = $("sideApps");
    list.innerHTML = `<ul class="ng-list">` + apps.slice().sort((a, b) => a.pretty_name.localeCompare(b.pretty_name)).map((p) =>
      `<li><a class="side-item" href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(p.pretty_name)}" data-app="${esc(p.name)}">`
      + `<span class="side-ico" data-letter="${esc((p.pretty_name || "?")[0])}"><img src="${esc(S.iconBase + encodeURIComponent(p.img))}.png" alt="" decoding="async"><i class="side-dot"></i></span>`
      + `<span class="side-label">${esc(p.pretty_name)}</span></a></li>`).join("") + `</ul>`;
    $("navPin").addEventListener("click", () => { store.set("navpin", pinned() ? "0" : "1"); setFlyout(false); applyNav(); setTimeout(() => movePill(true), 320); });
    $("sideOpen").addEventListener("click", () => setDrawer(html.dataset.drawer !== "open"));
    $("sideBackdrop").addEventListener("click", () => setDrawer(false));
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (html.dataset.drawer === "open") { setDrawer(false); $("sideOpen").focus(); }
      if (html.dataset.flyout === "open") { setFlyout(false); const b = document.querySelector(`.rail-btn[data-rail="${railCur}"]`); if (b) b.focus(); }
    });
    document.addEventListener("click", (e) => {
      if (html.dataset.flyout === "open" && !e.target.closest("#side")) setFlyout(false);
    });
    applyNav();
  }

  // the page menu, generated from the registry: a group with a heading that opens and closes, or a flat group's
  // pages as items of their own (the Dashboard, Streaming)
  const groupOpen = (g) => store.get("ng." + g, "1") === "1";
  function buildMenu() {
    const box = $("navPages"), b = S.nav.badges();
    const item = (p) => `<li><a class="side-item side-sec" href="#/${p.id}" data-sec="${p.id}" title="${esc(p.title)}">`
      + `<span class="side-ico">${icon(p.icon, 17)}<i class="side-badge" hidden></i></span><span class="side-label">${esc(p.title)}</span><span class="side-count" hidden></span></a></li>`;
    box.innerHTML = `<span class="side-pill" id="sidePill" aria-hidden="true"></span>` + P.groups().map((g) => {
      if (g.flat) return `<div class="ng ng-flat" data-g="${g.id}"><ul class="ng-list" role="list" aria-label="${esc(g.title)}">${g.pages.map(item).join("")}</ul></div>`;
      const open = groupOpen(g.id);
      return `<div class="ng${open ? "" : " shut"}" data-g="${g.id}"><button type="button" class="ng-head" aria-expanded="${open}" aria-controls="ng-${g.id}">`
        + `<span class="ng-ico">${icon(g.icon, 15)}</span><span class="ng-title">${esc(g.title)}</span><span class="ng-dot" hidden></span>${icon("chevron", 15, ' class="ng-chev"')}</button>`
        + `<ul class="ng-list" id="ng-${g.id}" role="list">${g.pages.map(item).join("")}</ul></div>`;
    }).join("");
    Object.keys(b).forEach(paintBadge);
    markCurrent();
  }
  $("navPages") && $("navPages").addEventListener("click", (e) => {
    const h = e.target.closest(".ng-head"); if (!h) return;
    const g = h.parentElement, open = h.getAttribute("aria-expanded") !== "true";
    h.setAttribute("aria-expanded", String(open)); g.classList.toggle("shut", !open);
    store.set("ng." + g.dataset.g, open ? "1" : "0");
    movePill(true);
  });
  function paintBadge(id) {
    const a = document.querySelector(`#navPages [data-sec="${id}"]`), x = S.nav.badges()[id]; if (!a || !x) return;
    const c = a.querySelector(".side-count"), dot = a.querySelector(".side-badge");
    c.hidden = dot.hidden = !x.n; c.textContent = x.n || "";
    c.className = "side-count" + (x.level ? " " + x.level : ""); dot.className = "side-badge" + (x.level ? " " + x.level : "");
    a.title = P.title(id) + (x.n ? ` · ${x.label}` : "");
    a.setAttribute("aria-label", P.title(id) + (x.n ? `, ${x.label}` : ""));
    // a closed group and the rail show a dot when something inside needs a look
    document.querySelectorAll("#navPages .ng").forEach((g) => {
      const lv = [...g.querySelectorAll(".side-count:not([hidden])")].map((e) => e.classList.contains("crit") ? 2 : e.classList.contains("warn") ? 1 : 0);
      const d = g.querySelector(".ng-dot"), m = lv.length ? Math.max(...lv) : -1;
      if (!d) return;
      d.hidden = m < 0; d.className = "ng-dot" + (m === 2 ? " crit" : m === 1 ? " warn" : "");
    });
    const all = Object.values(S.nav.badges()), rd = document.querySelector('.rail-btn[data-rail="pages"] .rail-dot');
    if (rd) { const m = all.some((v) => v.n && v.level === "crit") ? "crit" : all.some((v) => v.n && v.level === "warn") ? "warn" : ""; rd.hidden = !m; rd.className = "rail-dot " + m; }
  }
  bus.on("nav-badge", paintBadge);

  function markCurrent() {
    document.querySelectorAll("#navPages .side-sec").forEach((a) => {
      if (a.dataset.sec === P.cur) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    document.querySelectorAll("#navPages .ng").forEach((g) => g.classList.toggle("has-cur", !!g.querySelector('[aria-current="page"]')));
    movePill();
  }
  // the glass highlight slides to the current page; hidden while its group is closed
  function movePill(instant) {
    const pill = $("sidePill"), a = document.querySelector('#navPages [aria-current="page"]');
    if (!pill) return;
    if (!a || !a.offsetParent || a.closest(".ng.shut")) { pill.classList.remove("on"); return; }
    const first = !pill.classList.contains("on");
    if (first || instant) pill.style.transition = "none";
    const box = $("navPages").getBoundingClientRect(), r = a.getBoundingClientRect(), z = S.zoom();
    pill.style.transform = `translateY(${(r.top - box.top) / z}px)`; pill.style.height = r.height / z + "px";
    pill.classList.add("on");
    if (first || instant) { void pill.offsetWidth; pill.style.transition = ""; }
  }

  /* ------------------------------------------------------------ router
     #/<page> opens a page (#/<page>/<detail> passes the detail to its onShow). Old or unknown addresses are
     replaced, so Back never returns to them. Every page has its own container in the grid; the cards in the
     template (data-section="dashboard network") are shown on the pages they list. */
  const EMPTY = {
    performance: "Nothing to show yet.",
  };
  // an address for a page and its detail: each part of the detail encoded on its own, so "speed/run" stays readable
  const addr = (id, arg) => "#/" + id + (arg ? "/" + String(arg).split("/").map(encodeURIComponent).join("/") : "");
  // #/<page>[/<detail>]; an old address (an alias, maybe with its own tab or section) gives the page it moved to
  function parseHash() {
    const m = /^#\/([a-z][a-z0-9-]*)(?:\/(.*))?$/.exec(location.hash || "");
    if (!m) return null;
    let arg = null;
    try { arg = m[2] ? decodeURIComponent(m[2]) : null; } catch (_) { arg = null; }
    const t = P.target(m[1], arg);
    return t ? { id: t.id, arg: t.arg, canonical: t.id === m[1] } : null;
  }
  function container(p) {
    if (containers[p.id]) return containers[p.id];
    let el = grid.querySelector(`[data-page-slot="${p.id}"]`);
    if (!el) { el = document.createElement("div"); grid.appendChild(el); }
    el.classList.add("page-body"); el.dataset.section = p.id; el.id = el.id || "page-" + p.id;
    containers[p.id] = el;
    return el;
  }
  const inSec = (el, id) => (el.dataset.section || "").split(" ").includes(id);
  function shownFor(id) {
    const out = [];
    grid.querySelectorAll(":scope > [data-section]").forEach((el) => {
      if (!inSec(el, id) || el.hidden) return;
      if (el.classList.contains("page-body")) el.querySelectorAll(":scope > *:not([hidden])").forEach((c) => out.push(c));
      else out.push(el);
    });
    return out;
  }
  function checkEmpty() {
    const box = $("secEmpty"); if (!box || !P.cur) return;
    const any = shownFor(P.cur).length > 0;
    box.hidden = any;
    if (!any) $("secEmptyText").textContent = P.booted && S.settled ? EMPTY[P.cur] || "Nothing to show here yet." : "Loading…";
  }
  // cards rise into place (fade, 14 px, a little blur), one after another
  function rise(list) {
    if (S.calm()) return;
    list.forEach((el) => el.classList.remove("rise"));
    void grid.offsetWidth;
    list.forEach((el, i) => { el.style.setProperty("--i", Math.min(i, 9)); el.classList.add("rise"); });
  }
  document.addEventListener("animationend", (e) => { if (e.animationName === "rise") e.target.classList.remove("rise"); });
  S.rise = rise;

  function setTitle() {
    const host = S.hostName || "";
    if (!host) return;
    document.title = (P.cur && P.cur !== firstId ? P.title(P.cur) + " · " : "") + host + " · swizzin";
  }
  bus.on("system", (sys) => { S.hostName = sys && sys.hostname; setTitle(); });

  function paintHeader() {
    const p = P.get(P.cur); if (!p) return;
    const g = P.groupOf(p.id);
    $("phKicker").textContent = g && !g.flat ? g.title : "";
    $("phTitle").textContent = p.title;
    $("phDesc").textContent = p.subtitle || "";
    paintMeta();
  }
  // the line under the title: when the live numbers last arrived, then what the page says about its data
  function paintMeta() {
    const el = $("phMeta"); if (!el) return;
    const live = bus.last("live"), parts = [];
    if (S.admin) parts.push(live ? `Updated ${fmt.ago((Date.now() - live.t) / 1000)}` : "Connecting…");
    const m = P.meta(P.cur); if (m) parts.push(m);
    el.textContent = parts.join(" · ");
  }
  bus.on("page-meta", (id) => { if (id === P.cur) paintMeta(); });
  let metaAt = 0;
  bus.on("live", () => { if (Date.now() - metaAt > 4000) { metaAt = Date.now(); paintMeta(); } });
  setInterval(paintMeta, 5000);

  function show(id, opt) {
    opt = opt || {};
    const p = P.get(id) || P.get(firstId); if (!p) return;
    const prev = P.cur, changed = prev !== p.id;
    if (changed && prev) {
      const q = P.get(prev), el = containers[prev];
      if (q && q.onHide) { try { q.onHide(el); } catch (e) { console.warn(e); } }
      P._hooks(prev, true).forEach((fn) => { try { fn(); } catch (e) { console.warn(e); } });
    }
    P.cur = p.id; html.dataset.sec = p.id;
    const el = container(p);
    if (p.render && !el.dataset.rendered) {
      el.dataset.rendered = "1";
      try { p.render(el); } catch (e) {
        console.error(e);
        el.innerHTML = `<section class="glass card" data-span="12"><p class="muted">This page couldn't be drawn (${esc(e.message)}). The rest of the panel still works.</p></section>`;
      }
    }
    grid.querySelectorAll(":scope > [data-section]").forEach((x) => {
      const on = inSec(x, p.id);
      x.classList.toggle("off-section", !on);
      if (!on) x.querySelectorAll(".rise").forEach((r) => r.classList.remove("rise"));
      if (!on) x.classList.remove("rise");
    });
    paintHeader(); markCurrent(); setTitle(); checkEmpty();
    if (changed) {
      bus.emit("page", { id: p.id, prev });
      S.tip.hide();
      window.scrollTo(0, 0);
      if (opt.animate !== false) rise([$("pageHead")].concat(shownFor(p.id)));
      if (p.onShow) { try { p.onShow(el, opt.arg || null); } catch (e) { console.warn(e); } }
      P._hooks(p.id).forEach((fn) => { try { fn(opt.arg || null); } catch (e) { console.warn(e); } });
    } else if (opt.arg != null && p.onShow) { try { p.onShow(el, opt.arg); } catch (e) { console.warn(e); } }
    if (opt.target) {
      const t = opt.target, tab = t.closest && t.closest(".tab-panel");
      if (tab && tab.hidden && tab._reveal) tab._reveal();     // a card on a tab that isn't open: open that tab first
      requestAnimationFrame(() => { t.scrollIntoView({ block: "start", behavior: S.calm() ? "auto" : "smooth" }); t.classList.remove("flash"); void t.offsetWidth; t.classList.add("flash"); });
    } else if (opt.focus) $("phTitle").focus({ preventScroll: true });
  }
  // open a page: a new history entry (Back returns) and keyboard focus on its heading
  // id may be an old address or carry a detail: go("netperf") and go("network/speed") open the same tab
  function go(id, opt) {
    opt = opt || {};
    const t = P.target(id, opt.arg) || { id: firstId, arg: null };
    opt = Object.assign({}, opt, { arg: t.arg });
    const want = addr(t.id, t.arg);
    if (location.hash !== want) history.pushState(null, "", want);
    show(t.id, Object.assign({ focus: true }, opt));
    setDrawer(false); setFlyout(false);
  }
  S.go = go;
  addEventListener("popstate", () => {
    const h = parseHash();
    if (h && !h.canonical) history.replaceState(null, "", addr(h.id, h.arg));
    show(h ? h.id : firstId, { focus: true, arg: h && h.arg });
  });
  addEventListener("hashchange", () => {
    const h = parseHash();
    if (!h || !h.canonical) history.replaceState(null, "", h ? addr(h.id, h.arg) : "#/" + firstId);
    show(h ? h.id : firstId, { focus: true, arg: h && h.arg });
  });
  // links to a page (menu, header, "Open Storage" buttons) open it without a page load; a new tab still works
  document.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="#/"], [data-go]');
    if (!a || e.defaultPrevented || e.button > 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const raw = a.dataset.go || a.getAttribute("href").slice(2);
    let dec = raw;
    try { dec = decodeURIComponent(raw); } catch (_) { /* keep it as written */ }
    e.preventDefault();
    go(dec);
  });
  // a card that appears or goes away on the current page (Plex starts playing, a GPU is found)
  if (window.MutationObserver) new MutationObserver((recs) => {
    let changed = false;
    recs.forEach((r) => {
      const el = r.target;
      if (!el.closest || !el.closest("[data-section]") || (r.oldValue !== null) === el.hidden) return;
      changed = true;
      const sec = el.closest("[data-section]");
      if (!el.hidden && inSec(sec, P.cur) && !sec.classList.contains("off-section") && (el.matches(".card, .tile, .glass"))) rise([el]);
    });
    if (changed) checkEmpty();
  }).observe(grid, { subtree: true, attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });
  if (window.ResizeObserver && $("navPages")) new ResizeObserver(() => movePill(true)).observe($("navPages"));

  /* ------------------------------------------------------------ Alerts bell
     The same list as Needs attention (/api/health, loaded by glass.js): a dot when anything is a problem or
     to watch, and each item opens the page with the details. */
  const LV = { crit: ["Problem", "alert"], warn: ["Watch", "alert"], info: ["Note", "info"] };
  function paintAlerts(h) {
    const btn = $("alertsBtn"); if (!btn) return;
    const items = (h && h.attention) || [], bad = items.filter((i) => i.level === "crit" || i.level === "warn");
    const crit = items.some((i) => i.level === "crit"), dot = btn.querySelector(".bell-dot");
    dot.hidden = !bad.length; dot.className = "bell-dot" + (crit ? " crit" : " warn");
    const label = bad.length ? `Alerts: ${bad.length} need${bad.length === 1 ? "s" : ""} attention` : "Alerts: nothing needs attention";
    btn.setAttribute("aria-label", label); btn.title = label;
    $("alertsHead").innerHTML = `<b>Alerts</b><span class="muted">${h ? `Health ${h.score}/100 · checked ${esc(fmt.agoTs(h.t))}` : "Checking…"}</span>`;
    $("alertsList").innerHTML = items.length ? items.map((i) => {
      const [word, ic] = LV[i.level] || LV.info;
      return `<li class="al ${esc(i.level)}"><span class="al-ico" aria-hidden="true">${icon(ic, 15)}</span><div class="al-main"><b><span class="sr">${word}: </span>${esc(i.title)}</b><p>${esc(i.detail)}</p></div>`
        + `<a class="al-go" href="#/${esc(i.section)}">${esc(P.linkTitle(i.section))} →</a></li>`;
    }).join("") : `<li class="al-none">${icon("check", 16)}<span>Everything the panel checks looks fine.</span></li>`;
  }
  function setAlerts(open) {
    const box = $("alerts"), btn = $("alertsBtn"); if (!box) return;
    box.hidden = !open; btn.setAttribute("aria-expanded", String(open));
    if (open) paintAlerts((bus.last("health") || {}).data);
  }
  if ($("alertsBtn")) {
    $("alertsBtn").addEventListener("click", (e) => { e.stopPropagation(); setAlerts($("alerts").hidden); });
    $("alerts").addEventListener("click", (e) => { if (e.target.closest("a")) setAlerts(false); });
    document.addEventListener("click", (e) => { if (!$("alerts").hidden && !e.target.closest("#alerts")) setAlerts(false); });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !$("alerts").hidden) { setAlerts(false); $("alertsBtn").focus(); }
    });
    bus.on("health", paintAlerts);
    paintAlerts(null);
  }

  /* ------------------------------------------------------------ boot: after every page script registered */
  function boot() {
    if (P.booted) return;
    buildRail(); buildMenu(); showRail("pages");
    const list = P.list(); firstId = list.length ? list.find((p) => p.id === "dashboard") ? "dashboard" : list[0].id : null;
    if (!firstId) return;
    P.booted = true;
    list.forEach(container);             // every page's slot becomes its (hidden) container, even before it opens
    const h = parseHash();
    if (!h && location.hash) history.replaceState(null, "", location.pathname + location.search + "#/" + firstId);
    else if (h && !h.canonical) history.replaceState(null, "", addr(h.id, h.arg));
    show(h ? h.id : firstId, { arg: h && h.arg });
    setTimeout(() => { S.settled = true; checkEmpty(); }, 4000);
    bus.on("pages-changed", () => buildMenu());
    bus.emit("boot");
  }
  S.cmdPages = () => P.list().filter((p) => p.nav !== false);
  S.checkEmpty = checkEmpty;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else setTimeout(boot, 0);
})();
