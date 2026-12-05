/**
 * 用 chrome.debugger 发可信 Input 事件（对齐 CDP e2e，不是页面合成事件）。
 *
 * 发表/定时/扫码对照旧 CDP：D:\Codex\wechat-pub\src\mp-editor.js
 * （旧文件头有【定时/扫码 · 函数分工】与【移植易错总表】）
 *
 * 本文件对应关系（编排 ≠ 一个函数干所有事）：
 *   openMassSendDialog     ← 旧：点底栏 button.mass_send 开弹层
 *   enableTimerSwitch      ← 旧：enableScheduleTimerSwitch（右侧 switch）
 *   setScheduleCdp 日期段  ← 旧：resolveScheduleDay + 点 dropdown__dt（禁日历格）
 *   submitMassSendFooter   ← 旧：弹层 footer「发表」+ dismissPostSubmit + detectScan
 *   injCaptureScanQr       ← 旧：captureScanQr（fetch safeqrcode，不关窗）
 *   injHideScanDialogVisual← 旧：hideNative（视觉藏验证窗，侧栏镜像）
 *   waitScanClearedOnTab   ← 旧：waitUntilScanCleared + dismissKnowIt
 *   injAppendGuideGroups   ← toc/toc-data.json：Vue+ProseMirror 写真链接（勿塞 HTML）
 *
 * 【易错】勿把 mass-send 已关当成功；扫码窗是 .dialog_wrp，常晚半拍才出。
 * 【结束后】抓码后视觉隐藏微信页验证窗；扫完点「我知道了」并还原。
 * 【批量】多篇不逐个卡扫码：保留各 tab，侧栏集中收码后再并行等扫完。
 */

import { parseScheduleLabel } from "./schedule-time";
import type { GuideGroup } from "./toc-guide";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type ImageFile = { name: string; mime: string; base64: string };

type FillPayload = {
  title: string;
  description: string;
  images: ImageFile[];
  mode: string;
  scheduleAt?: string;
  claimSource?: string;
  album?: string;
  footer?: string;
  /** toc/toc-data.json（或旧 html）解析后的引导语；文末用 ProseMirror link 追加 */
  guideGroups?: GuideGroup[];
};

type Point = { x: number; y: number };

export type CdpFillResult = {
  ok: boolean;
  message: string;
  steps: string[];
  stayOnTab?: boolean;
  /** 扫码二维码 dataURL（优先） */
  qrDataUrl?: string;
  /** 扫码二维码绝对 URL（dataURL 失败时的兜底） */
  qrSrc?: string;
};

async function evalPage<T>(tabId: number, func: () => T | Promise<T>): Promise<T | undefined> {
  const [inj] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func,
  });
  return inj?.result as T | undefined;
}

async function evalPage1<T, A>(
  tabId: number,
  func: (arg: A) => T | Promise<T>,
  arg: A
): Promise<T | undefined> {
  const [inj] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func,
    args: [arg],
  });
  return inj?.result as T | undefined;
}

async function waitEval<T>(
  tabId: number,
  func: () => T | null | undefined | false,
  timeoutMs = 8000,
  interval = 150
): Promise<T | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await evalPage(tabId, func);
    if (v) return v as T;
    await sleep(interval);
  }
  return null;
}

async function waitEval1<T, A>(
  tabId: number,
  func: (arg: A) => T | null | undefined | false,
  arg: A,
  timeoutMs = 8000,
  interval = 150
): Promise<T | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await evalPage1(tabId, func, arg);
    if (v) return v as T;
    await sleep(interval);
  }
  return null;
}

async function cdpSend(tabId: number, method: string, params?: object) {
  return chrome.debugger.sendCommand({ tabId }, method as never, params as never);
}

export async function attachDebugger(tabId: number) {
  const target = { tabId };
  try {
    await chrome.debugger.detach(target);
  } catch {
    /* not attached */
  }
  try {
    await chrome.debugger.attach(target, "1.3");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/already attached/i.test(msg)) return;
    throw new Error(`无法附加 CDP 调试器：${msg}。请关掉该公众号页的 DevTools 后重试。`);
  }
  await sleep(400);
}

export async function detachDebugger(tabId: number) {
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    /* ignore */
  }
}

async function cdpClick(tabId: number, p: Point) {
  const x = Math.round(p.x);
  const y = Math.round(p.y);
  await cdpSend(tabId, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
    pointerType: "mouse",
  });
  await sleep(50);
  await cdpSend(tabId, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    buttons: 1,
    clickCount: 1,
    pointerType: "mouse",
  });
  await sleep(70);
  await cdpSend(tabId, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    buttons: 0,
    clickCount: 1,
    pointerType: "mouse",
  });
}

async function cdpInsertText(tabId: number, text: string) {
  if (!text) return;
  await cdpSend(tabId, "Input.insertText", { text });
}

async function cdpEnter(tabId: number) {
  const base = {
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  };
  await cdpSend(tabId, "Input.dispatchKeyEvent", {
    ...base,
    type: "rawKeyDown",
    text: "\r",
    unmodifiedText: "\r",
  });
  await cdpSend(tabId, "Input.dispatchKeyEvent", {
    ...base,
    type: "char",
    text: "\r",
    unmodifiedText: "\r",
  });
  await cdpSend(tabId, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
}

async function cdpSelectAll(tabId: number) {
  await cdpSend(tabId, "Input.dispatchKeyEvent", {
    type: "keyDown",
    modifiers: 2,
    key: "a",
    code: "KeyA",
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65,
  });
  await cdpSend(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp",
    modifiers: 2,
    key: "a",
    code: "KeyA",
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65,
  });
}

async function cdpBackspace(tabId: number) {
  await cdpSend(tabId, "Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Backspace",
    code: "Backspace",
    windowsVirtualKeyCode: 8,
    nativeVirtualKeyCode: 8,
  });
  await cdpSend(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Backspace",
    code: "Backspace",
    windowsVirtualKeyCode: 8,
    nativeVirtualKeyCode: 8,
  });
}

type PmBox = {
  h: number;
  w: number;
  cx: number;
  cy: number;
  dx: number;
  dy: number;
  text: string;
};

function injListPMs(): PmBox[] | null {
  const list = [...document.querySelectorAll<HTMLElement>(".ProseMirror")]
    .map((el) => {
      const r = el.getBoundingClientRect();
      return {
        h: r.height,
        w: r.width,
        cx: r.x + r.width / 2,
        cy: r.y + r.height / 2,
        dx: r.x + Math.min(40, r.width / 2),
        dy: r.y + 20,
        text: (el.innerText || "").trim(),
      };
    })
    .filter((p) => p.w > 400 && p.h > 0);
  return list.length ? list : null;
}

function injDismiss() {
  const know = [...document.querySelectorAll<HTMLElement>("button")].find(
    (el) => (el.innerText || "").trim() === "我知道了"
  );
  know?.click();
  for (const el of document.querySelectorAll<HTMLElement>(
    ".weui-desktop-dialog__wrp, .weui-desktop-mask, .weui-desktop-dialog"
  )) {
    const t = el.innerText || "";
    if (/切换账号|尚未实名|未设置头像|文字海报|用文字发表|添加图片发表/.test(t)) {
      el.style.display = "none";
    }
  }
}

function injEditorReady(): boolean {
  const wide = [...document.querySelectorAll<HTMLElement>(".ProseMirror")].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 400 && r.height > 0;
  });
  return wide.length >= 2 && document.querySelectorAll("input[type=file]").length >= 1;
}

function injPmBreaks(): { breaks: number; sample: string } {
  const pms = [...document.querySelectorAll<HTMLElement>(".ProseMirror")].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 400 && r.height > 80;
  });
  const text = pms[0]?.innerText || "";
  return { breaks: text.split("\n").length - 1, sample: text.slice(0, 40) };
}

function injSyncTitle(title: string): boolean {
  const ta = document.querySelector<HTMLTextAreaElement>("textarea#title, textarea.js_title");
  if (!ta) return false;
  ta.focus();
  const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  desc?.set?.call(ta, title);
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  ta.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

type SettingHit = Point & { how: string; text: string };

function injSettingRow(label: string): SettingHit | null {
  const compact = (el: Element | null) =>
    ((el as HTMLElement | null)?.innerText || "").replace(/\s+/g, " ").trim();
  const tooBig = (t: string) => {
    if (/赞赏/.test(t) && label !== "赞赏") return true;
    if (label === "合集" && /创作来源/.test(t)) return true;
    if (label === "创作来源" && /(^| )合集/.test(t) && !t.startsWith("创作来源")) return true;
    return t.length > label.length + 18;
  };
  const box = (el: HTMLElement, how: string): SettingHit | null => {
    const t = compact(el);
    if (tooBig(t)) return null;
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.height > 64) return null;
    if (r.width > 720) return null;
    const x = r.x + Math.min(r.width - 22, Math.max(r.width * 0.72, 48));
    const y = r.y + r.height / 2;
    const under = document.elementFromPoint(x, y) as HTMLElement | null;
    const ut = compact(under);
    if (/赞赏/.test(ut) && label !== "赞赏") return null;
    return { x, y, how, text: ut || t };
  };

  if (label === "合集") {
    const precise =
      document.querySelector<HTMLElement>(".js_article_tags_label") ||
      document.querySelector<HTMLElement>(".js_article_tags_content");
    const hit = precise && box(precise, "tags-label");
    if (hit) return hit;
  }
  if (label === "创作来源") {
    const precise = document.querySelector<HTMLElement>(".js_claim_source_desc");
    const hit = precise && box(precise, "claim-desc");
    if (hit) return hit;
  }

  const heads = [...document.querySelectorAll<HTMLElement>("div, span, label, p, td, th, a")].filter(
    (el) => {
      const own = [...el.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => (n.textContent || "").trim())
        .join("");
      const t = compact(el);
      return own === label || t === label;
    }
  );
  for (const head of heads) {
    let row: HTMLElement | null = head;
    for (let i = 0; i < 6 && row; i++) {
      const t = compact(row);
      const r = row.getBoundingClientRect();
      const looksRow =
        t.startsWith(label) &&
        !tooBig(t) &&
        r.height >= 16 &&
        r.height <= 56 &&
        r.width >= 120 &&
        r.width <= 700;
      if (looksRow) {
        const hit = box(row, "label-row");
        if (hit) return hit;
      }
      row = row.parentElement;
    }
  }
  return null;
}

function injRewardDialogOpen(): boolean {
  return [...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog")].some((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 120 && /赞赏/.test(el.innerText || "") && !/请选择合集|声明类型/.test(el.innerText || "");
  });
}

function injClickCancel(): boolean {
  const b = [...document.querySelectorAll<HTMLElement>("button")].find(
    (el) => (el.innerText || "").trim() === "取消"
  );
  if (!b) return false;
  b.click();
  return true;
}

function injVisibleDialog(kind: string): boolean {
  const dialogs = [...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog")].filter(
    (el) => {
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return st.display !== "none" && r.width > 120 && r.height > 80;
    }
  );
  if (kind === "album") {
    if (dialogs.some((el) => /请选择合集|创建新合集/.test(el.innerText || ""))) return true;
    const con = document.querySelector<HTMLElement>(".select-opts-con");
    return !!(
      con &&
      getComputedStyle(con).display !== "none" &&
      con.getBoundingClientRect().height > 20
    );
  }
  return dialogs.some((el) =>
    /声明类型|创作来源|内容由AI生成|无需声明/.test(el.innerText || "")
  );
}

function injConfirm(): Point | null {
  const hits = [...document.querySelectorAll<HTMLButtonElement>("button")].filter((el) => {
    const t = (el.innerText || "").trim();
    if (t !== "确认" && t !== "确定") return false;
    if (el.disabled || /btn_disabled|disabled/.test(el.className)) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.y >= 0 && r.y < innerHeight;
  });
  const el = hits[hits.length - 1];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/**
 * 仅用于创作来源声明：点 mp-image-product-dialog footer 主按钮
 * 路径：mp-image-product-dialog … .weui-desktop-dialog__ft … button.weui-desktop-btn_primary
 * 不靠 id；CDP 坐标点常不触发 Vue，这里用 DOM click
 */
function injClickClaimConfirm(): boolean {
  const btn =
    document.querySelector<HTMLButtonElement>(
      "mp-image-product-dialog .weui-desktop-dialog__ft button.weui-desktop-btn_primary"
    ) ||
    document.querySelector<HTMLButtonElement>(
      ".weui-desktop-dialog__wrp .weui-desktop-dialog__ft button.weui-desktop-btn_primary"
    ) ||
    document.querySelector<HTMLButtonElement>(
      ".weui-desktop-dialog .weui-desktop-dialog__ft button.weui-desktop-btn_primary"
    );
  if (!btn) return false;
  const t = (btn.innerText || "").replace(/\s+/g, "").trim();
  if (t !== "确认" && t !== "确定") return false;
  if (btn.disabled || /\bweui-desktop-btn_disabled\b|\bbtn_disabled\b/.test(btn.className)) {
    return false;
  }
  const r = btn.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return false;
  btn.click();
  return true;
}

function injClaimOption(label: string): Point | null {
  const nodes = [
    ...document.querySelectorAll<HTMLElement>(
      ".weui-desktop-dialog .weui-desktop-form__check-content, .weui-desktop-dialog label, .weui-desktop-dialog span"
    ),
  ];
  const el = nodes.find((e) => (e.innerText || "").trim() === label);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

function injAlbumSelect(): Point | null {
  const wrap =
    document.querySelector<HTMLElement>(".setting-select .select-input") ||
    document.querySelector<HTMLElement>('input[placeholder="请选择合集"]') ||
    document.querySelector<HTMLElement>(".setting-select");
  if (!wrap) return null;
  const r = wrap.getBoundingClientRect();
  if (r.width <= 0) return null;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

function injAlbumNames(): string[] {
  const cons = [...document.querySelectorAll<HTMLElement>(".select-opts-con")];
  const con =
    cons.find((c) => getComputedStyle(c).display !== "none" && c.getBoundingClientRect().height > 0) ||
    cons[0];
  return [...(con?.querySelectorAll("li") || [])]
    .map((e) => (e.innerText || "").trim())
    .filter(Boolean);
}

function injAlbumItem(name: string): Point | null {
  const cons = [...document.querySelectorAll<HTMLElement>(".select-opts-con")];
  const con =
    cons.find((c) => getComputedStyle(c).display !== "none" && c.getBoundingClientRect().height > 0) ||
    cons[0];
  if (!con) return null;
  const item = [...con.querySelectorAll<HTMLElement>("li")].find((e) => {
    const own = [...e.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => (n.textContent || "").trim())
      .join("");
    const t = (e.innerText || "").trim();
    return own === name || t === name || t.includes(name);
  });
  if (!item) return null;
  const r = item.getBoundingClientRect();
  if (r.width <= 0) return null;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

function injAlbumApplied(name: string): boolean {
  const area = document.querySelector("#js_article_tags_area") || document.body;
  const at = (area.textContent || "").replace(/\s+/g, " ");
  const content = (
    document.querySelector<HTMLElement>(".js_article_tags_content")?.innerText || ""
  ).trim();
  if (content === name) return true;
  return at.includes(name) && !/未添加/.test(at);
}

function injClaimApplied(label: string): boolean {
  const sel = document.querySelector<HTMLElement>(
    "#js_claim_source_area .js_claim_source_selected"
  );
  const t = (sel?.innerText || "").trim();
  if (t && (t.includes(label.slice(0, 4)) || (label.includes("AI") && /AI/.test(t)))) return true;
  const area = document.querySelector("#js_claim_source_area") || document.body;
  const at = (area.textContent || "").replace(/\s+/g, " ");
  return at.includes(label.slice(0, 4)) && !/未添加/.test(at);
}

function injSaveBtn(): Point | null {
  const b = [...document.querySelectorAll<HTMLElement>("button, a")].find((el) => {
    if ((el.innerText || "").trim() !== "保存为草稿") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

function injEditorIdle(): boolean {
  const isMass = (el: HTMLElement) => {
    if (el.querySelector(".mass-send, .mass-send__timer-wrp, .mass-send__footer")) return true;
    const t = (el.innerText || "").replace(/\s+/g, "");
    return (
      /发表贴图无需开启群发通知/.test(t) ||
      (/定时发表/.test(t) && /取消/.test(t) && t.includes("发表"))
    );
  };
  // 合集/创作来源等设置弹层还在 → 未闲
  const settingOpen = [
    ...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog, .weui-desktop-dialog__wrp"),
  ].some((el) => {
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (st.display === "none" || st.visibility === "hidden" || r.width < 120 || r.height < 80) return false;
    if (Number(st.opacity) <= 0.05) return false;
    if (isMass(el)) return false;
    const t = el.innerText || "";
    return /请选择合集|创建新合集|声明类型|创作来源|无需声明|赞赏/.test(t);
  });
  if (settingOpen) return false;
  // 非发表弹层的遮罩还在 → 未闲
  return ![...document.querySelectorAll<HTMLElement>(".weui-desktop-mask, .weui-desktop-dialog__wrp")].some(
    (el) => {
      if (isMass(el)) return false;
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (st.display === "none" || st.visibility === "hidden") return false;
      if (Number(st.opacity) <= 0.05) return false;
      return r.width > 80 && r.height > 80;
    }
  );
}

/** 底栏「发表」此刻真的点得到（设置弹层已关且坐标没命中遮罩） */
function injFooterPublishReady(): boolean {
  const preferred = document.querySelector<HTMLElement>("button.mass_send");
  const hits = [
    ...(preferred ? [preferred] : []),
    ...[...document.querySelectorAll<HTMLElement>("button, a")].filter((el) => {
      const t = (el.innerText || "").replace(/\s+/g, "");
      if (t !== "发表") return false;
      if (el.closest(".weui-desktop-dialog, .mass-send")) return false;
      if (el instanceof HTMLButtonElement && el.disabled) return false;
      if (/btn_disabled|disabled/.test(el.className || "")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 24 && r.height > 16;
    }),
  ];
  const b = hits[0];
  if (!b) return false;
  // 仍有合集/来源弹层文案可见 → 未 ready
  const settingOpen = [...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog")].some((el) => {
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (st.display === "none" || r.width < 120) return false;
    if (el.querySelector(".mass-send, .mass-send__timer-wrp")) return false;
    return /请选择合集|声明类型|创作来源|无需声明/.test(el.innerText || "");
  });
  if (settingOpen) return false;
  const r = b.getBoundingClientRect();
  const under = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) as HTMLElement | null;
  return !!(under && (under === b || b.contains(under)));
}

function injPublishBtn(): Point | null {
  // 旧 CDP：优先 button.mass_send（该钮才打开发表弹层）
  const preferred = document.querySelector<HTMLElement>("button.mass_send");
  const hits = [
    ...(preferred ? [preferred] : []),
    ...[...document.querySelectorAll<HTMLElement>("button, a")].filter((el) => {
      const t = (el.innerText || "").replace(/\s+/g, "");
      if (t !== "发表") return false;
      if (el.closest(".weui-desktop-dialog, .mass-send")) return false;
      if (el instanceof HTMLButtonElement && el.disabled) return false;
      if (el.getAttribute("aria-disabled") === "true") return false;
      if (/btn_disabled|disabled/.test(el.className || "")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 24 && r.height > 16;
    }),
  ];
  const uniq: HTMLElement[] = [];
  for (const el of hits) if (!uniq.includes(el)) uniq.push(el);
  uniq.sort((a, b) => {
    const pa = /mass_send|btn_primary/.test(a.className) ? 1 : 0;
    const pb = /mass_send|btn_primary/.test(b.className) ? 1 : 0;
    if (pb !== pa) return pb - pa;
    return b.getBoundingClientRect().y - a.getBoundingClientRect().y;
  });
  const b = uniq[0];
  if (!b) return null;
  b.scrollIntoView({ block: "end", inline: "nearest" });
  const r = b.getBoundingClientRect();
  const x = r.x + r.width / 2;
  const y = r.y + r.height / 2;
  const under = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!under || (under !== b && !b.contains(under))) return null;
  return { x, y };
}

function injPublishDebug(): string {
  const hits = [...document.querySelectorAll<HTMLElement>("button, a")].filter((el) => {
    const t = (el.innerText || "").replace(/\s+/g, "");
    if (t !== "发表") return false;
    return !el.closest(".weui-desktop-dialog, .mass-send");
  });
  const b = hits[0];
  if (!b) {
    const texts = [...document.querySelectorAll<HTMLElement>("button, a")]
      .map((el) => (el.innerText || "").replace(/\s+/g, ""))
      .filter((t) => t && t.length < 10);
    return `DOM 无底栏发表（可见：${[...new Set(texts)].slice(0, 12).join("、")}）`;
  }
  if (
    (b instanceof HTMLButtonElement && b.disabled) ||
    b.getAttribute("aria-disabled") === "true" ||
    /btn_disabled|disabled/.test(b.className || "")
  ) {
    return "底栏发表还是 disabled";
  }
  const r = b.getBoundingClientRect();
  const under = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) as HTMLElement | null;
  const cover = (under?.innerText || under?.className || "").toString().replace(/\s+/g, " ").slice(0, 40);
  if (under && under !== b && !b.contains(under)) return `发表被挡住：${cover}`;
  return "发表可点但弹层没出";
}

function injMassSendOpen(): boolean {
  // 门闩：类名 / 文案 / footer 任一稳定即可（动画期 .mass-send 可能晚挂）
  const roots = [
    ...document.querySelectorAll<HTMLElement>(
      ".weui-desktop-dialog, .weui-desktop-dialog__wrp, .new_mass_send_dialog"
    ),
  ];
  return roots.some((el) => {
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (st.display === "none" || st.visibility === "hidden") return false;
    if (Number(st.opacity) <= 0.05) return false;
    if (r.width < 160 || r.height < 80) return false;
    if (el.querySelector(".mass-send__timer-wrp, .mass-send, .mass-send__footer")) return true;
    const t = (el.innerText || "").replace(/\s+/g, "");
    return (
      /发表贴图无需开启群发通知/.test(t) ||
      (/定时发表/.test(t) && /取消/.test(t) && t.includes("发表"))
    );
  });
}

function injTimerSwitchOn(): boolean {
  const root =
    document.querySelector<HTMLElement>(".mass-send__timer-wrp") ||
    [...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog .publish_container, .weui-desktop-dialog .weui-desktop-form__control-group")].find(
      (el) => /定时发表/.test(el.innerText || "")
    ) ||
    document.querySelector<HTMLElement>(".weui-desktop-dialog");
  if (!root) return false;
  const input = root.querySelector<HTMLInputElement>(".weui-desktop-switch__input");
  const lab = root.querySelector(".weui-desktop-switch");
  // 日期区出现 = 开关已开（旧 CDP dateAreaReady）
  const dateReady = !!(
    document.querySelector(
      ".mass-send__timer .weui-desktop-form__dropdown__dt, .mass-send__timer [class*='dropdown__dt'], .weui-desktop-dialog .mass-send__timer"
    ) || document.querySelector(".weui-desktop-dialog .weui-desktop-picker__time")
  );
  return !!input?.checked || !!(lab && /switch_checked/.test(lab.className || "")) || dateReady;
}

/** switch 可点：box 在且不在 loading（loading 时返回 null，让 waitEval 等到就绪） */
function injTimerSwitchBox(): Point | null {
  const root =
    document.querySelector<HTMLElement>(".mass-send__timer-wrp") ||
    [...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog .publish_container, .weui-desktop-dialog .weui-desktop-form__control-group")].find(
      (el) => /定时发表/.test(el.innerText || "")
    ) ||
    document.querySelector<HTMLElement>(".weui-desktop-dialog");
  if (!root) return null;
  const lab = root.querySelector<HTMLElement>(".weui-desktop-switch");
  if (lab && /switch_loading/.test(lab.className || "")) return null;
  const box =
    root.querySelector<HTMLElement>(".weui-desktop-switch__box") ||
    document.querySelector<HTMLElement>(".weui-desktop-dialog .mass-send__timer-wrp .weui-desktop-switch__box") ||
    document.querySelector<HTMLElement>(".weui-desktop-dialog .weui-desktop-switch__box");
  if (!box) return null;
  const r = box.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return null;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** 等太久仍 loading：去掉 class 并点（旧 CDP 兜底） */
function injTimerSwitchForceClick(): boolean {
  const root =
    document.querySelector<HTMLElement>(".mass-send__timer-wrp") ||
    [...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog .publish_container, .weui-desktop-dialog .weui-desktop-form__control-group")].find(
      (el) => /定时发表/.test(el.innerText || "")
    ) ||
    document.querySelector<HTMLElement>(".weui-desktop-dialog");
  if (!root) return false;
  const lab = root.querySelector<HTMLElement>(".weui-desktop-switch");
  const input = root.querySelector<HTMLInputElement>(".weui-desktop-switch__input");
  const box = root.querySelector<HTMLElement>(".weui-desktop-switch__box");
  if (lab && /switch_loading/.test(lab.className || "")) {
    lab.classList.remove("weui-desktop-switch_loading");
  }
  const target = box || lab || input;
  if (!target) return false;
  try {
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
    target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    if (typeof (target as HTMLElement).click === "function") (target as HTMLElement).click();
  } catch {
    return false;
  }
  return true;
}

/** 开关打开后的就绪：日期下拉出现 */
function injScheduleDateReady(): boolean {
  return !!(
    document.querySelector(
      ".mass-send__timer .weui-desktop-form__dropdown__dt, .mass-send__timer [class*='dropdown__dt']"
    ) ||
    document.querySelector(".publish_container .mass-send__timer .weui-desktop-form__dropdown__dt") ||
    document.querySelector(".weui-desktop-dialog .mass-send__timer")
  );
}

function injTimerField(): Point | null {
  const el =
    document.querySelector<HTMLElement>(".weui-desktop-picker__time") ||
    document.querySelector<HTMLElement>(".mass-send__td-setting .weui-desktop-picker") ||
    document.querySelector<HTMLElement>(".mass-send__timer-wrp .weui-desktop-form__dropdown") ||
    [...document.querySelectorAll<HTMLElement>(".mass-send input, .mass-send .weui-desktop-picker")].find(
      (n) => {
        const r = n.getBoundingClientRect();
        return r.width > 40 && r.height > 16 && r.height < 56;
      }
    ) ||
    null;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 8) return null;
  return { x: r.x + Math.min(r.width / 2, 40), y: r.y + r.height / 2 };
}

function injMassSendPublish(): Point | null {
  const b =
    document.querySelector<HTMLElement>(".mass-send__footer .weui-desktop-btn_primary") ||
    [...document.querySelectorAll<HTMLElement>(".mass-send__footer button, .weui-desktop-dialog__ft button")].find(
      (el) => (el.innerText || "").replace(/\s+/g, "") === "发表"
    ) ||
    null;
  if (!b) return null;
  if ((b.innerText || "").replace(/\s+/g, "") !== "发表") return null;
  if (b instanceof HTMLButtonElement && b.disabled) return null;
  if (/btn_disabled|disabled/.test(b.className || "")) return null;
  const r = b.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return null;
  const x = r.x + r.width / 2;
  const y = r.y + r.height / 2;
  const under = document.elementFromPoint(x, y) as HTMLElement | null;
  if (under && under !== b && !b.contains(under)) return null;
  return { x, y };
}

/** 坐标点被挡时，旧 CDP 用 element.click() 兜底 */
function injMassSendPublishClick(): boolean {
  const b =
    document.querySelector<HTMLElement>(".mass-send__footer .weui-desktop-btn_primary") ||
    [...document.querySelectorAll<HTMLElement>(".mass-send__footer button, .weui-desktop-dialog__ft button")].find(
      (el) => (el.innerText || "").replace(/\s+/g, "") === "发表"
    ) ||
    null;
  if (!b) return false;
  if (b instanceof HTMLButtonElement && b.disabled) return false;
  if (/btn_disabled|disabled/.test(b.className || "")) return false;
  b.click();
  return true;
}

/** 提交后中间确认：「继续发表」「继续群发」等（跳过扫码窗） */
function injContinueConfirm(): Point | null {
  const labels = ["继续发表", "继续群发", "确认发表", "确定发表"];
  for (const lab of labels) {
    const b = [...document.querySelectorAll<HTMLElement>("button, a, .weui-desktop-btn")].find((el) => {
      const t = (el.innerText || "").replace(/\s+/g, "");
      if (t !== lab) return false;
      const dlg = el.closest(".weui-desktop-dialog, .dialog_wrp, .weui-desktop-dialog__wrp");
      const dt = dlg?.textContent || "";
      if (/微信验证|扫码|safeqrcode|js_qrcode/.test(dt)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 8 && r.height > 8;
    });
    if (!b) continue;
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }
  return null;
}

function injPickerOk(): Point | null {
  const roots = [
    ...document.querySelectorAll<HTMLElement>(
      ".weui-desktop-picker, .weui-desktop-popper, .weui-desktop-picker__dropdown"
    ),
  ];
  for (const root of roots) {
    const r = root.getBoundingClientRect();
    if (r.width < 80 || r.height < 80) continue;
    const b = [...root.querySelectorAll<HTMLElement>("button, a, span")].find((el) => {
      const t = (el.innerText || "").replace(/\s+/g, "");
      return t === "确定" || t === "完成" || t === "确认";
    });
    if (!b) continue;
    const br = b.getBoundingClientRect();
    if (br.width < 8 || br.height < 8) continue;
    return { x: br.x + br.width / 2, y: br.y + br.height / 2 };
  }
  return null;
}

function injMassSendGone(): boolean {
  return ![...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog")].some((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 200 && !!el.querySelector(".mass-send") && getComputedStyle(el).display !== "none";
  });
}

/** 旧 CDP isScanDialogPresent：js_qrcode / 微信验证弹窗（含 .dialog_wrp） */
function injScanQrVisible(): boolean {
  if (
    document.querySelector(
      "img.js_qrcode, img.qrcode.js_qrcode, .qrcode_wrp img.qrcode, img.qrcode[src*='safeqrcode']"
    )
  ) {
    return true;
  }
  return [...document.querySelectorAll<HTMLElement>(".dialog_wrp, .weui-desktop-dialog__wrp, .qrcode_wrp")].some(
    (d) => {
      const t = d.innerText || "";
      const st = getComputedStyle(d);
      const r = d.getBoundingClientRect();
      const vis = st.display !== "none" && r.width > 40;
      return (
        vis &&
        (t.includes("微信验证") || (t.includes("扫码") && t.includes("验证"))) &&
        !!d.querySelector("img.js_qrcode, img.qrcode")
      );
    }
  );
}

/**
 * 提交后的成功态。注意：不要把「mass-send 已关」当成最终成功——
 * 二维码常在弹层关掉后才冒出来，过早返回 closed 会漏抓码。
 */
function injPublishResult(): string | null {
  if (
    document.querySelector(
      "img.js_qrcode, img.qrcode.js_qrcode, .qrcode_wrp img.qrcode, img.qrcode[src*='safeqrcode']"
    )
  ) {
    return "qr";
  }
  if (
    [...document.querySelectorAll<HTMLElement>(".dialog_wrp, .weui-desktop-dialog__wrp")].some((d) => {
      const t = d.innerText || "";
      return (
        (t.includes("微信验证") || (t.includes("扫码") && t.includes("验证"))) &&
        !!d.querySelector("img.js_qrcode, img.qrcode")
      );
    })
  ) {
    return "qr";
  }
  if (/list_card|action=list/.test(location.href || "")) return "list";
  const t = (document.body.innerText || "").replace(/\s+/g, " ");
  if (/已定时发表|已设置定时|定时发表成功|已发送操作申请|发表成功/.test(t)) return "toast";
  if (/我知道了/.test(t) && /操作申请|发表/.test(t)) return "toast";
  return null;
}

function injPickerBlocking(): boolean {
  return [...document.querySelectorAll<HTMLElement>(".weui-desktop-picker")].some((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 120 && r.height > 80 && getComputedStyle(el).display !== "none";
  });
}

function injDialogTitle(): Point | null {
  const el = document.querySelector<HTMLElement>(".weui-desktop-dialog__title");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 8) return null;
  return { x: r.x + 8, y: r.y + r.height / 2 };
}

function injQrVisible(): boolean {
  return !!(
    document.querySelector(
      "img.js_qrcode, img.qrcode.js_qrcode, .qrcode_wrp img.qrcode, img.qrcode[src*='safeqrcode']"
    ) ||
    [...document.querySelectorAll<HTMLElement>(".dialog_wrp, .weui-desktop-dialog__wrp")].some(
      (d) =>
        /微信验证|扫码/.test(d.innerText || "") && !!d.querySelector("img.js_qrcode, img.qrcode")
    )
  );
}

/**
 * 抓取验证二维码 → dataURL（对齐旧 CDP captureScanQr）
 * 1) 在 .dialog_wrp / 扫码窗里找 img.js_qrcode
 * 2) fetch 同源 safeqrcode → dataURL（最稳）
 * 3) canvas 兜底
 * 4) 仍失败则返回绝对 src
 */
async function injCaptureScanQr(): Promise<{ dataUrl?: string; src?: string } | null> {
  const byQr = document
    .querySelector("img.js_qrcode, img.qrcode.js_qrcode")
    ?.closest(".dialog_wrp, .weui-desktop-dialog__wrp, .dialog, .safe_check, .qrcode_wrp");
  const dlg =
    (byQr as HTMLElement | null) ||
    [...document.querySelectorAll<HTMLElement>(".dialog_wrp, .weui-desktop-dialog__wrp, .qrcode_wrp")].find(
      (d) => {
        const t = d.innerText || "";
        return t.includes("微信验证") || !!d.querySelector("img.js_qrcode, img.qrcode");
      }
    ) ||
    document.body;

  const scope: ParentNode = dlg || document;
  let img =
    scope.querySelector<HTMLImageElement>(
      "img.js_qrcode, img.qrcode.js_qrcode, .qrcode_wrp > img.qrcode, img.qrcode[src*='safeqrcode']"
    ) || null;
  if (!img) {
    img =
      [...scope.querySelectorAll<HTMLImageElement>("img")].find((el) => {
        const src = el.currentSrc || el.src || "";
        return (
          /safeqrcode|js_qrcode|qrcode/i.test(src + el.className) &&
          (el.naturalWidth || el.width) >= 80
        );
      }) || null;
  }
  if (!img) return null;

  try {
    if (typeof img.decode === "function") await img.decode();
  } catch {
    /* ignore */
  }

  const src = img.currentSrc || img.src || "";
  if (!src) return null;

  let dataUrl: string | undefined;
  // 1) 同源 /safe/safeqrcode：fetch 最稳（旧 CDP）
  if (/^https?:/i.test(src) || src.startsWith("/")) {
    try {
      const url = src.startsWith("/") ? `${location.origin}${src}` : src;
      const res = await fetch(url, { credentials: "include", cache: "no-store" });
      if (res.ok) {
        const blob = await res.blob();
        dataUrl = await new Promise<string>((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result || ""));
          fr.onerror = () => reject(fr.error || new Error("readAsDataURL"));
          fr.readAsDataURL(blob);
        });
      }
    } catch {
      /* ignore */
    }
  }
  // 2) canvas
  if (!dataUrl) {
    try {
      if (img.complete && (img.naturalWidth || img.width)) {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth || img.width;
        c.height = img.naturalHeight || img.height;
        c.getContext("2d")!.drawImage(img, 0, 0);
        dataUrl = c.toDataURL("image/png");
      }
    } catch {
      /* CORS */
    }
  }
  if (!dataUrl && (src.startsWith("data:") || src.startsWith("blob:"))) dataUrl = src;
  const absSrc = src.startsWith("/") ? `${location.origin}${src}` : src;
  return { dataUrl: dataUrl || undefined, src: absSrc };
}

/**
 * 【结束后 · 扫码窗管理】对照旧 CDP hideScanDialogVisual
 * 视觉隐藏「微信验证」整窗（.dialog_wrp），不点关闭——关掉会废扫码会话。
 * 侧栏镜像后 hide=true；扫完 / 点「已扫码，继续」后 hide=false 还原。
 */
function injHideScanDialogVisual(hide: boolean): { ok: boolean; hidden: boolean; count?: number } {
  const STYLE_ID = "__np_scan_mirror_hide";
  let style = document.getElementById(STYLE_ID);
  if (!hide) {
    style?.remove();
    document.querySelectorAll('[data-np-scan-hidden="1"]').forEach((el) => {
      const h = el as HTMLElement;
      h.style.removeProperty("display");
      h.style.removeProperty("visibility");
      h.style.removeProperty("opacity");
      h.style.removeProperty("pointer-events");
      h.removeAttribute("data-np-scan-hidden");
    });
    return { ok: true, hidden: false };
  }

  const byQr = document
    .querySelector("img.js_qrcode, img.qrcode.js_qrcode")
    ?.closest(".dialog_wrp, .weui-desktop-dialog__wrp, .dialog");
  const dlg =
    (byQr as HTMLElement | null)?.closest?.(".dialog_wrp") ||
    (byQr as HTMLElement | null) ||
    [...document.querySelectorAll<HTMLElement>(".dialog_wrp, .weui-desktop-dialog__wrp")].find((d) => {
      const t = d.innerText || "";
      return t.includes("微信验证") || !!d.querySelector("img.js_qrcode, img.qrcode");
    }) ||
    null;

  const targets: HTMLElement[] = [];
  if (dlg) targets.push(dlg);
  document.querySelectorAll<HTMLElement>(".mask, .weui-desktop-mask, .dialog_mask").forEach((m) => {
    const st = getComputedStyle(m);
    const r = m.getBoundingClientRect();
    if (st.display !== "none" && r.width > 0) targets.push(m);
  });

  for (const el of targets) {
    el.setAttribute("data-np-scan-hidden", "1");
    el.style.setProperty("display", "none", "important");
    el.style.setProperty("visibility", "hidden", "important");
    el.style.setProperty("opacity", "0", "important");
    el.style.setProperty("pointer-events", "none", "important");
  }

  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .dialog_wrp:has(img.js_qrcode),
      .dialog_wrp:has(img.qrcode),
      .dialog_wrp:has(.qrcode_wrp),
      .weui-desktop-dialog__wrp:has(img.js_qrcode),
      .weui-desktop-dialog__wrp:has(.qrcode_wrp) {
        display: none !important;
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }
    `;
    document.documentElement.appendChild(style);
  }
  return { ok: true, hidden: true, count: targets.length };
}

/** 扫码后回执：点「我知道了」（旧 CDP dismissKnowItDialog） */
function injDismissKnowIt(): boolean {
  const btn = [...document.querySelectorAll<HTMLElement>("button, a, .weui-desktop-btn, .btn")].find(
    (el) => {
      const t = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (t !== "我知道了") return false;
      const r = el.getBoundingClientRect();
      return r.width > 8 && r.height > 8;
    }
  );
  if (!btn) return false;
  btn.click();
  return true;
}

/**
 * 扫码会话是否已结束（旧 CDP waitUntilScanCleared 判据）：
 * - 离开编辑页，或
 * - 出现「已发送操作申请」/「我知道了」，或
 * - 扫码窗 DOM 已不在（视觉隐藏不算消失）
 */
function injScanSessionState(): {
  pending: boolean;
  canKnowIt: boolean;
  leftEditor: boolean;
} {
  const onEditor = /appmsg_edit|action=edit/.test(location.href || "");
  const leftEditor = !onEditor && /mp\.weixin\.qq\.com/.test(location.href || "");
  const body = (document.body.innerText || "").replace(/\s+/g, " ");
  const canKnowIt = /已发送操作申请|我知道了/.test(body);
  // 视觉隐藏的窗仍在 DOM；若带 data-np-scan-hidden 仍算 pending，除非已出回执
  const hasQr = !!(
    document.querySelector(
      "img.js_qrcode, img.qrcode.js_qrcode, .qrcode_wrp img.qrcode, img.qrcode[src*='safeqrcode']"
    ) ||
    [...document.querySelectorAll<HTMLElement>(".dialog_wrp, .weui-desktop-dialog__wrp")].some(
      (d) =>
        (d.innerText || "").includes("微信验证") && !!d.querySelector("img.js_qrcode, img.qrcode")
    )
  );
  const pending = hasQr && !canKnowIt && !leftEditor;
  return { pending, canKnowIt, leftEditor };
}

function injScrollToSendBar() {
  window.scrollTo(0, document.body.scrollHeight);
  const b = [...document.querySelectorAll<HTMLElement>("button")].find((el) => {
    const t = (el.innerText || "").replace(/\s+/g, "");
    return t === "发表" || t === "保存为草稿" || t === "定时发表" || t === "定时群发";
  });
  b?.scrollIntoView({ block: "end" });
}

function injFooterDebug(): string {
  const texts = [...document.querySelectorAll<HTMLElement>("button, a")]
    .map((el) => (el.innerText || "").replace(/\s+/g, ""))
    .filter((t) => t && t.length < 12);
  return [...new Set(texts)].slice(0, 20).join("、");
}

function injExactLabel(label: string): Point | null {
  const nodes = [...document.querySelectorAll<HTMLElement>("button, a, span, div, li, label")];
  const hits = nodes.filter((el) => {
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => (n.textContent || "").trim())
      .join("");
    const t = (el.innerText || "").replace(/\s+/g, "");
    return own === label || t === label;
  });
  hits.sort((a, b) => {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return ra.width * ra.height - rb.width * rb.height;
  });
  const el =
    hits[0] ||
    document.querySelector<HTMLElement>("#js_send_time, .js_send_time, .mass-send__time");
  if (!el) return null;
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  if (r.width < 6 || r.height < 6) return null;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

function injScheduleBtn(): Point | null {
  const known = document.querySelector<HTMLElement>(
    "#js_send_time, .js_send_time, .mass-send__time, [class*='send_time']"
  );
  if (known) {
    known.scrollIntoView({ block: "center" });
    const r = known.getBoundingClientRect();
    if (r.width >= 6 && r.height >= 6) return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }
  const labels = ["定时发表", "定时群发"];
  const nodes = [...document.querySelectorAll<HTMLElement>("button, a, span, div, li")];
  const hits = nodes.filter((el) => {
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => (n.textContent || "").trim())
      .join("");
    const t = (el.innerText || "").replace(/\s+/g, "");
    return labels.includes(own) || labels.includes(t);
  });
  hits.sort((a, b) => {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return ra.width * ra.height - rb.width * rb.height;
  });
  const el = hits[0];
  if (!el) return null;
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  if (r.width < 6 || r.height < 6) return null;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

function injPublishCaret(): Point | null {
  const pub = [...document.querySelectorAll<HTMLElement>("button")].find(
    (el) => (el.innerText || "").replace(/\s+/g, "") === "发表"
  );
  if (!pub) return null;
  pub.scrollIntoView({ block: "end" });
  const parent = pub.parentElement;
  const sib = parent
    ? [...parent.querySelectorAll<HTMLElement>("button, a, i, span, div")].find((n) => {
        if (n === pub) return false;
        const t = (n.innerText || "").replace(/\s+/g, "");
        const cls = n.className || "";
        if (/定时/.test(t)) return true;
        return /caret|arrow|down|dropdown|more/i.test(cls) && n.getBoundingClientRect().width < 48;
      })
    : null;
  const el = sib || pub;
  const r = el.getBoundingClientRect();
  if (r.width < 6) return null;
  // 点发表按钮右侧，常见是下拉箭头
  return sib
    ? { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    : { x: r.x + r.width - 10, y: r.y + r.height / 2 };
}

function injScheduleUiOpen(): boolean {
  const dialogOk = [...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog")].some((el) => {
    const r = el.getBoundingClientRect();
    const t = el.innerText || "";
    return r.width > 120 && /定时|选择.*时间|发表时间|群发时间/.test(t) && !/请选择合集|声明类型/.test(t);
  });
  if (dialogOk) return true;
  return [...document.querySelectorAll<HTMLElement>(".weui-desktop-picker")].some((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 80 && r.height > 40 && getComputedStyle(el).display !== "none";
  });
}

function injScheduleDateTrigger(): Point | null {
  const roots = [
    ...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog, .weui-desktop-picker, .mass-send"),
  ].filter((el) => el.getBoundingClientRect().width > 80);
  const scope = roots.length ? roots : [document.body];
  for (const root of scope) {
    const el = [...root.querySelectorAll<HTMLElement>("div, span, input, a")].find((n) => {
      const t = (n.innerText || (n as HTMLInputElement).value || "").replace(/\s+/g, "");
      if (!/(\d{4}年\d{1,2}月\d{1,2}日|\d{4}-\d{1,2}-\d{1,2})/.test(t)) return false;
      if (t.length > 24) return false;
      const r = n.getBoundingClientRect();
      return r.width > 36 && r.height > 14 && r.height < 56;
    });
    if (el) {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
  }
  return null;
}

/** 旧 CDP：日期是下拉「今天/明天/11月18日」，不是日历格子点「18」 */
function injDateDropdown(): Point | null {
  // 勿用 [class*="mass-send__timer"]，会误匹配常驻的 .mass-send__timer-wrp
  const dt =
    document.querySelector<HTMLElement>(
      ".mass-send__timer .weui-desktop-form__dropdown__dt, .mass-send__timer [class*='dropdown__dt']"
    ) ||
    document.querySelector<HTMLElement>(
      ".publish_container .mass-send__timer .weui-desktop-form__dropdown__dt"
    ) ||
    document.querySelector<HTMLElement>(
      ".weui-desktop-dialog .mass-send__timer .weui-desktop-form__dropdown"
    );
  if (!dt) return null;
  const r = dt.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return null;
  return { x: r.x + Math.min(r.width / 2, 60), y: r.y + r.height / 2 };
}

function injDateOption(ymd: string): Point | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((ymd || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const md = `${mo}月${d}日`;
  const mdPad = `${mo}月${String(d).padStart(2, "0")}日`;
  const today = new Date();
  const t0 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const t1 = Date.UTC(y, mo - 1, d);
  const days = Math.round((t1 - t0) / 86400000);

  const nodes = [
    ...document.querySelectorAll<HTMLElement>(
      ".mass-send__timer li.weui-desktop-dropdown__list-ele, .publish_container li.weui-desktop-dropdown__list-ele, .weui-desktop-dropdown__list-ele, .weui-desktop-dialog li"
    ),
  ];
  const textOf = (el: HTMLElement) =>
    (
      el.querySelector(".weui-desktop-dropdown__list-ele__text")?.textContent ||
      el.innerText ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim();

  let hit =
    nodes.find((el) => {
      const t = textOf(el);
      return t.includes(md) || t.includes(mdPad);
    }) || null;

  if (!hit && days === 0) {
    hit = nodes.find((el) => /今天/.test(textOf(el))) || null;
  }
  if (!hit && days === 1) {
    hit = nodes.find((el) => /明天/.test(textOf(el))) || null;
  }
  // 旧 CDP：按距今天数对齐下拉下标
  if (!hit && days >= 0 && days < nodes.length) {
    hit = nodes[days] || null;
  }
  if (!hit) return null;
  const clickEl =
    hit.querySelector<HTMLElement>(".weui-desktop-dropdown__list-ele-contain") || hit;
  const r = clickEl.getBoundingClientRect();
  if (r.width < 6 || r.height < 6) return null;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

function injDateOptionsDebug(): string {
  const nodes = [
    ...document.querySelectorAll<HTMLElement>(
      ".mass-send__timer li.weui-desktop-dropdown__list-ele, .publish_container li.weui-desktop-dropdown__list-ele, .weui-desktop-dropdown__list-ele"
    ),
  ];
  return nodes
    .map(
      (el) =>
        (
          el.querySelector(".weui-desktop-dropdown__list-ele__text")?.textContent ||
          el.innerText ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim()
    )
    .filter(Boolean)
    .slice(0, 10)
    .join(" / ");
}

/** MAIN 里写 Vue day/curTime（旧 CDP 在图文侧用过；贴图若有 dayData 同样可用） */
function injSyncMassVueSchedule(arg: { ymd: string; time: string }): string {
  const tryVue = (n: Element | null) => {
    const vv = (n as { __vue__?: Record<string, unknown> } | null)?.__vue__;
    if (vv && Array.isArray(vv.dayData) && vv.dayData.length && "curTime" in vv) return vv;
    return null;
  };
  const scopes = [
    ...document.querySelectorAll(
      ".weui-desktop-dialog, .mass-send__timer, .mass-send__timer-wrp, .publish_container, .new_mass_send_dialog"
    ),
  ];
  let massVue: Record<string, unknown> | null = null;
  for (const s of scopes) {
    massVue = tryVue(s);
    if (massVue) break;
    let p: Element | null = s;
    for (let i = 0; i < 8 && p; i++, p = p.parentElement) {
      massVue = tryVue(p);
      if (massVue) break;
    }
    if (massVue) break;
  }
  if (!massVue) return "无 dayData Vue";

  const list = (massVue.dayData as Array<{ label?: string; value?: unknown }>) || [];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(arg.ymd || "");
  if (!m) return "ymd 无效";
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const md = `${mo}月${d}日`;
  const mdPad = `${mo}月${String(d).padStart(2, "0")}日`;
  const today = new Date();
  const t0 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const t1 = Date.UTC(y, mo - 1, d);
  const days = Math.round((t1 - t0) / 86400000);

  let target =
    list.find((item) => {
      const label = String(item?.label ?? "");
      return label.includes(md) || label.includes(mdPad);
    }) || null;
  if (!target && days >= 0 && days < list.length) target = list[days];
  if (!target) {
    target = list.find((item) => Number(item?.value) === days + 1) || null;
  }
  if (!target) return `Vue 未匹配 ${arg.ymd}（有：${list.map((i) => i.label).join("/")}）`;

  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  if (arg.ymd !== todayKey) (massVue as { minTime?: string }).minTime = "00:00";
  massVue.day = target.value;
  massVue.curTime = arg.time;
  massVue.curTime2 = arg.time;
  for (const inp of document.querySelectorAll<HTMLInputElement>(
    ".mass-send__timer input.weui-desktop-form__input"
  )) {
    try {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(inp, arg.time);
      inp.value = arg.time;
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      inp.dispatchEvent(new Event("change", { bubbles: true }));
    } catch {
      /* ignore */
    }
  }
  return `Vue 已设 ${String(target.label)} ${arg.time}`;
}

function injScheduleDay(day: number): Point | null {
  // 保留作兜底：仅在没有日期下拉时才可能用到
  const want = String(day);
  const roots = [
    ...document.querySelectorAll<HTMLElement>(
      ".weui-desktop-dialog, .weui-desktop-picker, .weui-desktop-picker__bd"
    ),
  ];
  const scope = roots.length ? roots : [document.body];
  const cells: HTMLElement[] = [];
  for (const root of scope) {
    for (const el of root.querySelectorAll<HTMLElement>("td, li, span, div")) {
      if ((el.innerText || "").trim() !== want) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 16 || r.width > 56 || r.height < 16 || r.height > 56) continue;
      if (/disabled|mute|gray|invalid|not-current/.test(el.className || "")) continue;
      cells.push(el);
    }
  }
  const el = cells[cells.length - 1];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

function injScheduleToken(text: string): Point | null {
  const roots = [
    ...document.querySelectorAll<HTMLElement>(
      ".weui-desktop-dialog, .weui-desktop-picker, .weui-desktop-picker__bd"
    ),
  ];
  const scope = roots.length ? roots : [document.body];
  for (const root of scope) {
    const el = [...root.querySelectorAll<HTMLElement>("div, span, li, a")].find((n) => {
      const t = (n.innerText || "").replace(/\s+/g, "");
      if (t !== text) return false;
      const r = n.getBoundingClientRect();
      return r.width > 10 && r.height > 10 && r.width < 140 && r.height < 60;
    });
    if (el) {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
  }
  return null;
}

function injScheduleConfirm(): Point | null {
  const labels = ["确定发表", "确认发表", "定时发表", "确定", "确认"];
  const roots = [
    ...document.querySelectorAll<HTMLElement>(".weui-desktop-dialog, .mass-send"),
  ].filter((el) => {
    const r = el.getBoundingClientRect();
    const t = el.innerText || "";
    return r.width > 120 && /定时|时间|发表/.test(t);
  });
  const scopes = roots.length ? roots : [document.body];
  for (const lab of labels) {
    for (const root of scopes) {
      const b = [...root.querySelectorAll<HTMLButtonElement>("button")].find((el) => {
        const t = (el.innerText || "").replace(/\s+/g, "");
        if (t !== lab) return false;
        if (el.disabled || /btn_disabled|disabled/.test(el.className)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.y >= 0 && r.y < innerHeight;
      });
      if (b) {
        const r = b.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }
    }
  }
  return null;
}

function injSaved(): boolean {
  const href = location.href;
  const t = (document.body.innerText || "").replace(/\s+/g, " ");
  return (
    /appmsgid=\d+/.test(href) ||
    /已保存|保存成功/.test(t) ||
    (/type=77/.test(href) && /action=edit/.test(href))
  );
}

async function injUpload(files: ImageFile[]): Promise<string> {
  if (!files.length) return "无图片可上传";
  const inputs = [...document.querySelectorAll<HTMLInputElement>("input[type=file]")];
  const input =
    inputs.find(
      (el) =>
        el.multiple &&
        !!el.closest(".pop-opr__group-select-image, .image-selector, .webuploader-container")
    ) ||
    inputs.find((el) => el.multiple) ||
    inputs.find((el) => (el.accept || "").includes("image")) ||
    inputs[0];
  if (!input) return "未找到图片 file input";
  const dt = new DataTransfer();
  for (const f of files) {
    const bin = atob(f.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    dt.items.add(new File([bytes], f.name || "image.png", { type: f.mime || "image/png" }));
  }
  input.files = dt.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return `已触发上传 ${files.length} 张图`;
}

async function fillPmCdp(tabId: number, click: Point, text: string) {
  await cdpClick(tabId, click);
  await sleep(140);
  await cdpSelectAll(tabId);
  await sleep(50);
  await cdpBackspace(tabId);
  await sleep(60);
  const lines = String(text || "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]) {
      await cdpInsertText(tabId, lines[i]);
      await sleep(25);
    }
    if (i < lines.length - 1) {
      await cdpEnter(tabId);
      await sleep(45);
    }
  }
  await sleep(120);
}

/**
 * 贴图「描述/引导语」同一块 #guide_words_main。
 * schema 是扁平 doc（text + hardbreak，**无 paragraph**）。
 * 一次 replaceWith(数组)：正文在前，toc link 在后。
 */
function injWriteDescWithToc(arg: {
  body: string;
  groups: GuideGroup[];
}): { ok: boolean; error?: string; bodyChars?: number; groups?: number; links?: number } {
  try {
    const body = String(arg?.body || "");
    const groups = Array.isArray(arg?.groups) ? arg.groups : [];
    const guide = document.querySelector<HTMLElement>("#guide_words_main");
    if (!guide) return { ok: false, error: "未找到 #guide_words_main" };

    const pm = guide.querySelector<HTMLElement>(".ProseMirror");
    if (pm) pm.style.lineHeight = "1.35";

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vue = (guide as any).__vue__;
    if (!vue?.$children?.[0]?.getView) {
      return { ok: false, error: "guide_words Vue/ProseMirror 未就绪" };
    }
    const view = vue.$children[0].getView();
    const { schema } = view.state;
    if (!schema.nodes.hardbreak || !schema.marks.link) {
      return { ok: false, error: "schema 缺 hardbreak/link" };
    }
    const br = () => schema.nodes.hardbreak.create();
    const uid = () => "id" + Math.random().toString(36).slice(2, 10);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const linkText = (it: { title: string; href: string; itemShowType: string }) =>
      schema.text(it.title, [
        schema.marks.link.create({
          href: it.href,
          itemShowType: String(it.itemShowType || "8"),
          uniqueId: uid(),
        }),
      ]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nodes: any[] = [];

    // 1) 正文
    const lines = body.replace(/\r\n/g, "\n").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) nodes.push(schema.text(lines[i]));
      if (i < lines.length - 1) nodes.push(br());
    }

    // 2) toc（前加一句引导）
    let links = 0;
    if (groups.length) {
      if (nodes.length) nodes.push(br(), br());
      nodes.push(schema.text("往期精选，点击下方标题即可阅读"));
      nodes.push(br(), br()); // 引导语与目录之间空一行
      groups.forEach((g, gi) => {
        if (gi) nodes.push(br(), br());
        if (g.category) nodes.push(schema.text(String(g.category)));
        for (const it of g.items || []) {
          if (!it?.title || !it?.href) continue;
          nodes.push(br(), linkText(it));
          links++;
        }
      });
    }

    if (!nodes.length) return { ok: false, error: "正文与 toc 皆空" };

    const doc = view.state.doc;
    // 扁平 doc：直接 replaceWith(Node[])，不要包 paragraph
    view.dispatch(view.state.tr.replaceWith(0, doc.content.size, nodes));

    return {
      ok: true,
      bodyChars: [...body].length,
      groups: groups.length,
      links,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

async function setAlbumCdp(tabId: number, name: string, steps: string[]): Promise<boolean> {
  if (!name) {
    steps.push("合集为空，跳过");
    return false;
  }
  await evalPage(tabId, injDismiss);
  await sleep(150);
  const entry = await waitEval1(tabId, injSettingRow, "合集", 8000);
  if (!entry) {
    steps.push("未找到合集入口");
    return false;
  }
  steps.push(`合集入口「${entry.text}」via ${entry.how}`);
  await cdpClick(tabId, entry);
  await sleep(250);
  if (await evalPage(tabId, injRewardDialogOpen)) {
    await evalPage(tabId, injClickCancel);
    steps.push("点偏到赞赏，已取消");
    return false;
  }
  let opened = await waitEval1(tabId, injVisibleDialog, "album", 8000);
  if (!opened) {
    await evalPage(tabId, injDismiss);
    await sleep(200);
    await cdpClick(tabId, entry);
    await sleep(250);
    if (await evalPage(tabId, injRewardDialogOpen)) {
      await evalPage(tabId, injClickCancel);
      steps.push("点偏到赞赏，已取消");
      return false;
    }
    opened = await waitEval1(tabId, injVisibleDialog, "album", 5000);
  }
  if (!opened) {
    steps.push("合集弹层未打开");
    return false;
  }
  const select = await waitEval(tabId, injAlbumSelect, 3000);
  if (select) {
    await cdpClick(tabId, select);
    await sleep(280);
  }
  const item = await waitEval1(tabId, injAlbumItem, name, 6000, 150);
  if (!item) {
    const names = ((await evalPage(tabId, injAlbumNames)) || []).slice(0, 8).join("、");
    steps.push(`合集未找到：${name}${names ? `（有：${names}）` : ""}`);
    return false;
  }
  await cdpClick(tabId, item);
  await sleep(280);
  const okBtn = await waitEval(tabId, injConfirm, 5000, 100);
  if (!okBtn) {
    steps.push("合集确认按钮不可用");
    return false;
  }
  await cdpClick(tabId, okBtn);
  await sleep(450);
  const applied = await waitEval1(tabId, injAlbumApplied, name, 8000, 200);
  await waitEval(tabId, injEditorIdle, 6000, 150);
  await sleep(350);
  steps.push(applied ? `合集已生效：${name}` : "合集展示未更新");
  return !!applied;
}

async function setClaimCdp(tabId: number, label: string, steps: string[]): Promise<boolean> {
  if (!label) {
    steps.push("创作来源为空，跳过");
    return false;
  }
  await evalPage(tabId, injDismiss);
  await sleep(150);
  const entry = await waitEval1(tabId, injSettingRow, "创作来源", 8000);
  if (!entry) {
    steps.push("未找到创作来源入口");
    return false;
  }
  steps.push(`创作来源入口「${entry.text}」via ${entry.how}`);
  await cdpClick(tabId, entry);
  await sleep(250);
  if (await evalPage(tabId, injRewardDialogOpen)) {
    await evalPage(tabId, injClickCancel);
    steps.push("点偏到赞赏，已取消");
    return false;
  }
  let opened = await waitEval1(tabId, injVisibleDialog, "claim", 8000);
  if (!opened) {
    await evalPage(tabId, injDismiss);
    await sleep(200);
    await cdpClick(tabId, entry);
    opened = await waitEval1(tabId, injVisibleDialog, "claim", 5000);
  }
  if (!opened) {
    steps.push(`创作来源弹层未打开：${label}`);
    return false;
  }
  const opt = await waitEval1(tabId, injClaimOption, label, 5000, 100);
  if (!opt) {
    steps.push(`创作来源选项未找到：${label}`);
    return false;
  }
  await cdpClick(tabId, opt);
  await sleep(280);

  // 只改这一步：声明弹窗确认用 DOM click（CDP 坐标点常不触发该 Vue button）
  let confirmed = await evalPage(tabId, injClickClaimConfirm);
  if (!confirmed) {
    await sleep(400);
    confirmed = await evalPage(tabId, injClickClaimConfirm);
  }
  if (!confirmed) {
    // 兜底：原 CDP 点「确认」
    const okBtn = await waitEval(tabId, injConfirm, 4000, 100);
    if (!okBtn) {
      steps.push("创作来源确认按钮不可用");
      return false;
    }
    await cdpClick(tabId, okBtn);
    await sleep(200);
    await evalPage(tabId, injClickClaimConfirm);
  } else {
    steps.push("已点声明确认");
  }
  await sleep(450);
  const applied = await waitEval1(tabId, injClaimApplied, label, 8000, 200);
  await waitEval(tabId, injEditorIdle, 6000, 150);
  await sleep(350);
  steps.push(applied ? `创作来源已生效：${label}` : "创作来源展示未更新");
  return !!applied;
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

async function clickScheduleToken(tabId: number, texts: string[]): Promise<boolean> {
  for (const t of texts) {
    const hit = await waitEval1(tabId, injScheduleToken, t, 900, 120);
    if (hit) {
      await cdpClick(tabId, hit);
      await sleep(160);
      return true;
    }
  }
  return false;
}

async function cdpEscape(tabId: number) {
  await cdpSend(tabId, "Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await cdpSend(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
}

/**
 * 【关键节点 · 开弹层】对照旧 CDP schedulePublishFromEditor ②
 * 【点击】编辑页底栏 button.mass_send「发表」（不是弹层 footer、不是定时开关）
 * 状态门闩：弹层已开就绝不重试底栏；只在「未开且底栏可点」时再点。
 */
async function openMassSendDialog(
  tabId: number,
  steps: string[]
): Promise<boolean> {
  await evalPage(tabId, injDismiss);

  // 门闩 0：创作来源等设置弹层真正关掉
  const idle = await waitEval(tabId, injEditorIdle, 12000, 200);
  if (!idle) steps.push("创作弹层关得慢，继续等底栏可点");

  // 门闩 1：底栏「发表」坐标真的点得到
  const ready = await waitEval(tabId, injFooterPublishReady, 10000, 200);
  if (!ready) {
    const why = (await evalPage(tabId, injPublishDebug)) || "底栏发表仍不可点";
    steps.push(why);
    // 仍尝试一次，有时 elementFromPoint 误判
  }

  // 已开则直接过（避免重复点）
  if (await evalPage(tabId, injMassSendOpen)) {
    steps.push("发表弹层已在，跳过底栏");
    await sleep(350);
    return true;
  }

  await evalPage(tabId, injScrollToSendBar);
  await sleep(400);

  let opened = false;
  let clicks = 0;
  const maxClicks = 3;
  for (let i = 0; i < 8 && !opened; i++) {
    // 每次循环先看弹层 —— 已开就前进，绝不点底栏
    if (await evalPage(tabId, injMassSendOpen)) {
      opened = true;
      if (clicks === 0) steps.push("发表弹层已打开（检测）");
      break;
    }

    const pub = await evalPage(tabId, injPublishBtn);
    if (!pub) {
      // 底栏被挡：再查一次是不是弹层已经盖住了
      if (await waitEval(tabId, injMassSendOpen, 1500, 120)) {
        opened = true;
        steps.push("底栏被挡但是发表弹层已开");
        break;
      }
      const why = (await evalPage(tabId, injPublishDebug)) || "未找到底栏「发表」";
      steps.push(`${why}，再等可点`);
      await waitEval(tabId, injFooterPublishReady, 3000, 150);
      await sleep(300);
      continue;
    }

    if (clicks >= maxClicks) {
      steps.push(`底栏已点 ${maxClicks} 次仍未确认弹层`);
      break;
    }
    await cdpClick(tabId, pub);
    clicks++;
    steps.push(clicks === 1 ? "已点底栏「发表」" : `再点底栏「发表」（${clicks}）`);
    // 门闩 2：等弹层稳定出现（给动画/挂载留足时间）
    opened = !!(await waitEval(tabId, injMassSendOpen, 6000, 150));
  }

  if (!opened) {
    // 最后再认一次文案/节点
    opened = !!(await evalPage(tabId, injMassSendOpen));
  }
  if (!opened) {
    const why = (await evalPage(tabId, injPublishDebug)) || "";
    steps.push(`发表弹层未打开${why ? `（${why}）` : ""}`);
    return false;
  }
  // 弹层刚开：给 switch loading 一点时间，不要立刻乱点
  await sleep(500);
  return true;
}

/** 打开定时开关，等到日期区就绪 */
async function enableTimerSwitch(tabId: number, steps: string[]): Promise<boolean> {
  if (await evalPage(tabId, injTimerSwitchOn)) {
    if (await evalPage(tabId, injScheduleDateReady)) {
      steps.push("定时开关已开且日期区就绪");
      return true;
    }
  }

  // 门闩：等 loading 结束、box 可点（最多 ~6s）
  let sw = await waitEval(tabId, injTimerSwitchBox, 6000, 150);
  if (!sw) {
    steps.push("开关仍 loading，尝试强制去掉 loading 再点");
    await evalPage(tabId, injTimerSwitchForceClick);
    await sleep(450);
  } else {
    await cdpClick(tabId, sw);
    steps.push("已点定时开关 .weui-desktop-switch__box");
    await sleep(450);
  }

  // 成功条件：checked / 日期下拉出现（比只看 class 稳）
  let ok =
    !!(await waitEval(tabId, injTimerSwitchOn, 4000, 150)) ||
    !!(await waitEval(tabId, injScheduleDateReady, 2000, 150));

  if (!ok) {
    // 再点一次（CDP + DOM）
    sw = await evalPage(tabId, injTimerSwitchBox);
    if (sw) {
      await cdpClick(tabId, sw);
      steps.push("再点定时开关");
    } else {
      await evalPage(tabId, injTimerSwitchForceClick);
      steps.push("再点定时开关（强制）");
    }
    await sleep(500);
    ok =
      !!(await waitEval(tabId, injTimerSwitchOn, 4000, 150)) ||
      !!(await waitEval(tabId, injScheduleDateReady, 3000, 150));
  }

  if (!ok) {
    steps.push("定时开关未打开（等不到日期区）");
    return false;
  }
  // 再等日期下拉真正可点
  const dateOk = await waitEval(tabId, injScheduleDateReady, 6000, 150);
  if (!dateOk) steps.push("开关似已开，但日期下拉还没出来");
  else steps.push("已打开定时发表开关，日期区就绪");
  await sleep(300);
  return true;
}

async function dismissContinueDialogs(tabId: number, steps: string[], timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await evalPage(tabId, injScanQrVisible)) return;
    if (await evalPage(tabId, injPublishResult)) return;
    const cont = await evalPage(tabId, injContinueConfirm);
    if (cont) {
      await cdpClick(tabId, cont);
      steps.push("已点中间确认（继续发表/继续群发）");
      await sleep(400);
      continue;
    }
    await sleep(200);
  }
}

async function closeTimePicker(tabId: number, steps: string[]) {
  for (let i = 0; i < 3; i++) {
    const pickerOk = await evalPage(tabId, injPickerOk);
    if (pickerOk) {
      await cdpClick(tabId, pickerOk);
      await sleep(250);
      steps.push("已点时间选择「确定」");
    }
    if (!(await evalPage(tabId, injPickerBlocking))) break;
    await cdpEscape(tabId);
    await sleep(180);
    const title = await evalPage(tabId, injDialogTitle);
    if (title) {
      await cdpClick(tabId, title);
      await sleep(180);
    }
  }
  if (await evalPage(tabId, injPickerBlocking)) {
    steps.push("时间选择层还在，尝试直接点发表");
  } else {
    steps.push("已关掉时间选择层");
  }
}

/**
 * 【关键节点 · 提交+等码】对照旧 CDP ⑦⑧⑨ + captureScanQr
 * 【点击】弹层 footer「发表」→「继续发表/继续群发」→ 优先等扫码窗 ~15s
 * 【易错】成功出口是扫码窗/toast/list，绝不是「mass-send 已关」
 */
async function submitMassSendFooter(
  tabId: number,
  steps: string[],
  label: string
): Promise<{
  ok: boolean;
  stayOnTab?: boolean;
  result?: string;
  qrDataUrl?: string;
  qrSrc?: string;
}> {
  let submitted = false;
  let result = "";
  for (let i = 0; i < 4 && !submitted; i++) {
    if (await evalPage(tabId, injPickerBlocking)) {
      await cdpEscape(tabId);
      await sleep(200);
    }
    const send = await waitEval(tabId, injMassSendPublish, 3500, 120);
    if (send) {
      await cdpClick(tabId, send);
      steps.push(i === 0 ? `已点弹层「发表」${label ? `：${label}` : ""}` : `再点弹层「发表」（${i + 1}）`);
    } else {
      const clicked = !!(await evalPage(tabId, injMassSendPublishClick));
      if (!clicked) {
        if (i === 3) {
          steps.push("弹层里未找到可点的「发表」（可能仍被时间层挡住）");
          return { ok: false };
        }
        continue;
      }
      steps.push(
        i === 0
          ? `已点弹层「发表」(DOM click)${label ? `：${label}` : ""}`
          : `再点弹层「发表」DOM（${i + 1}）`
      );
    }
    // 中间「继续」可能挡在扫码前；遇到码/成功态就停
    await dismissContinueDialogs(tabId, steps, 6000);

    // 旧 CDP：先等扫码窗（含 .dialog_wrp / img.js_qrcode），再认 toast
    // 绝不能把「mass-send 已关」当成功——码往往在弹层关掉后才出
    if (await waitEval(tabId, injScanQrVisible, 15000, 200)) {
      result = "qr";
      submitted = true;
      break;
    }
    result = (await waitEval(tabId, injPublishResult, 4000, 150)) || "";
    if (result === "qr" || (await evalPage(tabId, injScanQrVisible))) {
      result = "qr";
      submitted = true;
      break;
    }
    if (result === "toast" || result === "list") {
      submitted = true;
      break;
    }
  }
  if (!submitted) {
    steps.push("点了弹层发表但没有成功回执（也未出现扫码窗）");
    return { ok: false };
  }
  if (result === "qr") steps.push("已出现发表二维码（请扫码，插件不代扫）");
  else if (result === "toast") steps.push("已提示发表/定时成功");
  else if (result === "list") steps.push("已跳转草稿列表");

  if (result === "qr" || (await evalPage(tabId, injScanQrVisible))) {
    // 旧 CDP captureScanQr：不关窗；多试几次抓 dataURL / safeqrcode src
    let cap: { dataUrl?: string; src?: string } | null | undefined;
    for (let i = 0; i < 10; i++) {
      cap = await evalPage(tabId, injCaptureScanQr);
      if (cap?.dataUrl || cap?.src) break;
      await sleep(500);
    }
    if (cap?.dataUrl || cap?.src) steps.push("已抓取扫码二维码到侧栏");
    else steps.push("二维码还在，但抓图失败（侧栏会提示去微信页扫）");

    // 【结束后管理】旧 CDP hideNative:true —— 视觉藏微信页验证窗，侧栏镜像扫
    const hid = await evalPage1(tabId, injHideScanDialogVisual, true);
    if (hid?.hidden) steps.push("已视觉隐藏微信验证窗（侧栏镜像，未关会话）");
    else steps.push("验证窗仍在微信页（视觉隐藏未生效）");

    return {
      ok: true,
      stayOnTab: true,
      result: "qr",
      qrDataUrl: cap?.dataUrl,
      qrSrc: cap?.src,
    };
  }
  await sleep(400);
  return { ok: true, result };
}

/**
 * 【结束后 · 等扫完】对照旧 CDP waitUntilScanCleared
 * 轮询：出「我知道了」则点掉；码窗消失则收尾；还原视觉隐藏。
 */
export async function waitScanClearedOnTab(
  tabId: number,
  timeoutMs = 15 * 60 * 1000
): Promise<{ cleared: boolean; knowDismissed: boolean }> {
  const t0 = Date.now();
  let knowDismissed = false;
  while (Date.now() - t0 < timeoutMs) {
    const st = await evalPage(tabId, injScanSessionState);
    if (!st) {
      await sleep(400);
      continue;
    }
    if (st.canKnowIt) {
      if (await evalPage(tabId, injDismissKnowIt)) {
        knowDismissed = true;
        await sleep(300);
        await evalPage1(tabId, injHideScanDialogVisual, false);
        return { cleared: true, knowDismissed };
      }
    }
    if (!st.pending || st.leftEditor) {
      if (await evalPage(tabId, injDismissKnowIt)) knowDismissed = true;
      await evalPage1(tabId, injHideScanDialogVisual, false);
      return { cleared: true, knowDismissed };
    }
    await sleep(500);
  }
  await evalPage1(tabId, injHideScanDialogVisual, false);
  return { cleared: false, knowDismissed };
}

/** 手动点「已扫码，继续」后的收尾：点「我知道了」+ 还原验证窗视觉 */
export async function finishScanOnTab(tabId: number): Promise<{ knowDismissed: boolean }> {
  let knowDismissed = false;
  for (let i = 0; i < 8; i++) {
    if (await evalPage(tabId, injDismissKnowIt)) {
      knowDismissed = true;
      await sleep(250);
      break;
    }
    const st = await evalPage(tabId, injScanSessionState);
    if (st && !st.pending) break;
    await sleep(350);
  }
  await evalPage1(tabId, injHideScanDialogVisual, false);
  return { knowDismissed };
}

/** 立即发表：弹层开着，定时开关保持 OFF → footer「发表」→ 等 QR */
async function setPublishCdp(
  tabId: number,
  steps: string[]
): Promise<{ ok: boolean; stayOnTab?: boolean; qrDataUrl?: string; qrSrc?: string }> {
  if (!(await openMassSendDialog(tabId, steps))) return { ok: false };

  // 立即发表：开关必须保持关。若误开了就再拨一次关掉
  if (await evalPage(tabId, injTimerSwitchOn)) {
    const sw = await waitEval(tabId, injTimerSwitchBox, 4000, 120);
    if (sw) {
      await cdpClick(tabId, sw);
      await sleep(350);
    }
    if (await waitEval(tabId, injTimerSwitchOn, 1500, 120)) {
      steps.push("定时开关关不掉，仍尝试立即发表");
    } else {
      steps.push("已关掉误开的定时开关");
    }
  } else {
    steps.push("定时开关保持关闭（立即发表）");
  }

  return submitMassSendFooter(tabId, steps, "");
}

/** 定时发表：弹层 → 打开 switch → 选时间 → 关 picker → footer「发表」 */
async function setScheduleCdp(
  tabId: number,
  label: string,
  steps: string[]
): Promise<{ ok: boolean; stayOnTab?: boolean; qrDataUrl?: string; qrSrc?: string }> {
  const slot = parseScheduleLabel(label);
  if (!slot) {
    steps.push("定时时间为空或格式不对");
    return { ok: false };
  }
  if (!(await openMassSendDialog(tabId, steps))) return { ok: false };
  if (!(await enableTimerSwitch(tabId, steps))) return { ok: false };

  const timeStr = `${pad2(slot.hour)}:${pad2(slot.minute)}`;

  // 旧 CDP：点日期下拉 `.mass-send__timer .dropdown__dt`，选「今天/明天/11月18日」
  // （不是日历格子点数字 18）
  const dt = await waitEval(tabId, injDateDropdown, 8000, 150);
  if (dt) {
    await cdpClick(tabId, dt);
    await sleep(350);
    const opt = await waitEval1(tabId, injDateOption, slot.ymd, 5000, 120);
    if (opt) {
      await cdpClick(tabId, opt);
      await sleep(280);
      steps.push(`已选日期下拉：${slot.ymd}（${slot.month}月${slot.day}日）`);
    } else {
      const visible = (await evalPage(tabId, injDateOptionsDebug)) || "";
      steps.push(
        `日期下拉未找到 ${slot.ymd}${visible ? `（有：${visible}）` : ""}`
      );
      // 兜底：旧错误路径点格子，通常无效，但比什么都不做好一点
      const dayHit = await waitEval1(tabId, injScheduleDay, slot.day, 1500, 120);
      if (dayHit) {
        await cdpClick(tabId, dayHit);
        steps.push(`日期兜底点了格子 ${slot.day}`);
      }
    }
  } else {
    steps.push("未找到日期下拉 .mass-send__timer dropdown__dt");
  }

  // 时分：先写 Vue/input，再点时间选择器列（.weui-desktop-picker__time 只管时分）
  const vueMsg = await evalPage1(tabId, injSyncMassVueSchedule, {
    ymd: slot.ymd,
    time: timeStr,
  });
  if (vueMsg) steps.push(vueMsg);

  const field = await waitEval(tabId, injTimerField, 5000, 150);
  if (field) {
    await cdpClick(tabId, field);
    await sleep(280);
    const hourOk = await clickScheduleToken(tabId, [
      `${pad2(slot.hour)}时`,
      `${slot.hour}时`,
      pad2(slot.hour),
      String(slot.hour),
    ]);
    if (!hourOk) steps.push(`未点到 ${slot.hour} 时`);
    const minOk = await clickScheduleToken(tabId, [
      `${pad2(slot.minute)}分`,
      `${slot.minute}分`,
      pad2(slot.minute),
      String(slot.minute),
    ]);
    if (!minOk) steps.push(`未点到 ${slot.minute} 分`);
  } else {
    steps.push("没有时间选择框，已尽量用 Vue/input 写入时分");
  }

  await closeTimePicker(tabId, steps);
  // 关 picker 后再同步一次时分，避免 UI 回写旧值
  await evalPage1(tabId, injSyncMassVueSchedule, { ymd: slot.ymd, time: timeStr });
  return submitMassSendFooter(tabId, steps, slot.label);
}

export async function fillTietuWithCdp(
  tabId: number,
  payload: FillPayload,
  onProgress?: (msg: string) => void
): Promise<CdpFillResult> {
  const steps: string[] = [];
  await attachDebugger(tabId);
  steps.push("已附加 CDP 调试器（可信键盘/鼠标）");
  onProgress?.("已附加 CDP，开始填写…");

  try {
    const ready = await waitEval(tabId, injEditorReady, 12000, 250);
    if (!ready) steps.push("编辑器未完全就绪，继续尝试");
    await evalPage(tabId, injDismiss);

    let desc = payload.description || "";
    if (payload.footer) desc = desc ? `${desc}\n${payload.footer}` : payload.footer;
    // 贴图描述/引导语同一框，上限约 1000 字：正文优先，给 toc 留位
    const groups = payload.guideGroups || [];
    let tocReserve = 0;
    for (const g of groups) {
      tocReserve += [...String(g.category || "")].length + 2;
      for (const it of g.items || []) tocReserve += [...String(it.title || "")].length + 1;
    }
    // 引导语「往期精选，点击下方标题即可阅读」+ 空行
    if (groups.length) tocReserve += 4 + 18;
    const bodyBudget = Math.max(200, 1000 - tocReserve);
    desc = [...desc].slice(0, bodyBudget).join("");
    const titleText = (payload.title || "").slice(0, 20);

    const up = await evalPage1(tabId, injUpload, payload.images || []);
    steps.push(up || "上传未返回");
    if ((payload.images || []).length) {
      onProgress?.("等待图片上传…");
      await sleep(Math.min(12000, 2500 + payload.images.length * 2000));
    }

    // 传图后布局会变，重新找标题 PM（描述走 Vue，勿 CDP 再写同一框）
    const list = (await waitEval(tabId, injListPMs, 8000, 200)) || [];
    // 矮的是标题；高的是 #guide_words_main（正文+toc 同框，下面用 Vue 写）
    const titlePm = list.find((p) => p.h > 0 && p.h < 80) || list[0];

    if (titlePm) {
      await fillPmCdp(tabId, { x: titlePm.cx, y: titlePm.cy }, titleText);
      await evalPage1(tabId, injSyncTitle, titleText);
      steps.push("标题已用 CDP insertText 写入");
    } else {
      steps.push("未找到标题 ProseMirror");
    }
    await sleep(200);

    // 正文 + toc 一次写入 #guide_words_main（贴图同框；避免 TOC 盖掉正文）
    onProgress?.("写入正文与 toc…");
    let written:
      | { ok: boolean; error?: string; bodyChars?: number; groups?: number; links?: number }
      | undefined;
    for (let i = 0; i < 5; i++) {
      written = await evalPage1(tabId, injWriteDescWithToc, {
        body: desc,
        groups,
      });
      if (written?.ok) break;
      await sleep(400);
    }
    if (written?.ok) {
      steps.push(
        `描述已写入：正文 ${written.bodyChars || 0} 字` +
          (written.links
            ? ` + toc ${written.groups} 组 · ${written.links} 链`
            : "（无 toc）")
      );
    } else {
      steps.push(`描述写入失败：${written?.error || "未知"}，回退 CDP 只写正文`);
      const descPm = list.find((p) => p.h > 80);
      if (descPm && desc) {
        await fillPmCdp(tabId, { x: descPm.dx, y: descPm.dy }, desc);
        steps.push("已 CDP 回退写入正文（未含 toc）");
      }
    }
    await sleep(200);

    onProgress?.("CDP 选择合集 / 创作来源…");
    if (payload.album) await setAlbumCdp(tabId, payload.album, steps);
    else steps.push("合集为空，跳过");
    if (payload.claimSource) await setClaimCdp(tabId, payload.claimSource, steps);
    else steps.push("创作来源为空，跳过");

    if (payload.mode === "draft") {
      await evalPage(tabId, injDismiss);
      const saveBtn = await waitEval(tabId, injSaveBtn, 8000, 150);
      if (!saveBtn) {
        steps.push("未找到「保存为草稿」");
        return { ok: true, message: "贴图已填入，未找到保存按钮", steps };
      }
      await cdpClick(tabId, saveBtn);
      steps.push("已点击「保存为草稿」");
      const saved = await waitEval(tabId, injSaved, 25000, 250);
      steps.push(saved ? "草稿已保存" : "等待保存结果超时");
      return {
        ok: true,
        message: saved ? "贴图已保存为草稿" : "贴图已填入，保存未确认成功",
        steps,
      };
    }

    if (payload.mode === "publish") {
      onProgress?.("CDP 立即发表（弹层 footer）…");
      const r = await setPublishCdp(tabId, steps);
      return {
        ok: r.ok,
        message: r.ok
          ? r.stayOnTab
            ? "贴图已触发发表，请扫码确认"
            : "贴图已发表"
          : "贴图已填入，发表未确认成功",
        steps,
        stayOnTab: r.stayOnTab ?? true,
        qrDataUrl: r.qrDataUrl,
        qrSrc: r.qrSrc,
      };
    }

    if (payload.mode === "schedule") {
      onProgress?.("CDP 定时发表（开关+选时+弹层 footer）…");
      const r = await setScheduleCdp(tabId, payload.scheduleAt || "", steps);
      return {
        ok: r.ok,
        message: r.ok
          ? r.stayOnTab
            ? `贴图已定时：${payload.scheduleAt || ""}，请扫码确认`
            : `贴图已定时：${payload.scheduleAt || ""}`
          : "贴图已填入，定时未确认成功",
        steps,
        // 有码必须停；无码也不默认跳走太早（与立即发表一致）
        stayOnTab: r.stayOnTab ?? false,
        qrDataUrl: r.qrDataUrl,
        qrSrc: r.qrSrc,
      };
    }

    return { ok: true, message: "贴图内容已填入", steps };
  } finally {
    await detachDebugger(tabId);
  }
}
