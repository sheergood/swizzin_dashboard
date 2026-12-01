/* Restart and power off (no page of its own): SWZ.power.ask("reboot" | "poweroff") asks, with the server's
   host name typed to confirm, then POST /api/power (swizzin's panel-power, shutdown +1). A pending restart or
   power-off, also one scheduled from a shell, shows a banner on every page with its time and Cancel, polled
   from GET /api/power: every minute, every 5 s while one is pending. When the time comes the banner says the
   server is going down and the page reloads once the panel answers again. */
(() => {
  "use strict";
  const S = window.SWZ, { esc, fmt, icon, bus } = S;
  if (!S.admin) return;
  const API = S.url("api/power");
  const st = { data: null, timer: 0, banner: null, down: 0, tick: 0 };
  const WORD = { reboot: "Restart", poweroff: "Power-off" };

  function banner() {
    if (st.banner) return st.banner;
    const head = document.getElementById("pageHead");
    if (!head) return null;
    const b = document.createElement("div");
    b.className = "pw-banner glass";
    b.id = "pwBanner";
    b.setAttribute("role", "status");
    b.hidden = true;
    head.after(b);
    b.addEventListener("click", (e) => { if (e.target.closest("[data-pw-cancel]")) cancel(e.target.closest("button")); });
    st.banner = b;
    return b;
  }
  const clock = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  function paint() {
    const b = banner(), d = st.data; if (!b) return;
    if (!d || !d.pending) { b.hidden = true; b.innerHTML = ""; clearInterval(st.tick); st.tick = 0; return; }
    const off = d.pending === "poweroff", left = d.at ? d.at - Date.now() / 1000 : null;
    b.classList.toggle("off", off);
    const going = st.down || (left != null && left <= 0);
    const what = off ? "Power-off" : "Restart";
    const html = going
      ? `${icon(off ? "alert" : "refresh", 20)}<div class="grow"><b>${off ? "The server is powering off" : "The server is restarting"}</b>`
        + `<small>${off ? "It stays off until it's started again from your host's control panel." : "This page reconnects by itself when the panel answers again."}</small></div>`
      : `${icon("alert", 20)}<div class="grow"><b>${what} scheduled at ${esc(d.at ? clock(d.at) : "in about a minute")}</b>`
        + `<small>${left != null ? `In ${esc(fmt.dur(Math.max(0, left)))}. ` : ""}Every app stops${off ? " and the server stays off until it's started again" : " and starts again after a minute or two"}. Logged-in users see a warning.</small></div>`
        + `<button type="button" class="sy-btn" data-pw-cancel>${icon("back", 15)}<span>Cancel ${off ? "power-off" : "restart"}</span></button>`;
    if (b.dataset.sig !== html) { b.dataset.sig = html; b.innerHTML = html; }
    b.hidden = false;
    if (!st.tick) st.tick = setInterval(paint, 1000);
  }
  function schedule() {
    clearTimeout(st.timer);
    const pending = st.data && st.data.pending;
    st.timer = setTimeout(load, st.down ? 5000 : pending ? 5000 : 60000);
  }
  async function load() {
    if (document.hidden && !(st.data && st.data.pending)) { schedule(); return; }
    try {
      const d = await S.getJSON(API);
      if (st.down) { location.reload(); return; }       // it's back after the restart
      st.data = d;
    } catch (e) {
      // the panel stopped answering right when a restart was due: the server is going down
      if (st.data && st.data.pending && st.data.at && Date.now() / 1000 > st.data.at - 5) st.down = Date.now();
    }
    paint(); schedule();
    bus.emit("power", st.data);
  }
  async function cancel(btn) {
    if (btn) btn.disabled = true;
    try {
      const d = await S.postJSON(API, { action: "cancel" });
      st.data = d; S.toast(d.message || "Cancelled");
    } catch (e) { S.toast(e.message || "Couldn't cancel"); if (e.data) st.data = e.data; }
    paint(); schedule();
    bus.emit("power", st.data);
  }

  // ask: the host name is typed to confirm; refused while an upgrade runs (the helper says so)
  async function ask(action) {
    let d;
    try { d = await S.getJSON(API + "?fresh=1"); } catch (e) { S.toast("Couldn't reach the panel: " + e.message); return false; }
    st.data = d; paint();
    if (d.pending) { S.toast(`A ${WORD[d.pending].toLowerCase()} is already scheduled; cancel it first`); return false; }
    if (!d.supported) { S.toast(d.message || "Run box update on the server to enable this"); return false; }
    const off = action === "poweroff", host = d.hostname || S.hostName || "";
    const apt = (bus.last("apt") || {}).data;
    const busy = apt && apt.job && apt.job.state === "running";
    const ok = await S.confirm({
      title: off ? "Shut down the server?" : "Restart the server?",
      html: `<p>${off ? "The server powers off" : "The server restarts"} <b>in 1 minute</b>. Until then you can cancel from the banner at the top of the panel.</p>`
        + `<ul class="pw-dlg-list"><li>Every app stops: streams, downloads and uploads are cut off.</li>`
        + (off ? `<li>It stays off until it's started again from your host's control panel or by hand.</li>` : `<li>Apps that start at boot come back after a minute or two.</li>`)
        + `<li>Anyone logged in on the server sees a warning naming you.</li></ul>`
        + (busy ? `<p><b>A system package upgrade is running.</b> The server refuses to ${off ? "power off" : "restart"} until it has finished.</p>` : ""),
      confirm: off ? "Shut down in 1 minute" : "Restart in 1 minute", danger: true, typeToConfirm: host,
    });
    if (!ok) return false;
    try {
      const r = await S.postJSON(API, { action, confirm: host });
      st.data = r; S.toast(r.message || "Scheduled");
    } catch (e) {
      S.toast(e.message || "Couldn't schedule it");
      if (e.data && "pending" in e.data) st.data = e.data;
    }
    paint(); schedule();
    bus.emit("power", st.data);
    return true;
  }

  S.power = { ask, cancel: () => cancel(null), refresh: load, last: () => st.data };
  bus.on("boot", () => { banner(); load(); });
  bus.on("refresh", load);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
})();
