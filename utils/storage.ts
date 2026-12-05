/** App short name for BYOK / localStorage keys */
export const APP = "newspic";

export const KEYS = {
  /** Active preset mirror for BYOK (changes with active preset) */
  token: `gh-${APP}-token`,
  repo: `gh-${APP}-repo`,
  path: `gh-${APP}-path`,
  /** @deprecated legacy repo list JSON */
  repos: `gh-${APP}-repos`,
  presets: `${APP}-presets`,
  activePresetId: `${APP}-active-preset`,
  params: `${APP}-params`,
  /** 主页卡片折叠：{ [cardId]: true=折叠 } */
  homeCardFold: `${APP}-home-card-fold`,
  /** 文章日期筛选：{ [presetId]: { from, to } } 存日期字符串 */
  dateFilter: `${APP}-date-filter`,
  /**
   * 已成功贴图过的文章（按仓库隔离）：
   * { [repo]: { [articleId]: { id, title, date?, article_path?, uploadedAt } } }
   * 删预设 / 清日志 / 刷列表都不动这块
   */
  uploadedArticles: `${APP}-uploaded-articles`,
} as const;

export const CLAIM_OPTIONS = [
  "内容由AI生成",
  "素材来源官方媒体/网络新闻",
  "内容剧情演绎，仅供娱乐",
  "个人观点，仅供参考",
  "健康医疗分享，仅供参考",
  "投资观点，仅供参考",
  "无需声明",
] as const;

export const MODE_OPTIONS = [
  { value: "draft", label: "保存草稿" },
  { value: "publish", label: "立即发表" },
  { value: "schedule", label: "定时发表" },
] as const;

export type ModeValue = (typeof MODE_OPTIONS)[number]["value"];

export interface RunParams {
  title: string;
  description: string;
  claimSource: string;
  mode: ModeValue | string;
  /** @deprecated 旧 datetime-local，仅迁移 */
  scheduleAt: string;
  /** 定时起始日 YYYY-MM-DD，多篇从此日连排 */
  scheduleDate: string;
  /** 基准时分 HH:mm */
  scheduleTime: string;
  /** 随机分钟上限（含），实际为 0..该值 */
  scheduleJitterMax: number;
  imageLimit: number;
}

export interface Preset {
  id: string;
  label: string;
  accountName: string;
  /** GitHub owner/name */
  repo: string;
  /** Per-preset PAT（不共用） */
  token: string;
  /** 仓库内数据入口，如 data/all_articles.json */
  path: string;
  album: string;
  footer: string;
  claimSource: string;
  updatedAt: number;
}

export const DEFAULT_PARAMS: RunParams = {
  title: "",
  description: "",
  claimSource: "内容由AI生成",
  mode: "draft",
  scheduleAt: "",
  scheduleDate: "",
  scheduleTime: "08:00",
  scheduleJitterMax: 15,
  imageLimit: 20,
};

export function createPreset(partial: Partial<Preset> = {}): Preset {
  return {
    id: partial.id || `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    label: partial.label || "",
    accountName: partial.accountName || "",
    repo: partial.repo || "",
    token: partial.token || "",
    path: partial.path || "",
    album: partial.album || "",
    footer: partial.footer || "",
    claimSource: partial.claimSource || "内容由AI生成",
    updatedAt: partial.updatedAt || Date.now(),
  };
}

function readLS(key: string, fallback = ""): string {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

function writeLS(key: string, value: string | null | undefined) {
  localStorage.setItem(key, value == null ? "" : String(value));
}

function parseJson<T>(raw: string, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mirrorChrome(payload: Record<string, unknown>) {
  try {
    void chrome.storage?.local?.set(payload);
  } catch {
    /* ignore */
  }
}

function migrateLegacyPresets(): Preset[] {
  const existing = parseJson<Preset[] | null>(readLS(KEYS.presets, ""), null);
  const legacyGlobalToken = readLS(KEYS.token, "").trim();

  if (Array.isArray(existing) && existing.length) {
    let list = existing.map((p) => createPreset(p));
    if (legacyGlobalToken && list.some((p) => !p.token)) {
      list = list.map((p) => (p.token ? p : createPreset({ ...p, token: legacyGlobalToken })));
    }
    return list;
  }

  let repos: string[] = [];
  try {
    const arr = JSON.parse(readLS(KEYS.repos, "[]") || "[]") as unknown;
    if (Array.isArray(arr)) {
      repos = arr.map((x) => String(x || "").trim()).filter(Boolean);
    }
  } catch {
    repos = [];
  }
  const activeRepo = readLS(KEYS.repo, "");
  if (activeRepo && !repos.includes(activeRepo)) repos.unshift(activeRepo);

  const legacyParams = parseJson<Record<string, string>>(readLS(KEYS.params, ""), {});
  if (!repos.length) return [];

  return repos.map((repo, i) =>
    createPreset({
      accountName: i === 0 ? legacyParams.accountName || "" : "",
      repo,
      token: i === 0 ? legacyGlobalToken : "",
      path: i === 0 ? legacyParams.path || "" : "",
      album: i === 0 ? legacyParams.album || "" : "",
      footer: i === 0 ? legacyParams.footer || "" : "",
      claimSource: legacyParams.claimSource || "内容由AI生成",
    })
  );
}

function persistPresets(presets: Preset[], activeId: string) {
  const list = (presets || []).map((p) => createPreset(p));
  let active = activeId || "";
  if (active && !list.some((p) => p.id === active)) active = list[0]?.id || "";
  if (!active && list.length) active = list[0].id;

  const current = list.find((p) => p.id === active) || null;
  writeLS(KEYS.presets, JSON.stringify(list));
  writeLS(KEYS.activePresetId, active);
  // BYOK flat mirrors follow the *active* preset（不是全局共用配置）
  writeLS(KEYS.repo, current?.repo || "");
  writeLS(KEYS.token, current?.token || "");
  writeLS(KEYS.path, current?.path || "");

  mirrorChrome({
    [KEYS.presets]: list,
    [KEYS.activePresetId]: active,
    [KEYS.repo]: current?.repo || "",
    [KEYS.token]: current?.token || "",
    [KEYS.path]: current?.path || "",
  });

  return { presets: list, activePresetId: active, activePreset: current };
}

export interface AppState {
  presets: Preset[];
  activePresetId: string;
  activePreset: Preset | null;
  params: RunParams;
}

export function loadAll(): AppState {
  let presets = migrateLegacyPresets();
  let activePresetId = readLS(KEYS.activePresetId, "");

  const saved = persistPresets(presets, activePresetId);
  presets = saved.presets;
  activePresetId = saved.activePresetId;

  const activePreset = presets.find((p) => p.id === activePresetId) || presets[0] || null;

  let params: RunParams = { ...DEFAULT_PARAMS };
  const rawParams = parseJson<Partial<RunParams> | null>(readLS(KEYS.params, ""), null);
  if (rawParams && typeof rawParams === "object") {
    const jitterRaw = Number(rawParams.scheduleJitterMax);
    params = {
      ...DEFAULT_PARAMS,
      title: rawParams.title || "",
      description: rawParams.description || "",
      claimSource: rawParams.claimSource || activePreset?.claimSource || DEFAULT_PARAMS.claimSource,
      mode: rawParams.mode || "draft",
      scheduleAt: rawParams.scheduleAt || "",
      scheduleDate: rawParams.scheduleDate || "",
      scheduleTime: rawParams.scheduleTime || DEFAULT_PARAMS.scheduleTime,
      scheduleJitterMax: Number.isFinite(jitterRaw) ? jitterRaw : DEFAULT_PARAMS.scheduleJitterMax,
      imageLimit: rawParams.imageLimit || 20,
    };
  } else if (activePreset?.claimSource) {
    params.claimSource = activePreset.claimSource;
  }

  mirrorChrome({ [KEYS.params]: params });

  return {
    presets,
    activePresetId: activePreset?.id || "",
    activePreset,
    params,
  };
}

export function upsertPreset(preset: Partial<Preset> & { id?: string }) {
  const { presets, activePresetId } = loadAll();
  const next = createPreset({ ...preset, updatedAt: Date.now() });
  const idx = presets.findIndex((p) => p.id === next.id);
  const list = [...presets];
  if (idx >= 0) {
    if (!next.token && list[idx].token) next.token = list[idx].token;
    list[idx] = next;
  } else {
    list.push(next);
  }
  return persistPresets(list, activePresetId || next.id);
}

export function deletePreset(id: string) {
  const { presets, activePresetId } = loadAll();
  const list = presets.filter((p) => p.id !== id);
  const active = activePresetId === id ? list[0]?.id || "" : activePresetId;
  return persistPresets(list, active);
}

export function setActivePreset(id: string) {
  const { presets } = loadAll();
  return persistPresets(presets, id);
}

export function patchActivePreset(partial: Partial<Preset>) {
  const { presets, activePresetId } = loadAll();
  const list = presets.map((p) => {
    if (p.id !== activePresetId) return p;
    const merged = { ...p, ...partial, id: p.id, updatedAt: Date.now() };
    if (partial.token === "" || partial.token == null) merged.token = p.token;
    return createPreset(merged);
  });
  return persistPresets(list, activePresetId);
}

export function saveParams(params: Partial<RunParams>): RunParams {
  const next: RunParams = {
    ...DEFAULT_PARAMS,
    title: params?.title || "",
    description: params?.description || "",
    claimSource: params?.claimSource || DEFAULT_PARAMS.claimSource,
    mode: params?.mode || "draft",
    scheduleAt: params?.scheduleAt || "",
    scheduleDate: params?.scheduleDate || "",
    scheduleTime: params?.scheduleTime || DEFAULT_PARAMS.scheduleTime,
    scheduleJitterMax:
      params?.scheduleJitterMax == null ? DEFAULT_PARAMS.scheduleJitterMax : params.scheduleJitterMax,
    imageLimit: params?.imageLimit ?? 20,
  };
  writeLS(KEYS.params, JSON.stringify(next));
  mirrorChrome({ [KEYS.params]: next });
  return next;
}

export function maskToken(token: string | undefined | null): string {
  const t = String(token || "");
  if (t.length <= 4) return t ? "****" : "";
  return "••••" + t.slice(-4);
}

/** 预设显示名：优先 owner/repo */
export function presetLabel(p: Preset | null | undefined): string {
  if (!p) return "未配置";
  if (p.repo) return p.repo;
  if (p.label) return p.label;
  if (p.accountName) return p.accountName;
  return p.id;
}

export type HomeCardFoldMap = Record<string, boolean>;

export function loadHomeCardFold(): HomeCardFoldMap {
  return parseJson<HomeCardFoldMap>(readLS(KEYS.homeCardFold, ""), {}) || {};
}

export function saveHomeCardFold(map: HomeCardFoldMap): void {
  writeLS(KEYS.homeCardFold, JSON.stringify(map));
  mirrorChrome({ [KEYS.homeCardFold]: map });
}

export interface DateFilterRange {
  from: string;
  to: string;
}

export type DateFilterMap = Record<string, DateFilterRange>;

export function loadDateFilterMap(): DateFilterMap {
  return parseJson<DateFilterMap>(readLS(KEYS.dateFilter, ""), {}) || {};
}

export function getDateFilter(presetId: string): DateFilterRange | null {
  if (!presetId) return null;
  const row = loadDateFilterMap()[presetId];
  if (!row?.from || !row?.to) return null;
  return { from: row.from, to: row.to };
}

export function saveDateFilter(presetId: string, range: DateFilterRange | null): void {
  if (!presetId) return;
  const map = loadDateFilterMap();
  if (!range) delete map[presetId];
  else map[presetId] = { from: range.from, to: range.to };
  writeLS(KEYS.dateFilter, JSON.stringify(map));
  mirrorChrome({ [KEYS.dateFilter]: map });
}

/** 单篇已上传记录：主键是文章 id，title 来自列表 JSON（非 md、非截断） */
export interface UploadedArticleRecord {
  id: string;
  title: string;
  date?: string;
  article_path?: string;
  uploadedAt: number;
}

export type UploadedArticlesByRepo = Record<string, Record<string, UploadedArticleRecord>>;

export function loadUploadedArticlesMap(): UploadedArticlesByRepo {
  return parseJson<UploadedArticlesByRepo>(readLS(KEYS.uploadedArticles, ""), {}) || {};
}

export function getUploadedArticleIds(repo: string): Set<string> {
  if (!repo) return new Set();
  const bucket = loadUploadedArticlesMap()[repo] || {};
  return new Set(Object.keys(bucket));
}

export function isArticleUploaded(repo: string, articleId: string): boolean {
  if (!repo || !articleId) return false;
  return !!loadUploadedArticlesMap()[repo]?.[articleId];
}

/**
 * 贴图成功后写入。按 repo 存，删预设不会清。
 * 二次提交再成功会刷新 uploadedAt / title。
 */
export function markArticleUploaded(
  repo: string,
  article: {
    id: string;
    title?: string;
    date?: string;
    article_path?: string;
  }
): UploadedArticleRecord | null {
  if (!repo || !article?.id) return null;
  const map = loadUploadedArticlesMap();
  const bucket = { ...(map[repo] || {}) };
  const row: UploadedArticleRecord = {
    id: article.id,
    title: (article.title || "").trim() || article.id,
    date: article.date || "",
    article_path: article.article_path || "",
    uploadedAt: Date.now(),
  };
  bucket[article.id] = row;
  map[repo] = bucket;
  writeLS(KEYS.uploadedArticles, JSON.stringify(map));
  mirrorChrome({ [KEYS.uploadedArticles]: map });
  return row;
}
