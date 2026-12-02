/* Diagnostics, Logs tab: a viewer for the logs the panel's user can read — the panel's own warnings, the system
   packages upgrade, APT history, dpkg, failed panel logins and each app upgrade's output. Follow mode asks every
   2 s for what was added (by offset, so nothing is read twice); a filter narrows the lines. From /api/logs
   (core/logs.py: logs are asked for by name only, never by path). #/diagnostics/logs/<name> opens one, and so does
   the old #/logs/<name> (an alias). The tab itself is drawn by page-diagnostics.js. */
(() => {
  "use strict";
  const S = window.SWZ, { esc, fmt, icon, ui, store } = S, P = S.pages;
  if (!S.admin) return;
  const API = S.url("api/logs");
  const MAX_LINES = 5000;
  const st = { el: null, list: null, cur: store.get("logs.cur", "panel"), lines: [], offset: null, timer: 0, follow: store.get("logs.follow", "1") === "1",
    wrap: store.get("logs.wrap", "0") === "1", tail: +store.get("logs.tail", "500") || 500, filter: "", meta: null, seq: 0 };
  const q = (sel) => st.el && st.el.querySelector(sel);

  function listHTML() {
    const groups = {};
    (st.list || []).forEach((l) => { (groups[l.group] = groups[l.group] || []).push(l); });
    return Object.keys(groups).map((g) => `<div class="lg-grp"><h3>${esc(g)}</h3><ul role="list">${groups[g].map((l) => {
      const sub = !l.exists ? "not created yet" : !l.readable ? "not readable" : l.size != null ? `${fmt.bytes(l.size)} · ${fmt.agoTs(l.mtime)}` : "in memory";
      return `<li><button type="button" class="lg-item${l.name === st.cur ? " on" : ""}" data-log="${esc(l.name)}" aria-current="${l.name === st.cur}"${!l.exists ? ' data-missing="1"' : ""}>`
        + `<span class="lg-t">${esc(l.title)}</span><small>${esc(sub)}</small></button></li>`;
    }).join("")}</ul></div>`).join("");
  }
  function selectHTML() {
    const groups = {};
    (st.list || []).forEach((l) => { (groups[l.group] = groups[l.group] || []).push(l); });
    return Object.keys(groups).map((g) => `<optgroup label="${esc(g)}">${groups[g].map((l) => `<option value="${esc(l.name)}"${l.name === st.cur ? " selected" : ""}>${esc(l.title)}${l.exists ? "" : " (not created yet)"}</option>`).join("")}</optgroup>`).join("");
  }
  const cls = (ln) => (/\b(ERROR|CRITICAL|Traceback|failed|Failed|FAILED)\b|^E: |^Err:/.test(ln) ? "err" : /\b(WARNING|warning|Warn)\b|^W: /.test(ln) ? "wrn" : "");
  function linesHTML() {
    const f = st.filter.trim().toLowerCase();
    const shown = f ? st.lines.filter((l) => l.toLowerCase().includes(f)) : st.lines;
    if (!shown.length) return null;
    const re = f ? new RegExp(esc(f).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi") : null;
    return shown.map((l) => {
      let h = esc(l);
      if (re) h = h.replace(re, (m) => `<mark>${m}</mark>`);
      const c = cls(l);
      return `<span class="ln${c ? " " + c : ""}">${h || " "}</span>`;
    }).join("");
  }
  function paintLines(stickBottom) {
    const box = q("#lgOut"); if (!box) return;
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    const h = linesHTML();
    if (h == null) {
      const m = st.meta;
      box.innerHTML = `<span class="lg-empty">${esc(m && m.error ? m.error : st.filter ? "No line matches the filter." : m && m.name === "panel" ? "No warnings or errors since the panel started." : "This log is empty.")}</span>`;
    } else box.innerHTML = h;
    if (stickBottom || atEnd) box.scrollTop = box.scrollHeight;
    const m = st.meta || {};
    const bits = [];
    if (st.filter) bits.push(`${(h || "").split('class="ln').length - 1} of ${st.lines.length} lines match`);
    else bits.push(`${st.lines.length} line${st.lines.length === 1 ? "" : "s"}`);
    if (m.size != null) bits.push(fmt.bytes(m.size));
    if (m.mtime) bits.push(`changed ${fmt.agoTs(m.mtime)}`);
    if (m.truncated) bits.push("the start was cut (256 KiB at most)");
    if (st.follow && !m.error) bits.push("following");
    q("#lgMeta").textContent = bits.join(" · ");
  }
  function paintHead() {
    const l = (st.list || []).find((x) => x.name === st.cur);
    q("#lgTitle").textContent = l ? l.title : st.cur;
    q("#lgInfo").innerHTML = l ? ui.info(l.info, l.title) : "";
    q("#lgSide").innerHTML = listHTML();
    q("#lgPick").innerHTML = selectHTML();
    q("#lgFollow").setAttribute("aria-checked", String(st.follow));
    q("#lgWrap").setAttribute("aria-checked", String(st.wrap));
    q("#lgOut").classList.toggle("wrap", st.wrap);
    q("#lgTail").value = String(st.tail);
  }

  async function loadList() {
    try { st.list = (await S.getJSON(API)).logs; } catch (e) { st.list = st.list || []; }
    if (st.list.length && !st.list.some((l) => l.name === st.cur)) st.cur = st.list[0].name;
    paintHead();
  }
  async function read(reset) {
    clearTimeout(st.timer);
    const seq = ++st.seq, name = st.cur;
    const off = reset || st.offset == null ? "" : `&offset=${st.offset}`;
    try {
      const d = await S.getJSON(`${API}?name=${encodeURIComponent(name)}&tail=${st.tail}${off}`);
      if (seq !== st.seq || name !== st.cur) return;
      st.meta = d;
      if (d.error) { st.lines = []; st.offset = null; }
      else if (d.reset || reset) { st.lines = d.lines.slice(); st.offset = d.offset; }
      else { st.lines = st.lines.concat(d.lines).slice(-MAX_LINES); st.offset = d.offset; }
      paintLines(reset);
    } catch (e) {
      if (seq !== st.seq) return;
      st.meta = { error: e.status === 404 ? "This log isn't offered." : "Couldn't read the log: " + e.message };
      st.lines = []; paintLines(true);
    }
    if (st.follow && P.tabNow("diagnostics") === "logs") st.timer = setTimeout(() => read(false), document.hidden ? 10000 : 2000);
  }
  function open(name, push) {
    if (!name) return;
    st.cur = name; store.set("logs.cur", name); st.offset = null; st.lines = []; st.meta = null;
    paintHead(); q("#lgOut").innerHTML = `<span class="lg-empty">Loading…</span>`;
    const want = "#/diagnostics/logs/" + encodeURIComponent(name);
    if (push && P.tabNow("diagnostics") === "logs" && location.hash !== want) history.replaceState(null, "", want);
    read(true);
  }

  function render(el) {
    st.el = el;
    const card = ui.card({ id: "lgCard", span: 12, icon: "logs", tone: "blue", title: "Logs", subtitle: "What the panel's own user can read on the server",
      info: "The panel runs as its own user (swizzin), so it shows only logs that user may read: its own, the package logs and the output of upgrades started from the panel. Nothing here needs root.",
      tools: `<button type="button" class="sy-ib" id="lgReload" aria-label="Reload the list and this log" title="Reload">${icon("refresh", 16)}</button>` });
    card.body.innerHTML = `<div class="lg-wrap">
        <nav class="lg-side" id="lgSide" aria-label="Logs"></nav>
        <div class="lg-main">
          <div class="lg-bar">
            <label class="lg-pick"><span class="sr">Log</span><select class="sy-sel" id="lgPick"></select></label>
            <h3 class="lg-title"><span id="lgTitle"></span><span id="lgInfo"></span></h3>
            <span class="grow"></span>
            <label class="sy-search lg-filter">${icon("search", 15)}<span class="sr">Filter lines</span><input type="search" id="lgFilter" placeholder="Filter lines" autocomplete="off"></label>
            <label class="lg-tail"><span class="sr">Lines to show</span><select class="sy-sel" id="lgTail">${[100, 200, 500, 1000, 2000].map((n) => `<option value="${n}">Last ${n}</option>`).join("")}</select></label>
            <button type="button" class="sy-switch" role="switch" id="lgFollow" aria-checked="${st.follow}"><i aria-hidden="true"></i><span>Follow</span></button>
            <button type="button" class="sy-switch" role="switch" id="lgWrap" aria-checked="${st.wrap}"><i aria-hidden="true"></i><span>Wrap</span></button>
            <button type="button" class="sy-ib" id="lgCopy" aria-label="Copy the lines shown" title="Copy the lines shown">${icon("copy", 15)}</button>
            <button type="button" class="sy-ib" id="lgSave" aria-label="Save the lines shown as a file" title="Save the lines shown as a file">${icon("download", 15)}</button>
            <button type="button" class="sy-ib" id="lgEnd" aria-label="Jump to the newest line" title="Jump to the newest line">${icon("chevron", 15)}</button>
          </div>
          <pre class="sy-log lg-out" id="lgOut" tabindex="0" aria-label="Log lines" aria-live="off"><span class="lg-empty">Loading…</span></pre>
          <p class="sy-note lg-meta" id="lgMeta"></p>
        </div></div>`;
    el.appendChild(card);
    q("#lgSide").addEventListener("click", (e) => { const b = e.target.closest("[data-log]"); if (b) open(b.dataset.log, true); });
    q("#lgPick").addEventListener("change", (e) => open(e.target.value, true));
    q("#lgTail").addEventListener("change", (e) => { st.tail = +e.target.value; store.set("logs.tail", String(st.tail)); read(true); });
    q("#lgFollow").addEventListener("click", () => { st.follow = !st.follow; store.set("logs.follow", st.follow ? "1" : "0"); paintHead(); if (st.follow) read(false); else { clearTimeout(st.timer); paintLines(); } });
    q("#lgWrap").addEventListener("click", () => { st.wrap = !st.wrap; store.set("logs.wrap", st.wrap ? "1" : "0"); paintHead(); });
    q("#lgFilter").addEventListener("input", (e) => { st.filter = e.target.value; paintLines(); });
    q("#lgEnd").addEventListener("click", () => { const b = q("#lgOut"); b.scrollTop = b.scrollHeight; });
    q("#lgReload").addEventListener("click", async () => { await loadList(); read(true); });
    q("#lgCopy").addEventListener("click", async () => {
      const ok = S.copyText ? await S.copyText(q("#lgOut").textContent) : false;
      S.toast(ok ? "Lines copied" : "Couldn't copy: select the text instead");
    });
    q("#lgSave").addEventListener("click", () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([st.lines.join("\n") + "\n"], { type: "text/plain" }));
      a.download = `${st.cur}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "")}.log`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });
  }

  P.tab("diagnostics", {
    id: "logs", title: "Logs", order: 40, icon: "logs", hint: "the panel's own log, the package logs and every upgrade's output, live",
    render,
    async onShow(el, arg) {
      if (arg) st.cur = arg;
      await loadList();
      open(st.cur, false);
    },
    onHide() { clearTimeout(st.timer); st.seq++; },
    commands: () => [{ label: "Logs: system packages upgrade", run() { S.go("diagnostics", { arg: "logs/apt-upgrade" }); }, hint: "apt-get upgrade output" },
      { label: "Logs: panel", run() { S.go("diagnostics", { arg: "logs/panel" }); }, hint: "the panel's warnings and errors" }],
  });
})();
