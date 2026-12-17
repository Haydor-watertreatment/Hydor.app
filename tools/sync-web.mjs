// sync-web.mjs — assemble the app web bundle (www/) from the website repo next door.
// The website repo (../Hydor.erp) is NEVER modified; this script only COPIES its runtime
// files, so the app always ships exactly what hydorwater.org serves.
//
// Usage: node tools/sync-web.mjs   (from the app/ directory)
import { cpSync, rmSync, mkdirSync, existsSync, readdirSync, statSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "..", "Hydor.erp");
const OUT = join(ROOT, "www");

// Directories copied wholesale (website runtime)
const DIRS = ["src", "lib", "fonts", "pwa", "built"];
// Single files at the web root the app actually serves/needs
const FILES = [
  "index.html",
  "sw.js",
  "manifest.webmanifest",
  "_headers",
  "doc-page.js",
  "support.js",
  "animations.jsx",
  "attendance-checkin.html",
  "attendance-options.html",
  "operations-screen.html",
  "install.html",
];
// assets/ minus the reference material (35MB of docs images the app never loads)
const ASSET_DIRS = ["export", "site"];
const ASSET_FILES = [
  "hydor-logo.jpeg",
  "hydor-logo.png",
  "hydor-logo-official.png",
];

if (!existsSync(SRC)) { console.error("Website repo not found at " + SRC); process.exit(1); }

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

let files = 0, bytes = 0;
const tally = (p) => { const st = statSync(p); files++; bytes += st.size; };

for (const d of DIRS) {
  const from = join(SRC, d);
  if (!existsSync(from)) { console.warn("skip missing dir " + d); continue; }
  cpSync(from, join(OUT, d), { recursive: true });
  const walk = (p) => { tally(p); for (const e of readdirSync(p)) { const q = join(p, e); statSync(q).isDirectory() ? walk(q) : tally(q); } };
  walk(from);
  console.log("copied dir  " + d);
}
for (const f of FILES) {
  const from = join(SRC, f);
  if (!existsSync(from)) { console.warn("skip missing file " + f); continue; }
  copyFileSync(from, join(OUT, f));
  tally(from);
}
mkdirSync(join(OUT, "assets"), { recursive: true });
for (const d of ASSET_DIRS) {
  const from = join(SRC, "assets", d);
  if (!existsSync(from)) continue;
  cpSync(from, join(OUT, "assets", d), { recursive: true });
  const walk = (p) => { tally(p); for (const e of readdirSync(p)) { const q = join(p, e); statSync(q).isDirectory() ? walk(q) : tally(q); } };
  walk(from);
}
for (const f of ASSET_FILES) {
  const from = join(SRC, "assets", f);
  if (existsSync(from)) { copyFileSync(from, join(OUT, "assets", f)); tally(from); }
}

// In-app self updater (app-layer only; the website repo never sees this file).
copyFileSync(join(ROOT, "tools", "updater.js"), join(OUT, "updater.js"));
tally(join(ROOT, "tools", "updater.js"));
// Shift tracking bridge, same app-layer rule.
copyFileSync(join(ROOT, "tools", "shiftTracking.js"), join(OUT, "shiftTracking.js"));
tally(join(ROOT, "tools", "shiftTracking.js"));
// Lock screen until location is fully granted. Same app-layer rule.
copyFileSync(join(ROOT, "tools", "location-gate.js"), join(OUT, "location-gate.js"));
tally(join(ROOT, "tools", "location-gate.js"));
// App-only theme prototype (bottom-sheet lists). The website never sees this file.
copyFileSync(join(ROOT, "tools", "app-theme.css"), join(OUT, "app-theme.css"));
tally(join(ROOT, "tools", "app-theme.css"));
// App-only bottom navigation mirror. Same app-layer rule.
copyFileSync(join(ROOT, "tools", "app-nav.js"), join(OUT, "app-nav.js"));
tally(join(ROOT, "tools", "app-nav.js"));
// Local reminders (shift-start + open-visit nudges). Same app-layer rule.
copyFileSync(join(ROOT, "tools", "reminders.js"), join(OUT, "reminders.js"));
tally(join(ROOT, "tools", "reminders.js"));
// Cache-bust query for the injected app-layer files. The Android WebView HTTP cache
// survives APK updates (same https://localhost origin), so a fixed ?v=1 lets an old
// phone keep serving a stale copy of these files after an update — that is how the
// bottom bar "disappeared" in v13 while the APK itself was correct. Versioning by
// commit makes every release fetch fresh copies.
let cacheV;
try { cacheV = execSync("git rev-parse --short HEAD", { cwd: ROOT }).toString().trim(); }
catch { cacheV = Date.now().toString(36); }

const injectTags = `<script src="updater.js?v=${cacheV}"></script>\n  <script src="shiftTracking.js?v=${cacheV}"></script>\n  <script src="app-nav.js?v=${cacheV}"></script>\n  <script src="reminders.js?v=${cacheV}"></script>\n  <script src="location-gate.js?v=${cacheV}"></script>`;
const indexPath = join(OUT, "index.html");
let html = readFileSync(indexPath, "utf8");
if (!html.includes("updater.js")) {
  html = html.includes("</body>") ? html.replace("</body>", `  ${injectTags}\n</body>`) : html + injectTags;
  writeFileSync(indexPath, html);
  console.log("injected updater.js + shiftTracking.js + app-nav.js + reminders.js + location-gate.js into index.html (v=" + cacheV + ")");
}
if (!html.includes("app-theme.css")) {
  const linkTag = `<link rel="stylesheet" href="app-theme.css?v=${cacheV}">`;
  html = html.includes("</head>") ? html.replace("</head>", `  ${linkTag}\n</head>`) : linkTag + html;
  writeFileSync(indexPath, html);
  console.log("injected app-theme.css into index.html");
}

// Never publish an app that cannot start: every local script/stylesheet the page loads must exist.
const missing = [...html.matchAll(/(?:src|href)="(?!https?:|data:|#|\/\/)([^"?#]+)/g)].map((m) => m[1])
  .filter((p) => /\.(js|jsx|css|webmanifest)$/.test(p) && !existsSync(join(OUT, p)));
if (missing.length) { console.error("BUILD STOPPED - index.html loads files that were not copied into the app: " + [...new Set(missing)].join(", ")); process.exit(1); }
console.log(`\nwww/ ready: ${files} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`);
