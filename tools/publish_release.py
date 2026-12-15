# publish_release.py — upload the signed APK + version.json to the "latest" GitHub release,
# replacing the previous assets so the in-app updater always finds one canonical APK.
# Usage: python3 tools/publish_release.py <apk-path> <version-code> [notes]
import hashlib, json, os, sys, urllib.request, urllib.error

REPO = "Haydor-watertreatment/Hydor.app"
TOKEN = os.environ["GITHUB_TOKEN"]
TAG = "latest"

apk_path, code = sys.argv[1], int(sys.argv[2])
notes = sys.argv[3] if len(sys.argv) > 3 else "تحديث HYDOR ERP"

def api(method, path, payload=None, raw=None, headers=None):
    h = {"Authorization": "Bearer " + TOKEN, "Accept": "application/vnd.github+json", "User-Agent": "hydor-ci"}
    if headers: h.update(headers)
    host = "https://uploads.github.com" if "/assets?" in path else "https://api.github.com"
    req = urllib.request.Request(host + path, method=method,
        data=(json.dumps(payload).encode() if payload is not None else raw),
        headers=h)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            body = r.read()
            return r.status, (json.loads(body) if body else {})
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf8", "replace")[:400]

sha = hashlib.sha256()
size = 0
with open(apk_path, "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""):
        sha.update(chunk); size += len(chunk)
sha256 = sha.hexdigest()

# ensure the release exists
status, rel = api("GET", f"/repos/{REPO}/releases/tags/{TAG}")
if status == 404:
    status, rel = api("POST", f"/repos/{REPO}/releases", {
        "tag_name": TAG, "name": "HYDOR ERP — latest", "body": "أحدث نسخة من تطبيق HYDOR ERP (يتم تحديثها تلقائياً من CI).",
        "draft": False, "prerelease": False})
if status >= 300:
    print("release error:", status, rel); sys.exit(1)
rel_id = rel["id"]
print("release id:", rel_id)

# drop superseded assets
status, assets = api("GET", f"/repos/{REPO}/releases/{rel_id}/assets")
for a in assets if isinstance(assets, list) else []:
    if a["name"] in ("HYDOR-ERP.apk", "version.json"):
        api("DELETE", f"/repos/{REPO}/releases/assets/{a['id']}")

# upload APK (retry: GitHub sometimes 404s asset uploads right after release creation)
apk_bytes = open(apk_path, "rb").read()
status, body = 0, ""
for attempt in range(6):
    status, body = api("POST", f"/repos/{REPO}/releases/{rel_id}/assets?name=HYDOR-ERP.apk",
                       raw=apk_bytes, headers={"Content-Type": "application/vnd.android.package-archive"})
    print(f"apk upload attempt {attempt + 1}: {status}")
    if status < 300: break
    import time; time.sleep(5 * (attempt + 1))
if status >= 300:
    print("apk upload body:", body); sys.exit(1)

version = {
    "versionCode": code,
    "versionName": f"1.0.{code}",
    "apkUrl": f"https://github.com/{REPO}/releases/download/{TAG}/HYDOR-ERP.apk",
    "sha256": sha256,
    "sizeBytes": size,
    "publishedAt": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(),
    "notes": notes,
    # Website commit packed into this APK; the nightly check compares it with website main.
    "websiteSha": os.environ.get("website_sha", ""),
}
vbytes = json.dumps(version, ensure_ascii=False).encode()
status, body = 0, ""
for attempt in range(6):
    status, body = api("POST", f"/repos/{REPO}/releases/{rel_id}/assets?name=version.json",
                       raw=vbytes, headers={"Content-Type": "application/json"})
    print(f"version.json upload attempt {attempt + 1}: {status}")
    if status < 300: break
    import time; time.sleep(5 * (attempt + 1))
if status >= 300:
    print("version.json upload body:", body); sys.exit(1)
print("published versionCode", code, "sha256", sha256[:16] + "…")
