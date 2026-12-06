// app-nav.js — app-only bottom glass navigation. Mirrors the sidebar's nav items into a
// fixed bottom bar (app-layer file, injected by sync-web.mjs; the website never sees it).
// The drawer/hamburger are hidden by CSS only after the bar exists (html.hydor-bnav), so a
// failure here can never leave the app without navigation.
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  var Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;

  var bar = null, itemMap = new Map(), observer = null, built = false;

  function log(m) { try { console.log("[hydor-bnav] " + m); } catch (e) {} }

  function labelOf(btn) {
    var s = btn.querySelector(".nav-label");
    return (s ? s.textContent : btn.textContent || "").trim().slice(0, 16);
  }
  function iconOf(btn) {
    var svg = btn.querySelector("svg");
    return svg ? svg.cloneNode(true) : null;
  }

  function sync() {
    itemMap.forEach(function (mine, src) {
      if (!src.isConnected) return;
      mine.classList.toggle("on", src.classList.contains("on"));
      var badge = src.querySelector(".nav-badge");
      var dot = mine.querySelector(".nbadge");
      if (badge && badge.textContent.trim()) {
        if (!dot) {
          dot = document.createElement("span");
          dot.className = "nbadge";
          mine.appendChild(dot);
        }
        if (dot.textContent !== badge.textContent) dot.textContent = badge.textContent;
      } else if (dot) dot.remove();
    });
  }

  function build() {
    if (!window.matchMedia("(max-width: 600px)").matches) {
      // Phone layout only; tablets/desktop keep the website's own navigation.
      if (bar) { bar.remove(); bar = null; itemMap.clear(); }
      document.documentElement.classList.remove("hydor-bnav");
      built = false;
      return;
    }
    var side = document.querySelector("aside.side");
    if (!side) return;
    var items = Array.prototype.slice.call(side.querySelectorAll("button.nav-item"));
    if (!items.length) return;

    if (bar) { bar.remove(); bar = null; itemMap.clear(); }
    bar = document.createElement("div");
    bar.id = "hydor-bnav";
    items.forEach(function (src) {
      var b = document.createElement("button");
      var ic = iconOf(src);
      if (ic) b.appendChild(ic);
      var lbl = document.createElement("span");
      lbl.textContent = labelOf(src);
      b.appendChild(lbl);
      // Forward the tap to the real (hidden) React button — state stays with the app.
      b.addEventListener("click", function () { src.click(); });
      bar.appendChild(b);
      itemMap.set(src, b);
    });
    document.body.appendChild(bar);
    document.documentElement.classList.add("hydor-bnav");
    mirrorVersion(side);
    built = true;
    sync();
    log("bottom bar built with " + items.length + " items");
  }

  // The drawer footer carried "HYDOR v{BUILD}" — the bar hides the drawer, so
  // mirror the version into a small chip at the bar's end.
  function mirrorVersion(side) {
    var old = bar.querySelector(".bnav-ver");
    if (old) old.remove();
    var m = (side.textContent || "").match(/v(\d+(?:\.\d+)+)/);
    var title = side.querySelector('[title*="App version"]');
    if (!m && title && title.title) m = title.title.match(/v(\d+(?:\.\d+)+)/);
    if (!m) return;
    var chip = document.createElement("span");
    chip.className = "bnav-ver";
    chip.textContent = "v" + m[1];
    bar.appendChild(chip);
  }

  function watch() {
    var side = document.querySelector("aside.side");
    if (!side || observer) return;
    var itemCount = side.querySelectorAll("button.nav-item").length;
    observer = new MutationObserver(function () {
      var now = side.querySelectorAll("button.nav-item").length;
      if (now !== itemCount) { itemCount = now; build(); } // role/filter change: rebuild
      else sync(); // badges / active states changed: resync
    });
    observer.observe(side, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"], characterData: true });
  }

  // Boot: wait for the shell, then build and keep watching.
  var tries = 0;
  var t = setInterval(function () {
    if (document.querySelector("aside.side")) {
      clearInterval(t);
      build();
      watch();
    } else if (++tries > 150) clearInterval(t);
  }, 200);

  window.addEventListener("resize", function () { build(); });
})();
