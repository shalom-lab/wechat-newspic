import "./style.css";
import {
  CLAIM_OPTIONS,
  MODE_OPTIONS,
  loadAll,
  saveParams,
  setActivePreset,
  patchActivePreset,
  upsertPreset,
  deletePreset,
  createPreset,
  maskToken,
  presetLabel,
  loadHomeCardFold,
  saveHomeCardFold,
  getDateFilter,
  saveDateFilter,
  getUploadedArticleIds,
  markArticleUploaded,
  type AppState,
  type Preset,
} from "../../utils/storage";
import {
  fetchArticlesIndex,
  fetchRepoBlob,
  fetchRepoShas,
  fetchRepoToc,
  fetchRepoText,
  githubBlobUrl,
  isValidGithubRepo,
  truncateTitle,
  type Article,
  type TocFile,
} from "../../utils/github";
import {
  parseTietuGuideSource,
  pickTocDataFile,
  pickTocGuideFile,
} from "../../utils/toc-guide";
import type { GuideGroup } from "../../utils/toc-guide";
import { blobToDataUrl, markdownToPlainText } from "../../utils/markdown";
import {
  fillWechatEditor,
  type WechatFillPayload,
  type WechatImageFile,
} from "../../utils/wechat-fill";
import { finishScanOnTab, waitScanClearedOnTab } from "../../utils/tietu-cdp";
import {
  buildScheduleSlot,
  clampJitterMax,
  clampYmdToWindow,
  formatHHmm,
  listWindowYmds,
  maxScheduleSlotsFromStart,
  normalizeHHmmInput,
  normalizeYmdInput,
  pad2,
  parseHHmm,
  SCHEDULE_WINDOW_DAYS,
  scheduleWindowEndYmd,
  splitLegacyScheduleAt,
  todayYmd,
  type ScheduleSlot,
} from "../../utils/schedule-time";
import {
  loadArticleCache,
  saveArticleCache,
  loadArticleMarkdown,
  saveArticleMarkdown,
  loadArticleImage,
  saveArticleImage,
  loadTocText,
  listCachedTocFiles,
  syncArticleMarkdowns,
  syncArticleImages,
  syncTocTexts,
  pruneOrphanMarkdowns,
  pruneOrphanImages,
} from "../../utils/articles-db";

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

let state: AppState = loadAll();
let editingToken = "";
let articles: Article[] = [];
let articlesRef = "";
let tocFiles: TocFile[] = [];
let tocRef = "";
let tocPresent = false;
let selectedIds = new Set<string>();
/** 当前仓已成功贴图过的文章 id（持久化，删预设不清） */
let uploadedIds = new Set<string>();
let dateValues: string[] = [];
let filterFromIdx = 0;
let filterToIdx = 0;
let running = false;
/** 扫码卡片：有二维码时展示；点「已扫码，继续」才 resolve */
let qrContinueResolve: (() => void) | null = null;

function reloadUploadedIds() {
  const repo = state.activePreset?.repo || "";
  uploadedIds = getUploadedArticleIds(repo);
}

function setStatus(id: string, text: string, kind: "" | "ok" | "err" = "") {
  const el = $(id);
  el.textContent = text || "";
  el.className = "status" + (kind ? ` ${kind}` : "");
}

function fillSelect(sel: HTMLSelectElement, options: readonly string[], value: string) {
  sel.innerHTML = "";
  for (const opt of options) {
    const o = document.createElement("option");
    o.value = opt;
    o.textContent = opt;
    if (opt === value) o.selected = true;
    sel.appendChild(o);
  }
}

function log(line: string) {
  const box = $("logBox");
  const ts = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  box.textContent += `[${ts}] ${line}\n`;
  box.scrollTop = box.scrollHeight;
}

type QrTaskStatus = "waiting" | "confirmed" | "missing" | "error";
type QrTask = {
  key: string;
  articleId: string;
  title: string;
  scheduleLabel?: string;
  tabId?: number;
  qrUrl?: string;
  status: QrTaskStatus;
  error?: string;
};

let qrTasks: QrTask[] = [];

const QR_STATUS_LABEL: Record<QrTaskStatus, string> = {
  waiting: "待扫码",
  confirmed: "已确认",
  missing: "抓图失败",
  error: "异常",
};

function expandQrCard() {
  const card = $("qrCard");
  if (!card.classList.contains("is-collapsed")) return;
  card.classList.remove("is-collapsed");
  const toggle = card.querySelector<HTMLButtonElement>(".card-toggle");
  if (toggle) toggle.setAttribute("aria-expanded", "true");
  const map = loadHomeCardFold();
  map.qr = false;
  saveHomeCardFold(map);
}

function resetQrCard() {
  qrTasks = [];
  $("qrList").replaceChildren();
  $("qrEmpty").classList.remove("hidden");
  $("qrHint").textContent =
    "多篇定时/立即发表会先逐篇提交并收码，再在这里一起扫；扫完点「全部已扫码」。";
  $("qrContinue").classList.add("hidden");
  $("qrContinue").textContent = "全部已扫码，继续";
  $("qrCard").classList.remove("is-active");
}

function renderQrTasks() {
  const list = $("qrList");
  const empty = $("qrEmpty");
  list.replaceChildren();
  if (!qrTasks.length) {
    empty.classList.remove("hidden");
    $("qrContinue").classList.add("hidden");
    $("qrCard").classList.remove("is-active");
    return;
  }
  empty.classList.add("hidden");
  $("qrCard").classList.add("is-active");
  expandQrCard();

  const waiting = qrTasks.filter((t) => t.status === "waiting" || t.status === "missing").length;
  $("qrHint").textContent = waiting
    ? `共 ${qrTasks.length} 个二维码 · 待处理 ${waiting}：请逐张扫侧栏码（微信页已视觉隐藏）；扫完点「全部已扫码」。`
    : `共 ${qrTasks.length} 个 · 均已确认。`;
  $("qrContinue").classList.toggle("hidden", waiting === 0);
  $("qrContinue").textContent =
    qrTasks.length > 1 ? `全部已扫码，继续（${waiting}/${qrTasks.length}）` : "已扫码，继续";

  for (const task of qrTasks) {
    const item = document.createElement("section");
    item.className = `qr-item is-${task.status === "confirmed" ? "done" : task.status}`;
    item.dataset.key = task.key;

    const head = document.createElement("div");
    head.className = "qr-item-head";
    const left = document.createElement("div");
    const title = document.createElement("p");
    title.className = "qr-item-title";
    title.textContent = task.title;
    const meta = document.createElement("p");
    meta.className = "qr-item-meta";
    meta.textContent = task.scheduleLabel
      ? `定时 ${task.scheduleLabel}`
      : task.error || "立即发表";
    left.append(title, meta);
    const status = document.createElement("span");
    status.className = "qr-item-status";
    status.textContent = QR_STATUS_LABEL[task.status];
    head.append(left, status);
    item.append(head);

    if (task.qrUrl && task.status !== "confirmed") {
      const wrap = document.createElement("div");
      wrap.className = "qr-item-img-wrap";
      const img = document.createElement("img");
      img.className = "qr-item-img";
      img.alt = `${task.title} 验证二维码`;
      img.src = task.qrUrl;
      img.onerror = () => {
        img.remove();
        task.status = "missing";
        status.textContent = QR_STATUS_LABEL.missing;
        item.className = "qr-item is-missing";
      };
      wrap.append(img);
      item.append(wrap);
    } else if (task.status === "missing" || task.status === "error") {
      const tip = document.createElement("p");
      tip.className = "qr-item-meta";
      tip.textContent = task.error || "请到对应公众号标签页扫原码";
      item.append(tip);
    }

    const actions = document.createElement("div");
    actions.className = "qr-item-actions";
    if (task.tabId) {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn shrink";
      openBtn.textContent = "打开原页";
      openBtn.addEventListener("click", () => {
        chrome.tabs.update(task.tabId!, { active: true }).catch(() => {
          log(`  打开原页失败：${task.title}`);
        });
      });
      actions.append(openBtn);
    }
    if (task.status === "waiting" || task.status === "missing") {
      const oneBtn = document.createElement("button");
      oneBtn.type = "button";
      oneBtn.className = "btn shrink";
      oneBtn.textContent = "本篇已扫";
      oneBtn.addEventListener("click", async () => {
        oneBtn.disabled = true;
        if (task.tabId) {
          const fin = await finishScanOnTab(task.tabId).catch(() => ({ knowDismissed: false }));
          if (fin.knowDismissed) log(`  「${task.title}」已点「我知道了」`);
        }
        task.status = "confirmed";
        renderQrTasks();
        maybeResolveQrBatch();
      });
      actions.append(oneBtn);
    }
    if (actions.childNodes.length) item.append(actions);
    list.append(item);
  }

  $("qrCard").scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function pushQrTask(task: QrTask) {
  const i = qrTasks.findIndex((t) => t.key === task.key);
  if (i >= 0) qrTasks[i] = task;
  else qrTasks.push(task);
  renderQrTasks();
}

function markQrTaskConfirmed(key: string) {
  const t = qrTasks.find((x) => x.key === key);
  if (!t || t.status === "confirmed") return;
  t.status = "confirmed";
  renderQrTasks();
  maybeResolveQrBatch();
}

function maybeResolveQrBatch() {
  if (!qrTasks.length) return;
  const pending = qrTasks.some((t) => t.status === "waiting" || t.status === "missing");
  if (pending) return;
  if (qrContinueResolve) {
    const r = qrContinueResolve;
    qrContinueResolve = null;
    r();
  }
}

function hideQrCard() {
  resetQrCard();
  if (qrContinueResolve) {
    const r = qrContinueResolve;
    qrContinueResolve = null;
    r();
  }
}

function waitQrContinue(): Promise<void> {
  return new Promise((resolve) => {
    qrContinueResolve = resolve;
  });
}

/** 批量：并行等各 tab 扫完，或等「全部已扫码」 */
async function awaitQrBatch(logLine: (s: string) => void) {
  if (!qrTasks.length) return;
  renderQrTasks();
  const waiting = qrTasks.filter((t) => t.status === "waiting" || t.status === "missing");
  if (!waiting.length) return;

  logLine(`  集中扫码：${waiting.length} 个二维码（可并行扫，不必等上一篇）`);
  const autoWatchers = waiting
    .filter((t) => t.tabId)
    .map((t) =>
      waitScanClearedOnTab(t.tabId!, 15 * 60 * 1000)
        .then((r) => {
          if (r.cleared) markQrTaskConfirmed(t.key);
        })
        .catch(() => {
          /* 手动仍可用 */
        })
    );

  await Promise.race([Promise.all(autoWatchers), waitQrContinue()]);

  // 手动点全部：给还在 waiting 的收尾
  for (const t of qrTasks) {
    if ((t.status === "waiting" || t.status === "missing") && t.tabId) {
      await finishScanOnTab(t.tabId).catch(() => ({ knowDismissed: false }));
      t.status = "confirmed";
    }
  }
  renderQrTasks();
}

function clearLog() {
  $("logBox").textContent = "";
}

function showView(view: "home" | "settings") {
  $("viewHome").classList.toggle("hidden", view !== "home");
  $("viewSettings").classList.toggle("hidden", view !== "settings");
  document.querySelectorAll<HTMLButtonElement>("#navTabs .tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === view);
  });
  if (view === "home") void hydrateHome();
  if (view === "settings") {
    renderPresetList();
    resetForm();
  }
}

function fillModes(mode: string) {
  const grid = $("modeGrid");
  grid.innerHTML = "";
  for (const m of MODE_OPTIONS) {
    const lab = document.createElement("label");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "mode";
    input.value = m.value;
    input.checked = m.value === mode;
    lab.appendChild(input);
    lab.appendChild(document.createTextNode(m.label));
    grid.appendChild(lab);
  }
  grid.onchange = syncScheduleVisibility;
}

function syncScheduleVisibility() {
  const mode =
    document.querySelector<HTMLInputElement>('input[name="mode"]:checked')?.value || "draft";
  const show = mode === "schedule";
  $("scheduleWrap").classList.toggle("hidden", !show);
  if (show) renderScheduleCalendar();
}

function scheduleSpanCount() {
  return Math.max(1, selectedIds.size);
}

/** 当前起始日在窗口内最多还能排几篇（含起始日当天） */
function scheduleCapFromStart(startYmd?: string): {
  start: string;
  cap: number;
  end: string;
  selected: number;
  overflow: number;
} {
  const start = clampYmdToWindow(
    normalizeYmdInput(startYmd || $<HTMLInputElement>("scheduleDate").value) ||
      todayYmd()
  );
  const cap = maxScheduleSlotsFromStart(start);
  const end = scheduleWindowEndYmd();
  const selected = selectedIds.size;
  return {
    start,
    cap,
    end,
    selected,
    overflow: Math.max(0, selected - cap),
  };
}

function updateScheduleCapHint() {
  const el = $("scheduleCapHint");
  if ($("scheduleWrap").classList.contains("hidden")) {
    el.textContent = "";
    el.classList.remove("warn");
    return;
  }
  const { start, cap, end, selected, overflow } = scheduleCapFromStart();
  if (!selected) {
    el.textContent = `从 ${start} 起最多连排 ${cap} 天（到 ${end}）`;
    el.classList.remove("warn");
    return;
  }
  if (overflow > 0) {
    el.textContent = `已选 ${selected} 篇，超出 ${overflow}：从 ${start} 起窗口只剩 ${cap} 天（末 ${end}）`;
    el.classList.add("warn");
    return;
  }
  el.textContent = `已选 ${selected} 篇 · 可排 ${cap} 天（${start}～${end}）`;
  el.classList.remove("warn");
}

function setScheduleDateValue(ymd: string) {
  $<HTMLInputElement>("scheduleDate").value = ymd;
}

function setScheduleTimeValue(hhmm: string) {
  const hm = parseHHmm(hhmm) || { h: 8, m: 0 };
  const text = formatHHmm(hm.h, hm.m);
  $<HTMLInputElement>("scheduleTime").value = text;
  const hour = $<HTMLSelectElement>("scheduleHour");
  const minute = $<HTMLSelectElement>("scheduleMinute");
  if (hour.options.length) hour.value = String(hm.h);
  if (minute.options.length) minute.value = String(hm.m);
}

function fillTimeSelects() {
  const hour = $<HTMLSelectElement>("scheduleHour");
  const minute = $<HTMLSelectElement>("scheduleMinute");
  hour.innerHTML = "";
  minute.innerHTML = "";
  for (let h = 0; h < 24; h++) {
    const o = document.createElement("option");
    o.value = String(h);
    o.textContent = pad2(h);
    hour.appendChild(o);
  }
  for (let m = 0; m < 60; m++) {
    const o = document.createElement("option");
    o.value = String(m);
    o.textContent = pad2(m);
    minute.appendChild(o);
  }
}

function renderScheduleCalendar() {
  const box = $("scheduleCal");
  if ($("scheduleWrap").classList.contains("hidden")) {
    box.classList.add("hidden");
    updateScheduleCapHint();
    return;
  }
  box.classList.remove("hidden");
  const today = todayYmd();
  const windowDays = new Set(listWindowYmds(today, SCHEDULE_WINDOW_DAYS));
  const start = clampYmdToWindow(
    normalizeYmdInput($<HTMLInputElement>("scheduleDate").value) || today
  );
  if ($<HTMLInputElement>("scheduleDate").value !== start) setScheduleDateValue(start);

  const cap = maxScheduleSlotsFromStart(start);
  // 日历只画窗口内真实可排天数，超出的不假装排上
  const span = Math.min(scheduleSpanCount(), Math.max(1, cap));
  const spanDays = new Set<string>();
  const startDate = new Date(`${start}T00:00:00`);
  for (let i = 0; i < span; i++) {
    const d = new Date(startDate);
    d.setDate(startDate.getDate() + i);
    const ymd = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    if (windowDays.has(ymd)) spanDays.add(ymd);
  }
  updateScheduleCapHint();

  const view = new Date(`${today}T00:00:00`);
  const year = view.getFullYear();
  const month = view.getMonth();
  const first = new Date(year, month, 1);
  const startWeekday = first.getDay();
  const gridStart = new Date(year, month, 1 - startWeekday);

  box.innerHTML = "";
  const head = document.createElement("div");
  head.className = "cal-head";
  head.textContent = `${year}年${month + 1}月`;
  const week = document.createElement("div");
  week.className = "cal-week";
  for (const w of "日一二三四五六") {
    const s = document.createElement("span");
    s.textContent = w;
    week.appendChild(s);
  }
  const grid = document.createElement("div");
  grid.className = "cal-grid";
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    const ymd = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cal-cell";
    const num = document.createElement("span");
    num.textContent = String(d.getDate());
    btn.appendChild(num);
    if (ymd === today) {
      btn.classList.add("today");
      const mark = document.createElement("span");
      mark.className = "mark";
      mark.textContent = "今";
      btn.appendChild(mark);
    }
    if (windowDays.has(ymd)) {
      btn.classList.add("open");
      // 用「勾选篇数」判断该日作起始是否装得下（不用裁切后的 span）
      const want = Math.max(1, selectedIds.size);
      const cellCap = maxScheduleSlotsFromStart(ymd);
      const overflow = want > cellCap;
      if (overflow) {
        btn.disabled = true;
        btn.title = `已选 ${want} 篇，从这天起只剩 ${cellCap} 天（窗口到 ${scheduleWindowEndYmd()}）`;
      } else {
        btn.addEventListener("click", () => {
          setScheduleDateValue(ymd);
          renderScheduleCalendar();
        });
      }
    } else {
      btn.disabled = true;
    }
    if (spanDays.has(ymd)) btn.classList.add("span");
    if (ymd === start) btn.classList.add("start");
    grid.appendChild(btn);
  }
  box.append(head, week, grid);
}

function fillPresetSelect() {
  const sel = $<HTMLSelectElement>("activePreset");
  sel.innerHTML = "";
  if (!state.presets.length) {
    const o = document.createElement("option");
    o.value = "";
    o.textContent = "去「配置」添加";
    sel.appendChild(o);
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  for (const p of state.presets) {
    const o = document.createElement("option");
    o.value = p.id;
    o.textContent = presetLabel(p);
    if (p.id === state.activePresetId) o.selected = true;
    sel.appendChild(o);
  }
}

function showPresetFields(p: Preset | null) {
  $<HTMLInputElement>("accountName").value = p?.accountName || "";
  $<HTMLInputElement>("album").value = p?.album || "";
  $<HTMLTextAreaElement>("footer").value = p?.footer || "";
  fillSelect($<HTMLSelectElement>("presetClaim"), CLAIM_OPTIONS, p?.claimSource || CLAIM_OPTIONS[0]);
  $("pathView").textContent = p?.path || "—";
  $("tokenState").textContent = p?.token ? maskToken(p.token) : "未设";
}

function showRunParams() {
  const params = state.params;
  const presetClaim = state.activePreset?.claimSource || CLAIM_OPTIONS[0];
  fillSelect($<HTMLSelectElement>("claimSource"), CLAIM_OPTIONS, params.claimSource || presetClaim);
  fillModes(params.mode || "draft");
  const legacy = !params.scheduleDate && params.scheduleAt ? splitLegacyScheduleAt(params.scheduleAt) : null;
  setScheduleDateValue(clampYmdToWindow(params.scheduleDate || legacy?.date || todayYmd()));
  setScheduleTimeValue(normalizeHHmmInput(params.scheduleTime || legacy?.time || "08:00") || "08:00");
  $<HTMLInputElement>("scheduleJitter").value = String(
    Number.isFinite(params.scheduleJitterMax) ? params.scheduleJitterMax : 15
  );
  syncScheduleVisibility();
}

function requirePresetReady(): Preset | null {
  const p = state.activePreset;
  if (!p) {
    setStatus("articleStatus", "请先配置预设", "err");
    return null;
  }
  if (!p.token || !p.repo || !p.path) {
    setStatus("articleStatus", "缺少 Token / 仓库 / path", "err");
    return null;
  }
  return p;
}

function uniqueSortedDates(list: Article[]): string[] {
  const set = new Set<string>();
  for (const a of list) {
    if (a.date) set.add(a.date);
  }
  return [...set].sort();
}

function persistDateFilter() {
  const presetId = state.activePresetId || state.activePreset?.id || "";
  if (!presetId || !dateValues.length) return;
  const from = dateValues[filterFromIdx];
  const to = dateValues[filterToIdx];
  if (!from || !to) return;
  // 全量范围不单独存，重置后清掉
  if (filterFromIdx === 0 && filterToIdx === dateValues.length - 1) {
    saveDateFilter(presetId, null);
    return;
  }
  saveDateFilter(presetId, { from, to });
}

function restoreDateFilterIndices(): { from: number; to: number } {
  const max = Math.max(0, dateValues.length - 1);
  const saved = getDateFilter(state.activePresetId || state.activePreset?.id || "");
  if (!saved || !dateValues.length) return { from: 0, to: max };
  // 存的是日期串：from 取 ≥ 的第一个，to 取 ≤ 的最后一个
  let from = dateValues.findIndex((d) => d >= saved.from);
  let to = -1;
  for (let i = dateValues.length - 1; i >= 0; i--) {
    if (dateValues[i] <= saved.to) {
      to = i;
      break;
    }
  }
  if (from < 0) from = 0;
  if (to < 0) to = max;
  if (from > to) return { from: 0, to: max };
  return { from, to };
}

function setupDateFilter(list: Article[]) {
  dateValues = uniqueSortedDates(list);
  const from = $<HTMLInputElement>("dateFrom");
  const to = $<HTMLInputElement>("dateTo");
  if (!dateValues.length) {
    from.min = from.max = from.value = "0";
    to.min = to.max = to.value = "0";
    filterFromIdx = 0;
    filterToIdx = 0;
    $("dateMinLabel").textContent = "—";
    $("dateMaxLabel").textContent = "—";
    $("dateFromVal").textContent = "全部";
    $("dateToVal").textContent = "全部";
    return;
  }
  const max = dateValues.length - 1;
  from.min = "0";
  from.max = String(max);
  to.min = "0";
  to.max = String(max);
  const restored = restoreDateFilterIndices();
  filterFromIdx = restored.from;
  filterToIdx = restored.to;
  from.value = String(filterFromIdx);
  to.value = String(filterToIdx);
  $("dateMinLabel").textContent = dateValues[0];
  $("dateMaxLabel").textContent = dateValues[max];
  syncDateLabels();
}

function syncDateLabels() {
  if (!dateValues.length) {
    $("dateFromVal").textContent = "全部";
    $("dateToVal").textContent = "全部";
    return;
  }
  $("dateFromVal").textContent = dateValues[filterFromIdx] || "—";
  $("dateToVal").textContent = dateValues[filterToIdx] || "—";
}

function filteredArticles(): Article[] {
  if (!dateValues.length) return articles;
  const from = dateValues[filterFromIdx];
  const to = dateValues[filterToIdx];
  return articles.filter((a) => {
    if (!a.date) return true;
    return a.date >= from && a.date <= to;
  });
}

function renderArticleList() {
  const ul = $("articleList");
  ul.innerHTML = "";
  const list = filteredArticles();
  $("listMeta").textContent = articles.length
    ? `${list.length}/${articles.length} 篇 · 已选 ${selectedIds.size}`
    : "无缓存，点刷新";

  if (!list.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = articles.length ? "筛选无结果" : "点右上角刷新拉取";
    ul.appendChild(empty);
    renderScheduleCalendar();
    return;
  }

  for (const a of list) {
    const li = document.createElement("li");
    const done = uploadedIds.has(a.id);
    if (selectedIds.has(a.id)) li.classList.add("selected");
    if (done) li.classList.add("uploaded");

    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "a-check";
    check.checked = selectedIds.has(a.id);
    check.addEventListener("click", (e) => e.stopPropagation());
    check.addEventListener("change", () => {
      if (check.checked) selectedIds.add(a.id);
      else selectedIds.delete(a.id);
      renderArticleList();
    });

    const body = document.createElement("div");
    body.className = "a-body";
    const titleText = a.title || a.id;
    const mdUrl =
      a.article_path && isValidGithubRepo(state.activePreset?.repo || "")
        ? githubBlobUrl(
            state.activePreset!.repo,
            a.article_path,
            articlesRef || "master"
          )
        : "";
    let titleEl: HTMLElement;
    if (mdUrl) {
      const aEl = document.createElement("a");
      aEl.className = "a-title";
      aEl.href = mdUrl;
      aEl.target = "_blank";
      aEl.rel = "noopener noreferrer";
      aEl.title = `打开原文 md：${a.article_path}`;
      aEl.textContent = titleText;
      aEl.addEventListener("click", (e) => e.stopPropagation());
      titleEl = aEl;
    } else {
      const div = document.createElement("div");
      div.className = "a-title";
      div.textContent = titleText;
      if (!a.article_path) div.title = "无 article_path，无法打开 md";
      titleEl = div;
    }
    const meta = document.createElement("div");
    meta.className = "a-meta";
    const bits = [`${a.date || "?"} · 图 ${a.images?.length || 0}`];
    if (done) bits.push("已传");
    meta.textContent = bits.join(" · ");
    body.append(titleEl, meta);

    li.append(check, body);
    li.addEventListener("click", () => {
      if (selectedIds.has(a.id)) selectedIds.delete(a.id);
      else selectedIds.add(a.id);
      renderArticleList();
    });
    ul.appendChild(li);
  }
  renderScheduleCalendar();
}

function setArticles(list: Article[], ref: string, source: "cache" | "remote") {
  articles = list;
  articlesRef = ref;
  selectedIds = new Set([...selectedIds].filter((id) => list.some((a) => a.id === id)));
  setupDateFilter(list);
  renderArticleList();
  const when = source === "cache" ? "缓存" : "已刷新";
  setStatus("articleStatus", `${when} ${list.length} 篇`, "ok");
  log(`${when} ${list.length} 篇${ref ? ` @${ref}` : ""}`);
}

function clearToc() {
  tocFiles = [];
  tocRef = "";
  tocPresent = false;
  renderToc();
}

function setToc(files: TocFile[], ref: string, present: boolean) {
  tocFiles = files;
  tocRef = ref;
  tocPresent = present;
  renderToc();
}

function applyTocFold() {
  const box = $("tocBox");
  const toggle = $<HTMLButtonElement>("tocToggle");
  const collapsed = !!loadHomeCardFold().toc;
  box.classList.toggle("is-collapsed", collapsed);
  toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
}

function toggleTocFold() {
  const map = loadHomeCardFold();
  map.toc = !map.toc;
  saveHomeCardFold(map);
  applyTocFold();
}

function renderToc() {
  const box = $("tocBox");
  const list = $("tocList");
  const meta = $("tocMeta");
  list.replaceChildren();
  if (!tocPresent) {
    box.classList.add("hidden");
    meta.textContent = "";
    return;
  }
  box.classList.remove("hidden");
  applyTocFold();

  if (!tocFiles.length) {
    meta.textContent = "空";
    const li = document.createElement("li");
    li.className = "toc-empty";
    li.textContent = "toc/ 下暂无文件";
    list.appendChild(li);
    return;
  }
  const nFile = tocFiles.filter((f) => !f.isDir).length;
  const nDir = tocFiles.filter((f) => f.isDir).length;
  meta.textContent =
    `${tocFiles.length} 项` +
    (nFile ? ` · ${nFile} 文件` : "") +
    (nDir ? ` · ${nDir} 子目录` : "") +
    (tocRef ? ` @${tocRef}` : "");

  for (const f of tocFiles) {
    const li = document.createElement("li");
    if (f.isDir) {
      const span = document.createElement("span");
      span.className = "toc-dir";
      span.textContent = f.name;
      li.appendChild(span);
    } else {
      const a = document.createElement("a");
      a.href = f.htmlUrl;
      a.target = "_blank";
      a.rel = "noreferrer";
      a.textContent = f.name;
      a.title = f.path + (f.text != null ? " · 已拉取正文" : "");
      li.appendChild(a);
    }
    if (!f.isDir && f.size > 0) {
      const badge = document.createElement("span");
      badge.className = "toc-badge";
      badge.textContent = f.text != null ? "已拉" : formatBytes(f.size);
      li.appendChild(badge);
    }
    list.appendChild(li);
  }
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}K`;
  return `${(n / (1024 * 1024)).toFixed(1)}M`;
}

async function loadCacheForActivePreset() {
  reloadUploadedIds();
  clearToc();
  const p = state.activePreset;
  if (!p?.repo || !p.path) {
    articles = [];
    articlesRef = "";
    selectedIds.clear();
    setupDateFilter([]);
    renderArticleList();
    setStatus("articleStatus", "未配置仓库");
    return;
  }
  try {
    // 只读当前仓 key；其他仓的列表/md 仍留在 IndexedDB
    const cache = await loadArticleCache(p.repo, p.path);
    if (cache?.articles?.length) {
      setArticles(cache.articles, cache.ref || "", "cache");
      // 按当前索引清孤儿 md/图，避免远端已删仍占本地
      const prunedMd = await pruneOrphanMarkdowns(p.repo, cache.articles);
      const prunedImg = await pruneOrphanImages(p.repo, cache.articles);
      // toc 从 IndexedDB 恢复到侧栏（不必再请求）
      try {
        const tocCached = await listCachedTocFiles(p.repo);
        if (tocCached.length) {
          setToc(
            tocCached.map((t) => ({
              name: t.name,
              path: t.path,
              size: t.text?.length || 0,
              htmlUrl: `https://github.com/${p.repo}/blob/${t.ref || "master"}/${t.path}`,
              downloadUrl: null,
              text: t.text,
            })),
            tocCached[0]?.ref || cache.ref || "",
            true
          );
        } else {
          clearToc();
        }
      } catch {
        clearToc();
      }
      log(
        `载入仓缓存 ${p.repo}` +
          (prunedMd ? ` · 清理孤儿 md ${prunedMd}` : "") +
          (prunedImg ? ` · 清理孤儿图 ${prunedImg}` : "") +
          (tocFiles.length ? ` · toc ${tocFiles.length}` : "") +
          "（其他仓保留）"
      );
    } else {
      articles = [];
      articlesRef = "";
      selectedIds.clear();
      setupDateFilter([]);
      renderArticleList();
      setStatus("articleStatus", "无缓存，点刷新");
      log(`${p.repo} 尚无本地列表缓存`);
    }
  } catch (e) {
    setStatus("articleStatus", e instanceof Error ? e.message : String(e), "err");
  }
}

async function refreshArticlesFromRepo() {
  const p = requirePresetReady();
  if (!p) return;
  const btn = $<HTMLButtonElement>("refreshBtn");
  btn.disabled = true;
  setStatus("articleStatus", "刷新中…");
  log(`刷新 ${p.repo} / ${p.path}`);
  try {
    // 1) 始终拉最新 articles.json，覆盖本仓列表（远端删了本地列表也没了）
    const { articles: list, ref } = await fetchArticlesIndex(p.repo, p.path, p.token);
    await saveArticleCache(p.repo, p.path, list, ref);
    setArticles(list, ref, "remote");

    // 2) 根目录 toc/：列目录拿 sha；未变跳过正文
    setStatus("articleStatus", "同步 toc…");
    try {
      const toc = await fetchRepoToc(p.repo, p.token, ref || "master", {
        shouldFetchText: async (tocPath, _name, sha) => {
          const hit = await loadTocText(p.repo, tocPath);
          if (hit?.text && sha && hit.sha === sha) return false;
          if (hit?.text && !sha) return false;
          return true;
        },
      });
      if (!toc.present) {
        clearToc();
        log("toc/：仓库根目录无此目录");
        await syncTocTexts(p.repo, [], toc.ref || ref || "master");
      } else {
        // sha 未变跳过远程的项，用 IndexedDB 正文填回侧栏
        for (const f of toc.files) {
          if (f.isDir || f.text) continue;
          const hit = await loadTocText(p.repo, f.path);
          if (hit?.text) f.text = hit.text;
        }
        setToc(toc.files, toc.ref, toc.present);
        const tocSync = await syncTocTexts(
          p.repo,
          toc.files.filter((f) => !f.isDir),
          toc.ref || ref || "master",
          async (tocPath) => {
            const r = await fetchRepoText(p.repo, tocPath, p.token, toc.ref || ref || "master");
            return { text: r.text, ref: r.ref, sha: r.sha };
          }
        );
        log(
          `toc/：${toc.files.length} 项 · 更新 ${tocSync.fetched} · sha 未变 ${tocSync.kept}` +
            (tocSync.pruned ? ` · 清理 ${tocSync.pruned}` : "") +
            (tocSync.fail ? ` · 失败 ${tocSync.fail}` : "") +
            (toc.ref ? ` @${toc.ref}` : "")
        );
      }
    } catch (e) {
      clearToc();
      log(`toc/ 检查失败：${e instanceof Error ? e.message : String(e)}`);
    }

    const resolveShas = (paths: string[]) =>
      fetchRepoShas(p.repo, paths, p.token, ref || "master");

    // 3) md：sha 未变跳过
    setStatus("articleStatus", "同步 md…");
    const mdResult = await syncArticleMarkdowns(
      p.repo,
      list,
      async (articlePath) => {
        const r = await fetchRepoText(p.repo, articlePath, p.token, ref || "master");
        return { text: r.text, ref: r.ref, sha: r.sha };
      },
      {
        concurrency: 4,
        resolveShas,
        onProgress: (done, total, path, ok) => {
          setStatus("articleStatus", `更新 md ${done}/${total}…`);
          if (!ok) log(`  md 失败：${path}`);
        },
      }
    );
    log(
      `md 同步：更新 ${mdResult.fetched} · sha 未变 ${mdResult.kept} · 清理 ${mdResult.pruned} · 失败 ${mdResult.fail}`
    );

    // 4) 配图：sha 未变跳过
    setStatus("articleStatus", "同步配图…");
    const imgResult = await syncArticleImages(
      p.repo,
      list,
      async (imagePath) => {
        const r = await fetchRepoBlob(p.repo, imagePath, p.token, ref || "master");
        return { blob: r.blob, ref: r.ref, sha: r.sha };
      },
      {
        concurrency: 4,
        resolveShas,
        onProgress: (done, total, path, ok) => {
          setStatus("articleStatus", `更新图 ${done}/${total}…`);
          if (!ok) log(`  图失败：${path}`);
        },
      }
    );
    log(
      `图同步：更新 ${imgResult.fetched} · sha 未变 ${imgResult.kept} · 清理 ${imgResult.pruned} · 失败 ${imgResult.fail}`
    );

    const failN = mdResult.fail + imgResult.fail;
    setStatus(
      "articleStatus",
      `已同步 ${list.length} 篇 · md 更${mdResult.fetched}/留${mdResult.kept} · 图 更${imgResult.fetched}/留${imgResult.kept}` +
        (tocPresent ? ` · toc ${tocFiles.length}` : ""),
      failN ? "" : "ok"
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setStatus("articleStatus", msg, "err");
    log(`刷新失败：${msg}`);
  } finally {
    btn.disabled = false;
  }
}

async function loadArticleBody(p: Preset, article: Article): Promise<string> {
  const path = (article.article_path || "").trim();
  if (!path) {
    log(`  ✗ 无 article_path（id=${article.id}），正文只能回退 summary`);
    return (article.summary || "").trim();
  }

  let text = "";
  const cached = await loadArticleMarkdown(p.repo, path);
  if (cached?.text) {
    text = cached.text;
    log(`  正文来自本地 md 缓存：${path}（${[...text].length} 字 raw）`);
  } else {
    try {
      const r = await fetchRepoText(p.repo, path, p.token, articlesRef || "master");
      text = r.text;
      await saveArticleMarkdown(p.repo, path, r.text, r.ref, r.sha);
      log(`  正文来自远程 md：${path}（${[...text].length} 字 raw）`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log(`  ✗ 读 md 失败，回退 summary：${path} · ${msg}`);
      return (article.summary || "").trim();
    }
  }

  const plain = markdownToPlainText(text);
  if (!plain) {
    log(`  ✗ md 转纯文本后为空，回退 summary · ${path}`);
    return (article.summary || "").trim();
  }
  log(`  ✓ 正文纯文本 ${[...plain].length} 字 ← ${path}`);
  return plain;
}

async function buildFillPayload(
  p: Preset,
  article: Article,
  mode: string,
  schedule?: ScheduleSlot
): Promise<WechatFillPayload> {
  const imageFiles: WechatImageFile[] = [];
  for (const imgPath of article.images || []) {
    let blob: Blob | null = null;
    const cached = await loadArticleImage(p.repo, imgPath);
    if (cached?.blob && cached.blob.size > 0) {
      blob = cached.blob;
      log(`  图来自本地缓存：${imgPath}`);
    } else {
      const r = await fetchRepoBlob(p.repo, imgPath, p.token, articlesRef || "master");
      blob = r.blob;
      await saveArticleImage(p.repo, imgPath, r.blob, r.ref, r.sha);
      log(`  图来自远程（已写入缓存）：${imgPath}`);
    }
    const dataUrl = await blobToDataUrl(blob);
    const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!m) throw new Error(`编码失败 ${imgPath}`);
    imageFiles.push({
      name: imgPath.split("/").pop() || "image.png",
      mime: m[1] || blob.type || cached?.mime || "image/png",
      base64: m[2],
    });
  }

  const description = await loadArticleBody(p, article);
  const album = $<HTMLInputElement>("album").value.trim() || p.album || "";
  const footer = $<HTMLTextAreaElement>("footer").value.trim() || p.footer || "";
  const claimSource =
    $<HTMLSelectElement>("claimSource").value || p.claimSource || "内容由AI生成";
  const guideGroups = await loadTocGuideGroups(p);

  return {
    title: truncateTitle(article.title, 20),
    description,
    images: imageFiles,
    mode,
    scheduleAt: schedule?.label || "",
    claimSource,
    footer,
    album,
    guideGroups,
  };
}

/** 引导语：IndexedDB → 内存 tocFiles → 远程；优先 toc-data.json */
async function loadTocGuideGroups(p: Preset): Promise<GuideGroup[] | undefined> {
  const ref = tocRef || articlesRef || "master";
  const candidates = [
    "toc/toc-data.json",
    "toc/toc_data.json",
    "toc/混合-for贴图.html",
    "toc/混合-for贴图.htm",
  ];
  try {
    let raw = "";
    let sourceLabel = "";

    // 1) IndexedDB
    for (const path of candidates) {
      const hit = await loadTocText(p.repo, path);
      if (hit?.text) {
        raw = hit.text;
        sourceLabel = `${path.split("/").pop()}（本地）`;
        break;
      }
    }

    // 2) 刷新后的内存 tocFiles
    if (!raw) {
      const mem =
        pickTocDataFile(tocFiles) || pickTocGuideFile(tocFiles);
      if (mem?.text) {
        raw = mem.text;
        sourceLabel = `${mem.name}（内存）`;
      }
    }

    // 3) 远程兜底并回写本地
    if (!raw) {
      for (const path of candidates) {
        try {
          const r = await fetchRepoText(p.repo, path, p.token, ref);
          raw = r.text;
          sourceLabel = `${path.split("/").pop()}（远程）`;
          await syncTocTexts(
            p.repo,
            [{ path, name: path.split("/").pop() || path, text: r.text, sha: r.sha }],
            r.ref || ref
          );
          break;
        } catch {
          /* try next */
        }
      }
    }

    if (!raw) return undefined;

    const groups = parseTietuGuideSource(raw);
    if (!groups?.length) {
      log(`  toc 引导语：已找到 ${sourceLabel} 但未能解析出 groups`);
      return undefined;
    }
    const links = groups.reduce((n, g) => n + g.items.length, 0);
    log(`  toc 引导语：${groups.length} 组 · ${links} 链（${sourceLabel}）`);
    return groups;
  } catch (e) {
    log(`  toc 引导语跳过：${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

function collectScanFromFill(
  article: Article,
  mode: string,
  schedule: ScheduleSlot | undefined,
  fill: { stayOnTab?: boolean; qrDataUrl?: string; qrSrc?: string; tabId?: number }
) {
  const needScan = !!(fill.stayOnTab || fill.qrDataUrl || fill.qrSrc);
  if (!needScan) return;
  const title = article.title || article.id;
  const qrUrl = fill.qrDataUrl || fill.qrSrc || "";
  pushQrTask({
    key: `${article.id}|${schedule?.label || mode}|${Date.now()}`,
    articleId: article.id,
    title,
    scheduleLabel: schedule?.label,
    tabId: fill.tabId,
    qrUrl: qrUrl || undefined,
    status: qrUrl ? "waiting" : "missing",
    error: qrUrl ? undefined : "侧栏抓图失败，请打开原页扫",
  });
  if (qrUrl) log(`  已收入扫码队列 · ${title}`);
  else log(`  需扫码但抓图失败，已占位 · ${title}`);
}

async function runOneArticle(
  p: Preset,
  article: Article,
  mode: string,
  schedule?: ScheduleSlot,
  opts?: { deferScan?: boolean; preserveTabIds?: number[] }
) {
  const payload = await buildFillPayload(p, article, mode, schedule);
  log(`  合集「${payload.album || "空"}」· 来源「${payload.claimSource}」`);
  if (!payload.album) log("  警告：合集为空，微信侧会停在「未添加」");

  const fill = await fillWechatEditor(payload, (msg) => log(`  ${msg}`), {
    preserveTabIds: opts?.preserveTabIds,
  });
  if (!fill.ok) throw new Error(fill.message);

  collectScanFromFill(article, mode, schedule, fill);
  if (!opts?.deferScan && fill.stayOnTab) {
    log("  等待扫码…（扫侧栏码或点「已扫码，继续」）");
    await awaitQrBatch((s) => log(s));
    hideQrCard();
    log("  已确认扫码，继续");
  }
  return fill.message;
}

async function runSelected() {
  if (running) return;
  const p = requirePresetReady();
  if (!p) return;
  const ids = [...selectedIds];
  if (!ids.length) {
    setStatus("articleStatus", "先勾选文章", "err");
    return;
  }

  const mode =
    document.querySelector<HTMLInputElement>('input[name="mode"]:checked')?.value || "draft";
  const modeLabel = MODE_OPTIONS.find((m) => m.value === mode)?.label || mode;
  const scheduleDate = $<HTMLInputElement>("scheduleDate").value;
  const scheduleTime = $<HTMLInputElement>("scheduleTime").value;
  const scheduleJitterMax = clampJitterMax(Number($<HTMLInputElement>("scheduleJitter").value));

  let slots: ScheduleSlot[] = [];
  if (mode === "schedule") {
    if (!scheduleDate || !scheduleTime) {
      setStatus("articleStatus", "定时发表请填起始日和时分", "err");
      return;
    }
    const capInfo = scheduleCapFromStart(scheduleDate);
    if (capInfo.overflow > 0) {
      // 执行前整批拦截：一条都不跑；窗口按「今天」动态算，不写死日期
      const msg =
        `未执行：已选 ${capInfo.selected} 篇超出可排 ${capInfo.cap} 天` +
        `（从 ${capInfo.start} ${scheduleTime} 连排到窗口末 ${capInfo.end}，多 ${capInfo.overflow} 篇）`;
      setStatus("articleStatus", msg, "err");
      log(msg);
      updateScheduleCapHint();
      return;
    }
    try {
      slots = ids.map((_, i) => buildScheduleSlot(scheduleDate, scheduleTime, i, scheduleJitterMax));
    } catch (e) {
      setStatus("articleStatus", e instanceof Error ? e.message : String(e), "err");
      return;
    }
  }

  saveParams({
    title: "",
    description: "",
    claimSource: $<HTMLSelectElement>("claimSource").value,
    mode,
    scheduleDate,
    scheduleTime,
    scheduleJitterMax,
    scheduleAt: slots[0]?.label || "",
  });

  running = true;
  const btn = $<HTMLButtonElement>("runBtn");
  btn.disabled = true;
  resetQrCard();
  log(`开始执行 ${ids.length} 篇 · ${modeLabel}`);
  if (mode === "schedule") {
    log(
      `定时：${scheduleDate} ${scheduleTime} 起连排 ${ids.length} 天，随机 0–${scheduleJitterMax} 分钟`
    );
  }

  // 多篇改串行：并行时合集/声明易点空；立即/定时仍末尾集中扫码
  const batchScan = mode === "publish" || mode === "schedule";
  let ok = 0;
  let fail = 0;
  if (ids.length >= 2) log(`串行填写 ${ids.length} 篇（更稳，扫码仍集中在最后）`);

  for (let i = 0; i < ids.length; i++) {
    const article = articles.find((a) => a.id === ids[i]);
    if (!article) {
      fail++;
      log(`[${i + 1}/${ids.length}] 跳过：找不到 ${ids[i]}`);
      continue;
    }
    const slot = slots[i];
    log(`[${i + 1}/${ids.length}] ${article.title || article.id}`);
    if (slot) log(`  定时 ${slot.label}（+${slot.jitter}min）`);
    // 保留已收码的 tab，避免开下一篇时关掉扫码会话
    const preserveTabIds = [
      ...new Set(
        qrTasks
          .map((t) => t.tabId)
          .filter((id): id is number => typeof id === "number" && Number.isFinite(id))
      ),
    ];
    try {
      const msg = await runOneArticle(p, article, mode, slot, {
        deferScan: batchScan,
        preserveTabIds,
      });
      ok++;
      markArticleUploaded(p.repo, article);
      uploadedIds.add(article.id);
      log(`  完成提交：${msg} · 已记 ${article.id}`);
    } catch (e) {
      fail++;
      log(`  失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (batchScan && qrTasks.some((t) => t.status === "waiting" || t.status === "missing")) {
    log(`提交阶段结束：成功 ${ok} · 失败 ${fail} → 开始集中扫码（${qrTasks.length}）`);
    await awaitQrBatch((s) => log(s));
    hideQrCard();
    log("集中扫码已确认，全部结束");
  }

  log(`结束：成功 ${ok} · 失败 ${fail}`);
  setStatus("articleStatus", `执行完：成功 ${ok} / 失败 ${fail}`, fail ? "err" : "ok");
  renderArticleList();
  running = false;
  btn.disabled = false;
}

async function hydrateHome() {
  state = loadAll();
  fillPresetSelect();
  showPresetFields(state.activePreset);
  showRunParams();
  await loadCacheForActivePreset();
}

$("activePreset").addEventListener("change", async () => {
  const id = $<HTMLSelectElement>("activePreset").value;
  if (!id) return;
  const next = setActivePreset(id);
  state.presets = next.presets;
  state.activePresetId = next.activePresetId;
  state.activePreset = next.activePreset;
  showPresetFields(state.activePreset);
  if (state.activePreset?.claimSource) {
    fillSelect($<HTMLSelectElement>("claimSource"), CLAIM_OPTIONS, state.activePreset.claimSource);
  }
  selectedIds.clear();
  setStatus("presetStatus", `已切 ${presetLabel(state.activePreset)}`, "ok");
  await loadCacheForActivePreset();
});

$("filterBtn").addEventListener("click", () => {
  const panel = $("filterPanel");
  const open = panel.classList.toggle("hidden") === false;
  $("filterBtn").classList.toggle("active", open);
});

$("refreshBtn").addEventListener("click", () => {
  void refreshArticlesFromRepo();
});

$("resetFilter").addEventListener("click", () => {
  if (!dateValues.length) return;
  filterFromIdx = 0;
  filterToIdx = dateValues.length - 1;
  $<HTMLInputElement>("dateFrom").value = "0";
  $<HTMLInputElement>("dateTo").value = String(filterToIdx);
  syncDateLabels();
  persistDateFilter();
  renderArticleList();
});

function onRangeInput(which: "from" | "to") {
  let from = Number($<HTMLInputElement>("dateFrom").value);
  let to = Number($<HTMLInputElement>("dateTo").value);
  if (which === "from" && from > to) {
    to = from;
    $<HTMLInputElement>("dateTo").value = String(to);
  }
  if (which === "to" && to < from) {
    from = to;
    $<HTMLInputElement>("dateFrom").value = String(from);
  }
  filterFromIdx = from;
  filterToIdx = to;
  syncDateLabels();
  persistDateFilter();
  renderArticleList();
}

$("dateFrom").addEventListener("input", () => onRangeInput("from"));
$("dateTo").addEventListener("input", () => onRangeInput("to"));

$("selectAllBtn").addEventListener("click", () => {
  const list = filteredArticles();
  const allSelected = list.length > 0 && list.every((a) => selectedIds.has(a.id));
  if (allSelected) {
    for (const a of list) selectedIds.delete(a.id);
  } else {
    for (const a of list) selectedIds.add(a.id);
  }
  renderArticleList();
});

$("runBtn").addEventListener("click", () => {
  void runSelected();
});

$("clearLog").addEventListener("click", clearLog);

$("qrContinue").addEventListener("click", () => {
  // 交给 awaitQrBatch：resolve 后会对剩余 tab 做 finishScan
  if (qrContinueResolve) {
    const r = qrContinueResolve;
    qrContinueResolve = null;
    r();
  } else {
    hideQrCard();
  }
});

$("qrDismiss").addEventListener("click", () => {
  hideQrCard();
});

resetQrCard();

$("savePresetFields").addEventListener("click", () => {
  if (!state.activePreset) {
    setStatus("presetStatus", "请先创建预设", "err");
    return;
  }
  const next = patchActivePreset({
    accountName: $<HTMLInputElement>("accountName").value.trim(),
    album: $<HTMLInputElement>("album").value.trim(),
    footer: $<HTMLTextAreaElement>("footer").value.trim(),
    claimSource: $<HTMLSelectElement>("presetClaim").value,
  });
  state.presets = next.presets;
  state.activePresetId = next.activePresetId;
  state.activePreset = next.activePreset;
  fillPresetSelect();
  setStatus("presetStatus", "已保存", "ok");
});

/* ---------- Settings ---------- */

function syncRepoGhLink(repoRaw?: string) {
  const a = $<HTMLAnchorElement>("sRepoGh");
  const repo = (repoRaw ?? $<HTMLInputElement>("sRepo").value).trim();
  if (!isValidGithubRepo(repo)) {
    a.classList.add("hidden");
    a.removeAttribute("href");
    return;
  }
  a.href = `https://github.com/${repo}`;
  a.title = `打开 ${repo}`;
  a.classList.remove("hidden");
}

function resetForm() {
  $<HTMLInputElement>("editId").value = "";
  editingToken = "";
  $("formTitle").textContent = "新建预设";
  $<HTMLInputElement>("sAccountName").value = "";
  $<HTMLInputElement>("sToken").value = "";
  $<HTMLInputElement>("sToken").placeholder = "ghp_…";
  $<HTMLInputElement>("sRepo").value = "";
  $<HTMLInputElement>("sPath").value = "";
  $<HTMLInputElement>("sAlbum").value = "";
  $<HTMLTextAreaElement>("sFooter").value = "";
  fillSelect($<HTMLSelectElement>("sClaimSource"), CLAIM_OPTIONS, CLAIM_OPTIONS[0]);
  syncRepoGhLink("");
  setStatus("formStatus", "");
}

function loadIntoForm(p: Preset) {
  $<HTMLInputElement>("editId").value = p.id;
  editingToken = p.token || "";
  $("formTitle").textContent = `编辑 ${presetLabel(p)}`;
  $<HTMLInputElement>("sAccountName").value = p.accountName || "";
  $<HTMLInputElement>("sToken").value = "";
  $<HTMLInputElement>("sToken").placeholder = editingToken
    ? `${maskToken(editingToken)} · 留空保留`
    : "ghp_…";
  $<HTMLInputElement>("sRepo").value = p.repo || "";
  $<HTMLInputElement>("sPath").value = p.path || "";
  $<HTMLInputElement>("sAlbum").value = p.album || "";
  $<HTMLTextAreaElement>("sFooter").value = p.footer || "";
  fillSelect($<HTMLSelectElement>("sClaimSource"), CLAIM_OPTIONS, p.claimSource || CLAIM_OPTIONS[0]);
  syncRepoGhLink(p.repo || "");
  setStatus("formStatus", "");
}

function renderPresetList() {
  state = loadAll();
  const ul = $("presetList");
  ul.innerHTML = "";
  if (!state.presets.length) {
    const empty = document.createElement("li");
    empty.textContent = "还没有预设";
    ul.appendChild(empty);
    return;
  }
  for (const p of state.presets) {
    const li = document.createElement("li");
    if (p.id === state.activePresetId) li.classList.add("active");

    const name = document.createElement("div");
    name.className = "name";
    const title = document.createElement("div");
    title.textContent = presetLabel(p) + (p.id === state.activePresetId ? " · 当前" : "");
    const meta = document.createElement("div");
    meta.className = "meta";
    const bits: string[] = [];
    if (p.path) bits.push(p.path);
    bits.push(p.token ? maskToken(p.token) : "无 Token");
    if (p.album) bits.push(p.album);
    meta.textContent = bits.join(" · ");
    name.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "actions";

    const useBtn = document.createElement("button");
    useBtn.type = "button";
    useBtn.className = "btn shrink";
    useBtn.textContent = "启用";
    useBtn.disabled = p.id === state.activePresetId;
    useBtn.addEventListener("click", () => {
      const next = setActivePreset(p.id);
      state.presets = next.presets;
      state.activePresetId = next.activePresetId;
      state.activePreset = next.activePreset;
      renderPresetList();
      setStatus("listStatus", `已启用 ${presetLabel(p)}`, "ok");
    });

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn shrink";
    editBtn.textContent = "编辑";
    editBtn.addEventListener("click", () => loadIntoForm(p));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger shrink";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", () => {
      if (!confirm(`删除 ${presetLabel(p)}？`)) return;
      // 只删预设；该仓「已传」记录 / IndexedDB 文章缓存故意保留
      const next = deletePreset(p.id);
      state.presets = next.presets;
      state.activePresetId = next.activePresetId;
      state.activePreset = next.activePreset;
      if ($<HTMLInputElement>("editId").value === p.id) resetForm();
      renderPresetList();
      setStatus("listStatus", "已删除预设（已传记录保留）", "ok");
      void loadCacheForActivePreset();
    });

    actions.append(useBtn, editBtn, delBtn);
    li.append(name, actions);
    ul.appendChild(li);
  }
}

$("resetForm").addEventListener("click", resetForm);

$("sRepo").addEventListener("input", () => syncRepoGhLink());
$("sRepo").addEventListener("change", () => syncRepoGhLink());

$("savePreset").addEventListener("click", () => {
  const accountName = $<HTMLInputElement>("sAccountName").value.trim();
  const repo = $<HTMLInputElement>("sRepo").value.trim();
  const path = $<HTMLInputElement>("sPath").value.trim();
  const tokenInput = $<HTMLInputElement>("sToken").value.trim();
  const id = $<HTMLInputElement>("editId").value.trim();

  if (!accountName && !repo) {
    setStatus("formStatus", "至少填公众号或仓库", "err");
    return;
  }
  if (repo && !isValidGithubRepo(repo)) {
    setStatus("formStatus", "格式 owner/name", "err");
    return;
  }

  const token = tokenInput || (id ? editingToken : "");
  if (!token) {
    setStatus("formStatus", "请填 Token", "err");
    return;
  }
  if (!path) {
    setStatus("formStatus", "请填 path", "err");
    return;
  }

  const draft = createPreset({
    id: id || undefined,
    accountName,
    token,
    repo,
    path,
    album: $<HTMLInputElement>("sAlbum").value.trim(),
    footer: $<HTMLTextAreaElement>("sFooter").value.trim(),
    claimSource: $<HTMLSelectElement>("sClaimSource").value,
  });

  const next = upsertPreset(draft);
  state.presets = next.presets;
  state.activePresetId = next.activePresetId;
  state.activePreset = next.activePreset;
  renderPresetList();
  resetForm();
  setStatus("formStatus", id ? "已更新" : "已创建", "ok");
  setStatus("listStatus", `当前 ${presetLabel(state.activePreset)}`, "ok");
});

document.querySelectorAll<HTMLButtonElement>("#navTabs .tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    const view = btn.dataset.view === "settings" ? "settings" : "home";
    showView(view);
  });
});

function applyHomeCardFold() {
  const fold = loadHomeCardFold();
  document.querySelectorAll<HTMLElement>("#viewHome .card[data-card]").forEach((card) => {
    const id = card.dataset.card || "";
    const collapsed = !!fold[id];
    card.classList.toggle("is-collapsed", collapsed);
    const toggle = card.querySelector<HTMLButtonElement>(".card-toggle");
    if (toggle) toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  });
}

function toggleHomeCard(card: HTMLElement) {
  const id = card.dataset.card || "";
  if (!id) return;
  const toggle = card.querySelector<HTMLButtonElement>(".card-toggle");
  const next = !card.classList.contains("is-collapsed");
  card.classList.toggle("is-collapsed", next);
  if (toggle) toggle.setAttribute("aria-expanded", next ? "false" : "true");
  const map = loadHomeCardFold();
  map[id] = next;
  saveHomeCardFold(map);
}

function initHomeCardFold() {
  applyHomeCardFold();
  document.querySelectorAll<HTMLElement>("#viewHome .card[data-card]").forEach((card) => {
    const head = card.querySelector<HTMLElement>(".card-head");
    if (!head) return;
    head.classList.add("is-toggleable");
    head.addEventListener("click", (e) => {
      const t = e.target as HTMLElement | null;
      // 顶部操作按钮（筛选/刷新/Clear/清空）不触发折叠
      if (t?.closest(".card-actions, .icon-btn, #clearLog, #qrDismiss, .btn")) return;
      e.preventDefault();
      toggleHomeCard(card);
    });
  });
}

function bindSchedulePickers() {
  fillTimeSelects();
  $("calToggle").addEventListener("click", (e) => {
    e.preventDefault();
    $("scheduleCal").classList.toggle("hidden");
    if (!$("scheduleCal").classList.contains("hidden")) renderScheduleCalendar();
  });
  $<HTMLInputElement>("scheduleDate").addEventListener("change", () => {
    const ymd = normalizeYmdInput($<HTMLInputElement>("scheduleDate").value);
    setScheduleDateValue(clampYmdToWindow(ymd || todayYmd()));
    renderScheduleCalendar();
  });
  $<HTMLInputElement>("scheduleDate").addEventListener("blur", () => {
    const ymd = normalizeYmdInput($<HTMLInputElement>("scheduleDate").value);
    setScheduleDateValue(clampYmdToWindow(ymd || todayYmd()));
    renderScheduleCalendar();
  });
  $<HTMLInputElement>("scheduleTime").addEventListener("change", () => {
    setScheduleTimeValue(
      normalizeHHmmInput($<HTMLInputElement>("scheduleTime").value) || "08:00"
    );
  });
  $<HTMLInputElement>("scheduleTime").addEventListener("blur", () => {
    setScheduleTimeValue(
      normalizeHHmmInput($<HTMLInputElement>("scheduleTime").value) || "08:00"
    );
  });
  $<HTMLSelectElement>("scheduleHour").addEventListener("change", () => {
    const h = Number($<HTMLSelectElement>("scheduleHour").value);
    const m = Number($<HTMLSelectElement>("scheduleMinute").value);
    setScheduleTimeValue(formatHHmm(h, m));
  });
  $<HTMLSelectElement>("scheduleMinute").addEventListener("change", () => {
    const h = Number($<HTMLSelectElement>("scheduleHour").value);
    const m = Number($<HTMLSelectElement>("scheduleMinute").value);
    setScheduleTimeValue(formatHHmm(h, m));
  });
}

$("tocToggle").addEventListener("click", (e) => {
  e.preventDefault();
  toggleTocFold();
});

bindSchedulePickers();
initHomeCardFold();
syncRepoGhLink();
renderToc();
showView("home");
