/* swizzin panel core — shared helpers, the page registry and the event bus. Loaded first; every other
   script reads window.SWZ. No dependencies, no build step. See static/js/README.md for the conventions. */
(() => {
  "use strict";
  const S = (window.SWZ = window.SWZ || {});
  const root = document.documentElement;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const css = (v) => getComputedStyle(root).getPropertyValue(v).trim();
  const reduceQ = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  // "reduce motion" (the system setting) or the menu's Ambient motion switch
  const calm = () => root.dataset.motion === "off" || reduceQ.matches;
  // CSS zoom on very large screens (glass.css): pointer maths divide by it
  const zoom = () => root.currentCSSZoom || parseFloat(getComputedStyle(root).zoom) || 1;

  /* ------------------------------------------------------------ storage (per browser, may be unavailable) */
  const store = {
    get(k, d) { try { const v = localStorage.getItem("swz." + k); return v == null ? d : v; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem("swz." + k, v); } catch (_) { /* private window, blocked storage */ } },
  };

  /* ------------------------------------------------------------ formatting */
  const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];       // binary units, as vnstat and the torrent clients
  const fmt = {
    bytes(n, dp = 1) {
      if (n == null || isNaN(n)) return "–";
      let i = 0; n = Number(n);
      while (Math.abs(n) >= 1024 && i < UNITS.length - 1) { n /= 1024; i++; }
      return (i === 0 ? n.toFixed(0) : n.toFixed(Math.abs(n) >= 100 ? 0 : dp)) + " " + UNITS[i];
    },
    rate: (n, dp) => (n == null || isNaN(n) ? "–" : fmt.bytes(n, dp) + "/s"),
    // bits per second in network units (decimal, the way links and speed tests are quoted)
    bits(n) {
      if (n == null || isNaN(n)) return "–";
      const b = n * 8;
      return b >= 1e9 ? (b / 1e9).toFixed(2) + " Gbit/s" : b >= 1e6 ? (b / 1e6).toFixed(b >= 1e8 ? 0 : 1) + " Mbit/s" : (b / 1e3).toFixed(0) + " kbit/s";
    },
    pct: (v, dp = 0) => (v == null || isNaN(v) ? "–" : Number(v).toFixed(dp) + "%"),
    num: (v, dp = 0) => (v == null || isNaN(v) ? "–" : Number(v).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp })),
    load: (v) => (v == null || isNaN(v) ? "–" : Number(v).toFixed(2)),
    dur(sec) {
      if (sec == null || isNaN(sec)) return "–";
      sec = Math.max(0, Math.floor(sec));
      const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
      return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m` : `${sec}s`;
    },
    // "now", "12 s ago", "4 min ago", "3 h ago", "2 d ago"
    ago(sec) {
      if (sec == null || isNaN(sec)) return "–";
      sec = Math.max(0, sec);
      return sec < 5 ? "now" : sec < 60 ? Math.round(sec) + " s ago" : sec < 3600 ? Math.round(sec / 60) + " min ago"
        : sec < 172800 ? Math.round(sec / 3600) + " h ago" : Math.round(sec / 86400) + " d ago";
    },
    agoTs: (t) => (t ? fmt.ago(Date.now() / 1000 - t) : "–"),
    // a unix time in the browser's own time zone
    time: (t, opts) => (t ? new Date(t * 1000).toLocaleString([], opts || { hour: "2-digit", minute: "2-digit" }) : "–"),
    mhz: (v) => (v == null ? "–" : v >= 1000 ? (v / 1000).toFixed(2) + " GHz" : Math.round(v) + " MHz"),
    temp: (c) => (c == null ? "–" : Math.round(c) + "°C"),
  };
  const lvl = (v, w, c) => (v == null ? "" : v >= c ? "crit" : v >= w ? "warn" : "good");

  /* ------------------------------------------------------------ requests
     Every request carries X-Requested-With: the server refuses state changes without it (a cross-site
     page can't add it without a CORS preflight). A 401 means the login expired: reload to sign in. */
  const XHR = { "X-Requested-With": "XMLHttpRequest" };
  async function getJSON(url, opt) {
    const r = await fetch(url, Object.assign({ credentials: "same-origin", headers: XHR }, opt || {}));
    if (r.status === 401) { location.reload(); throw new Error("auth"); }
    if (!r.ok) {
      let msg = String(r.status);
      try { const j = await r.json(); if (j && j.error) msg = j.error; } catch (_) { /* not JSON */ }
      const e = new Error(msg); e.status = r.status; throw e;
    }
    return r.json();
  }
  // POST JSON; resolves to the parsed reply, rejects with the server's own error text
  async function postJSON(url, body) {
    const r = await fetch(url, { method: "POST", credentials: "same-origin",
      headers: Object.assign({ "Content-Type": "application/json" }, XHR), body: JSON.stringify(body || {}) });
    if (r.status === 401) { location.reload(); throw new Error("auth"); }
    let j = null;
    try { j = await r.json(); } catch (_) { /* empty or text */ }
    if (!r.ok || (j && j.error)) { const e = new Error((j && (j.error || j.message)) || String(r.status)); e.status = r.status; e.data = j; throw e; }
    return j;
  }
  // a panel URL that respects the URL base the panel is served under (/panel/api/x)
  const url = (path) => (S.root || "/").replace(/\/?$/, "/") + String(path).replace(/^\//, "");

  /* ------------------------------------------------------------ event bus
     glass.js announces what it loads ("live" every 2 s, "system", "storage", "traffic", "health", "speedtest",
     "status", "updates"); pages listen instead of polling the same endpoint again. last(name) has the latest. */
  const subs = {}, lastSeen = {};
  const bus = {
    on(name, fn) { (subs[name] = subs[name] || []).push(fn); return () => { subs[name] = subs[name].filter((f) => f !== fn); }; },
    emit(name, data) {
      lastSeen[name] = { t: Date.now(), data };
      (subs[name] || []).slice().forEach((fn) => { try { fn(data); } catch (e) { console.warn(e); } });
    },
    last: (name) => lastSeen[name] || null,
  };

  /* ------------------------------------------------------------ toast */
  let toastTimer;
  function toast(msg, kind) {
    const t = $("toast"); if (!t) return;
    t.textContent = msg; t.hidden = false; t.dataset.kind = kind || "";
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2800);
  }

  /* ------------------------------------------------------------ tooltip (one element, follows the pointer) */
  const tip = {
    show(html, x, y) {
      const el = $("tip"); if (!el) return;
      el.innerHTML = html; el.hidden = false;
      const r = el.getBoundingClientRect();
      let left = x + 16, top = y + 16;
      if (left + r.width > innerWidth - 8) left = Math.max(8, x - r.width - 16);
      if (top + r.height > innerHeight - 8) top = Math.max(8, y - r.height - 16);
      const z = zoom(); el.style.left = left / z + "px"; el.style.top = top / z + "px";
    },
    // under or over an element (keyboard focus, touch)
    near(html, target) {
      const r = target.getBoundingClientRect();
      tip.show(html, r.left - 8, r.bottom - 8);
    },
    hide() { const el = $("tip"); if (el) el.hidden = true; },
  };

  /* ⓘ explanations: <button class="infob" data-info="What this number means">. Hover, focus or tap shows it.
     ui.info(text) writes the button. */
  let infoOpen = null;
  const infoHTML = (b) => `<div class="t-info">${esc(b.dataset.info)}</div>`;
  document.addEventListener("pointerover", (e) => {
    const b = e.target.closest && e.target.closest("[data-info]");
    if (b && e.pointerType === "mouse") { infoOpen = b; tip.near(infoHTML(b), b); }
  });
  document.addEventListener("pointerout", (e) => {
    const b = e.target.closest && e.target.closest("[data-info]");
    if (b && infoOpen === b && e.pointerType === "mouse") { infoOpen = null; tip.hide(); }
  });
  document.addEventListener("focusin", (e) => { const b = e.target.closest && e.target.closest("[data-info]"); if (b) { infoOpen = b; tip.near(infoHTML(b), b); } });
  document.addEventListener("focusout", (e) => { if (infoOpen && e.target === infoOpen) { infoOpen = null; tip.hide(); } });
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button[data-info]");
    if (!b) { if (infoOpen) { infoOpen = null; tip.hide(); } return; }
    e.preventDefault(); e.stopPropagation();
    if (infoOpen === b) { infoOpen = null; tip.hide(); } else { infoOpen = b; tip.near(infoHTML(b), b); }
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && infoOpen) { infoOpen = null; tip.hide(); } });

  /* ------------------------------------------------------------ icons (24×24 strokes) */
  const ICONS = {
    dashboard: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
    apps: '<path d="M12 3.5l8.5 4.7L12 13 3.5 8.2z"/><path d="M3.5 12.2L12 17l8.5-4.8"/><path d="M3.5 16.2L12 21l8.5-4.8"/>',
    pulse: '<path d="M3 12h4l2.6-6.5 4.8 13 2.6-6.5h4"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 2.5v3M15 2.5v3M9 18.5v3M15 18.5v3M2.5 9h3M2.5 15h3M18.5 9h3M18.5 15h3"/>',
    memory: '<rect x="2.5" y="7" width="19" height="10" rx="2"/><path d="M6.5 10.5v3M10 10.5v3M13.5 10.5v3M17 10.5v3M5 17v2.5M19 17v2.5"/>',
    disk: '<ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6"/><path d="M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
    swap: '<path d="M7 4.5v14M3.8 15.3L7 18.5l3.2-3.2"/><path d="M17 19.5v-14M13.8 8.7L17 5.5l3.2 3.2"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    today: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    thermo: '<path d="M14 14.6V5.2a2 2 0 0 0-4 0v9.4a4 4 0 1 0 4 0z"/><path d="M12 10v6.5"/>',
    network: '<path d="M7.5 19.5V5M4 8.5L7.5 5 11 8.5"/><path d="M16.5 4.5V19M13 15.5l3.5 3.5 3.5-3.5"/>',
    shield: '<path d="M12 3.2l7.5 2.9v5.8c0 4.4-3.2 8.1-7.5 8.9-4.3-.8-7.5-4.5-7.5-8.9V6.1z"/><path d="M8.8 12.2l2.3 2.3 4.2-4.6"/>',
    download: '<path d="M12 4v10.5M7.8 10.6L12 14.8l4.2-4.2"/><path d="M4.5 16.5v2.2c0 .7.6 1.3 1.3 1.3h12.4c.7 0 1.3-.6 1.3-1.3v-2.2"/>',
    server: '<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13" width="17" height="7" rx="2"/><path d="M7.2 7.5h.01M7.2 16.5h.01"/>',
    chart: '<path d="M4 19.5h16"/><path d="M5 15l4.5-5 3.5 3 6-7"/><path d="M15.5 6H19v3.5"/>',
    gauge: '<path d="M4.2 16.5a8.5 8.5 0 1 1 15.6 0"/><path d="M12 13.5l4-4.5"/><circle cx="12" cy="14" r="1.4"/>',
    bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2H4.5z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4.5V11h-6.5"/>',
    copy: '<rect x="8.5" y="3.5" width="11" height="13" rx="2"/><path d="M15.5 20.5H6.5a2 2 0 0 1-2-2V8"/>',
    pause: '<rect x="6.5" y="5" width="3.6" height="14" rx="1"/><rect x="13.9" y="5" width="3.6" height="14" rx="1"/>',
    play: '<path d="M7.5 5.2v13.6L18.5 12z"/>',
    back: '<path d="M14.5 6l-6 6 6 6"/>',
    forward: '<path d="M9.5 6l6 6-6 6"/>',
    zoomin: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l4.5 4.5M7.8 10.5h5.4M10.5 7.8v5.4"/>',
    zoomout: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l4.5 4.5M7.8 10.5h5.4"/>',
    expand: '<path d="M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15"/>',
    collapse: '<path d="M9 4.5V9H4.5M19.5 9H15V4.5M15 19.5V15h4.5M4.5 15H9v4.5"/>',
    chevron: '<path d="M8 10l4 4 4-4"/>',
    pin: '<path d="M9 3.5h6l-1 5 3 3.5H7l3-3.5z"/><path d="M12 12v8.5"/>',
    sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.5 4.5v15"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
    moon: '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>',
    auto: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17A8.5 8.5 0 0 0 12 3.5z" fill="currentColor" stroke="none"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.6h.01"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    alert: '<path d="M12 3.5l9 16H3z"/><path d="M12 10v4.5M12 17.2h.01"/>',
    logs: '<path d="M6.5 3.5h8l3 3v14h-11z"/><path d="M9 10h6M9 13.5h6M9 17h4"/>',
    speed: '<path d="M4.5 17a8 8 0 1 1 15 0"/><path d="M12 13.2l3.6-5.2"/><circle cx="12" cy="13.8" r="1.3"/>',
    layers: '<path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8z"/><path d="M3.5 12.2L12 16.7l8.5-4.5M3.5 16.2L12 20.7l8.5-4.5"/>',
  };
  const icon = (name, size = 18, extra = "") => `<svg class="ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${ICONS[name] || name || ""}</svg>`;

  /* ------------------------------------------------------------ small UI builders */
  const ui = {
    // the ⓘ button; text is plain (escaped here)
    info: (text, label) => `<button type="button" class="infob" data-info="${esc(text)}" aria-label="${esc(label || "What this means")}: ${esc(text)}">${icon("info", 14)}</button>`,
    // "Updated 12 s ago": any element with data-ts (unix seconds) is kept current by the ticker below
    stamp: (t, prefix = "Updated") => `<span class="stamp" data-ts="${t || ""}" data-prefix="${esc(prefix)}">${t ? esc(prefix + " " + fmt.agoTs(t)) : ""}</span>`,
    setStamp(el, t) {
      if (!el) return;
      el.dataset.ts = t || ""; el.textContent = t ? `${el.dataset.prefix || "Updated"} ${fmt.agoTs(t)}` : "";
    },
    /* a standard card: <section class="glass card"> with title, one-line subtitle, ⓘ, a tools slot and
       "Updated x ago". Returns the section; .body is where content goes. */
    card(o) {
      const s = document.createElement("section");
      s.className = "glass card" + (o.cls ? " " + o.cls : "");
      if (o.id) s.id = o.id;
      s.dataset.span = String(o.span || 12);
      const hid = (o.id || "c" + Math.random().toString(36).slice(2, 8)) + "-h";
      s.setAttribute("aria-labelledby", hid);
      s.innerHTML = `<div class="card-head"><div class="ch-main"><h2 id="${hid}">${o.icon ? `<span class="ch-ico tone-${esc(o.tone || "blue")}">${icon(o.icon, 16)}</span>` : ""}<span class="ch-title">${esc(o.title)}</span>${o.info ? ui.info(o.info, o.title) : ""}</h2>`
        + `${o.subtitle != null ? `<p class="muted ch-sub">${esc(o.subtitle)}</p>` : ""}</div>`
        + `<div class="card-tools">${o.tools || ""}${o.stamp === false ? "" : ui.stamp(null)}</div></div><div class="card-body"></div>`;
      s.body = s.querySelector(".card-body");
      s.stampEl = s.querySelector(".stamp");
      s.setSub = (t) => { const p = s.querySelector(".ch-sub"); if (p) p.textContent = t; };
      return s;
    },
    // a key / value list with optional ⓘ per row: [[label, value(html), info?], ...]
    kv: (rows) => `<dl class="kvl">${rows.filter(Boolean).map(([k, v, i]) => `<div><dt>${esc(k)}${i ? ui.info(i, k) : ""}</dt><dd>${v == null || v === "" ? "–" : v}</dd></div>`).join("")}</dl>`,
    empty: (text) => `<div class="empty">${esc(text)}</div>`,
    // a number that counts to its new value (600 ms, easing out) instead of jumping; instant when calm()
    tween(el, to, f) {
      if (!el) return;
      f = f || ((v) => String(Math.round(v)));
      const from = parseFloat(el.dataset.v);
      if (el._tw) cancelAnimationFrame(el._tw);
      if (to == null || isNaN(to)) { el.dataset.v = ""; el.textContent = "–"; return; }
      el.dataset.v = to;
      if (calm() || isNaN(from) || from === to || document.hidden) { el.textContent = f(to); return; }
      const t0 = performance.now();
      const step = (t) => {
        const k = Math.min(1, (t - t0) / 600), e = 1 - Math.pow(1 - k, 3);
        el.textContent = f(from + (to - from) * e);
        el._tw = k < 1 ? requestAnimationFrame(step) : 0;
      };
      el._tw = requestAnimationFrame(step);
    },
  };
  // keep every "Updated x ago" honest without re-rendering cards
  setInterval(() => document.querySelectorAll(".stamp[data-ts]").forEach((el) => {
    const t = +el.dataset.ts; if (t) el.textContent = `${el.dataset.prefix || "Updated"} ${fmt.agoTs(t)}`;
  }), 5000);

  /* ------------------------------------------------------------ confirm dialog
     confirm({title, body, confirm: "Restart", danger: true, typeToConfirm: "myhost"}) -> Promise<boolean>.
     Root actions always ask here first; typeToConfirm makes the user type a word (reboot: the host name).
     html: a body with form fields; read(dialog) -> what to resolve with instead of true (their values). */
  function confirmDlg(o) {
    return new Promise((resolve) => {
      const back = document.createElement("div");
      back.className = "cmdk-back swz-dlg-back";
      const tid = "dlg" + Math.random().toString(36).slice(2, 8);
      back.innerHTML = `<div class="glass upd-dlg swz-dlg" role="alertdialog" aria-modal="true" aria-labelledby="${tid}-t" aria-describedby="${tid}-b">
        <h3 id="${tid}-t">${esc(o.title || "Are you sure?")}</h3><div class="swz-dlg-body" id="${tid}-b">${o.html || esc(o.body || "")}</div>
        ${o.typeToConfirm ? `<label class="swz-dlg-type"><span>Type <b>${esc(o.typeToConfirm)}</b> to confirm</span><input type="text" autocomplete="off" spellcheck="false" autocapitalize="off"></label>` : ""}
        <div class="row"><span class="grow"></span><button class="ghost" type="button" data-a="no">${esc(o.cancel || "Cancel")}</button>
        <button class="go${o.danger ? " danger" : ""}" type="button" data-a="yes">${esc(o.confirm || "Continue")}</button></div></div>`;
      document.body.appendChild(back);
      const prev = document.activeElement, yes = back.querySelector('[data-a="yes"]'), input = back.querySelector(".swz-dlg-type input");
      const check = () => { if (input) yes.disabled = input.value.trim() !== o.typeToConfirm; };
      check();
      const done = (v) => {
        const out = v && o.read ? o.read(back) : v;
        document.removeEventListener("keydown", key, true); back.remove(); if (prev && prev.focus) prev.focus(); resolve(out);
      };
      const key = (e) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
        else if (e.key === "Tab") {                                 // keep focus inside the dialog
          const f = [...back.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]")];
          const i = f.indexOf(document.activeElement);
          if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
          else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
        } else if (e.key === "Enter" && document.activeElement === input && !yes.disabled) { e.preventDefault(); done(true); }
      };
      document.addEventListener("keydown", key, true);
      if (input) input.addEventListener("input", check);
      back.addEventListener("mousedown", (e) => { if (e.target === back) done(false); });
      back.querySelector('[data-a="no"]').addEventListener("click", () => done(false));
      yes.addEventListener("click", () => done(true));
      (input || back.querySelector(".swz-dlg-body input, .swz-dlg-body select") || back.querySelector('[data-a="no"]')).focus();
    });
  }

  /* ------------------------------------------------------------ page registry
     SWZ.pages.register({id, group, title, subtitle, icon, order, render(el), onShow(el, arg), onHide(el), admin,
     nav, commands()}). The shell (shell.js) builds the menu, routes #/<id> and calls the hooks.
     Groups: "home" (the Dashboard), "system" System (what the server is doing), "admin" Administration (keeping
     it up to date, secure and running), "streaming" (Streaming); a group with no page is
     not shown, and a "flat" group's pages are menu items of their own, without the group's heading. admin
     defaults to true: such a page doesn't exist for a shared server's other users. */
  const pages = [], byId = {}, aliases = {}, showHooks = {}, hideHooks = {}, metaText = {}, tabDefs = {};
  const groups = [
    { id: "home", title: "Dashboard", icon: "dashboard", order: 10, flat: true },
    { id: "system", title: "System", icon: "server", order: 20 },
    { id: "admin", title: "Administration", icon: "shield", order: 25 },
    { id: "streaming", title: "Streaming", icon: "play", order: 30, flat: true },
  ];
  const ID = /^[a-z][a-z0-9-]{0,30}$/;
  const registry = {
    register(p) {
      if (!p || !ID.test(p.id || "")) { console.warn("SWZ.pages.register: bad id", p && p.id); return null; }
      if (p.admin !== false && !S.admin) return null;
      if (byId[p.id]) { console.warn("SWZ.pages.register: duplicate id", p.id); return null; }
      const e = Object.assign({ group: "system", order: 100, icon: "dashboard", subtitle: "", nav: true }, p);
      pages.push(e); byId[e.id] = e;
      if (registry.booted) bus.emit("pages-changed", e);
      return e;
    },
    group(g) {
      const have = groups.find((x) => x.id === g.id);
      if (have) Object.assign(have, g); else groups.push(Object.assign({ order: 50, icon: "dashboard" }, g));
    },
    /* an old address that opens another page, optionally at a tab or section: alias("netperf", "network/speed").
       Whatever followed the old address is kept after it: #/logs/apt-upgrade -> #/diagnostics/logs/apt-upgrade */
    alias(from, to) { aliases[from] = to; },
    // "id" or "id/arg" (an alias, or a page with its tab / section) -> { id, arg } of a registered page, or null
    target(addr, arg) {
      const [head, ...rest] = String(addr || "").split("/"), more = [rest.join("/"), arg].filter(Boolean).join("/");
      if (byId[head]) return { id: head, arg: more || null };
      const to = aliases[head];
      if (!to) return null;
      const [tid, ...targ] = to.split("/");
      return byId[tid] ? { id: tid, arg: [targ.join("/"), more].filter(Boolean).join("/") || null } : null;
    },
    resolve: (id) => { const t = registry.target(id); return t ? t.id : null; },
    get: (id) => byId[id] || null,
    list() {
      const go = (g) => (groups.find((x) => x.id === g) || { order: 99 }).order;
      return pages.slice().sort((a, b) => go(a.group) - go(b.group) || a.order - b.order || a.title.localeCompare(b.title));
    },
    groups() {
      return groups.slice().sort((a, b) => a.order - b.order)
        .map((g) => Object.assign({}, g, { pages: registry.list().filter((p) => p.group === g.id && p.nav !== false) }))
        .filter((g) => g.pages.length);
    },
    groupOf: (id) => groups.find((g) => byId[id] && g.id === byId[id].group) || null,
    title: (id) => { const r = registry.resolve(id); return r ? byId[r].title : id; },
    // the words on a link to an address: the page's title, or "Applications" for Application Control's tab (the
    // Dashboard's card), so Needs attention, the Alerts bell and Ctrl+K name the same place the same way
    linkTitle(addr) {
      const t = registry.target(addr); if (!t) return String(addr || "");
      return t.id === "dashboard" && String(t.arg || "").split("/")[0] === "applications" ? "Applications" : byId[t.id].title;
    },
    /* tabs of a tabbed page (Network, Diagnostics): any script may add one, the page draws them with tabbed()
       SWZ.pages.tab("network", {id, title, order, render(el), onShow(el, arg), onHide(el), commands()}) */
    tab(pageId, t) {
      if (!t || !ID.test(t.id || "")) { console.warn("SWZ.pages.tab: bad id", t && t.id); return; }
      (tabDefs[pageId] = tabDefs[pageId] || []).push(Object.assign({ order: 100 }, t));
    },
    tabs: (pageId) => (tabDefs[pageId] || []).slice().sort((a, b) => a.order - b.order),
    current: () => registry.cur || null,
    // legacy cards (glass.js) hook into a page opening / closing without registering it
    onShow(id, fn) { (showHooks[id] = showHooks[id] || []).push(fn); },
    onHide(id, fn) { (hideHooks[id] = hideHooks[id] || []).push(fn); },
    _hooks: (id, hide) => (hide ? hideHooks : showHooks)[id] || [],
    // the line under the page title (freshness, data source); text, not HTML
    setMeta(id, text) { metaText[id] = text; bus.emit("page-meta", id); },
    meta: (id) => metaText[id] || "",
    cur: null, booted: false,
  };

  /* ------------------------------------------------------------ tabbed pages
     A page made of tabs: P.register(Object.assign({ id: "network", ... }, P.tabbed("network", { label }))).
     The tabs come from P.tab(). #/network/<tab>[/<more>] opens a tab (its onShow gets <more>); without one the
     tab used last in this browser opens and the address says which. A tablist (arrow keys, Home, End) above
     panels that are 12-column grids like the page. A tab is drawn the first time it opens; its onHide runs
     when another tab or another page takes over. P.tabNow(page) is the open tab while that page is shown. */
  const tabCur = {};
  registry.tabNow = (pageId) => (registry.cur === pageId ? tabCur[pageId] || null : null);
  registry.tabbed = (pageId, o) => {
    o = o || {};
    const T = { bar: null, list: [], panels: {}, live: null };
    const key = "tab." + pageId;
    const btn = (id) => T.bar.querySelector(`[data-tab="${id}"]`);
    function hideLive() {
      const t = T.list.find((x) => x.id === T.live);
      T.live = null;
      if (t && t.onHide) { try { t.onHide(T.panels[t.id]); } catch (e) { console.warn(e); } }
    }
    // open a tab (an unknown id opens the first); arg goes to its onShow; user: picked here, so the address follows
    function select(id, arg, user) {
      const t = T.list.find((x) => x.id === id) || T.list[0]; if (!t) return;
      if (T.live && T.live !== t.id) hideLive();
      const prev = tabCur[pageId];
      if (prev && prev !== t.id && T.panels[prev]) T.panels[prev].hidden = true;
      tabCur[pageId] = t.id; store.set(key, t.id);
      T.list.forEach((x) => { const b = btn(x.id), on = x.id === t.id; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; });
      const el = T.panels[t.id];
      el.hidden = false;
      if (prev !== t.id) registry.setMeta(pageId, "");
      if (!el.dataset.rendered) {
        el.dataset.rendered = "1";
        try { if (t.render) t.render(el); } catch (e) {
          console.error(e);
          el.innerHTML = `<section class="glass card" data-span="12"><p class="muted">This tab couldn't be drawn (${esc(e.message)}). The rest of the panel still works.</p></section>`;
        }
      }
      if (T.live !== t.id || arg != null) { T.live = t.id; if (t.onShow) { try { t.onShow(el, arg); } catch (e) { console.warn(e); } } }
      if (registry.cur === pageId) {
        const want = `#/${pageId}/${t.id}`;
        if (user) history.replaceState(null, "", want);
        else if (!location.hash.startsWith(want)) history.replaceState(null, "", want + (arg ? "/" + arg.split("/").map(encodeURIComponent).join("/") : ""));
      }
      if (user && S.rise) S.rise([...el.children]);
      bus.emit("tab", { page: pageId, tab: t.id });
    }
    return {
      render(el) {
        T.list = registry.tabs(pageId);
        T.bar = document.createElement("div");
        T.bar.className = "page-tabs"; T.bar.dataset.span = "12";
        T.bar.innerHTML = `<div class="seg glass page-tabs-seg" role="tablist" aria-label="${esc(o.label || registry.title(pageId))}">${T.list.map((t) =>
          `<button type="button" role="tab" id="tab-${pageId}-${t.id}" data-tab="${t.id}" aria-controls="tp-${pageId}-${t.id}" aria-selected="false" tabindex="-1">${t.icon ? icon(t.icon, 15) : ""}<span>${esc(t.title)}</span></button>`).join("")}</div>`;
        el.appendChild(T.bar);
        T.list.forEach((t) => {
          const p = document.createElement("div");
          p.className = "tab-panel"; p.id = `tp-${pageId}-${t.id}`; p.hidden = true;
          p.setAttribute("role", "tabpanel"); p.setAttribute("aria-labelledby", `tab-${pageId}-${t.id}`); p.dataset.tab = t.id;
          p._reveal = () => select(t.id, null, true);           // the shell opens the tab before scrolling to a card in it
          el.appendChild(p); T.panels[t.id] = p;
        });
        const seg = T.bar.firstElementChild;
        seg.addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b && b.dataset.tab !== tabCur[pageId]) select(b.dataset.tab, null, true); });
        seg.addEventListener("keydown", (e) => {
          const ids = T.list.map((t) => t.id), i = ids.indexOf(tabCur[pageId]), n = ids.length;
          const j = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
          if (j < 0) return;
          e.preventDefault(); select(ids[j], null, true); btn(ids[j]).focus();
        });
      },
      onShow(el, arg) {
        const [first, ...rest] = String(arg || "").split("/"), has = T.list.some((t) => t.id === first);
        const last = tabCur[pageId] || store.get(key, o.first || "");
        select(has ? first : last, has ? rest.join("/") || null : null, false);
      },
      onHide() { hideLive(); },
      // Ctrl+K: "Go to Network: Speed tests" and each tab's own commands
      commands: () => (T.list.length ? T.list : registry.tabs(pageId)).reduce((out, t) => {
        out.push({ group: "Pages", label: `Go to ${registry.title(pageId)}: ${t.title}`, hint: t.hint || "", run: () => S.go(pageId, { arg: t.id }) });
        if (t.commands) { try { t.commands().forEach((c) => out.push(c)); } catch (e) { console.warn(e); } }
        return out;
      }, []),
    };
  };

  // nav badges: a count next to a page in the menu ("3" updates); level "warn" / "crit" colours it
  const badges = {};
  const nav = {
    badge(id, n, label, level) { badges[id] = { n: n || 0, label: label || "", level: level || "" }; bus.emit("nav-badge", id); },
    badges: () => badges,
  };

  Object.assign(S, { $, esc, css, calm, zoom, store, fmt, lvl, getJSON, postJSON, url, bus, toast, tip, icon, ICONS, ui,
    confirm: confirmDlg, pages: registry, nav, reduceQ });
  // go() and refresh() are set by shell.js and glass.js; until then they're harmless
  S.go = S.go || ((id) => { location.hash = "#/" + id; });
  S.refresh = S.refresh || (() => bus.emit("refresh"));
})();
