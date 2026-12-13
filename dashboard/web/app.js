"use strict";
/* AI Job Search dashboard - vanilla JS, no build step.
   Everything that comes from postings or Claude is untrusted text: it only ever
   reaches the page through esc() or textContent. */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fa = (n) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString("fa-IR"));
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "")) ? String(u) : "");

const S = { view: "home", ov: null, jobs: [], apps: [], statuses: [], runs: [], status: null, sel: null,
  logAfter: 0, jobF: "top", appF: "open", q: "", cfg: null, lastSig: "", activeIds: new Set() };

const TITLES = { home: "خانه", jobs: "فرصت‌ها", apps: "درخواست‌ها", search: "جستجو", runs: "فعالیت‌ها",
  auto: "خودکارسازی", settings: "تنظیمات" };
const SUBS = {
  jobs: "آگهی‌های پیداشده، با امتیازی که Claude بر اساس پروفایلت داده است.",
  apps: "رزومه‌ها و کاورلترهای ساخته‌شده، وضعیت هر درخواست و زمان مصاحبه‌ها.",
  search: "مشخص کن دنبال چه کاری هستی، در کدام کشورها و از چه منابعی. این تنظیمات هم در جستجوی دستی و هم در اجرای خودکار استفاده می‌شوند.",
  runs: "هر کاری که برنامه انجام داده یا در حال انجامش است، با گزارش کامل.",
  auto: "برنامه را طوری تنظیم کن که شبانه‌روز خودش کار کند.",
  settings: "سرویس‌دهندهٔ هوش مصنوعی، وضعیت نصب‌ها و تنظیمات پیشرفته.",
};
const PORTAL_LABEL = { "dashboard-serper": "گوگل", "dashboard-himalayas": "Himalayas", "dashboard-arbeitnow": "Arbeitnow", websearch: "جستجوی وب" };
const VERDICT = { "Strong Fit": "خیلی مناسب", "Good Fit": "مناسب", "Moderate Fit": "متوسط", "Weak Fit": "ضعیف", "Poor Fit": "نامناسب" };
const JSTATUS = { new: "بدون امتیاز", ranked: "امتیازدار", skipped: "کنار گذاشته در جستجو", expired: "منقضی", unreachable: "باز نشد" };
const FIT = { high: "تطابق اولیه بالا", medium: "تطابق اولیه متوسط", low: "تطابق اولیه کم" };
const ETYPE = { full_time: "تمام‌وقت", part_time: "پاره‌وقت", contract: "قراردادی", freelance: "فریلنس" };
const ASTATUS = { drafted: "پیش‌نویس (ارسال‌نشده)", applied: "ارسال شد", interview: "مصاحبه", offer: "پیشنهاد کاری",
  hired: "استخدام شدم 🎉", rejected: "رد شد", no_response: "بی‌پاسخ", offer_declined: "پیشنهاد را رد کردم", withdrawn: "انصراف دادم" };
const FINAL = new Set(["rejected", "no_response", "no response", "offer_declined", "offer declined", "withdrawn", "hired"]);
const RSTATUS = { queued: "در صف", running: "در حال اجرا", done: "تمام شد", failed: "ناموفق", cancelled: "لغو شد", interrupted: "قطع شد" };

/* ------------------------------------------------------------------ api */
async function api(path, body) {
  const opt = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard": "1" }, body: JSON.stringify(body) };
  const r = await fetch(path, opt);
  let data = {};
  try { data = await r.json(); } catch (_) { /* empty */ }
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}
function toast(msg, bad = false) {
  const t = document.createElement("div");
  t.className = "toast" + (bad ? " bad" : "");
  t.textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), 5000);
}
function fmtTime(s) {
  if (!s) return "-";
  const d = new Date(s);
  if (isNaN(d)) return s;
  return d.toLocaleString("fa-IR", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
function fmtDate(s) {
  if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return s || "";
  const d = new Date(s.slice(0, 10) + "T12:00:00");
  return isNaN(d) ? s : d.toLocaleDateString("fa-IR", { year: "numeric", month: "short", day: "numeric" });
}
function rel(s) {
  if (!s) return "";
  const diff = (new Date(s) - Date.now()) / 60000;
  const a = Math.abs(diff);
  const txt = a < 1 ? "کمتر از یک دقیقه" : a < 60 ? `${fa(Math.round(a))} دقیقه` : a < 1440 ? `${fa(Math.round(a / 60))} ساعت` : `${fa(Math.round(a / 1440))} روز`;
  return diff >= 0 ? `${txt} دیگر` : `${txt} پیش`;
}
function daysLeft(d) {
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  return Math.round((new Date(d + "T23:59:59") - Date.now()) / 86400000);
}
function scoreCls(s) {
  if (typeof s !== "number") return "none";
  return s >= 75 ? "s75" : s >= 60 ? "s60" : s >= 45 ? "s45" : "s0";
}

/* ------------------------------------------------------------------ markdown (small, safe) */
function inline(s) {
  let h = esc(s);
  h = h.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
  h = h.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  h = h.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => {
    const raw = u.replace(/&amp;/g, "&");
    if (/^https?:\/\//i.test(raw)) return `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`;
    if (/^\/files\//.test(raw)) return `<a href="${u}" target="_blank">${t}</a>`;
    return t;
  });
  h = h.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (m, p, u) => `${p}<a href="${u}" target="_blank" rel="noopener noreferrer" dir="ltr">${u.length > 60 ? u.slice(0, 57) + "…" : u}</a>`);
  return h;
}
function md(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  let out = "", i = 0, para = [];
  const flush = () => { if (para.length) { out += `<p dir="auto">${inline(para.join(" "))}</p>`; para = []; } };
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      flush(); const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++; out += `<pre>${esc(buf.join("\n"))}</pre>`; continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      flush();
      const cells = (r) => r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      let h = `<table dir="auto"><thead><tr>${cells(l).map((c) => `<th dir="auto">${inline(c)}</th>`).join("")}</tr></thead><tbody>`;
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i])) { h += `<tr>${cells(lines[i]).map((c) => `<td dir="auto">${inline(c)}</td>`).join("")}</tr>`; i++; }
      out += h + "</tbody></table>"; continue;
    }
    let m;
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { flush(); const n = Math.min(4, m[1].length); out += `<h${n} dir="auto">${inline(m[2])}</h${n}>`; i++; continue; }
    if (/^\s*([-*]|\d+[.)])\s+/.test(l)) {
      flush(); const ordered = /^\s*\d/.test(l); let h = ordered ? "<ol dir=\"auto\">" : "<ul dir=\"auto\">";
      while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i])) { h += `<li>${inline(lines[i].replace(/^\s*([-*]|\d+[.)])\s+/, ""))}</li>`; i++; }
      out += h + (ordered ? "</ol>" : "</ul>"); continue;
    }
    if (/^\s*(---|\*\*\*)\s*$/.test(l)) { flush(); out += "<hr>"; i++; continue; }
    if (!l.trim()) { flush(); i++; continue; }
    para.push(l.trim()); i++;
  }
  flush();
  return out;
}

/* ------------------------------------------------------------------ navigation */
function go(view) {
  if (!TITLES[view]) view = "home";
  S.view = view;
  $$("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === view));
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + view));
  $("#view-title").textContent = TITLES[view];
  $("#view-sub").textContent = SUBS[view] || "";
  document.body.dataset.view = view;
  document.title = TITLES[view] + " - AI Job Search";
  window.scrollTo(0, 0);
  if (location.hash !== "#" + view) history.replaceState(null, "", "#" + view);
  refreshView();
}
async function refreshView() {
  try {
    if (S.view === "home") { await Promise.all([loadOverview(), loadJobs(), loadRuns()]); renderHome(); }
    if (!["home", "auto", "settings"].includes(S.view)) loadOverview().catch(() => {});
    if (S.view === "jobs") { await loadJobs(); renderJobs(); }
    if (S.view === "apps") { await loadApps(); renderApps(); }
    if (S.view === "runs") { await loadRuns(); renderRuns(); }
    if (S.view === "search" && !S.searchDirty && !(S.search && $("#view-search").contains(document.activeElement))) { await loadSearch(); renderSearch(); }
    if (S.view === "auto" || S.view === "settings") { await Promise.all([loadOverview(), loadConfig(), loadProviders()]); renderConfig(); renderChecks(); renderAutoHero(); renderProviders(); }
  } catch (e) { toast("خطا در بارگذاری: " + e.message, true); }
}
const loadOverview = async () => { S.ov = await api("/api/overview"); renderSide(); };
const loadJobs = async () => { S.jobs = (await api("/api/jobs")).jobs; $("#nav-jobs").textContent = topJobs().length ? fa(topJobs().length) : ""; };
const loadApps = async () => { const d = await api("/api/applications"); S.apps = d.applications; S.statuses = d.statuses; };
const loadRuns = async () => { S.runs = (await api("/api/runs")).runs; };
const loadConfig = async () => { S.cfg = await api("/api/config"); };
const loadSearch = async () => { const d = await api("/api/search"); S.search = d.search; S.cat = d.catalogue; S.serperKey = d.serper_key; S.plan = d; };

/* ------------------------------------------------------------------ actions */
async function run(action, extra = {}) {
  try {
    if (window.Notification && Notification.permission === "default") Notification.requestPermission();
    const d = await api("/api/run", { action, ...extra });
    toast("به صف اضافه شد: " + d.run.label);
    S.sel = d.run.id; S.logAfter = 0;
    await poll(true);
    return d.run;
  } catch (e) { toast(e.message, true); }
}
async function terminal(command, arg = "") {
  try {
    const d = await api("/api/terminal", { command, arg });
    const msg = d.opened ? "پنجرهٔ ترمینال باز شد" : "این دستور را در ترمینال پوشهٔ پروژه اجرا کن:";
    const box = $("#term-out");
    if (box) box.innerHTML = `${esc(msg)} <code>${esc(d.command)}</code>`;
    toast(d.opened ? msg : msg + " " + d.command);
  } catch (e) { toast(e.message, true); }
}

/* ------------------------------------------------------------------ home */
function renderSide() {
  const sc = S.ov && S.ov.schedule;
  if (!sc) return;
  $("#side-sched").innerHTML = sc.enabled
    ? `⟳ خودکار <b>روشن</b> · بعدی ${esc(rel(sc.next_run))}`
    : `<a data-goto="auto">⟳ خودکار خاموش است</a>`;
}
function setupSteps() {
  const ov = S.ov, c = ov.checks;
  const steps = [
    { ok: ov.claude.found, txt: "نصب Claude Code و ورود به حساب (یک‌بار <code>claude</code> را در ترمینال اجرا کن)", act: "" },
    { ok: !ov.windows || c.git_bash, txt: "نصب Git for Windows (Claude Code روی ویندوز به آن نیاز دارد)", act: "" },
    { ok: c.profile, txt: "ساخت پروفایل شغلی با <code>/setup</code> (رزومه‌ات را می‌خواند و سؤال می‌پرسد)", act: "setup" },
    { ok: ov.search && ov.search.keywords > 0, txt: "تعیین کار و کشورهای هدف در صفحهٔ «جستجو» (و کلید Serper برای جستجوی گوگل)", act: "search" },
    { ok: c.lualatex && c.xelatex, txt: "نصب LaTeX برای ساخت PDF رزومه (MiKTeX)", act: "", opt: true },
    { ok: ov.schedule.enabled, txt: "روشن کردن کار خودکار ۲۴ساعته", act: "auto" },
  ];
  return steps;
}
function renderHome() {
  const ov = S.ov; if (!ov) return;
  const steps = setupSteps();
  const pending = steps.filter((s) => !s.ok && !s.opt);
  $("#setup-box").innerHTML = pending.length ? `<div class="card setup"><h2>برای شروع</h2><ol>${steps.map((s) => `<li class="${s.ok ? "ok" : ""}">${s.txt}${s.opt ? ' <span class="muted small">(اختیاری)</span>' : ""}
      ${!s.ok && s.act === "setup" ? ' <button class="ghost" data-term="setup">باز کردن ترمینال ←</button>' : ""}
      ${!s.ok && s.act === "auto" ? ' <button class="ghost" data-goto="auto">تنظیم ←</button>' : ""}
      ${!s.ok && s.act === "search" ? ' <button class="ghost" data-goto="search">تنظیم ←</button>' : ""}</li>`).join("")}</ol>
      <p class="muted small">جزئیات نصب در صفحهٔ «تنظیمات» و فایل <code>dashboard/README_FA.md</code>.</p></div>` : "";
  heroCmd();
  const c = ov.counts;
  const k = [["seen", "آگهی دیده‌شده"], ["ranked", "امتیاز گرفته"], ["strong", "خیلی مناسب (۷۵+)", 1], ["drafted", "رزومهٔ آماده (ارسال‌نشده)", 1], ["applied", "ارسال‌شده"], ["interview", "مصاحبه"]];
  $("#kpis").innerHTML = k.map(([key, l, hl]) => `<div class="kpi${hl ? " hl" : ""}"><div class="v">${fa(c[key])}</div><div class="l">${l}</div></div>`).join("");
  const top = topJobs().slice(0, 5);
  $("#top-jobs").innerHTML = top.length ? top.map((j) => `<div class="it"><div class="score sm ${scoreCls(j.rank_score)}">${fa(j.rank_score)}</div>
      <div class="grow"><div class="t" dir="auto">${esc(j.title)}</div><div class="s" dir="auto">${esc(j.company || "")}${j.location ? " · " + esc(j.location) : ""}</div></div>
      ${j.url ? `<a href="${esc(j.url)}" target="_blank" rel="noopener noreferrer" class="small">آگهی ↗</a>` : ""}</div>`).join("")
    : `<div class="empty">هنوز آگهی امتیازداری نیست. «اجرای کامل» را بزن.</div>`;
  const rs = S.runs.filter((r) => !r.pipeline_id).slice(0, 6);
  $("#home-runs").innerHTML = rs.length ? rs.map(runItemHtml).join("") : `<div class="empty">هنوز اجرایی نبوده.</div>`;
}

/* ------------------------------------------------------------------ jobs */
function isOpen(j) { const d = daysLeft(j.deadline); return d === null || d >= 0; }
function topJobs() {
  return S.jobs.filter((j) => j.status === "ranked" && !j.hidden && !j.in_tracker && j.location_verdict !== "FAIL" && j.language_gate !== "FAIL" && isOpen(j))
    .sort((a, b) => (b.rank_score ?? -1) - (a.rank_score ?? -1));
}
function filteredJobs() {
  const q = S.q.trim().toLowerCase();
  let list;
  const byScore = (a, b) => (b.rank_score ?? -1) - (a.rank_score ?? -1) || String(b.first_seen || "").localeCompare(String(a.first_seen || ""));
  switch (S.jobF) {
    case "top": list = topJobs(); break;
    case "ranked": list = S.jobs.filter((j) => j.status === "ranked" && !j.hidden).sort(byScore); break;
    case "new": list = S.jobs.filter((j) => ["new", "unreachable"].includes(j.status) && !j.hidden).sort(byScore); break;
    case "closed": list = S.jobs.filter((j) => j.hidden || ["expired", "skipped"].includes(j.status) || j.location_verdict === "FAIL" || j.language_gate === "FAIL").sort(byScore); break;
    default: list = S.jobs.filter((j) => !j.hidden).sort(byScore);
  }
  if (q) list = list.filter((j) => [j.title, j.company, j.location, j.portal].join(" ").toLowerCase().includes(q));
  return list;
}
function jobHtml(j) {
  const b = [];
  if (j.rank_verdict) b.push(`<span class="b ${j.rank_score >= 75 ? "good" : j.rank_score >= 60 ? "acc" : ""}">${esc(VERDICT[j.rank_verdict] || j.rank_verdict)}</span>`);
  else if (j.fit) b.push(`<span class="b">${esc(FIT[j.fit] || j.fit)}</span>`);
  if (j.status !== "ranked") b.push(`<span class="b">${esc(JSTATUS[j.status] || j.status || "")}</span>`);
  const dl = daysLeft(j.deadline);
  if (dl !== null) b.push(`<span class="b ${dl < 0 ? "bad" : dl <= 7 ? "warn" : ""}">${dl <= 7 && dl >= 0 ? "🔥 " : ""}مهلت: ${esc(fmtDate(j.deadline))}</span>`);
  if (j.employment_type) b.push(`<span class="b">${esc(ETYPE[j.employment_type] || j.employment_type)}</span>`);
  if (j.location_verdict === "FAIL") b.push(`<span class="b bad">مکان مناسب نیست</span>`);
  if (j.location_verdict === "FLAG") b.push(`<span class="b warn">⚠ مکان/سفر را بررسی کن</span>`);
  if (j.language_gate === "FAIL") b.push(`<span class="b bad" dir="auto">زبان: ${esc(j.language_note || "زبان لازم را نداری")}</span>`);
  if (j.language_gate === "FLAG") b.push(`<span class="b warn" dir="auto">⚠ زبان: ${esc(j.language_note || "")}</span>`);
  if (j.guard && !/^(posting_guard: )?clean$/i.test(j.guard)) b.push(`<span class="b warn" dir="auto">⚠ متن آگهی مشکوک است - با دقت بخوان</span>`);
  if (j.portal) {
    const lbl = PORTAL_LABEL[j.portal] || j.portal;
    b.push(j.portal === "dashboard-himalayas"
      ? `<a class="b src" href="https://himalayas.app" target="_blank" rel="noopener noreferrer">منبع: Himalayas</a>`
      : `<span class="b src">منبع: ${esc(lbl)}</span>`);
  }
  if (j.in_tracker) b.push(`<span class="b acc">در فهرست درخواست‌ها</span>`);
  else if (j.auto_drafted) b.push(`<span class="b acc">رزومه درخواست شد</span>`);
  if (j.status === "unreachable" && j.last_fetch_error) b.push(`<span class="b warn" dir="auto">باز نشد: ${esc(j.last_fetch_error)}</span>`);
  const sg = (j.strengths.length || j.gaps.length) ? `<details><summary>چرا این امتیاز؟</summary><div class="sg">
      <div><h4>نقاط قوت</h4><ul>${j.strengths.map((x) => `<li dir="auto">${esc(x)}</li>`).join("") || "<li>-</li>"}</ul></div>
      <div><h4>کمبودها</h4><ul>${j.gaps.map((x) => `<li dir="auto">${esc(x)}</li>`).join("") || "<li>-</li>"}</ul></div></div></details>` : "";
  const meta = [j.company, j.location, j.first_seen ? "دیده‌شده " + fmtDate(j.first_seen) : ""].filter(Boolean).map((x) => `<bdi>${esc(x)}</bdi>`).join(" · ");
  return `<div class="job" data-key="${esc(j.key)}">
    <div class="score ${scoreCls(j.rank_score)}">${typeof j.rank_score === "number" ? fa(j.rank_score) : "؟"}</div>
    <div class="body"><div class="title" dir="auto">${esc(j.title)}</div><div class="meta">${meta}</div>
      <div class="badges">${b.join("")}</div>${sg}
    <div class="acts">
      ${j.url ? `<a class="btn" href="${esc(j.url)}" target="_blank" rel="noopener noreferrer">دیدن آگهی ↗</a>` : ""}
      ${j.url && !j.in_tracker ? `<button class="primary" data-apply="${esc(j.key)}">ساخت رزومه</button>` : ""}
      ${j.url ? `<button data-applyterm="${esc(j.key)}" title="اجرای تعاملی در ترمینال">در ترمینال</button>` : ""}
      <button class="ghost" data-hide="${esc(j.key)}">${j.hidden ? "نمایش دوباره" : "پنهان کن"}</button>
    </div></div></div>`;
}
function renderJobs() {
  $$("#job-filter button").forEach((b) => b.classList.toggle("on", b.dataset.f === S.jobF));
  const list = filteredJobs();
  const empty = S.jobs.length ? "موردی با این فیلتر نیست." : "هنوز آگهی‌ای پیدا نشده. اول در صفحهٔ «جستجو» مشخص کن دنبال چه کاری هستی، بعد «ذخیره و جستجوی الان» را بزن.";
  $("#job-list").innerHTML = list.length ? list.slice(0, 250).map(jobHtml).join("") + (list.length > 250 ? `<p class="muted">${fa(list.length - 250)} مورد دیگر - جستجو را دقیق‌تر کن.</p>` : "")
    : `<div class="card empty">${empty}</div>`;
}

/* ------------------------------------------------------------------ applications */
function fileLinks(f, label) {
  if (!f || !f.path) return "";
  if (f.pdf) return `<a href="/files/${encodeURI(f.pdf)}" target="_blank">${label} PDF</a>`;
  if (f.exists) return `<a href="/files/${encodeURI(f.path)}" target="_blank">${label} (سورس)</a>`;
  return `<span class="muted">${label}: نیست</span>`;
}
function renderApps() {
  $$("#app-filter button").forEach((b) => b.classList.toggle("on", b.dataset.f === S.appF));
  $("#nav-apps").textContent = S.apps.filter((a) => a.status.trim().toLowerCase() === "drafted").length ? fa(S.apps.filter((a) => a.status.trim().toLowerCase() === "drafted").length) : "";
  let list = S.apps;
  if (S.appF === "open") list = list.filter((a) => !FINAL.has(a.status.trim().toLowerCase()));
  if (S.appF === "drafted") list = list.filter((a) => a.status.trim().toLowerCase() === "drafted");
  if (!list.length) {
    $("#app-list").innerHTML = `<div class="card empty">${S.apps.length ? "موردی با این فیلتر نیست." : "هنوز درخواستی نساخته‌ای. از تب آگهی‌ها روی «ساخت رزومه» بزن یا لینک آگهی را بالا بگذار."}</div>`;
    return;
  }
  $("#app-list").innerHTML = `<table class="tbl"><thead><tr><th>تاریخ</th><th>شرکت و نقش</th><th>وضعیت</th><th>امتیاز</th><th>مهلت</th><th>فایل‌ها</th><th></th></tr></thead><tbody>
    ${list.map((a) => {
      const st = a.status.trim().toLowerCase();
      const opts = S.statuses.map((s) => `<option value="${s}" ${s === st ? "selected" : ""}>${esc(ASTATUS[s] || s)}</option>`).join("")
        + (S.statuses.includes(st) ? "" : `<option selected>${esc(a.status)}</option>`);
      const dl = daysLeft(a.deadline);
      return `<tr data-line="${a.line}"><td>${esc(fmtDate(a.date))}</td>
        <td><b dir="auto">${esc(a.company)}</b><div class="muted small" dir="auto">${esc(a.role)}</div></td>
        <td><select data-line="${a.line}" class="st-sel">${opts}</select></td>
        <td>${a.fit_rating ? `<div class="score sm ${scoreCls(Number(a.fit_rating))}">${fa(a.fit_rating)}</div>` : "-"}</td>
        <td>${a.deadline ? `<span class="${dl !== null && dl <= 7 ? "b warn" : ""}">${esc(fmtDate(a.deadline))}</span>` : "-"}</td>
        <td class="files">${fileLinks(a.cv, "رزومه")} ${fileLinks(a.cover, "کاورلتر")} ${a.source ? `<a href="${esc(a.source)}" target="_blank" rel="noopener noreferrer">آگهی ↗</a>` : ""}</td>
        <td><button class="ghost" data-cal="${a.line}">📅 تقویم</button><button class="ghost" data-interview="${esc(a.company)}">آمادگی مصاحبه</button><button class="ghost" data-outcome="${esc(a.company + " " + a.role)}">ثبت نتیجه</button></td></tr>`;
    }).join("")}</tbody></table>
    <p class="muted small">وقتی رزومه را خودت فرستادی، وضعیت را روی «ارسال شد» بگذار. برای بایگانی کامل و ایمیل تشکر/پیگیری، «ثبت نتیجه» را بزن (در ترمینال).</p>`;
}

/* ------------------------------------------------------------------ runs */
function runItemHtml(r) {
  const cost = typeof r.cost_usd === "number" && !r.provider ? ` · <span dir="ltr">$${r.cost_usd.toFixed(2)}</span>` : (r.provider ? ` · ${esc(r.provider)}` : "");
  return `<div class="run-item it ${S.sel === r.id ? "sel" : ""} ${r.pipeline_id ? "child" : ""}" data-run-id="${r.id}">
    <div class="dot ${r.status}"></div><div class="grow"><div class="t" dir="auto">${esc(r.label)}</div>
    <div class="s">${esc(RSTATUS[r.status] || r.status)} · ${esc(fmtTime(r.started || r.created))}${r.trigger === "schedule" ? " · خودکار" : ""}${cost}</div></div></div>`;
}
function renderRuns() {
  const top = S.runs.filter((r) => !r.pipeline_id);
  const kids = {};
  S.runs.filter((r) => r.pipeline_id).forEach((r) => (kids[r.pipeline_id] ||= []).push(r));
  const html = top.map((r) => runItemHtml(r) + (kids[r.id] || []).slice().reverse().map(runItemHtml).join("")).join("");
  $("#run-list").innerHTML = html || `<div class="empty">هنوز اجرایی نبوده.</div>`;
  if (!S.sel && S.runs.length) S.sel = S.runs[0].id;
  if (S.sel) renderRunDetail(true);
}
async function renderRunDetail(reset) {
  const id = S.sel; if (!id) return;
  let r;
  try { r = await api("/api/runs/" + id); } catch (_) { return; }
  if (S.sel !== id) return;
  const box = $("#run-detail");
  if (reset || !box.dataset.id || box.dataset.id !== id) {
    S.logAfter = 0;
    box.dataset.id = id;
    box.innerHTML = `<div class="run-head"><div><h2 dir="auto"><span class="dot ${r.status}"></span>${esc(r.label)}</h2>
      <div class="muted small" id="rd-meta"></div></div><div id="rd-btn"></div></div>
      <div class="logbox" id="rd-log"></div><div class="result md" id="rd-result"></div>`;
  }
  const cost = r.provider ? ` · سرویس‌دهنده: ${r.provider}` : typeof r.cost_usd === "number" ? ` · هزینهٔ تخمینی $${r.cost_usd.toFixed(2)}` : "";
  $("#rd-meta").textContent = `${RSTATUS[r.status] || r.status} · شروع: ${fmtTime(r.started)} · پایان: ${fmtTime(r.finished)}${cost}${r.denials ? ` · ${r.denials} مجوز رد شد` : ""}`;
  $(".run-detail h2 .dot").className = "dot " + r.status;
  $("#rd-btn").innerHTML = ["queued", "running"].includes(r.status) ? `<button class="danger" data-cancel="${r.id}">توقف</button>` : "";
  const lg = await api(`/api/runs/${id}/log?after=${S.logAfter}`);
  if (S.sel !== id) return;
  const logEl = $("#rd-log");
  const atBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
  lg.lines.forEach((l) => {
    const d = document.createElement("div");
    d.className = "l-" + l.k;
    const ts = document.createElement("span"); ts.className = "ts"; ts.textContent = (l.t || "").slice(11, 19);
    d.appendChild(ts); d.appendChild(document.createTextNode(l.x));
    logEl.appendChild(d);
  });
  S.logAfter = lg.total;
  if (!logEl.childElementCount) logEl.textContent = r.status === "queued" ? "در صف منتظر است…" : "";
  if (atBottom || reset) logEl.scrollTop = logEl.scrollHeight;
  const res = r.result || (r.error ? "**خطا:** " + r.error : "");
  const resEl = $("#rd-result");
  if (resEl.dataset.v !== res) { resEl.dataset.v = res; resEl.innerHTML = res ? `<h3>گزارش نهایی</h3>${md(res)}` : ""; }
}

/* ------------------------------------------------------------------ config / checks */
const CFG_KEYS = ["schedule_enabled", "interval_hours", "step_collect", "step_scrape", "step_rank", "step_auto_apply", "auto_apply_threshold", "auto_apply_max",
  "rank_limit", "scrape_focus", "scrape_broad", "telegram_token", "telegram_chat_id", "notify_min_score", "permission_mode", "model",
  "max_budget_usd", "report_language", "run_timeout_minutes", "claude_path", "extra_allowed_tools"];
function renderConfig() {
  if (!S.cfg) return;
  CFG_KEYS.forEach((k) => {
    const el = $("#c-" + k); if (!el) return;
    if (el.type === "checkbox") el.checked = !!S.cfg[k];
    else {
      const v = String(S.cfg[k] ?? "");
      if (el.tagName === "SELECT" && ![...el.options].some((o) => o.value === v)) el.add(new Option(v, v));
      el.value = v;
    }
  });
  $("#paths").innerHTML = S.ov ? `پوشهٔ پروژه: <code>${esc(S.ov.root)}</code> · تنظیمات و لاگ‌ها: <code>${esc(S.ov.data_dir)}</code>` : "";
}
function collectConfig() {
  const o = {};
  CFG_KEYS.forEach((k) => { const el = $("#c-" + k); if (el) o[k] = el.type === "checkbox" ? el.checked : el.value; });
  return o;
}
async function saveConfig(extra = {}) {
  try {
    S.cfg = await api("/api/config", { ...collectConfig(), ...extra });
    toast("ذخیره شد");
    await loadOverview(); renderConfig(); renderAutoHero();
  } catch (e) { toast(e.message, true); }
}
function renderAutoHero() {
  const ov = S.ov; if (!ov) return;
  const sc = ov.schedule, on = sc.enabled;
  const el = $("#auto-hero");
  el.classList.toggle("on", on);
  el.innerHTML = `<div class="big-ico">${on ? "⟳" : "⏸"}</div><div class="grow">
    <h2>${on ? "کار خودکار روشن است" : "کار خودکار خاموش است"}</h2>
    <div class="muted">${on ? `هر ${fa(sc.interval_hours)} ساعت یک‌بار اجرا می‌شود. اجرای بعدی: <b>${esc(fmtTime(sc.next_run))}</b> (${esc(rel(sc.next_run))})`
      : "با روشن کردنش، تا وقتی این برنامه و کامپیوتر روشن‌اند، خودش آگهی پیدا می‌کند، امتیاز می‌دهد و برای بهترین‌ها رزومه می‌سازد."}
    ${sc.last_pipeline ? `<br>آخرین اجرای کامل: ${esc(fmtTime(sc.last_pipeline))}` : ""}</div></div>
    <button class="${on ? "" : "primary"}" id="toggle-sched">${on ? "خاموش کن" : "روشن کن"}</button>`;
}
function renderChecks() {
  const ov = S.ov; if (!ov) return;
  const c = ov.checks, cl = ov.claude;
  const row = (st, t, s) => `<div class="check-row"><div class="st ${st}">${st === "ok" ? "✓" : st === "no" ? "✕" : "!"}</div><div class="grow"><b>${t}</b><div class="s">${s}</div></div></div>`;
  const rows = [
    row(cl.found ? "ok" : "no", "Claude Code", cl.found ? `<span dir="ltr">${esc(cl.version || "")}</span> · <code>${esc(cl.path)}</code>${cl.kind === "cmd" ? "<br>⚠ نسخهٔ npm از طریق cmd اجرا می‌شود؛ اگر لینک‌ها خراب شدند، نصب بومی (claude.exe) را پیشنهاد می‌کنم." : ""}`
      : `پیدا نشد. در PowerShell اجرا کن: <code>irm https://claude.ai/install.ps1 | iex</code> سپس یک‌بار <code>claude</code> را اجرا کن و وارد حسابت شو. (اشتراک Pro/Max یا اعتبار API لازم است.)`),
  ];
  if (ov.windows) rows.push(row(c.git_bash ? "ok" : "no", "Git for Windows", c.git_bash ? "نصب است" : `لازم است: <a href="https://git-scm.com/downloads/win" target="_blank" rel="noopener noreferrer">دانلود Git for Windows</a>`));
  rows.push(row(c.profile ? "ok" : "no", "پروفایل شغلی (CLAUDE.md)", c.profile ? "پر شده" : `هنوز خالی است. <button class="ghost" data-term="setup">اجرای /setup در ترمینال</button>`));
  const sr = ov.search || {};
  rows.push(row(sr.keywords ? "ok" : "no", "تنظیمات جستجو", sr.keywords ? `${fa(sr.keywords)} عنوان شغلی · ${fa(sr.countries)} کشور${sr.remote ? " + ریموت" : ""}` : `هنوز تعیین نشده. <button class="ghost" data-goto="search">رفتن به صفحهٔ جستجو</button>`));
  rows.push(row(sr.serper ? "ok" : "opt", "کلید Serper (جستجوی گوگل)", sr.serper ? "تنظیم شده؛ Claude هم در حالت لیارا از همین برای جستجوی وب استفاده می‌کند" : "بدون آن فقط Himalayas و Arbeitnow جستجو می‌شوند"));
  rows.push(row(c.portals.length ? "ok" : "opt", "پورتال‌های Claude (اختیاری)", c.portals.length ? c.portals.map((p) => `${esc(p.name)}${p.enabled ? "" : " (خاموش)"}`).join("، ")
    : `لازم نیست؛ فقط برای «جستجوی هوشمند Claude» (<code>/scrape</code>) استفاده می‌شوند.`));
  rows.push(row(c.bun ? "ok" : "opt", "Bun", c.bun ? "نصب است" : "فقط برای پورتال‌ها لازم است"));
  rows.push(row(c.lualatex && c.xelatex ? "ok" : "opt", "LaTeX (lualatex / xelatex)", c.lualatex && c.xelatex ? "نصب است" : `برای ساخت PDF رزومه لازم است: <a href="https://miktex.org/download" target="_blank" rel="noopener noreferrer">Basic MiKTeX</a> (راهنما در SETUP.md)`));
  rows.push(row("ok", "Python", esc(c.python)));
  $("#checks").innerHTML = rows.join("");
}

/* ------------------------------------------------------------------ polling */
async function poll(force = false) {
  let st;
  try { st = await api("/api/status"); } catch (_) { setActivity(null); return; }
  S.status = st;
  setActivity(st);
  const ids = new Set(st.active.map((a) => a.id));
  for (const id of S.activeIds) if (!ids.has(id)) finished(id);
  S.activeIds = ids;
  const sig = [st.active.map((a) => a.id + a.status).join(","), st.last_finished, st.mtime, st.next_run].join("|");
  if (force || sig !== S.lastSig) {
    S.lastSig = sig;
    if (S.view === "runs") { await loadRuns(); renderRuns(); }
    else refreshView();
  } else if (S.view === "runs" && S.sel && st.active.some((a) => a.id === S.sel)) {
    renderRunDetail(false);
  }
}
async function finished(id) {
  try {
    const r = await api("/api/runs/" + id);
    if (r.pipeline_id) return;
    const ok = r.status === "done";
    toast(`${ok ? "✓" : "✕"} ${r.label}: ${RSTATUS[r.status] || r.status}`, !ok);
    if (window.Notification && Notification.permission === "granted" && document.hidden) new Notification("دستیار کاریابی", { body: `${r.label}: ${RSTATUS[r.status] || r.status}` });
  } catch (_) { /* ignore */ }
}
function setActivity(st) {
  const el = $("#activity");
  if (!st) { el.className = "pill busy"; el.textContent = "ارتباط با سرور قطع است"; return; }
  const running = st.active.find((a) => a.status === "running" && !a.pipeline_id) || st.active.find((a) => a.status === "running");
  const sub = st.active.find((a) => a.status === "running" && a.pipeline_id);
  const queued = st.active.filter((a) => a.status === "queued").length;
  $("#nav-runs").textContent = st.active.length ? fa(st.active.length) : "";
  if (!running && !queued) { el.className = "pill idle"; el.textContent = "بیکار"; return; }
  el.className = "pill busy";
  el.innerHTML = `<span class="spin"></span><span dir="auto">${esc(sub ? sub.label : running ? running.label : "در صف")}</span>${queued ? ` <span>(+${fa(queued)} در صف)</span>` : ""}`;
}

/* ------------------------------------------------------------------ events */
document.addEventListener("click", async (e) => {
  const t = e.target.closest("button, a, .run-item");
  if (!t) return;
  const d = t.dataset;
  if (d.view) { e.preventDefault(); go(d.view); return; }
  if (d.goto) {
    e.preventDefault();
    if (d.goto === "apply-new") { go("apps"); setTimeout(() => $("#apply-url").focus(), 50); } else go(d.goto);
    return;
  }
  if (d.run) {
    if (d.run === "pipeline" && !confirm("اجرای کامل شروع شود؟ مراحل: جستجو، امتیازدهی، و اگر در «خودکارسازی» روشن باشد، ساخت رزومه برای بهترین‌ها.")) return;
    run(d.run); return;
  }
  if (d.term) { terminal(d.term); return; }
  if (d.runId) { S.sel = d.runId; if (S.view !== "runs") go("runs"); else { $$(".run-item").forEach((x) => x.classList.toggle("sel", x.dataset.runId === S.sel)); renderRunDetail(true); } return; }
  if (d.cancel) { try { await api(`/api/runs/${d.cancel}/cancel`, {}); toast("درخواست توقف فرستاده شد"); poll(true); } catch (er) { toast(er.message, true); } return; }
  if (d.apply) {
    const j = S.jobs.find((x) => x.key === d.apply); if (!j) return;
    if (!confirm(`برای «${j.title}» در ${j.company || "?"} رزومه و کاورلتر ساخته شود؟\n(چند دقیقه طول می‌کشد. ارسال نمی‌شود.)`)) return;
    run("apply", { url: j.url, key: j.key, label: `${j.title} @ ${j.company || ""}` }); return;
  }
  if (d.applyterm) { const j = S.jobs.find((x) => x.key === d.applyterm); if (j) terminal("apply", j.url); return; }
  if (d.hide) {
    const j = S.jobs.find((x) => x.key === d.hide);
    try { await api("/api/jobs/hide", { key: d.hide, unhide: j && j.hidden }); await loadJobs(); renderJobs(); } catch (er) { toast(er.message, true); }
    return;
  }
  if (d.interview) { terminal("interview", d.interview); return; }
  if (d.cal) { openCal(Number(d.cal)); return; }
  if (d.calGo) { calendarExport(Number(d.calGo), d.calMode); return; }
  if (d.pact) { providerAction(d.pact, d.pid); return; }
  if (d.preset) { applyPreset(d.preset); return; }
  if (d.outcome) { terminal("outcome", d.outcome); return; }
  if (t.id === "toggle-sched") { await saveConfig({ schedule_enabled: !S.ov.schedule.enabled }); return; }
});
$("#activity").addEventListener("click", () => go("runs"));
$("#job-filter").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { S.jobF = b.dataset.f; renderJobs(); } });
$("#app-filter").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { S.appF = b.dataset.f; renderApps(); } });
$("#job-search").addEventListener("input", (e) => { S.q = e.target.value; renderJobs(); });
$("#app-list").addEventListener("change", async (e) => {
  const s = e.target.closest(".st-sel"); if (!s) return;
  try {
    const line = Number(s.dataset.line), val = s.value;
    await api("/api/applications/status", { line, status: val }); toast("وضعیت به‌روز شد: " + (ASTATUS[val] || val)); await loadApps(); renderApps();
    if (val === "interview") { openCal(line); toast("زمان مصاحبه را وارد کن تا به تقویمت اضافه شود"); }
  }
  catch (er) { toast(er.message, true); await loadApps(); renderApps(); }
});
$("#apply-go").addEventListener("click", async () => {
  const url = $("#apply-url").value.trim(), text = $("#apply-text").value.trim();
  if (!url && text.length < 200) { toast("لینک آگهی یا متن کامل آگهی (دست‌کم ۲۰۰ نویسه) را وارد کن", true); return; }
  const r = await run("apply", url ? { url } : { text });
  if (r) { $("#apply-url").value = ""; $("#apply-text").value = ""; }
});
$("#save-auto").addEventListener("click", () => saveConfig());
$("#save-tg").addEventListener("click", () => saveConfig());
$("#save-settings").addEventListener("click", () => saveConfig());
$("#run-now").addEventListener("click", async () => {
  if (!confirm("اجرای کامل همین الان شروع شود؟")) return;
  try { await saveConfig(); await api("/api/schedule/run-now", {}); toast("تا چند ثانیهٔ دیگر شروع می‌شود"); setTimeout(() => poll(true), 1500); } catch (e) { toast(e.message, true); }
});
$("#test-tg").addEventListener("click", async () => {
  try { await saveConfig(); const d = await api("/api/telegram/test", {}); toast(d.ok ? "پیام آزمایشی فرستاده شد ✓" : "نشد: " + d.info, !d.ok); } catch (e) { toast(e.message, true); }
});
$("#recheck").addEventListener("click", async () => { await api("/api/claude/recheck", {}); await loadOverview(); renderChecks(); toast("بررسی شد"); });
$("#custom-go").addEventListener("click", async () => {
  const p = $("#custom-prompt").value.trim(); if (!p) return;
  if (await run("custom", { prompt: p })) $("#custom-prompt").value = "";
});



/* ------------------------------------------------------------------ AI providers */
const PRESETS = {
  liara: { name: "لیارا", kind: "openai", base_url: "https://ai.liara.ir/api/<WORKSPACE_ID>/v1", auth: "bearer",
    hint: "در کنسول لیارا ← هوش مصنوعی، سرویس خودت را باز کن: baseUrl را کامل کپی کن و از همان‌جا کلید API بساز. بعد «دریافت فهرست مدل‌ها» را بزن." },
  openrouter: { name: "OpenRouter", kind: "openai", base_url: "https://openrouter.ai/api/v1", auth: "bearer", hint: "کلید را از openrouter.ai/keys بساز." },
  anthropic: { name: "Anthropic API", kind: "anthropic", base_url: "https://api.anthropic.com", auth: "x-api-key", hint: "کلید را از platform.claude.com بساز. مدل را خالی بگذار تا پیش‌فرض Claude Code استفاده شود." },
  openai: { name: "", kind: "openai", base_url: "", auth: "bearer", hint: "آدرسی که سرویس‌دهنده برای OpenAI SDK می‌دهد (معمولاً به ‎/v1 ختم می‌شود)." },
  "anthropic-compat": { name: "", kind: "anthropic", base_url: "", auth: "bearer", hint: "آدرس ریشهٔ gateway، بدون ‎/v1 در انتها." },
};
const loadProviders = async () => { S.prov = await api("/api/providers"); };
function provLine(p) {
  return `${p.kind === "openai" ? "سازگار با OpenAI (از طریق مترجم داخلی)" : "سازگار با Anthropic"} · ${p.model ? esc(p.model) : "مدل پیش‌فرض"} · <span dir="ltr">${esc(p.base_url)}</span>`;
}
function renderProviders() {
  if (!S.prov) return;
  const act = S.prov.active;
  const items = [`<div class="prov ${act === "subscription" ? "on" : ""}"><div class="radio"></div><div class="grow"><div class="t">ورود خود Claude Code</div>
      <div class="s">اشتراک Claude (Pro/Max) یا کلیدی که موقع اجرای claude وارد کرده‌ای</div></div>
      ${act === "subscription" ? '<span class="b good">فعال</span>' : '<button data-pact="activate" data-pid="subscription">فعال کن</button>'}</div>`]
    .concat(S.prov.providers.map((p) => `<div class="prov ${act === p.id ? "on" : ""}"><div class="radio"></div><div class="grow"><div class="t" dir="auto">${esc(p.name)}</div>
      <div class="s">${provLine(p)}</div></div>
      ${act === p.id ? '<span class="b good">فعال</span>' : `<button data-pact="activate" data-pid="${esc(p.id)}">فعال کن</button>`}
      <button class="ghost" data-pact="test" data-pid="${esc(p.id)}">تست</button>
      <button class="ghost" data-pact="edit" data-pid="${esc(p.id)}">ویرایش</button>
      <button class="ghost danger" data-pact="delete" data-pid="${esc(p.id)}">حذف</button></div>`));
  $("#prov-list").innerHTML = items.join("");
}
function provForm(p) {
  S.editId = p && p.id || null;
  $("#prov-form").hidden = false;
  $("#pf-title").textContent = p && p.id ? "ویرایش: " + p.name : "سرویس‌دهندهٔ جدید";
  $("#pf-name").value = p ? p.name || "" : "";
  $("#pf-kind").value = p ? p.kind || "openai" : "openai";
  $("#pf-base").value = p ? p.base_url || "" : "";
  $("#pf-key").value = p ? p.api_key || "" : "";
  $("#pf-model").value = p ? p.model || "" : "";
  $("#pf-small").value = p ? p.small_model || "" : "";
  $("#pf-max").value = p && p.max_tokens ? p.max_tokens : "";
  $("#pf-auth").value = p ? p.auth || "bearer" : "bearer";
  $("#pf-headers").value = p ? p.extra_headers || "" : "";
  $("#pf-base-hint").textContent = p && p.hint ? p.hint : "";
  $("#pf-result").textContent = "";
  kindNote();
  $("#prov-form").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function applyPreset(k) {
  const pr = PRESETS[k]; if (!pr) return;
  const keep = { id: S.editId, api_key: $("#pf-key").value, model: $("#pf-model").value, small_model: $("#pf-small").value };
  provForm({ ...pr, ...keep, name: pr.name || $("#pf-name").value });
  $$("#pf-presets button").forEach((b) => b.classList.toggle("on", b.dataset.preset === k));
  if (/<WORKSPACE_ID>/.test(pr.base_url)) { const el = $("#pf-base"); el.focus(); const i = el.value.indexOf("<WORKSPACE_ID>"); el.setSelectionRange(i, i + 14); }
}
function kindNote() {
  const openai = $("#pf-kind").value === "openai";
  $("#pf-auth-wrap").style.display = openai ? "none" : "";
  $("#pf-note").innerHTML = openai
    ? "Claude Code فقط زبان Anthropic را می‌فهمد؛ داشبورد خودش یک مترجم داخلی روی همین کامپیوتر اجرا می‌کند و کلیدت از آن بیرون نمی‌رود. در این حالت <b>جستجوی وب (WebSearch) کار نمی‌کند</b>، پس برای پیدا کردن آگهی حتماً یک پورتال کاریابی (مثل LinkedIn) نصب کن. کیفیت کار به مدل بستگی دارد: یک مدل قوی با پنجرهٔ متن بزرگ و پشتیبانی از ابزار (tool calling) انتخاب کن، مثل مدل‌های Claude، GPT-4.1 یا بالاتر."
    : "";
}
function formData() {
  return { id: S.editId, name: $("#pf-name").value, kind: $("#pf-kind").value, base_url: $("#pf-base").value, api_key: $("#pf-key").value,
    model: $("#pf-model").value, small_model: $("#pf-small").value, max_tokens: $("#pf-max").value, auth: $("#pf-auth").value, extra_headers: $("#pf-headers").value };
}
function showTest(d) {
  $("#pf-result").innerHTML = d.ok ? `<span class="ok-txt">✓ وصل شد (${fa(d.ms)} میلی‌ثانیه) · پاسخ مدل: <span dir="auto">${esc(d.reply || "")}</span></span>`
    : `<span class="bad-txt" dir="auto">✕ ${esc(d.error || "")}</span>`;
}
async function providerAction(act, pid) {
  try {
    if (act === "activate") { await api("/api/providers/activate", { id: pid }); await loadProviders(); renderProviders(); loadOverview(); toast("سرویس‌دهنده عوض شد"); }
    if (act === "edit") provForm(S.prov.providers.find((p) => p.id === pid));
    if (act === "delete") { if (!confirm("این سرویس‌دهنده حذف شود؟")) return; await api("/api/providers/delete", { id: pid }); await loadProviders(); renderProviders(); }
    if (act === "test") { toast("در حال تست…"); const d = await api("/api/providers/test", { id: pid, ...S.prov.providers.find((p) => p.id === pid) }); toast(d.ok ? `✓ وصل شد (${fa(d.ms)} ms)` : "✕ " + d.error, !d.ok); }
  } catch (e) { toast(e.message, true); }
}
$("#prov-add").addEventListener("click", () => { provForm(null); $$("#pf-presets button").forEach((b) => b.classList.remove("on")); });
$("#pf-cancel").addEventListener("click", () => { $("#prov-form").hidden = true; });
$("#pf-kind").addEventListener("change", kindNote);
$("#pf-test").addEventListener("click", async () => {
  $("#pf-result").textContent = "در حال تست…";
  try { showTest(await api("/api/providers/test", formData())); } catch (e) { showTest({ ok: false, error: e.message }); }
});
$("#pf-models-btn").addEventListener("click", async () => {
  $("#pf-result").textContent = "در حال دریافت…";
  try {
    const d = await api("/api/providers/models", formData());
    if (!d.ok) return showTest(d);
    $("#pf-models").innerHTML = d.models.map((m) => `<option value="${esc(m)}">`).join("");
    $("#pf-result").innerHTML = `<span class="ok-txt">${fa(d.models.length)} مدل پیدا شد. روی کادر «مدل اصلی» کلیک کن و از فهرست انتخاب کن.</span>`;
    $("#pf-model").focus();
  } catch (e) { showTest({ ok: false, error: e.message }); }
});
$("#pf-save").addEventListener("click", async () => {
  try {
    await api("/api/providers/save", { ...formData(), activate: true });
    $("#prov-form").hidden = true; await loadProviders(); renderProviders(); loadOverview();
    toast("ذخیره و فعال شد. پیشنهاد: یک‌بار «تست» را بزن.");
  } catch (e) { toast(e.message, true); }
});

/* ------------------------------------------------------------------ interview calendar */
function openCal(line) {
  const tr = $(`#app-list tr[data-line="${line}"]`); if (!tr) return;
  const next = tr.nextElementSibling;
  if (next && next.classList.contains("cal-row")) { next.remove(); return; }
  const tmr = new Date(Date.now() + 86400000);
  const ymd = `${tmr.getFullYear()}-${String(tmr.getMonth() + 1).padStart(2, "0")}-${String(tmr.getDate()).padStart(2, "0")}`;
  const row = document.createElement("tr");
  row.className = "cal-row";
  row.innerHTML = `<td colspan="7"><div class="cal-form">
    <div class="field"><label>تاریخ مصاحبه</label><input type="date" id="cal-date-${line}" value="${ymd}"><small id="cal-jal-${line}"></small></div>
    <div class="field"><label>ساعت</label><input type="time" id="cal-time-${line}" value="10:00"></div>
    <div class="field"><label>مدت</label><select id="cal-dur-${line}"><option value="30">۳۰ دقیقه</option><option value="45">۴۵ دقیقه</option><option value="60" selected>۱ ساعت</option><option value="90">۱.۵ ساعت</option><option value="120">۲ ساعت</option></select></div>
    <div class="field" style="flex:1;min-width:200px"><label>مکان یا لینک جلسه</label><input type="text" id="cal-loc-${line}" dir="auto" placeholder="Google Meet / Zoom / آدرس" style="width:100%"></div>
    <button class="primary" data-cal-go="${line}" data-cal-mode="google">افزودن به Google Calendar</button>
    <button data-cal-go="${line}" data-cal-mode="ics">دانلود فایل تقویم (Outlook / Apple)</button>
  </div><p class="muted small">یادآوری‌ها: یک روز و یک ساعت قبل. ساعت به وقت همین کامپیوتر است.</p></td>`;
  tr.after(row);
  const upd = () => { const v = $(`#cal-date-${line}`).value; $(`#cal-jal-${line}`).textContent = v ? new Date(v + "T12:00:00").toLocaleDateString("fa-IR", { dateStyle: "full" }) : ""; };
  $(`#cal-date-${line}`).addEventListener("input", upd); upd();
}
const icsStamp = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsEsc = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
function calendarExport(line, mode) {
  const a = S.apps.find((x) => x.line === line); if (!a) return;
  const date = $(`#cal-date-${line}`).value, time = $(`#cal-time-${line}`).value || "10:00";
  if (!date) { toast("تاریخ را وارد کن", true); return; }
  const start = new Date(`${date}T${time}:00`);
  const end = new Date(start.getTime() + Number($(`#cal-dur-${line}`).value) * 60000);
  const loc = $(`#cal-loc-${line}`).value.trim();
  const title = `مصاحبه: ${a.role} - ${a.company}`;
  const desc = [`مصاحبه برای ${a.role} در ${a.company}`, a.source ? `آگهی: ${a.source}` : "", "آمادگی: در داشبورد روی «آمادگی مصاحبه» بزن (/interview)."].filter(Boolean).join("\n");
  if (mode === "google") {
    const u = new URL("https://calendar.google.com/calendar/render");
    u.search = new URLSearchParams({ action: "TEMPLATE", text: title, dates: `${icsStamp(start)}/${icsStamp(end)}`, details: desc, location: loc }).toString();
    window.open(u.toString(), "_blank", "noopener");
    return;
  }
  const alarm = (trig) => ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + icsEsc(title), "TRIGGER:" + trig, "END:VALARM"];
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//AI Job Search//Dashboard//FA", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "BEGIN:VEVENT",
    `UID:${Date.now()}-${line}@ai-job-search`, `DTSTAMP:${icsStamp(new Date())}`, `DTSTART:${icsStamp(start)}`, `DTEND:${icsStamp(end)}`,
    "SUMMARY:" + icsEsc(title), "DESCRIPTION:" + icsEsc(desc), loc ? "LOCATION:" + icsEsc(loc) : null,
    ...alarm("-P1D"), ...alarm("-PT1H"), "END:VEVENT", "END:VCALENDAR"].filter(Boolean).join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
  link.download = `interview_${String(a.company).replace(/[^\p{L}\p{N}_-]+/gu, "_")}.ics`;
  document.body.appendChild(link); link.click(); link.remove();
  toast("فایل تقویم دانلود شد؛ بازش کن تا به تقویمت اضافه شود");
}

/* ------------------------------------------------------------------ hero command line */
const HERO_CMDS = ["/scrape", "/rank", "/apply <posting-url>", "/interview", "/outcome"];
let heroI = 0;
function heroCmd() {
  const el = $("#hero-cmd-txt"); if (!el || !S.status) return;
  const run = S.status.active.find((a) => a.status === "running" && a.pipeline_id) || S.status.active.find((a) => a.status === "running");
  if (run) { el.textContent = run.label.replace(/[⁦⁩]/g, ""); el.dir = "auto"; return; }
  el.dir = "ltr"; el.textContent = HERO_CMDS[heroI++ % HERO_CMDS.length];
}
setInterval(() => { if (S.view === "home") heroCmd(); }, 3000);

/* ------------------------------------------------------------------ search settings */
function tagValues(name) { return $$(`.tags[data-tags="${name}"] .tag`).map((t) => t.dataset.v); }
function setTags(name, vals) {
  const box = $(`.tags[data-tags="${name}"]`); if (!box) return;
  $$(".tag", box).forEach((t) => t.remove());
  const inp = $("input", box);
  (vals || []).forEach((v) => {
    const t = document.createElement("span");
    t.className = "tag"; t.dataset.v = v; t.dir = "auto";
    t.innerHTML = `${esc(v)}<button type="button" aria-label="حذف">×</button>`;
    box.insertBefore(t, inp);
  });
}
function addTagFromInput(box) {
  const inp = $("input", box);
  const parts = inp.value.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return;
  const name = box.dataset.tags;
  setTags(name, [...new Set([...tagValues(name), ...parts])]);
  inp.value = ""; searchChanged();
}
$$(".tags").forEach((box) => {
  box.addEventListener("click", (e) => {
    if (e.target.matches(".tag button")) { e.target.parentElement.remove(); searchChanged(); return; }
    $("input", box).focus();
  });
  $("input", box).addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTagFromInput(box); }
    else if (e.key === "Backspace" && !e.target.value) { const last = $$(".tag", box).pop(); if (last) { last.remove(); searchChanged(); } }
  });
  $("input", box).addEventListener("blur", () => addTagFromInput(box));
});
function toggles(id, items, selected) {
  $("#" + id).innerHTML = items.map((x) => `<button type="button" data-tog="${esc(x.id || x.code)}" class="${selected.includes(x.id || x.code) ? "on" : ""}" title="${esc(x.en || "")}">${esc(x.fa)}</button>`).join("");
}
function togValues(id) { return $$(`#${id} button.on`).map((b) => b.dataset.tog); }
function renderSearch() {
  const s = S.search, c = S.cat; if (!s || !c) return;
  setTags("keywords", s.keywords); setTags("exclude", s.exclude); setTags("custom_sites", s.custom_sites);
  toggles("s-seniority", c.seniority, s.seniority);
  toggles("s-job_types", c.job_types, s.job_types);
  toggles("s-work_modes", c.work_modes, s.work_modes);
  toggles("s-countries", c.countries, s.countries);
  $("#s-remote_anywhere").checked = s.remote_anywhere;
  $("#s-cities").value = s.cities;
  ["source_serper", "source_himalayas", "source_arbeitnow"].forEach((k) => { $("#s-" + k).checked = s[k]; });
  $("#s-serper-key").value = S.serperKey || "";
  $("#s-site_groups").innerHTML = c.site_groups.map((g) => `<label><input type="checkbox" value="${g.id}" ${s.site_groups.includes(g.id) ? "checked" : ""}>
    <span>${esc(g.fa)}<small>${esc(g.id === "country" ? countryBoards(s.countries) : g.sites.join("  ·  "))}</small></span></label>`).join("");
  $("#s-max_age").innerHTML = c.ages.map((a) => `<option value="${a.id}">${esc(a.fa)}</option>`).join("");
  $("#s-max_age").value = s.max_age;
  $("#s-results_per_query").value = String(s.results_per_query);
  $("#s-language").value = s.language;
  $("#s-max_queries").value = s.max_queries;
  $("#s-max_new_per_run").value = s.max_new_per_run;
  S.searchDirty = false;
  renderSummary(S.plan);
}
function countryBoards(codes) {
  if (!S.cat) return "";
  const list = S.cat.countries.filter((x) => codes.includes(x.code)).flatMap((x) => x.boards);
  return list.length ? list.join("  ·  ") : "(اول کشور انتخاب کن)";
}
function collectSearch() {
  return {
    keywords: tagValues("keywords"), exclude: tagValues("exclude"), custom_sites: tagValues("custom_sites"),
    seniority: togValues("s-seniority"), job_types: togValues("s-job_types"), work_modes: togValues("s-work_modes"),
    countries: togValues("s-countries"), remote_anywhere: $("#s-remote_anywhere").checked, cities: $("#s-cities").value,
    source_serper: $("#s-source_serper").checked, source_himalayas: $("#s-source_himalayas").checked, source_arbeitnow: $("#s-source_arbeitnow").checked,
    site_groups: $$("#s-site_groups input:checked").map((i) => i.value),
    max_age: $("#s-max_age").value, results_per_query: $("#s-results_per_query").value, language: $("#s-language").value,
    max_queries: $("#s-max_queries").value, max_new_per_run: $("#s-max_new_per_run").value,
  };
}
let previewTimer = null;
function searchChanged() {
  S.searchDirty = true;
  const s = collectSearch();
  const cb = $('#s-site_groups input[value="country"]');
  if (cb) cb.parentElement.querySelector("small").textContent = countryBoards(s.countries);
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    try { const d = await api("/api/search/preview", { search: s }); renderSummary({ ...d, search: s }); } catch (_) { /* ignore */ }
  }, 300);
}
function renderSummary(d) {
  if (!d) return;
  const s = d.search || S.search;
  const perRun = d.per_run ?? Math.min(d.plan_count, s.max_queries);
  const runsPerDay = S.ov && S.ov.schedule.enabled ? Math.max(1, Math.round(24 / S.ov.schedule.interval_hours)) : 3;
  const daily = s.source_serper ? perRun * runsPerDay : 0;
  const names = S.cat ? S.cat.countries.filter((x) => s.countries.includes(x.code)).map((x) => x.fa) : [];
  const rows = [
    ["عنوان‌ها", s.keywords.length ? s.keywords.length + " مورد" : "<span class='bad-txt'>هنوز هیچ</span>"],
    ["کشورها", (names.join("، ") || "-") + (s.remote_anywhere ? " + ریموت" : "")],
    ["جستجوهای گوگل ممکن", s.source_serper ? fa(d.plan_count) : "خاموش"],
    ["جستجوی گوگل در هر اجرا", s.source_serper ? fa(perRun) : "-"],
    ["مصرف تقریبی روزانه", s.source_serper ? `${fa(daily)} جستجو (${fa(runsPerDay)} اجرا در روز)` : "-"],
    ["۲۵۰۰ جستجوی رایگان Serper", s.source_serper && daily ? `حدود ${fa(Math.floor(2500 / daily))} روز` : "-"],
  ];
  $("#s-summary").innerHTML = rows.map(([k, v]) => `<div class="summary-row"><span class="muted">${k}</span><b>${v}</b></div>`).join("")
    + (s.source_serper && d.plan_count > perRun ? `<p class="muted small">همهٔ ${fa(d.plan_count)} جستجو در یک اجرا انجام نمی‌شود؛ هر اجرا از جایی که قبلی تمام شد ادامه می‌دهد تا همه پوشش داده شوند.</p>` : "")
    + (s.source_serper && !S.serperKey && !$("#s-serper-key").value ? `<p class="note">برای جستجوی گوگل کلید Serper را در بخش ۳ وارد کن.</p>` : "");
  $("#s-sample").innerHTML = (d.plan_sample || []).map((q) => `<li>${esc(q)}</li>`).join("") || "<li>-</li>";
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-tog]"); if (!b) return;
  b.classList.toggle("on"); searchChanged();
});
$("#view-search").addEventListener("change", (e) => { if (!e.target.closest(".tags")) searchChanged(); });
$("#view-search").addEventListener("input", (e) => { if (e.target.id === "s-cities") searchChanged(); });
async function saveSearch(runAfter) {
  try {
    const key = $("#s-serper-key").value.trim();
    const d = await api("/api/search", { search: collectSearch(), ...(key && key !== "••••" ? { serper_api_key: key } : {}) });
    S.search = d.search; S.searchDirty = false;
    if (key && key !== "••••") { S.serperKey = "••••"; $("#s-serper-key").value = "••••"; }
    loadOverview();
    if (runAfter) {
      if (!S.search.keywords.length) { toast("حداقل یک عنوان شغلی وارد کن", true); return; }
      await run("collect"); go("runs");
    } else toast("ذخیره شد");
  } catch (er) { toast(er.message, true); }
}
$("#s-save").addEventListener("click", () => saveSearch(false));
$("#s-save-run").addEventListener("click", () => saveSearch(true));
$("#s-serper-test").addEventListener("click", async () => {
  $("#s-serper-res").textContent = "در حال تست…";
  try {
    const d = await api("/api/search/test-serper", { serper_api_key: $("#s-serper-key").value.trim() });
    $("#s-serper-res").innerHTML = d.ok ? `<span class="ok-txt">✓ کلید کار می‌کند (${fa(d.results)} نتیجه در ${fa(d.ms)} میلی‌ثانیه)${d.credits ? " · اعتبار مصرفی: " + fa(d.credits) : ""}</span>`
      : `<span class="bad-txt" dir="auto">✕ ${esc(d.error)}</span>`;
  } catch (er) { $("#s-serper-res").innerHTML = `<span class="bad-txt">✕ ${esc(er.message)}</span>`; }
});

/* ------------------------------------------------------------------ start */
window.addEventListener("hashchange", () => go(location.hash.slice(1)));
go(location.hash.slice(1) || "home");
poll(true);
setInterval(poll, 3000);
setInterval(() => { renderSide(); if (S.view === "auto") renderAutoHero(); }, 30000);
