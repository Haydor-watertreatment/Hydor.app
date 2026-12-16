// location-gate.js — app-only lock screen: employees can use the app only with full location
// access. Bundled into www/ by sync-web.mjs; the website never sees it.
// Owners and co-founders are not locked. The update banner stays above this screen, so a new
// version can always be installed.
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  var Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;
  if (Cap.getPlatform && Cap.getPlatform() !== "android") return;
  var H = Cap.Plugins.HydorShift;
  if (!H || !H.locationStatus) return;

  var EXEMPT = ["owner", "cofounder"];
  var STEPS = [
    { key: "precise", ar: "السماح بالموقع الدقيق", en: "Allow precise location",
      hint: "اختر «أثناء استخدام التطبيق» وفعّل «الموقع الدقيق»", method: "requestForeground" },
    { key: "background", ar: "السماح طوال الوقت", en: "Allow all the time",
      hint: "في الصفحة التي تُفتح اختر «السماح طوال الوقت»", method: "requestBackground", needs: "precise" },
    { key: "gps", ar: "تشغيل خدمة الموقع (GPS)", en: "Turn on location",
      hint: "شغّل «الموقع» في إعدادات الهاتف", method: "openLocationSettings" },
    { key: "battery", ar: "استخدام البطارية: غير مقيّد", en: "Battery: unrestricted",
      hint: "اسمح للتطبيق بالعمل في الخلفية", method: "requestBatteryExemption" },
  ];

  var overlay = null, shown = "", notificationsAsked = false, timer = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }

  function style() {
    var s = el("style");
    s.textContent =
      // Above every website layer and the bottom bar; below the updater banner (2147483647).
      "#hydor-gate{position:fixed;inset:0;z-index:2147483000;background:#0a0f1a;color:#e8eefc;overflow-y:auto;direction:rtl;" +
      "font-family:system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;padding:calc(22px + env(safe-area-inset-top)) 18px calc(28px + env(safe-area-inset-bottom));box-sizing:border-box}" +
      "#hydor-gate h1{font-size:19px;margin:0 0 10px}" +
      "#hydor-gate p{font-size:13.5px;line-height:1.7;margin:0 0 6px;color:#c4d1ee}" +
      "#hydor-gate .en{direction:ltr;text-align:left;font-size:12px;color:#8fa0c4}" +
      "#hydor-gate .step{margin-top:12px;padding:13px 14px;border-radius:14px;background:#121b30;border:1px solid #24314d}" +
      "#hydor-gate .step b{display:block;font-size:14.5px}" +
      "#hydor-gate .step.done{opacity:.6}#hydor-gate .step.done b::after{content:'  ✓';color:#4ade80}" +
      "#hydor-gate button{width:100%;margin-top:9px;border:0;border-radius:10px;padding:12px;font:700 14.5px inherit;font-family:inherit;background:#3b8cff;color:#fff}" +
      "#hydor-gate button:disabled{background:#1c2740;color:#6b7a9c}" +
      "#hydor-gate button.quiet{background:#1c2740;color:#c4d1ee}";
    document.head.appendChild(s);
  }

  function call(method) {
    if (H[method]) H[method]().catch(function () {});
  }

  function render(status) {
    var signature = STEPS.map(function (s) { return status[s.key] ? 1 : 0; }).join("");
    if (overlay && signature === shown) return;
    shown = signature;
    if (!overlay) { style(); overlay = el("div"); overlay.id = "hydor-gate"; document.body.appendChild(overlay); }
    overlay.textContent = "";
    overlay.appendChild(el("h1", "", "يلزم تفعيل الموقع لاستخدام التطبيق"));
    overlay.appendChild(el("p", "", "يتم تتبع موقعك خلال الوردية فقط، حتى عندما يكون التطبيق في الخلفية. يتوقف التتبع عند تسجيل الانصراف أو تسجيل الخروج من التطبيق."));
    overlay.appendChild(el("p", "en", "Your location is tracked only during your shift, including when the app is in the background. Tracking stops when you check out or sign out."));
    STEPS.forEach(function (step) {
      var box = el("div", "step" + (status[step.key] ? " done" : ""));
      box.appendChild(el("b", "", step.ar));
      box.appendChild(el("p", "en", step.en));
      if (!status[step.key]) {
        box.appendChild(el("p", "", step.hint));
        var go = el("button", "", step.ar);
        go.disabled = !!step.needs && !status[step.needs];
        go.onclick = function () { call(step.method); };
        box.appendChild(go);
      }
      overlay.appendChild(box);
    });
    // Android stops showing its prompt after repeated refusals; the settings page always works.
    var settings = el("button", "quiet", "لم تظهر النافذة؟ افتح إعدادات التطبيق");
    settings.onclick = function () { call("openAppSettings"); };
    overlay.appendChild(settings);
    var out = el("button", "quiet", "تسجيل الخروج من التطبيق");
    out.onclick = function () {
      try { window.Hydor.logout(); } catch (e) {}
      try { window.HydorAPI.logout().catch(function () {}); } catch (e) {}
      setTimeout(check, 300);
    };
    overlay.appendChild(out);
  }

  function unlock() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
    shown = "";
    if (window.HydorShiftSync) window.HydorShiftSync();
  }

  function later(ms) {
    clearTimeout(timer);
    timer = setTimeout(check, ms);
  }

  function check() {
    var api = window.HydorAPI;
    var user = api && api.isAuthed && api.isAuthed() ? api.user() : null;
    // The consent screen comes first; location is only asked of someone who has agreed.
    var agreed = !!(window.HydorConsent && window.HydorConsent.granted());
    if (!user || !agreed || EXEMPT.indexOf(user.role) !== -1) { unlock(); later(1500); return; }
    H.locationStatus().then(function (status) {
      var complete = STEPS.every(function (s) { return !!status[s.key]; });
      if (complete) {
        unlock();
        if (!notificationsAsked) { notificationsAsked = true; call("requestNotifications"); }
        later(5000);
      } else {
        render(status);
        later(1500);
      }
    }).catch(function () { later(3000); });
  }

  document.addEventListener("visibilitychange", function () { if (!document.hidden) check(); });
  later(800);
})();
