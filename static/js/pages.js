/* The pages without a script of their own (their cards are in templates/index.html, drawn by glass.js), and the
   old addresses. The System Dashboard is: Overview, CPU & Memory, Storage, Hardware, Network, Fail2Ban, Updates,
   Users, Diagnostics; each of the others registers in its page-*.js. Old addresses keep working: an alias opens
   the page that took the old one's place, at the right tab or section, and whatever followed the old address is
   passed on (#/logs/apt-upgrade opens Diagnostics, Logs, apt-upgrade). */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages;
  if (S.admin) {
    // Applications (#/services) is the App Dashboard (page-apps.js); Storage registers in page-storage.js
    P.register({ id: "updates", group: "system", order: 80, icon: "download", title: "Updates",
      subtitle: "App updates waiting, apps held at their version, and everything that changed." });
    P.alias("cpu", "performance");
    P.alias("telemetry", "performance");          // Telemetry History: CPU and memory here, disk I/O on Storage, network on Network
    P.alias("raid", "storage/raid");              // Software RAID: a section of Storage
    P.alias("thermals", "hardware/temperatures"); // Thermals: a section of Hardware
    P.alias("netperf", "network/speed");          // Network Performance: the Speed tests tab
    P.alias("logs", "diagnostics/logs");
    P.alias("system", "diagnostics/inventory");   // System Inventory
    P.alias("inventory", "diagnostics/inventory");
    P.alias("sources", "diagnostics/sources");    // "a collector is late" in Needs attention
  } else {
    // a shared server's other users: their apps and, with quotas, their disk
    P.register({ id: "services", admin: false, group: "apps", order: 20, icon: "apps", title: "Apps",
      subtitle: "Open your apps, and start, stop or restart them." });
    if (S.quota) P.register({ id: "storage", admin: false, group: "apps", order: 30, icon: "disk", title: "Storage",
      subtitle: "How much of your disk quota is in use." });
  }
})();
