/* CPU & Memory (System Dashboard): the live tiles, per-core load, memory right now and the processes from
   templates/index.html (glass.js), with the CPU and memory history charts above them (SWZ.telemetry, chart.js:
   the toolbar goes from 5 minutes to 30 days, pauses, steps back and forward, zooms, goes full screen and saves a
   CSV). They start at the last 15 minutes so they read as live. Disk I/O history is on Storage, network on Network. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages;
  if (!S.admin) return;
  const panels = [];
  P.register({
    id: "performance", group: "system", order: 20, icon: "cpu", title: "CPU & Memory",
    subtitle: "Processor and memory and the programs using them: live, and from the last minutes to the last month.",
    render(el) {
      panels.push(S.telemetry.panel("cpu", { id: "pf-cpu", span: 7, range: "15m", subtitle: "Usage breakdown and load, live" }));
      panels.push(S.telemetry.panel("mem", { id: "pf-mem", span: 5, range: "15m", subtitle: "Used, cache and swap, live" }));
      panels.forEach((p) => el.appendChild(p.card));
    },
    onShow() { panels.forEach((p) => p.start()); },
    onHide() { panels.forEach((p) => p.stop()); },
    // Ctrl+K: both history charts at once ("CPU & memory history: last 7 days")
    commands: () => S.METRIC_RANGES.map(([k, , name]) => ({ group: "History", label: `CPU & memory history: last ${name}`, hint: "CPU & Memory",
      run: () => { S.go("performance"); panels.forEach((p) => { const b = p.card.querySelector(`[data-r="${k}"]`); if (b) b.click(); }); } })),
  });
})();
