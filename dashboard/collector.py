"""Job collector: finds postings without the AI, from sources the user configures.

Sources
- Serper (Google search API): site: queries over job boards and company ATS
  pages, per target country. Needs the user's own Serper key.
- Himalayas remote-jobs API (public, no key): remote roles. Attribution is shown
  in the UI; apply links stay on Himalayas as its terms require.
- Arbeitnow API (public, no key): jobs in Germany / Europe, many in English.

Everything found is written to job_scraper/seen_jobs.json through the repo's
own tools/scrape_state.py, so /rank and /apply pick it up exactly like
/scrape results (dedup, keys and schema stay the framework's).
"""

from __future__ import annotations

import datetime as dt
import json
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ai-job-search-dashboard"

# --------------------------------------------------------------------------- catalogue

COUNTRIES = {
    "ir": ("ایران", "Iran", "fa", ["jobinja.ir", "jobvision.ir", "e-estekhdam.com", "irantalent.com", "quera.org/magnet"]),
    "de": ("آلمان", "Germany", "en", ["stepstone.de", "de.indeed.com", "xing.com/jobs", "arbeitnow.com", "berlinstartupjobs.com"]),
    "nl": ("هلند", "Netherlands", "en", ["nl.indeed.com", "nationalevacaturebank.nl", "werkzoeken.nl"]),
    "gb": ("انگلستان", "United Kingdom", "en", ["reed.co.uk", "totaljobs.com", "cv-library.co.uk", "uk.indeed.com"]),
    "ie": ("ایرلند", "Ireland", "en", ["irishjobs.ie", "ie.indeed.com", "jobs.ie"]),
    "ca": ("کانادا", "Canada", "en", ["ca.indeed.com", "jobbank.gc.ca", "workopolis.com"]),
    "us": ("آمریکا", "United States", "en", ["indeed.com", "glassdoor.com", "dice.com", "builtin.com"]),
    "au": ("استرالیا", "Australia", "en", ["seek.com.au", "au.indeed.com"]),
    "ae": ("امارات", "United Arab Emirates", "en", ["bayt.com", "naukrigulf.com", "gulftalent.com", "ae.indeed.com"]),
    "qa": ("قطر", "Qatar", "en", ["bayt.com", "naukrigulf.com", "gulftalent.com"]),
    "om": ("عمان", "Oman", "en", ["bayt.com", "naukrigulf.com", "gulftalent.com"]),
    "tr": ("ترکیه", "Turkey", "en", ["kariyer.net", "secretcv.com", "tr.indeed.com"]),
    "se": ("سوئد", "Sweden", "en", ["arbetsformedlingen.se", "se.indeed.com"]),
    "dk": ("دانمارک", "Denmark", "en", ["jobindex.dk", "thehub.io"]),
    "no": ("نروژ", "Norway", "en", ["finn.no"]),
    "fi": ("فنلاند", "Finland", "en", ["duunitori.fi"]),
    "fr": ("فرانسه", "France", "en", ["welcometothejungle.com", "fr.indeed.com", "apec.fr"]),
    "es": ("اسپانیا", "Spain", "en", ["infojobs.net", "es.indeed.com"]),
    "it": ("ایتالیا", "Italy", "en", ["it.indeed.com", "infojobs.it"]),
    "pt": ("پرتغال", "Portugal", "en", ["net-empregos.com", "pt.indeed.com"]),
    "ch": ("سوئیس", "Switzerland", "en", ["jobs.ch", "jobup.ch"]),
    "at": ("اتریش", "Austria", "en", ["karriere.at", "stepstone.at"]),
    "pl": ("لهستان", "Poland", "en", ["pracuj.pl", "justjoin.it", "nofluffjobs.com"]),
    "sg": ("سنگاپور", "Singapore", "en", ["mycareersfuture.gov.sg", "jobstreet.com.sg"]),
    "my": ("مالزی", "Malaysia", "en", ["jobstreet.com.my", "my.indeed.com"]),
    "jp": ("ژاپن", "Japan", "en", ["japan-dev.com", "tokyodev.com"]),
}

SITE_GROUPS = {
    "country": ("سایت‌های کاریابی همان کشور", []),
    "ats": ("صفحهٔ استخدام شرکت‌ها (Greenhouse، Lever، Ashby، Workable…)",
            ["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com",
             "apply.workable.com", "jobs.smartrecruiters.com", "myworkdayjobs.com", "recruitee.com", "teamtailor.com"]),
    "linkedin": ("LinkedIn", ["linkedin.com/jobs/view"]),
    "remote": ("سایت‌های کار ریموت", ["weworkremotely.com", "remoteok.com", "wellfound.com/jobs", "workingnomads.com"]),
}

JOB_TYPES = {"full_time": ("تمام‌وقت", ""), "part_time": ("پاره‌وقت", "part-time"),
             "contract": ("قراردادی", "contract"), "freelance": ("فریلنس", "freelance"),
             "internship": ("کارآموزی", "internship")}
WORK_MODES = {"onsite": "حضوری", "hybrid": "ترکیبی (هیبرید)", "remote": "دورکاری (ریموت)"}
SENIORITY = {"junior": ("تازه‌کار", "junior"), "mid": ("میانی", ""), "senior": ("ارشد", "senior"),
             "lead": ("مدیر / لید", "lead")}
AGES = {"day": ("۲۴ ساعت اخیر", "qdr:d", 1), "week": ("هفتهٔ اخیر", "qdr:w", 7),
        "month": ("ماه اخیر", "qdr:m", 31)}

DEFAULT_SEARCH = {
    "keywords": [],
    "countries": [],
    "remote_anywhere": True,
    "cities": "",
    "work_modes": ["onsite", "hybrid", "remote"],
    "job_types": ["full_time"],
    "seniority": [],
    "exclude": [],
    "max_age": "week",
    "site_groups": ["country", "ats", "linkedin", "remote"],
    "custom_sites": [],
    "source_serper": True,
    "source_himalayas": True,
    "source_arbeitnow": False,
    "results_per_query": 10,
    "max_queries": 20,
    "max_new_per_run": 60,
    "language": "",
}


def catalogue() -> dict:
    return {
        "countries": [{"code": k, "fa": v[0], "en": v[1], "boards": v[3]} for k, v in COUNTRIES.items()],
        "site_groups": [{"id": k, "fa": v[0], "sites": v[1]} for k, v in SITE_GROUPS.items()],
        "job_types": [{"id": k, "fa": v[0]} for k, v in JOB_TYPES.items()],
        "work_modes": [{"id": k, "fa": v} for k, v in WORK_MODES.items()],
        "seniority": [{"id": k, "fa": v[0]} for k, v in SENIORITY.items()],
        "ages": [{"id": k, "fa": v[0]} for k, v in AGES.items()],
    }


def _list(v, allowed=None, limit=40, maxlen=80):
    if isinstance(v, str):
        v = re.split(r"[\n,،]", v)
    out = []
    for x in v or []:
        x = re.sub(r"[\"\r\n]", " ", str(x)).strip()[:maxlen]
        if x and (allowed is None or x in allowed) and x not in out:
            out.append(x)
    return out[:limit]


def clean_search(data: dict) -> dict:
    s = dict(DEFAULT_SEARCH)
    s["keywords"] = _list(data.get("keywords"), limit=25)
    s["countries"] = _list(data.get("countries"), allowed=COUNTRIES)
    s["remote_anywhere"] = bool(data.get("remote_anywhere"))
    s["cities"] = re.sub(r"[\"\r\n]", " ", str(data.get("cities") or "")).strip()[:200]
    s["work_modes"] = _list(data.get("work_modes"), allowed=WORK_MODES) or list(WORK_MODES)
    s["job_types"] = _list(data.get("job_types"), allowed=JOB_TYPES)
    s["seniority"] = _list(data.get("seniority"), allowed=SENIORITY)
    s["exclude"] = _list(data.get("exclude"), limit=40)
    s["max_age"] = data.get("max_age") if data.get("max_age") in AGES else "week"
    s["site_groups"] = _list(data.get("site_groups"), allowed=SITE_GROUPS)
    sites = []
    for x in _list(data.get("custom_sites"), limit=30, maxlen=120):
        x = re.sub(r"^https?://", "", x).strip("/ ")
        if re.fullmatch(r"[A-Za-z0-9.-]+\.[A-Za-z]{2,}(/[\w./-]*)?", x):
            sites.append(x)
    s["custom_sites"] = sites
    for k in ("source_serper", "source_himalayas", "source_arbeitnow"):
        s[k] = bool(data.get(k))
    for k, lo, hi in (("results_per_query", 10, 100), ("max_queries", 1, 200), ("max_new_per_run", 5, 500)):
        try:
            s[k] = max(lo, min(hi, int(float(data.get(k) or DEFAULT_SEARCH[k]))))
        except (TypeError, ValueError):
            s[k] = DEFAULT_SEARCH[k]
    s["language"] = data.get("language") if data.get("language") in ("", "en", "fa", "de", "fr", "nl", "tr", "ar") else ""
    return s


# --------------------------------------------------------------------------- query planning

def _chunks(items, n):
    return [items[i:i + n] for i in range(0, len(items), n)]


def _modifiers(s) -> str:
    parts = []
    jt = [JOB_TYPES[t][1] for t in s["job_types"] if JOB_TYPES[t][1]]
    if jt and "full_time" not in s["job_types"]:
        parts.append("(" + " OR ".join(f'"{t}"' for t in jt) + ")" if len(jt) > 1 else f'"{jt[0]}"')
    sen = [SENIORITY[x][1] for x in s["seniority"] if SENIORITY[x][1]]
    if sen and "mid" not in s["seniority"]:
        parts.append("(" + " OR ".join(sen) + ")" if len(sen) > 1 else sen[0])
    if s["work_modes"] == ["remote"]:
        parts.append("remote")
    elif s["work_modes"] == ["hybrid"]:
        parts.append("hybrid")
    for ex in s["exclude"][:6]:
        parts.append("-" + (f'"{ex}"' if " " in ex else ex))
    return " ".join(parts)


def plan_queries(s: dict) -> list[dict]:
    """Every Serper query this search would run, interleaved so a cap keeps variety."""
    if not s["keywords"]:
        return []
    targets = [("country", c) for c in s["countries"]]
    if s["remote_anywhere"]:
        targets.append(("remote", None))
    mods = _modifiers(s)
    groups_by_target = []
    for kind, code in targets:
        sites_sets = []
        for g in s["site_groups"]:
            if g == "country":
                if kind == "country":
                    sites_sets.append(("country", COUNTRIES[code][3]))
            elif g == "remote":
                if kind == "remote":
                    sites_sets.append(("remote", SITE_GROUPS["remote"][1]))
            else:
                sites_sets.append((g, SITE_GROUPS[g][1]))
        if s["custom_sites"]:
            sites_sets.append(("custom", s["custom_sites"]))
        groups_by_target.append((kind, code, sites_sets))
    buckets = []
    for kw in s["keywords"]:
        for kind, code, sites_sets in groups_by_target:
            for gname, sites in sites_sets:
                for chunk in _chunks(sites, 5):
                    site_q = "(" + " OR ".join(f"site:{x}" for x in chunk) + ")" if len(chunk) > 1 else f"site:{chunk[0]}"
                    where = ""
                    if kind == "country":
                        where = s["cities"] or COUNTRIES[code][1]
                        if gname == "country" and not s["cities"]:
                            where = ""  # the board is already national
                    elif gname != "remote":
                        where = "remote"
                    q = " ".join(x for x in (f'"{kw}"', where if " " not in where else f'"{where}"', mods, site_q) if x)
                    gl = code if kind == "country" else (s["countries"][0] if s["countries"] else "us")
                    hl = s["language"] or (COUNTRIES[code][2] if kind == "country" else "en")
                    buckets.append({"q": q, "gl": gl, "hl": hl, "kw": kw, "target": code or "remote", "group": gname})
    # interleave by (keyword, target) so the cap samples everything a little
    by = {}
    for b in buckets:
        by.setdefault((b["kw"], b["target"]), []).append(b)
    lists = list(by.values())
    out = []
    while any(lists):
        for lst in lists:
            if lst:
                out.append(lst.pop(0))
    return out


# --------------------------------------------------------------------------- HTTP

def _get_json(url, headers=None, data=None, timeout=30):
    h = {"User-Agent": UA, "Accept": "application/json"}
    h.update(headers or {})
    req = urllib.request.Request(url, data=data, headers=h)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def serper_search(key: str, q: str, gl: str = "us", hl: str = "en", num: int = 10, tbs: str = "", page: int = 1) -> dict:
    body = {"q": q, "gl": gl, "hl": hl, "num": num}
    if tbs:
        body["tbs"] = tbs
    if page > 1:
        body["page"] = page
    return _get_json("https://google.serper.dev/search", headers={"X-API-KEY": key, "Content-Type": "application/json"},
                     data=json.dumps(body).encode("utf-8"))


def serper_test(key: str) -> dict:
    t0 = time.time()
    try:
        d = serper_search(key, "data scientist site:jobs.lever.co", num=10)
        return {"ok": True, "ms": int((time.time() - t0) * 1000), "results": len(d.get("organic") or []),
                "credits": d.get("credits")}
    except urllib.error.HTTPError as e:
        return {"ok": False, "error": f"HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:300]}"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)[:300]}


# --------------------------------------------------------------------------- result parsing

SUFFIX = re.compile(r"\s*[|\-–—]\s*(LinkedIn|Indeed(\.com)?|Glassdoor|StepStone|Jobinja|جابینجا|جاب ?ویژن|Jobvision|"
                    r"Bayt\.com|Seek|Reed\.co\.uk|Totaljobs|XING|Welcome to the Jungle|Workable|Lever|Greenhouse|"
                    r"Ashby|SmartRecruiters|Built In|Dice|Wellfound|We Work Remotely)\s*$", re.I)


def _path_parts(url):
    p = urllib.parse.urlsplit(url)
    return p.netloc.lower(), [x for x in p.path.split("/") if x], p.query


def is_posting(url: str) -> bool:
    host, parts, query = _path_parts(url)
    path = "/" + "/".join(parts)
    low = path.lower()
    if any(x in low for x in ("/search", "/browse", "/category", "/categories", "/tag/", "/jobs-in-", "/salaries", "/companies/reviews")):
        return False
    if re.search(r"(^|&)(q|query|keywords|search)=", query):
        return "indeed" in host and "jk=" in query
    if "linkedin.com" in host:
        return "/jobs/view/" in low
    if "indeed." in host:
        return "viewjob" in low or "jk=" in query or "/rc/clk" in low
    if "greenhouse.io" in host:
        return "/jobs/" in low
    if host.startswith("jobs.lever.co") or host.startswith("jobs.ashbyhq.com"):
        return len(parts) >= 2
    if "workable.com" in host:
        return "/j/" in low
    if "smartrecruiters.com" in host or "myworkdayjobs.com" in host:
        return len(parts) >= 2
    if "jobinja.ir" in host:
        return "/jobs/" in low and len(parts) >= 4
    if "jobvision.ir" in host:
        return bool(re.search(r"/jobs/\d+", low))
    if "glassdoor" in host:
        return "job-listing" in low
    if "stepstone" in host:
        return "stellenangebote--" in low or "/job/" in low
    if "seek.com.au" in host or "bayt.com" in host:
        return "/job/" in low
    if "weworkremotely.com" in host:
        return "/remote-jobs/" in low and len(parts) >= 2
    if "remoteok.com" in host:
        return "/remote-jobs/" in low and len(parts) >= 2
    return len(parts) >= 2 and low not in ("/jobs", "/careers", "/en/jobs")


def parse_title(title: str, url: str) -> tuple[str, str | None, str | None]:
    """(job title, company or None, location or None) from a search result."""
    t = SUFFIX.sub("", (title or "").strip())
    t = re.sub(r"\s*\.\.\.$|…$", "", t).strip()
    host, parts, _ = _path_parts(url)
    company, loc = None, None
    m = re.match(r"^(.*?) hiring (.*?)(?: in (.*?))?$", t)
    if "linkedin.com" in host and m:
        return m.group(2).strip(), m.group(1).strip(), (m.group(3) or "").strip() or None
    m = re.match(r"^Job Application for (.*?) at (.*)$", t)
    if m:
        return m.group(1).strip(), m.group(2).strip(), None
    slug_hosts = ("greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com", "apply.workable.com", "jobs.smartrecruiters.com")
    if any(h in host for h in slug_hosts) and parts:
        company = parts[0].replace("-", " ").replace("_", " ").title()
    m = re.match(r"^(.*?)\s+(?:at|@|bei|chez)\s+(.*)$", t)
    if m and not company:
        return m.group(1).strip(), m.group(2).strip(), None
    if " - " in t or " – " in t or " | " in t:
        segs = [x.strip() for x in re.split(r"\s+[-–|]\s+", t) if x.strip()]
        if company and len(segs) > 1 and segs[0].lower() == company.lower():
            return " - ".join(segs[1:]), company, None
        if len(segs) >= 2 and not company:
            if "jobs.lever.co" in host:
                return " - ".join(segs[1:]), segs[0], None
            return segs[0], segs[1] if len(segs[1]) < 60 else None, segs[2] if len(segs) > 2 and len(segs[2]) < 60 else None
        t = segs[0]
    return t, company, loc


def parse_date(s: str | None) -> str | None:
    if not s:
        return None
    s = s.strip().lower()
    today = dt.date.today()
    m = re.match(r"(\d+)\s+(minute|hour|day|week|month)s?\s+ago", s)
    if m:
        n, unit = int(m.group(1)), m.group(2)
        days = {"minute": 0, "hour": 0, "day": n, "week": 7 * n, "month": 30 * n}[unit]
        return (today - dt.timedelta(days=days)).isoformat()
    for fmt in ("%b %d, %Y", "%d %b %Y", "%Y-%m-%d"):
        try:
            return dt.datetime.strptime(s.title() if "%b" in fmt else s, fmt).date().isoformat()
        except ValueError:
            pass
    return None


def _fit(title: str, text: str, keywords: list[str]) -> str:
    tl, xl = title.lower(), (text or "").lower()
    words = [k.lower() for k in keywords]
    if any(k in tl for k in words):
        return "high"
    if any(all(w in tl for w in k.split()) for k in words):
        return "high"
    if any(k in xl for k in words):
        return "medium"
    return "low"


def _excluded(title: str, s: dict) -> bool:
    tl = title.lower()
    return any(ex.lower() in tl for ex in s["exclude"])


# --------------------------------------------------------------------------- sources

def from_serper(key, s, log, offset=0) -> tuple[list, int, int]:
    plan = plan_queries(s)
    if not plan:
        return [], 0, 0
    n = min(s["max_queries"], len(plan))
    start = offset % len(plan)
    picked = (plan[start:] + plan[:start])[:n]
    tbs = AGES[s["max_age"]][1]
    jobs, used = [], 0
    for b in picked:
        try:
            d = serper_search(key, b["q"], gl=b["gl"], hl=b["hl"], num=s["results_per_query"], tbs=tbs)
            used += 1
        except urllib.error.HTTPError as e:
            msg = e.read().decode("utf-8", "replace")[:200]
            log("warn", f"Serper خطای {e.code}: {msg}")
            if e.code in (401, 403, 429):
                break
            continue
        except Exception as e:  # noqa: BLE001
            log("warn", f"Serper در دسترس نبود: {e}")
            break
        found = 0
        for r in d.get("organic") or []:
            url = r.get("link") or ""
            if not url.startswith(("http://", "https://")) or not is_posting(url):
                continue
            title, company, loc = parse_title(r.get("title", ""), url)
            if not title or _excluded(title, s):
                continue
            jobs.append({"title": title[:200], "company": company, "url": url, "location": loc or (
                COUNTRIES[b["target"]][1] if b["target"] in COUNTRIES else "Remote"),
                "posted_date": parse_date(r.get("date")), "deadline": None, "employment_type": None,
                "fit": _fit(title, r.get("snippet", ""), s["keywords"]), "status": "new",
                "portal": "dashboard-serper", "source": "websearch", "snippet": (r.get("snippet") or "")[:300]})
            found += 1
        log("tool", f"Google: {b['q'][:150]}  ←  {found} آگهی")
    return jobs, used, (start + n) % len(plan)


HIM_TYPES = {"full_time": "Full Time", "part_time": "Part Time", "contract": "Contractor", "freelance": "Contractor",
             "internship": "Intern"}


def from_himalayas(s, log) -> list:
    jobs = []
    if not (s["remote_anywhere"] or "remote" in s["work_modes"]):
        return jobs
    countries = [c.upper() for c in s["countries"]] or [None]
    for kw in s["keywords"][:8]:
        for c in countries[:5]:
            params = {"q": kw, "sort": "recent"}
            if c and not s["remote_anywhere"]:
                params["country"] = c
            try:
                d = _get_json("https://himalayas.app/jobs/api/search?" + urllib.parse.urlencode(params))
            except Exception as e:  # noqa: BLE001
                log("warn", f"Himalayas در دسترس نبود: {e}")
                return jobs
            max_days = AGES[s["max_age"]][2]
            n = 0
            for j in d.get("jobs") or []:
                title = (j.get("title") or "").strip()
                url = j.get("applicationLink") or j.get("guid") or ""
                if not title or not url.startswith("http") or _excluded(title, s):
                    continue
                pub = j.get("pubDate")
                pdate = dt.date.fromtimestamp(pub).isoformat() if isinstance(pub, (int, float)) else None
                if pdate and (dt.date.today() - dt.date.fromisoformat(pdate)).days > max_days:
                    continue
                exp = j.get("expiryDate")
                et = (j.get("employmentType") or "").lower()
                if s["job_types"] and et and not any(HIM_TYPES[t].lower() == et for t in s["job_types"]):
                    continue
                locs = ", ".join(x.get("name", "") for x in j.get("locationRestrictions") or [] if isinstance(x, dict))
                jobs.append({"title": title[:200], "company": j.get("companyName"), "url": url,
                             "location": "Remote" + (f" ({locs})" if locs else " (worldwide)"),
                             "posted_date": pdate,
                             "deadline": dt.date.fromtimestamp(exp).isoformat() if isinstance(exp, (int, float)) else None,
                             "employment_type": None, "fit": _fit(title, j.get("excerpt", ""), s["keywords"]),
                             "status": "new", "portal": "dashboard-himalayas", "source": "cli"})
                n += 1
            log("tool", f"Himalayas: «{kw}»{' ' + c if c and not s['remote_anywhere'] else ''}  ←  {n} آگهی")
            time.sleep(0.5)
    return jobs


def from_arbeitnow(s, log) -> list:
    jobs = []
    if not ("de" in s["countries"] or s["remote_anywhere"]):
        return jobs
    max_days = AGES[s["max_age"]][2]
    kws = [k.lower() for k in s["keywords"]]
    for page in (1, 2, 3):
        try:
            d = _get_json(f"https://www.arbeitnow.com/api/job-board-api?page={page}")
        except Exception as e:  # noqa: BLE001
            log("warn", f"Arbeitnow در دسترس نبود: {e}")
            break
        items = d.get("data") or []
        for j in items:
            title = (j.get("title") or "").strip()
            hay = (title + " " + " ".join(j.get("tags") or [])).lower()
            if not title or not any(k in hay or all(w in hay for w in k.split()) for k in kws) or _excluded(title, s):
                continue
            remote = bool(j.get("remote"))
            if "de" not in s["countries"] and not remote:
                continue
            if s["work_modes"] == ["remote"] and not remote:
                continue
            ts = j.get("created_at")
            pdate = dt.date.fromtimestamp(ts).isoformat() if isinstance(ts, (int, float)) else None
            if pdate and (dt.date.today() - dt.date.fromisoformat(pdate)).days > max_days:
                continue
            jobs.append({"title": title[:200], "company": j.get("company_name"), "url": j.get("url"),
                         "location": (j.get("location") or "Germany") + (" (remote)" if remote else ""),
                         "posted_date": pdate, "deadline": None, "employment_type": None,
                         "fit": _fit(title, " ".join(j.get("tags") or []), s["keywords"]),
                         "status": "new", "portal": "dashboard-arbeitnow", "source": "cli"})
        if len(items) < 50:
            break
        time.sleep(0.5)
    log("tool", f"Arbeitnow  ←  {len(jobs)} آگهی مرتبط")
    return jobs


# --------------------------------------------------------------------------- run

def collect(root: Path, s: dict, serper_key: str, log, offset: int = 0) -> dict:
    """Run every enabled source, store new jobs via tools/scrape_state.py. Returns a summary."""
    if not s["keywords"]:
        raise ValueError("در صفحهٔ «جستجو» حداقل یک عنوان شغلی یا کلیدواژه وارد کن")
    all_jobs, used, new_offset = [], 0, offset
    if s["source_serper"]:
        if serper_key:
            j, used, new_offset = from_serper(serper_key, s, log, offset)
            all_jobs += j
        else:
            log("warn", "کلید Serper تنظیم نشده؛ جستجوی گوگل انجام نشد.")
    if s["source_himalayas"]:
        all_jobs += from_himalayas(s, log)
    if s["source_arbeitnow"]:
        all_jobs += from_arbeitnow(s, log)
    # in-run dedup by URL, high fit first, cap
    seen, uniq = set(), []
    order = {"high": 0, "medium": 1, "low": 2}
    for j in sorted(all_jobs, key=lambda x: order[x["fit"]]):
        u = j["url"].rstrip("/")
        if u not in seen:
            seen.add(u)
            uniq.append(j)
    today = dt.date.today().isoformat()
    for j in uniq:
        j["first_seen"] = today
        j.pop("snippet", None)
    added, counts = [], {}
    if uniq:
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as fh:
            json.dump(uniq, fh, ensure_ascii=False)
            tmp = fh.name
        try:
            cand = subprocess.run([sys.executable, str(root / "tools" / "scrape_state.py"), "candidates", "--results", tmp],
                                  capture_output=True, text=True, cwd=str(root), encoding="utf-8", timeout=120,
                                  **_flags())
            if cand.returncode != 0:
                raise RuntimeError(cand.stderr.strip() or "scrape_state candidates failed")
            sel = json.loads(cand.stdout)["selected"][: s["max_new_per_run"]]
            Path(tmp).write_text(json.dumps(sel, ensure_ascii=False), encoding="utf-8")
            if sel:
                st = subprocess.run([sys.executable, str(root / "tools" / "scrape_state.py"), "store", "--results", tmp],
                                    capture_output=True, text=True, cwd=str(root), encoding="utf-8", timeout=120,
                                    **_flags())
                if st.returncode != 0:
                    raise RuntimeError(st.stderr.strip() or "scrape_state store failed")
                out = json.loads(st.stdout)
                added, counts = out.get("added", []), out
            else:
                counts = json.loads(cand.stdout)
        finally:
            Path(tmp).unlink(missing_ok=True)
    return {"found": len(uniq), "added": len(added), "already_seen": counts.get("already_seen", 0),
            "already_applied": counts.get("already_applied", 0), "serper_queries": used, "offset": new_offset,
            "high": sum(1 for j in uniq if j["fit"] == "high")}


def _flags():
    import os
    return {"creationflags": 0x08000000} if os.name == "nt" else {}
