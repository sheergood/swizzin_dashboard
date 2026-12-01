/* CPU & Memory (System Dashboard): the live tiles, per-core graphs, GPU and processes from templates/index.html
   (glass.js), with CPU and memory history charts above them: the same charts as Telemetry History, starting
   at the last 15 minutes so they read as live. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages;
  if (!S.admin) return;
  const panels = [];
  P.register({
    id: "performance", group: "system", order: 20, icon: "cpu", title: "CPU & Memory",
    subtitle: "Processor, memory, graphics and the programs using them: live, and over time.",
    render(el) {
      panels.push(S.telemetry.panel("cpu", { id: "pf-cpu", span: 7, range: "15m", subtitle: "Usage breakdown and load, live" }));
      panels.push(S.telemetry.panel("mem", { id: "pf-mem", span: 5, range: "15m", subtitle: "Used, cache and swap, live" }));
      panels.forEach((p) => el.appendChild(p.card));
    },
    onShow() { panels.forEach((p) => p.start()); },
    onHide() { panels.forEach((p) => p.stop()); },
  });
})();
