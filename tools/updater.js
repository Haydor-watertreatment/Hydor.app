// updater.js — in-app self updater (Android). Bundled into www/ by sync-web.mjs; never
// touches the website repo. On boot, compares the native version against the published
// version.json; if a newer signed APK exists, offers a one-tap download + install, all
// inside the app. iOS and plain browsers are ignored.
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  var Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;
  if (Cap.getPlatform && Cap.getPlatform() !== "android") return; // iOS updates via App Store later

  var VERSION_URL = "https://github.com/Haydor-watertreatment/Hydor.app/releases/download/latest/version.json";
  var CHECK_DELAY_MS = 5000;
  var dismissed = {};

  function log(m) { try { console.log("[hydor-updater] " + m); } catch (e) {} }

  function css() {
    var s = document.createElement("style");
    s.textContent =
      "#hydor-upd{position:fixed;left:0;right:0;bottom:0;z-index:2147483647;direction:rtl;" +
      "font-family:system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;background:#0d1526;" +
      "border-top:1px solid #24314d;color:#e8eefc;padding:14px 16px calc(14px + env(safe-area-inset-bottom));" +
      "display:flex;flex-direction:column;gap:10px;box-shadow:0 -6px 24px rgba(0,0,0,.5)}" +
      "#hydor-upd .t{font-size:14.5px;font-weight:700}" +
      "#hydor-upd .d{font-size:12.5px;color:#9fb0d0}" +
      "#hydor-upd .row{display:flex;gap:10px;align-items:center}" +
      "#hydor-upd button{flex:1;border:0;border-radius:10px;padding:12px;font-size:15px;font-weight:700;cursor:pointer}" +
      "#hydor-upd .go{background:#3b8cff;color:#fff}" +
      "#hydor-upd .later{background:#1c2740;color:#9fb0d0}" +
      "#hydor-upd .bar{height:6px;border-radius:3px;background:#1c2740;overflow:hidden}" +
      "#hydor-upd .bar i{display:block;height:100%;width:40%;background:#3b8cff;border-radius:3px;" +
      "animation:hydorupd 1.2s ease-in-out infinite alternate}" +
      "@keyframes hydorupd{from{margin-inline-start:-30%}to{margin-inline-start:90%}}";
    document.head.appendChild(s);
  }

  function banner(remote, onUpdate) {
    css();
    var el = document.createElement("div");
    el.id = "hydor-upd";
    el.innerHTML =
      '<div class="t">يتوفر تحديث جديد للتطبيق — الإصدار ' + remote.versionName + "</div>" +
      (remote.notes ? '<div class="d">' + remote.notes + "</div>" : "") +
      '<div class="bar" style="display:none"><i></i></div>' +
      '<div class="d status" style="display:none"></div>' +
      '<div class="row"><button class="go">تحديث الآن</button><button class="later">لاحقاً</button></div>';
    document.body.appendChild(el);
    var bar = el.querySelector(".bar"), status = el.querySelector(".status");
    el.querySelector(".later").onclick = function () { el.remove(); };
    el.querySelector(".go").onclick = function () {
      var row = el.querySelector(".row");
      row.style.display = "none"; bar.style.display = ""; status.style.display = "";
      status.textContent = "جارٍ تحميل التحديث… حافظ على اتصال الإنترنت";
      try {
        onUpdate(function (msg, pct) {
          if (typeof pct === "number" && pct >= 0) { bar.style.display = "none"; status.textContent = msg || ("جارٍ تحميل التحديث… " + pct + "٪"); }
          else if (typeof pct === "number") { bar.style.display = "none"; status.textContent = msg; }
          else if (msg === "installing") { bar.style.display = "none"; status.textContent = "اكمل التثبيت من الشاشة التالية، ثم سيعمل التطبيق بالنسخة الجديدة."; }
          else if (msg === "done-nothing") { el.remove(); }
          else { status.textContent = msg; row.style.display = ""; bar.style.display = "none"; }
        });
      } catch (e) {
        status.textContent = "تعذر التحميل على هذا الجهاز — أعد المحاولة";
        row.style.display = ""; bar.style.display = "none";
      }
    };
  }

  // Downloads through the Filesystem plugin's native downloader (CapacitorHttp has NO
  // downloadFile in v6 — calling it hangs the banner silently). Progress events give the
  // employee a real percentage, and a hard timeout turns a stalled download into a
  // visible retryable error instead of an endless spinner.
  function doUpdate(remote, progress) {
    var FS = Cap.Plugins.Filesystem;
    if (!FS || !FS.downloadFile) { progress("تعذر التحديث على هذا الجهاز"); return; }
    var file = "hydor-update.apk";
    var listener = null, finished = false, watchdog = null;
    function cleanup() {
      finished = true;
      try { if (watchdog) clearTimeout(watchdog); } catch (e) {}
      try { if (listener) listener.remove(); } catch (e) {}
    }
    watchdog = setTimeout(function () {
      if (!finished) { cleanup(); progress("استغرق التحميل وقتاً طويلاً — أعد المحاولة"); }
    }, 8 * 60 * 1000);
    if (FS.addListener) {
      try {
        listener = FS.addListener("progress", function (s) {
          if (!s || finished) return;
          if (s.contentLength > 0 && s.bytes >= 0) {
            progress(null, Math.min(99, Math.round((s.bytes / s.contentLength) * 100)));
          } else if (s.bytes > 0) {
            // chunked responses carry no content-length — show downloaded MB instead
            progress("جارٍ تحميل التحديث… " + (s.bytes / 1048576).toFixed(1) + " م.ب", -1);
          }
        });
      } catch (e) { listener = null; }
    }
    FS.downloadFile({
        url: remote.apkUrl, path: file, directory: "CACHE",
        progress: true, connectTimeout: 30000, readTimeout: 60000,
      })
      .then(function (res) {
        cleanup();
        progress("installing");
        var path = res && res.path ? res.path : null;
        if (!path && res && res.uri && res.uri.indexOf("file://") === 0) path = res.uri.slice(7);
        log("downloaded to " + path);
        return Cap.Plugins.HydorUpdater.installApk({ path: path });
      })
      .then(function () { /* system installer opened; app resumes after install */ })
      .catch(function (e) {
        cleanup();
        log("update failed: " + (e && e.message ? e.message : e));
        progress("فشل التحميل — تأكد من الإنترنت ثم أعد المحاولة");
      });
  }

  function check() {
    var H = Cap.Plugins.HydorUpdater;
    var Http = Cap.Plugins.CapacitorHttp;
    if (!H || !H.getAppInfo || !Http || !Http.get) return;
    H.getAppInfo().then(function (info) {
      // Native HTTP: a plain fetch() from the WebView is CORS-blocked on GitHub's
      // release-asset redirect chain (no Access-Control-Allow-Origin anywhere), which
      // would silently kill the update banner.
      return Http.get({ url: VERSION_URL + "?ts=" + Date.now(), headers: { "Cache-Control": "no-cache" } })
        .then(function (res) {
          var remote = res && res.data != null ? res.data : null;
          if (typeof remote === "string") remote = JSON.parse(remote);
          log("native v" + info.versionCode + " remote v" + (remote && remote.versionCode));
          if (!remote || !remote.versionCode || remote.versionCode <= info.versionCode) return;
          if (dismissed[remote.versionCode]) return;
          banner(remote, function (progress) { doUpdate(remote, progress); });
        });
    }).catch(function (e) { log("check skipped: " + (e && e.message ? e.message : e)); });
  }

  if (document.readyState === "complete") setTimeout(check, CHECK_DELAY_MS);
  else window.addEventListener("load", function () { setTimeout(check, CHECK_DELAY_MS); });
})();
// loop test v10
