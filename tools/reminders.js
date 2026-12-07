// reminders.js — app-layer local reminders (Capacitor Local Notifications).
// Bundled into www/ by sync-web.mjs; the website repo never sees this file.
//
// Design (agreed with the owner, 2026-12-08):
//   1. Shift-start nudge: if the employee has not punched check-in by the shift start
//      (workStart, per-department via Hydor.deptHoursFor), one notification fires at that
//      time. It is cancelled the moment they punch. Disabled accounts (active===false or
//      deleted) never receive reminders: every reconcile cancels everything.
//   2. Open-visit nudge: a visit left open for 30 minutes gets ONE reminder
//      ("you have an open visit — complete or close it"). Cancelled when the visit ends.
//      Stable notification id = never multiplies, no thousands of alerts.
//   3. Next-appointment reminders: deliberately deferred by the owner.
//
// Honest limits: scheduling happens while the app is alive (boot, every 5 min in the
// foreground, on resume, on every punch). A notification already delivered before an
// account was disabled cannot be unsent; cancelling guarantees no FUTURE ones. Battery
// savers may delay delivery by a few minutes.
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  var Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;
  if (Cap.getPlatform && Cap.getPlatform() !== "android" && Cap.getPlatform() !== "ios") return;
  var LN = Cap.Plugins.LocalNotifications;
  if (!LN) return;

  var ID_SHIFT = 1001, ID_VISIT = 1002;
  var RECONCILE_EVERY_MS = 5 * 60 * 1000;
  var VISIT_NUDGE_AFTER_MS = 30 * 60 * 1000;
  var LS_VISIT_NUDGED = "hydor.reminders.visitNudgedFor"; // visitSessionId we already nudged

  function log(m) { try { console.log("[hydor-reminders] " + m); } catch (e) {} }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function dayKey(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }

  function currentUserId() {
    try {
      var user = (window.HydorAPI && window.HydorAPI.session && window.HydorAPI.session().user) || {};
      return String(user.id || user.employeeId || "");
    } catch (e) { return ""; }
  }

  // Disabled = the synced users list says active===false or deleted. Only a definitive
  // finding cancels — an empty/offline users list proves nothing.
  function accountDisabled(userId) {
    try {
      var users = ((window.Hydor && window.Hydor.getState && window.Hydor.getState()) || {}).users || [];
      var u = null;
      for (var i = 0; i < users.length; i++) {
        if (String(users[i].id) === String(userId)) { u = users[i]; break; }
      }
      return !!(u && (u.active === false || u.deleted));
    } catch (e) { return false; }
  }

  function punchedCheckinToday(userId) {
    try {
      var s = (window.Hydor && window.Hydor.getState && window.Hydor.getState()) || {};
      var rows = s.attendance || [], today = dayKey(new Date());
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (!r || r.deleted) continue;
        if (String(r.userId) !== String(userId)) continue;
        if (r.type === "checkin" && (r.ts || "").slice(0, 10) === today) return true;
      }
      return false;
    } catch (e) { return false; }
  }

  // Last open visit (visit_start with no matching visit_end on the same visitSessionId).
  function openVisit(userId) {
    try {
      var rows = (((window.Hydor && window.Hydor.getState && window.Hydor.getState()) || {}).attendance) || [];
      var last = null;
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (!r || r.deleted || String(r.userId) !== String(userId)) continue;
        if (r.type === "visit_start" && r.ts) last = r;
      }
      if (!last) return null;
      var sid = last.visitSessionId;
      if (sid) {
        for (var j = 0; j < rows.length; j++) {
          var e = rows[j];
          if (!e || e.deleted || String(e.userId) !== String(userId)) continue;
          if (e.type === "visit_end" && String(e.visitSessionId) === String(sid)) return null;
        }
      }
      return last;
    } catch (e) { return null; }
  }

  function cancelAll() { LN.cancel({ notifications: [{ id: ID_SHIFT }, { id: ID_VISIT }] }).catch(function () {}); }
  function cancelShift() { LN.cancel({ notifications: [{ id: ID_SHIFT }] }).catch(function () {}); }
  function cancelVisit() { LN.cancel({ notifications: [{ id: ID_VISIT }] }).catch(function () {}); }

  function schedule(id, title, body, at) {
    return LN.schedule({
      notifications: [{
        id: id, title: title, body: body,
        schedule: { at: at },
        sound: null, // no surprising noise in the field; the notification itself is the nudge
      }],
    }).catch(function (e) { log("schedule " + id + " failed: " + (e && e.message)); });
  }

  function shiftStartToday(userId) {
    try {
      var s = (window.Hydor && window.Hydor.getState && window.Hydor.getState()) || {};
      var cfg = (s.meta && s.meta.attendance) || {};
      var user = null;
      var users = s.users || [];
      for (var i = 0; i < users.length; i++) if (String(users[i].id) === String(userId)) { user = users[i]; break; }
      var hm = (window.Hydor.deptHoursFor && window.Hydor.deptHoursFor(s, user).workStart) || cfg.workStart || "09:00";
      var parts = String(hm).split(":");
      var d = new Date();
      d.setHours(parseInt(parts[0], 10) || 9, parseInt(parts[1], 10) || 0, 0, 0);
      return d;
    } catch (e) { var f = new Date(); f.setHours(9, 0, 0, 0); return f; }
  }

  var permissionAsked = false;
  function ensurePermission() {
    if (permissionAsked) return;
    permissionAsked = true;
    LN.checkPermissions().then(function (p) {
      if (p && p.display === "prompt") return LN.requestPermissions();
      return p;
    }).then(function (p) { log("permission: " + (p && p.display)); }).catch(function () {});
  }

  function reconcile() {
    try {
      var userId = currentUserId();
      if (!userId || accountDisabled(userId)) {
        cancelAll();
        try { localStorage.removeItem(LS_VISIT_NUDGED); } catch (e) {}
        if (!userId) log("no session — reminders cleared");
        else log("disabled account — reminders cleared");
        return;
      }
      ensurePermission();
      var now = new Date();

      // 1) Shift-start nudge
      if (punchedCheckinToday(userId)) {
        cancelShift();
      } else {
        var at = shiftStartToday(userId);
        if (at.getTime() > now.getTime()) schedule(ID_SHIFT, "HYDOR", "حان وقت بداية الوردية — سجّل بصمة الدخول", at);
        // If the start time already passed and the notification was scheduled earlier, it
        // fired on its own (local notifications do not need the app open). Nothing to do.
      }

      // 2) Open-visit nudge (once per visit, 30 minutes after it opened)
      var v = openVisit(userId);
      if (!v) {
        cancelVisit();
      } else {
        var nudgedFor = "";
        try { nudgedFor = localStorage.getItem(LS_VISIT_NUDGED) || ""; } catch (e) {}
        var key = String(v.visitSessionId || v.id || v.ts);
        if (nudgedFor !== key) {
          var start = new Date(v.ts);
          var fireAt = new Date(start.getTime() + VISIT_NUDGE_AFTER_MS);
          if (fireAt.getTime() < now.getTime()) fireAt = new Date(now.getTime() + 30000);
          schedule(ID_VISIT, "HYDOR", "لديك زيارة مفتوحة منذ أكثر من 30 دقيقة — أكملها أو أغلقها", fireAt);
          try { localStorage.setItem(LS_VISIT_NUDGED, key); } catch (e) {}
        }
      }
    } catch (e) { log("reconcile error: " + (e && e.message)); }
  }

  // Boot + periodic + resume
  reconcile();
  setInterval(reconcile, RECONCILE_EVERY_MS);
  document.addEventListener("resume", reconcile, false);

  // Punch hooks: check-in cancels the shift nudge instantly; any punch re-syncs.
  var tries = 0;
  var timer = setInterval(function () {
    if (window.Hydor && typeof window.Hydor.logAttendance === "function" && !window.Hydor.logAttendance.__reminderHooked) {
      clearInterval(timer);
      var orig = window.Hydor.logAttendance;
      var wrapped = function (row) {
        try {
          if (row && row.type === "checkin") cancelShift();
          if (row && row.type === "visit_end") cancelVisit();
          setTimeout(reconcile, 1500);
        } catch (e) {}
        return orig.apply(this, arguments);
      };
      wrapped.__reminderHooked = true;
      window.Hydor.logAttendance = wrapped;
      log("logAttendance hooked");
    } else if (++tries > 150) clearInterval(timer);
  }, 200);
})();
