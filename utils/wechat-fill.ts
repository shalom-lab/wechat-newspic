/** 微信「贴图」填写（非图文）。逻辑见 docs/tietu-flow.md */

import { fillTietuWithCdp } from "./tietu-cdp";

export interface WechatImageFile {
  name: string;
  mime: string;
  /** base64 without data: prefix */
  base64: string;
}

export interface WechatFillPayload {
  title: string;
  description: string;
  images: WechatImageFile[];
  mode: "draft" | "publish" | "schedule" | string;
  scheduleAt?: string;
  claimSource?: string;
  album?: string;
  footer?: string;
  /** toc/toc-data.json 解析后的分组链接，文末 ProseMirror 追加 */
  guideGroups?: import("./toc-guide").GuideGroup[];
}

export interface WechatFillResult {
  ok: boolean;
  message: string;
  tabId?: number;
  tabUrl?: string;
  stayOnTab?: boolean;
  qrDataUrl?: string;
  qrSrc?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function extractToken(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).searchParams.get("token") || "";
  } catch {
    const m = url.match(/[?&]token=(\d+)/);
    return m?.[1] || "";
  }
}

function isTietuEditorUrl(url: string | undefined): boolean {
  if (!url || !url.includes("mp.weixin.qq.com")) return false;
  // 新建贴图
  if (/appmsg_edit/.test(url) && /type=10/.test(url) && /createType=8/.test(url)) return true;
  // 已保存的贴图草稿
  if (/appmsg_edit/.test(url) && /type=77/.test(url) && /appmsgid=/.test(url)) return true;
  return false;
}

function buildTietuCreateUrl(token: string): string {
  const ts = Date.now();
  return `https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10&createType=8&token=${token}&lang=zh_CN&timestamp=${ts}`;
}

function buildDraftListUrl(token: string): string {
  return `https://mp.weixin.qq.com/cgi-bin/appmsg?begin=0&count=10&type=77&action=list_card&token=${token}&lang=zh_CN`;
}

async function waitTabComplete(tabId: number, timeoutMs = 25000): Promise<chrome.tabs.Tab> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") return tab;
    await sleep(200);
  }
  return chrome.tabs.get(tabId);
}

async function findTietuEditorTab(): Promise<chrome.tabs.Tab | null> {
  const tabs = await chrome.tabs.query({ url: ["https://mp.weixin.qq.com/*"] });
  const editors = tabs.filter((t) => isTietuEditorUrl(t.url));
  if (!editors.length) return null;
  return editors.find((t) => t.active) || editors[editors.length - 1];
}

async function findAnyMpTab(): Promise<chrome.tabs.Tab | null> {
  const tabs = await chrome.tabs.query({ url: ["https://mp.weixin.qq.com/*"] });
  if (!tabs.length) return null;
  const withToken = tabs.find((t) => extractToken(t.url));
  return withToken || tabs.find((t) => t.active) || tabs[0];
}

async function extractTokenFromTab(tabId: number): Promise<string> {
  const tab = await chrome.tabs.get(tabId);
  let token = extractToken(tab.url);
  if (token) return token;
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        const fromUrl = new URLSearchParams(location.search).get("token") || "";
        if (fromUrl) return fromUrl;
        const href = document.querySelector<HTMLAnchorElement>("a[href*='token=']")?.href || "";
        const m = href.match(/[?&]token=(\d+)/);
        if (m) return m[1];
        const html = document.documentElement.innerHTML;
        const m2 = html.match(/token[=:]\s*['"]?(\d{5,})/);
        return m2?.[1] || "";
      },
    });
    return String(result || "");
  } catch {
    return "";
  }
}

async function waitForTietuEditor(timeoutMs = 20000): Promise<chrome.tabs.Tab | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await findTietuEditorTab();
    if (tab?.id) return tab;
    await sleep(400);
  }
  return null;
}

/** 关掉旧贴图编辑页，不复用脏页；exceptIds 内的 tab 保留（待扫码会话） */
async function closeExistingTietuEditors(exceptIds: Set<number> = new Set()) {
  const tabs = await chrome.tabs.query({ url: ["https://mp.weixin.qq.com/*"] });
  for (const t of tabs.filter((x) => x.id && isTietuEditorUrl(x.url))) {
    if (exceptIds.has(t.id!)) continue;
    try {
      await chrome.tabs.remove(t.id!);
    } catch {
      /* ignore */
    }
  }
}

export type FillEditorOptions = {
  /** 批量待扫码页：不要关这些 tab */
  preserveTabIds?: number[];
};

async function waitForLoginToken(
  onProgress?: (msg: string) => void
): Promise<{ tab: chrome.tabs.Tab; token: string }> {
  let mp = await findAnyMpTab();
  if (!mp?.id) {
    onProgress?.("正在打开 mp.weixin.qq.com…");
    mp = await chrome.tabs.create({ url: "https://mp.weixin.qq.com/", active: true });
    await waitTabComplete(mp.id!);
    await sleep(1200);
    mp = await chrome.tabs.get(mp.id!);
  } else {
    await chrome.tabs.update(mp.id!, { active: true });
  }

  const loginStart = Date.now();
  while (Date.now() - loginStart < 45000) {
    let token = await extractTokenFromTab(mp.id!);
    if (token) return { tab: mp, token };
    const other = await findAnyMpTab();
    if (other?.id && other.id !== mp.id) {
      mp = other;
      token = await extractTokenFromTab(mp.id!);
      if (token) return { tab: mp, token };
    }
    onProgress?.("等待公众号后台登录（扫码后将自动继续）…");
    await sleep(1000);
  }
  throw new Error("未能进入公众号后台（可能未登录）。请先扫码登录 mp.weixin.qq.com 后重试。");
}

/**
 * 开纯净贴图页：先关掉无关旧编辑 tab，再直达 type=10&createType=8。
 * 批量待扫码时：保留 preserveTabIds，并新开标签页（勿 navigate 掉扫码会话）。
 */
async function ensureTietuEditorTab(
  onProgress?: (msg: string) => void,
  opts?: FillEditorOptions
): Promise<{ tab: chrome.tabs.Tab; opened: boolean; note: string }> {
  const preserve = new Set((opts?.preserveTabIds || []).filter((id) => Number.isFinite(id)));
  onProgress?.(
    preserve.size
      ? `关掉无关旧贴图页（保留 ${preserve.size} 个待扫码页）…`
      : "关掉旧贴图页，直达新建…"
  );
  await closeExistingTietuEditors(preserve);

  const { tab: mp, token } = await waitForLoginToken(onProgress);
  if (!mp.id) throw new Error("未能打开公众号后台");

  let tabId: number;
  if (preserve.size > 0) {
    onProgress?.("新开标签页新建贴图（保留待扫码页）…");
    const created = await chrome.tabs.create({
      url: buildTietuCreateUrl(token),
      active: true,
    });
    if (!created.id) throw new Error("无法新开贴图编辑页");
    tabId = created.id;
  } else {
    onProgress?.("直达新建贴图 URL…");
    await chrome.tabs.update(mp.id, { url: buildTietuCreateUrl(token), active: true });
    tabId = mp.id;
  }

  await waitTabComplete(tabId);
  await sleep(1800);
  const opened = await chrome.tabs.get(tabId);
  if (isTietuEditorUrl(opened.url)) {
    return {
      tab: opened,
      opened: true,
      note: preserve.size ? "已新开纯净贴图页（待扫码页已保留）" : "已直达纯净新建贴图页",
    };
  }
  const late = await waitForTietuEditor(8000);
  if (late?.id && !preserve.has(late.id)) {
    await chrome.tabs.update(late.id, { active: true });
    return { tab: late, opened: true, note: "已直达纯净新建贴图页" };
  }
  if (late?.id && preserve.has(late.id)) {
    // 误匹配到待扫码旧页：再强制新开一次
    const created = await chrome.tabs.create({
      url: buildTietuCreateUrl(token),
      active: true,
    });
    if (!created.id) throw new Error("未能打开贴图编辑页");
    await waitTabComplete(created.id);
    await sleep(1800);
    return { tab: await chrome.tabs.get(created.id), opened: true, note: "已新开纯净贴图页" };
  }
  throw new Error("未能打开贴图编辑页");
}

async function backToDraftListIfNeeded(
  tabId: number,
  payload: WechatFillPayload,
  r: { ok: boolean; message: string; steps?: string[] },
  onProgress?: (msg: string) => void
) {
  if (payload.mode !== "draft" || !r.ok) return r;
  await sleep(400);
  const token =
    extractToken((await chrome.tabs.get(tabId)).url) || (await extractTokenFromTab(tabId));
  if (!token) return r;
  onProgress?.("返回草稿列表（CDP backToDraftList）…");
  await chrome.tabs.update(tabId, { url: buildDraftListUrl(token) });
  await waitTabComplete(tabId);
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const [{ result: ready }] = await chrome.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        func: () =>
          !![...document.querySelectorAll("button")].find(
            (el) => (el.innerText || "").trim() === "新的创作"
          ),
      });
      if (ready) break;
    } catch {
      /* loading */
    }
    await sleep(300);
  }
  r.steps = [...(r.steps || []), "已返回草稿列表"];
  r.message = "贴图已保存并返回草稿列表";
  return r;
}

/** 在已打开的贴图 tab 上填（并行批量用；各 tab 各自 attach CDP） */
export async function fillWechatEditorOnTab(
  tabId: number,
  payload: WechatFillPayload,
  onProgress?: (msg: string) => void,
  note = "贴图页"
): Promise<WechatFillResult> {
  try {
    await chrome.tabs.update(tabId, { active: true });
    await sleep(500);
    onProgress?.(`${note}，正在用 CDP 填写贴图…`);
    await sleep(1600);

    const r = await fillTietuWithCdp(tabId, payload, onProgress);
    if (!r) {
      return { ok: false, message: "CDP 填写无返回结果", tabId, tabUrl: (await chrome.tabs.get(tabId)).url };
    }

    await backToDraftListIfNeeded(tabId, payload, r, onProgress);

    const finalTab = await chrome.tabs.get(tabId).catch(() => null);
    return {
      ok: r.ok,
      message: `${note} → ${r.message}${r.steps?.length ? `｜${r.steps.join(" → ")}` : ""}`,
      tabId: finalTab?.id ?? tabId,
      tabUrl: finalTab?.url,
      stayOnTab: r.stayOnTab,
      qrDataUrl: r.qrDataUrl,
      qrSrc: r.qrSrc,
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e), tabId };
  }
}

/**
 * 一次开 N 个纯净贴图页（并行批量前置）。
 * 只激活最后一个，减少抢焦点；填写阶段各路再自行 activate。
 */
export async function openFreshTietuTabs(
  count: number,
  onProgress?: (msg: string) => void,
  opts?: FillEditorOptions
): Promise<{ token: string; tabIds: number[] }> {
  const n = Math.max(1, Math.floor(count));
  const preserve = new Set((opts?.preserveTabIds || []).filter((id) => Number.isFinite(id)));
  onProgress?.(
    preserve.size
      ? `并行开页：关掉无关旧页（保留 ${preserve.size} 个待扫码），新开 ${n} 个…`
      : `并行开页：关掉旧贴图，新开 ${n} 个…`
  );
  await closeExistingTietuEditors(preserve);

  const { token } = await waitForLoginToken(onProgress);
  const tabIds: number[] = [];
  for (let i = 0; i < n; i++) {
    const created = await chrome.tabs.create({
      url: buildTietuCreateUrl(token),
      active: i === n - 1,
    });
    if (!created.id) throw new Error(`无法打开第 ${i + 1} 个贴图页`);
    tabIds.push(created.id);
    await sleep(120);
  }

  onProgress?.(`等待 ${n} 个贴图页加载…`);
  await Promise.all(tabIds.map((id) => waitTabComplete(id)));
  await sleep(2000);

  // 校验 URL；失败的补开
  for (let i = 0; i < tabIds.length; i++) {
    const tab = await chrome.tabs.get(tabIds[i]);
    if (isTietuEditorUrl(tab.url)) continue;
    onProgress?.(`第 ${i + 1} 页未进编辑器，重开…`);
    const created = await chrome.tabs.create({
      url: buildTietuCreateUrl(token),
      active: true,
    });
    if (!created.id) throw new Error(`重开第 ${i + 1} 个贴图页失败`);
    try {
      await chrome.tabs.remove(tabIds[i]);
    } catch {
      /* ignore */
    }
    tabIds[i] = created.id;
    await waitTabComplete(created.id);
    await sleep(1200);
  }

  return { token, tabIds };
}

/** 简单并发池 */
export async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  async function run() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: limit }, () => run()));
  return results;
}

/** 默认并行路数：草稿/发表都先试 3，避免一次开太猛 */
export const DEFAULT_PARALLEL = 3;

export async function fillWechatEditor(
  payload: WechatFillPayload,
  onProgress?: (msg: string) => void,
  opts?: FillEditorOptions
): Promise<WechatFillResult> {
  try {
    const { tab, note } = await ensureTietuEditorTab(onProgress, opts);
    if (!tab.id) return { ok: false, message: "无法打开贴图编辑页" };
    return fillWechatEditorOnTab(tab.id, payload, onProgress, note);
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
