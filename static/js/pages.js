/* The pages without a script of their own (their cards are in templates/index.html, drawn by glass.js), and the
   old addresses. The menu is: the Dashboard (page-dashboard.js, with Application Control from page-apps.js);
   System: CPU & Memory, Storage, Hardware, Network; Administration: Updates, Fail2Ban, Users, Diagnostics;
   Streaming (page-streaming.js). Old addresses keep working: an alias opens the page that took the old one's place, at the
   right tab or section, and whatever followed the old address is passed on (#/logs/apt-upgrade opens
   Diagnostics, Logs, apt-upgrade). */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages;
  // the Overview and the App Dashboard became the Dashboard
  P.alias("overview", "dashboard");
  if (S.admin) {
    P.register({ id: "updates", group: "admin", order: 10, icon: "download", title: "Updates",
      subtitle: "App updates waiting, apps held at their version, and everything that changed." });
    P.alias("apps", "dashboard/applications");        // the App Dashboard: Application Control
    P.alias("applications", "dashboard/applications");
    P.alias("services", "dashboard/applications");    // "an app isn't running" in Needs attention
    P.alias("packages", "dashboard/packages");        // Package Management
    P.alias("media", "dashboard/downloads");          // Media queue
    P.alias("plex", "streaming/now");
    P.alias("watch-history", "streaming/history");
    P.alias("cpu", "performance");
    P.alias("telemetry", "performance");          // Telemetry History: CPU and memory here, disk I/O on Storage, network on Network
    P.alias("raid", "storage/raid");              // Software RAID: a section of Storage
    P.alias("thermals", "hardware/temperatures"); // Thermals: a section of Hardware
    P.alias("netperf", "network/speed");          // Network Performance: the Speed tests tab
    P.alias("logs", "diagnostics/logs");
    P.alias("system", "diagnostics/inventory");   // System Inventory
    P.alias("inventory", "diagnostics/inventory");
    P.alias("sources", "diagnostics/report/sources"); // "a collector is late" in Needs attention: the Data sources card
  } else {
    // a shared server's other users: their Dashboard has their apps and, with quotas, their disk
    ["apps", "applications", "services", "storage"].forEach((a) => P.alias(a, "dashboard"));
  }
})();
