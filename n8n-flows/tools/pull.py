#!/usr/bin/python3
"""Pull live n8n workflows into n8n-flows/live/ (read-only: GET requests only).

Usage:
  export N8N_API_KEY=...          # n8n > Settings > n8n API, a key for this instance
  /usr/bin/python3 n8n-flows/tools/pull.py            # every workflow
  /usr/bin/python3 n8n-flows/tools/pull.py S8xezHAa0hqBT7M2 HMLo9rwLW11HbiKv   # some

The API key (2026-12-10, on request): N8N_API_KEY when it is set, else the
contents of a key file: N8N_API_KEY_FILE when set, else
~/.config/fairbank/n8n-api-key (whitespace stripped). Keep the file outside
the repo, readable only by you:
  mkdir -p ~/.config/fairbank && chmod 700 ~/.config/fairbank
  (paste the key into ~/.config/fairbank/n8n-api-key) && chmod 600 ~/.config/fairbank/n8n-api-key

Writes one file per workflow: n8n-flows/live/<name-slug>.json with the live
id, name, active flag, versionId / activeVersionId, nodes, connections and
settings. pinData and staticData are dropped (they can hold customer data,
and this repo is public). A workflow whose JSON looks like it holds a secret
(an inline API key, bearer token or password) is NOT written; it is listed at
the end so it can be checked by hand.

Never sends anything but GET. Keep it that way: AGENTS.md forbids POST, PUT,
PATCH and DELETE against production.
"""
import json
import os
import re
import sys
import urllib.parse
import urllib.request

BASE = os.environ.get("N8N_BASE_URL", "https://n8n.fairbankequipment.com").rstrip("/")
DEFAULT_KEY_FILE = "~/.config/fairbank/n8n-api-key"


def read_key():
  # 2026-12-10 (on request): the environment wins; otherwise the key file.
  key = os.environ.get("N8N_API_KEY", "").strip()
  if key:
    return key, "N8N_API_KEY"
  path = os.path.expanduser(os.environ.get("N8N_API_KEY_FILE", "").strip() or DEFAULT_KEY_FILE)
  try:
    with open(path, encoding="utf-8") as f:
      return f.read().strip(), path
  except OSError:
    return "", path


KEY, KEY_SOURCE = read_key()
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "live")
KEEP = ["id", "name", "active", "versionId", "activeVersionId", "updatedAt",
        "settings", "nodes", "connections"]
SECRET_RE = re.compile(
  r"(pat-na1-[0-9a-f-]{20,}"           # HubSpot private app token
  r"|sk-[A-Za-z0-9]{20,}"              # API secret keys
  r"|Bearer\s+[A-Za-z0-9._-]{30,}"     # inline bearer tokens
  r"|AIza[0-9A-Za-z_-]{30,}"           # Google API keys
  r"|\"password\"\s*:\s*\"[^\"]+\")",  # inline passwords
)


def get(path, query=None):
  url = BASE + "/api/v1" + path
  if query:
    url += "?" + urllib.parse.urlencode(query)
  req = urllib.request.Request(url, method="GET", headers={
    "X-N8N-API-KEY": KEY, "Accept": "application/json"})
  with urllib.request.urlopen(req, timeout=60) as res:
    return json.load(res)


def slug(name):
  s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
  return s or "workflow"


def all_ids():
  ids, cursor = [], None
  while True:
    q = {"limit": 250}
    if cursor:
      q["cursor"] = cursor
    page = get("/workflows", q)
    ids += [w["id"] for w in page.get("data", [])]
    cursor = page.get("nextCursor")
    if not cursor:
      return ids


def main():
  if not KEY:
    sys.exit("No n8n API key: set N8N_API_KEY, or put the key in %s"
             " (or point N8N_API_KEY_FILE at a file). Keys: n8n > Settings > n8n API." % KEY_SOURCE)
  os.makedirs(OUT, exist_ok=True)
  ids = sys.argv[1:] or all_ids()
  written, skipped, names = [], [], {}
  for wid in ids:
    w = get("/workflows/" + wid)
    doc = {k: w[k] for k in KEEP if k in w}
    text = json.dumps(doc, indent=2, ensure_ascii=False, sort_keys=False)
    if SECRET_RE.search(text):
      skipped.append((wid, w.get("name", "")))
      continue
    base = slug(w.get("name", wid))
    if base in names and names[base] != wid:
      base += "-" + wid
    names[base] = wid
    with open(os.path.join(OUT, base + ".json"), "w", encoding="utf-8") as f:
      f.write(text + "\n")
    written.append((wid, base))
  for wid, base in written:
    print("wrote  %s  live/%s.json" % (wid, base))
  for wid, name in skipped:
    print("SKIPPED (looks like it holds a secret, check by hand)  %s  %s" % (wid, name))


if __name__ == "__main__":
  main()
