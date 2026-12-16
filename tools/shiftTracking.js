// shiftTracking.js — app-layer bridge between the attendance record and native shift tracking.
// Bundled into www/ by sync-web.mjs; the website repo never sees this file.
//
// Rule: tracking runs while the signed-in employee has an open shift (checked in, not checked
// out) and stops at check-out or sign-out. The attendance record decides, not the button press,
// so a check-out made elsewhere or an app restart is picked up too.
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  var Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;
  if (Cap.getPlatform && Cap.getPlatform() !== "android") return;
  var H = Cap.Plugins.HydorShift;
  if (!H) return;

  var TOKEN_REFRESH_MS = 30 * 60 * 1000;
  var busy = false, again = false, signedIn = false, armed = false, tokenAt = 0, tokenFor = "";

  function log(m) { try { console.log("[hydor-shift] " + m); } catch (e) {} }

  function stop() {
    armed = false;
    return H.stopShift().catch(function () {});
  }

  // The upload-only token outlives the 15-minute sign-in, so uploads continue in the background.
  // Resolves to "" when the service should keep the token it already has.
  function uploadToken(api, employeeId) {
    var key = "hydor.shiftTokenOwner";
    if (tokenFor === employeeId && Date.now() - tokenAt < TOKEN_REFRESH_MS) return Promise.resolve("");
    return api.post("/locations/device-token", {}).then(function (r) {
      var token = (r && r.token) || "";
      if (token) {
        tokenAt = Date.now();
        tokenFor = employeeId;
        try { localStorage.setItem(key, employeeId); } catch (e) {}
      }
      return token;
    }).catch(function () {
      // Offline. With no upload token yet, the sign-in token covers the first minutes
      // until a later attempt succeeds.
      var owner = "";
      try { owner = localStorage.getItem(key) || ""; } catch (e) {}
      return owner === employeeId ? "" : (api.accessToken && api.accessToken()) || "";
    });
  }

  function reconcile() {
    if (busy) { again = true; return; }
    var api = window.HydorAPI, Hydor = window.Hydor, policy = window.HydorAttendancePolicy;
    if (!api || !Hydor || !Hydor.getState || !policy) return;
    if (!api.isAuthed()) {
      // Only an actual sign-out stops tracking; the moment before the session is restored does not.
      if (signedIn) { signedIn = false; tokenFor = ""; stop(); }
      return;
    }
    signedIn = true;
    var account = api.user();
    var erpId = String(account.legacyStateId || account.id);
    var me = (Hydor.getState().users || []).filter(function (u) { return u && String(u.id) === erpId; })[0];
    if (!me) return; // data not loaded yet

    busy = true;
    var done = function () { busy = false; if (again) { again = false; setTimeout(reconcile, 1000); } };
    H.isActive().then(function (r) {
      var active = !!(r && r.active);
      // No tracking without the recorded consent (the website's hydor-consent.js).
      var agreed = !!(window.HydorConsent && window.HydorConsent.granted());
      if (!agreed || !policy.openShift(Hydor.getState(), me, new Date())) return active ? stop() : null;
      var employeeId = String(account.id);
      var due = !armed || !active || tokenFor !== employeeId || Date.now() - tokenAt >= TOKEN_REFRESH_MS;
      if (!due) return null;
      return uploadToken(api, employeeId).then(function (token) {
        return H.startShift({
          apiBase: window.HYDOR_API_BASE || "",
          employeeId: employeeId,
          token: token,
        }).then(function () { armed = true; });
      });
    }).catch(function (e) { log("check failed: " + (e && e.message)); }).then(done);
  }

  var subscribed = false;
  setInterval(function () {
    if (!subscribed && window.Hydor && window.Hydor.subscribe && window.HydorAPI) {
      subscribed = true;
      window.Hydor.subscribe(function () { setTimeout(reconcile, 0); });
      if (window.HydorAPI.onChange) window.HydorAPI.onChange(function () { setTimeout(reconcile, 0); });
    }
    reconcile();
  }, 10000);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) { armed = false; reconcile(); } // the app was reopened: make sure the service is up
  });
  window.addEventListener("online", function () { tokenAt = 0; reconcile(); });
  window.HydorShiftSync = reconcile; // the lock screen calls this once location is granted
  setTimeout(reconcile, 2000);
})();
