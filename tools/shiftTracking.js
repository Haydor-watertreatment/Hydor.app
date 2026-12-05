// shiftTracking.js — app-layer bridge that binds native shift tracking to attendance punches.
// Bundled into www/ by sync-web.mjs; the website repo never sees this file.
//
// Design (agreed with the owner): tracking starts the moment the employee punches
// SHIFT CHECK-IN, runs as an honest persistent notification for the whole shift, and
// stops the moment they punch SHIFT CHECK-OUT. No background tracking outside a shift.
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  var Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;
  if (Cap.getPlatform && Cap.getPlatform() !== "android" && Cap.getPlatform() !== "ios") return;
  var H = Cap.Plugins.HydorShift;
  if (!H) return;

  function log(m) { try { console.log("[hydor-shift] " + m); } catch (e) {} }

  function apiBase() {
    if (window.HYDOR_API_BASE) return window.HYDOR_API_BASE;
    try { return localStorage.getItem("hydor.apiBase") || ""; } catch (e) { return ""; }
  }

  function sessionInfo() {
    try {
      var api = window.HydorAPI || {};
      var user = (api.session && api.session().user) || {};
      return {
        token: (api.accessToken && api.accessToken()) || "",
        employeeId: String(user.id || user.employeeId || ""),
        employeeName: String(user.name || user.userName || user.fullName || ""),
      };
    } catch (e) { return { token: "", employeeId: "", employeeName: "" }; }
  }

  function arm() {
    var i = sessionInfo();
    H.startShift({
      apiBase: apiBase(),
      employeeId: i.employeeId,
      employeeName: i.employeeName,
      token: i.token,
    }).then(function (r) {
      if (r && r.needsBackgroundPermission) {
        // One honest ask: allow location "all the time" so tracking survives the app being
        // closed during the shift. If refused, tracking still works while the app is open.
        H.requestBgPermission().then(function (g) {
          log("background permission " + (g && g.granted ? "granted" : "refused"));
          if (g && g.granted) H.startShift({}); // stored params are reused
        }).catch(function () {});
      }
    }).catch(function (e) { log("start failed: " + (e && e.message)); });
  }

  function disarm() {
    H.stopShift().catch(function () {});
  }

  // Wrap Hydor.logAttendance: punch check-in arms tracking, punch check-out disarms it.
  // The website file itself is never modified — this wrapper lives only in the app bundle.
  var tries = 0;
  var timer = setInterval(function () {
    if (window.Hydor && typeof window.Hydor.logAttendance === "function") {
      clearInterval(timer);
      var orig = window.Hydor.logAttendance;
      var wrapped = function (row) {
        try {
          if (row && row.type === "checkin") arm();
          else if (row && row.type === "checkout") disarm();
        } catch (e) {}
        return orig.apply(this, arguments);
      };
      wrapped.__shiftHooked = true;
      window.Hydor.logAttendance = wrapped;
      log("logAttendance hooked");
    } else if (++tries > 150) clearInterval(timer);
  }, 200);

  // Re-arm after an app restart / process reclaim: if a shift was open, the native side
  // still has active=true and its stored params; an empty startShift reuses them.
  H.isActive().then(function (r) {
    if (r && r.active) { log("open shift detected on boot — re-arming tracking"); arm(); }
  }).catch(function () {});
})();
