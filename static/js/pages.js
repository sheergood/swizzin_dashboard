/* The pages whose cards live in templates/index.html (drawn by glass.js). Each is registered like any other
   page; its cards say which pages they're on with data-section. Pages with their own script register there
   (page-overview.js, page-performance.js, page-telemetry.js, …). Addresses never change: #/storage stays. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages;
  if (S.admin) {
    P.register({ id: "services", group: "apps", order: 10, icon: "apps", title: "Applications",
      subtitle: "Your apps: start, stop and restart them, their last 24 hours, and the download queue." });
    P.register({ id: "storage", group: "system", order: 40, icon: "disk", title: "Storage & RAID",
      subtitle: "Filesystems, how fast they fill, what's using them, arrays, and each drive's health." });
    P.register({ id: "thermals", group: "system", order: 50, icon: "thermo", title: "Thermals",
      subtitle: "Every temperature sensor the server has, now and over the last month." });
    P.register({ id: "network", group: "system", order: 60, icon: "network", title: "Network",
      subtitle: "Live throughput, data transferred by day and month, and the line's speed." });
    P.register({ id: "security", group: "system", order: 70, icon: "shield", title: "Fail2Ban Protection",
      subtitle: "fail2ban: who's being blocked from logging in, and from where." });
    P.register({ id: "updates", group: "system", order: 80, icon: "download", title: "Updates",
      subtitle: "App updates waiting, apps held at their version, and everything that changed." });
    P.register({ id: "system", group: "system", order: 90, icon: "server", title: "System Inventory",
      subtitle: "What this server is and runs: its hardware, software versions and background collectors." });
    P.alias("fail2ban", "security");
    P.alias("cpu", "performance");
    P.alias("inventory", "system");
  } else {
    // a shared server's other users: their apps and, with quotas, their disk
    P.register({ id: "services", admin: false, group: "apps", order: 20, icon: "apps", title: "Apps",
      subtitle: "Open your apps, and start, stop or restart them." });
    if (S.quota) P.register({ id: "storage", admin: false, group: "apps", order: 30, icon: "disk", title: "Storage",
      subtitle: "How much of your disk quota is in use." });
  }
})();
