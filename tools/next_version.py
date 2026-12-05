# next_version.py — resolve the next APK versionCode by reading the published version.json
# asset of the "latest" release. Prints "next=<code>" for GITHUB_OUTPUT. Defaults to 2 so
# the very first published update is newer than the initial v1 installs.
import json, os, sys, urllib.request, urllib.error

REPO = "Haydor-watertreatment/Hydor.app"
TOKEN = os.environ.get("GITHUB_TOKEN", "")
URL = f"https://github.com/{REPO}/releases/download/latest/version.json"

def fetch():
    req = urllib.request.Request(URL, headers={"User-Agent": "hydor-ci"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except Exception:
        return None

cur = fetch()
prev = int(cur["versionCode"]) if cur and cur.get("versionCode") else 1
nxt = prev + 1

if TOKEN:  # also resolvable via API when the asset URL is cold
    try:
        req = urllib.request.Request(
            f"https://api.github.com/repos/{REPO}/releases/tags/latest",
            headers={"Authorization": "Bearer " + TOKEN, "Accept": "application/vnd.github+json", "User-Agent": "hydor-ci"})
        rel = json.load(urllib.request.urlopen(req, timeout=30))
        for a in rel.get("assets", []):
            if a["name"] == "version.json":
                with urllib.request.urlopen(urllib.request.Request(a["browser_download_url"], headers={"User-Agent": "hydor-ci"}), timeout=30) as r:
                    data = json.load(r)
                prev = int(data["versionCode"])
                nxt = prev + 1
    except Exception:
        pass

out = os.environ.get("GITHUB_OUTPUT")
if out:
    with open(out, "a") as f:
        f.write(f"next={nxt}\n")
print(f"previous={prev} next={nxt}")
