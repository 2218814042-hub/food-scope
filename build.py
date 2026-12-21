"""Build two read-only editions from the public JSON endpoints. No credentials."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen
from datetime import date
import json
import time
import re
import os

ROOT = Path(__file__).resolve().parent
BASE = "https://microfood-journal.zippyacorn2048.chatgpt.site"
OUT = ROOT / "site"


def read(path):
    for attempt in range(3):
        try:
            req = Request(BASE + path, headers={"Accept": "application/json", "User-Agent": "FoodScopeReader/1.0"})
            with urlopen(req, timeout=35) as r:
                if r.headers.get_content_type() != "application/json":
                    raise ValueError("Expected public JSON")
                return json.load(r)
        except (OSError, ValueError):
            if attempt == 2:
                raise
            time.sleep(3 * (attempt + 1))


def encode(data):
    return (json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            .replace("<", r"\u003c").replace(">", r"\u003e")
            .replace("\u2028", r"\u2028").replace("\u2029", r"\u2029"))


def check_date(value):
    if date.fromisoformat(value).isoformat() != value:
        raise ValueError("Invalid date")
    return value


def check_paper(p):
    if not p["title"] or not p["url"].startswith(("https://doi.org/", "https://europepmc.org/", "https://pubmed.ncbi.nlm.nih.gov/")):
        raise ValueError("Unexpected paper link")
    if set(p) & {"abstract", "excerpt", "ticket", "code", "token", "email", "password"}:
        raise ValueError("Unexpected content")
    return (p.get("doi") or p["url"]).lower()


def get_day(entry):
    day = check_date(entry["day"])
    items = read("/archive?day=" + day)
    keys = [check_paper(p) for p in items["records"]]
    if items["day"] != day or sorted(keys) != sorted(entry["ids"]) or len(set(keys)) != len(keys):
        raise ValueError("Archive changed during sync, stopping before deploy")
    return day, {"day": day, "records": items["records"]}


def build():
    issues = read("/feed")["issues"]
    days = read("/archive")["days"]
    latest = check_date(issues[0]["day"])
    if not issues[0]["papers"] or not days:
        raise ValueError("Incomplete edition")
    for issue in issues:
        check_date(issue["day"])
        for p in issue["papers"] + issue["focus"]:
            check_paper(p)
    with ThreadPoolExecutor(3) as pool:
        books = dict(pool.map(get_day, days))
    index = {"days": [{"day": d["day"], "ids": d["ids"]} for d in days]}
    page = (ROOT / "reader.html").read_text(encoding="utf8")
    (OUT / "archive").mkdir(parents=True, exist_ok=True)
    (OUT / "latest.json").write_text(encode({"day": latest}), encoding="utf8")
    for day, data in books.items():
        (OUT / "archive" / (day + ".json")).write_text(encode(data), encoding="utf8")
    endpoint = os.getenv("GUIDE_URL", "").strip()
    if endpoint and not re.fullmatch(r"https://[a-z0-9]{20}\.supabase\.co/functions/v1/reader-guide", endpoint):
        raise ValueError("Unexpected reader service URL")
    for offline in (False, True):
        active = bool(endpoint) and not offline
        client = "function requestButton(){return ''}"
        if active:
            client = (ROOT / "guide-client.js").read_text(encoding="utf8").replace("@@GUIDE_URL@@", endpoint)
        values = {
            "/*GUIDE_CLIENT*/": client,
            "@@QUEUE@@": '<button id="queueLabel" type="button">导读申请</button>' if active else '',
            "@@GUIDE_NOTE@@": ("凭共享导读授权码申请，所有持码人每日合计 5 篇。失败自动退回，在国内版授权页面显示后才扣除。每日最多尝试 7 篇，同篇当天不重复生成。"
                               if active else "当前版本仅供阅读已发布导读，无法提交新申请。"),
            "/*DATA*/": encode({"issues": issues}),
            "/*INDEX*/": encode(index),
            "/*BOOKS*/": encode(books if offline else None),
            "@@DATE@@": latest,
            "@@MODE@@": "离线版" if offline else "阅读镜像",
            "@@LINK@@": ('<a href="https://2218814042-hub.github.io/food-scope/">在线查看新一期</a>' if offline else
                         '<a download="food-scope-' + latest + '.html" href="./offline.html">下载离线版</a>')
        }
        for marker in values:
            if page.count(marker) != 1:
                raise ValueError("Invalid template")
        html = re.sub("|".join(map(re.escape, values)), lambda m: values[m[0]], page)
        if html.count("</script>") != 1 or html.count("<script>") != 1 or "chatgpt.site" in html:
            raise ValueError("Unexpected script or dependency")
        (OUT / ("offline.html" if offline else "index.html")).write_text(html, encoding="utf8", newline="\n")
    print(latest, len(issues[0]["papers"]), "featured,", len(books), "days,",
          sum(len(d["records"]) for d in books.values()), "archived")


if __name__ == "__main__":
    build()
