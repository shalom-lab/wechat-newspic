import type { Article } from "./github";

/**
 * 多仓隔离：所有 key 都以 `owner/repo` 为前缀。
 * - 文章列表：`${repo}::${indexPath}`
 * - 单篇 md：`${repo}::md::${articlePath}`
 * - 配图：`${repo}::img::${imagePath}`
 * - toc 文本：`${repo}::toc::${tocPath}`
 * 换预设只切换「读哪套」；不会删其他仓。
 * 刷新：用 git blob sha 比对，未变更跳过；变更/缺失才拉正文或图。
 */
const DB_NAME = "newspic";
const DB_VER = 3;
const STORE_CACHE = "articleCaches";
const STORE_MD = "articleMarkdown";
const STORE_IMG = "articleImages";
const STORE_TOC = "tocFiles";

export interface ArticleCache {
  key: string;
  repo: string;
  path: string;
  ref: string;
  fetchedAt: number;
  articles: Article[];
}

/** 单篇 md 本地缓存 */
export interface ArticleMarkdownCache {
  key: string;
  repo: string;
  articlePath: string;
  text: string;
  /** git blob sha；旧缓存可能没有 */
  sha?: string;
  ref: string;
  fetchedAt: number;
}

/** 配图本地缓存（Blob） */
export interface ArticleImageCache {
  key: string;
  repo: string;
  imagePath: string;
  name: string;
  mime: string;
  blob: Blob;
  /** git blob sha；旧缓存可能没有 */
  sha?: string;
  ref: string;
  fetchedAt: number;
}

/** toc/ 下文本文件缓存（如 toc-data.json） */
export interface TocTextCache {
  key: string;
  repo: string;
  path: string;
  name: string;
  text: string;
  /** git blob sha；旧缓存可能没有 */
  sha?: string;
  ref: string;
  fetchedAt: number;
}

/** 本地内容与远端 sha 一致则可跳过下载 */
function cacheMatchesSha(
  localSha: string | undefined,
  hasContent: boolean,
  remoteSha: string | undefined
): boolean {
  if (!hasContent) return false;
  if (!remoteSha) return true; // 拿不到远端 sha 时保留本地，避免误伤全量重下
  if (!localSha) return false; // 旧缓存无 sha → 借机补写一次
  return localSha === remoteSha;
}

export type SyncStats = {
  fetched: number;
  fail: number;
  kept: number;
  pruned: number;
};

export function cacheKey(repo: string, path: string): string {
  return `${repo}::${path}`;
}

export function markdownKey(repo: string, articlePath: string): string {
  return `${repo}::md::${articlePath}`;
}

export function imageKey(repo: string, imagePath: string): string {
  return `${repo}::img::${imagePath}`;
}

export function tocKey(repo: string, tocPath: string): string {
  return `${repo}::toc::${tocPath}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CACHE)) {
        db.createObjectStore(STORE_CACHE, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(STORE_MD)) {
        db.createObjectStore(STORE_MD, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(STORE_IMG)) {
        db.createObjectStore(STORE_IMG, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(STORE_TOC)) {
        db.createObjectStore(STORE_TOC, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
  });
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>
) {
  if (!items.length) return;
  const n = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        await worker(items[i], i);
      }
    })
  );
}

function guessMime(path: string, blobType?: string): string {
  if (blobType && blobType !== "application/octet-stream") return blobType;
  const ext = (path.split(".").pop() || "").toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "gif") return "image/gif";
  if (ext === "webp") return "image/webp";
  if (ext === "svg") return "image/svg+xml";
  return "image/png";
}

export async function loadArticleCache(repo: string, path: string): Promise<ArticleCache | null> {
  if (!repo || !path) return null;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CACHE, "readonly");
    const req = tx.objectStore(STORE_CACHE).get(cacheKey(repo, path));
    req.onsuccess = () => resolve((req.result as ArticleCache | undefined) || null);
    req.onerror = () => reject(req.error || new Error("IndexedDB get failed"));
    tx.oncomplete = () => db.close();
  });
}

export async function saveArticleCache(
  repo: string,
  path: string,
  articles: Article[],
  ref: string
): Promise<ArticleCache> {
  const row: ArticleCache = {
    key: cacheKey(repo, path),
    repo,
    path,
    ref,
    fetchedAt: Date.now(),
    articles,
  };
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CACHE, "readwrite");
    tx.objectStore(STORE_CACHE).put(row);
    tx.oncomplete = () => {
      db.close();
      resolve(row);
    };
    tx.onerror = () => reject(tx.error || new Error("IndexedDB put failed"));
  });
}

export async function loadArticleMarkdown(
  repo: string,
  articlePath: string
): Promise<ArticleMarkdownCache | null> {
  if (!repo || !articlePath) return null;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MD, "readonly");
    const req = tx.objectStore(STORE_MD).get(markdownKey(repo, articlePath));
    req.onsuccess = () => resolve((req.result as ArticleMarkdownCache | undefined) || null);
    req.onerror = () => reject(req.error || new Error("IndexedDB md get failed"));
    tx.oncomplete = () => db.close();
  });
}

export async function saveArticleMarkdown(
  repo: string,
  articlePath: string,
  text: string,
  ref: string,
  sha = ""
): Promise<ArticleMarkdownCache> {
  const row: ArticleMarkdownCache = {
    key: markdownKey(repo, articlePath),
    repo,
    articlePath,
    text,
    sha: sha || undefined,
    ref,
    fetchedAt: Date.now(),
  };
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MD, "readwrite");
    tx.objectStore(STORE_MD).put(row);
    tx.oncomplete = () => {
      db.close();
      resolve(row);
    };
    tx.onerror = () => reject(tx.error || new Error("IndexedDB md put failed"));
  });
}

export async function listCachedMarkdownPaths(repo: string): Promise<string[]> {
  if (!repo) return [];
  const prefix = `${repo}::md::`;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MD, "readonly");
    const req = tx.objectStore(STORE_MD).getAll();
    req.onsuccess = () => {
      const rows = (req.result || []) as ArticleMarkdownCache[];
      resolve(
        rows
          .filter((r) => r.repo === repo || (r.key || "").startsWith(prefix))
          .map((r) => r.articlePath)
          .filter(Boolean)
      );
    };
    req.onerror = () => reject(req.error || new Error("IndexedDB md list failed"));
    tx.oncomplete = () => db.close();
  });
}

export async function pruneOrphanMarkdowns(
  repo: string,
  articles: Article[]
): Promise<number> {
  if (!repo) return 0;
  const keepSet = new Set(
    articles.map((a) => (a.article_path || "").trim()).filter(Boolean)
  );
  const existing = await listCachedMarkdownPaths(repo);
  const toPrune = existing.filter((p) => !keepSet.has(p));
  if (!toPrune.length) return 0;

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_MD, "readwrite");
    const store = tx.objectStore(STORE_MD);
    for (const p of toPrune) store.delete(markdownKey(repo, p));
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => reject(tx.error || new Error("IndexedDB md prune failed"));
  });
  return toPrune.length;
}

export async function syncArticleMarkdowns(
  repo: string,
  articles: Article[],
  fetchOne: (articlePath: string) => Promise<{ text: string; ref: string; sha?: string }>,
  opts?: {
    concurrency?: number;
    resolveShas?: (paths: string[]) => Promise<Map<string, { sha: string; ref: string }>>;
    onProgress?: (done: number, total: number, path: string, ok: boolean) => void;
  }
): Promise<SyncStats> {
  const keepPaths = [
    ...new Set(articles.map((a) => (a.article_path || "").trim()).filter(Boolean)),
  ];
  const pruned = await pruneOrphanMarkdowns(repo, articles);
  const shaMap = opts?.resolveShas ? await opts.resolveShas(keepPaths) : new Map();

  const stale: string[] = [];
  let kept = 0;
  for (const p of keepPaths) {
    const hit = await loadArticleMarkdown(repo, p);
    const remoteSha = shaMap.get(p)?.sha;
    if (cacheMatchesSha(hit?.sha, !!hit?.text, remoteSha)) {
      kept++;
      continue;
    }
    stale.push(p);
  }

  const total = stale.length;
  if (!total) return { fetched: 0, fail: 0, kept, pruned };

  let fetched = 0;
  let fail = 0;
  await runPool(stale, opts?.concurrency ?? 4, async (articlePath) => {
    try {
      const { text, ref, sha } = await fetchOne(articlePath);
      const finalSha = sha || shaMap.get(articlePath)?.sha || "";
      await saveArticleMarkdown(repo, articlePath, text, ref, finalSha);
      fetched++;
      opts?.onProgress?.(fetched + fail, total, articlePath, true);
    } catch {
      fail++;
      opts?.onProgress?.(fetched + fail, total, articlePath, false);
    }
  });

  return { fetched, fail, kept, pruned };
}

/** @deprecated 用 syncArticleMarkdowns */
export async function prefetchArticleMarkdowns(
  repo: string,
  articles: Article[],
  fetchOne: (articlePath: string) => Promise<{ text: string; ref: string; sha?: string }>,
  opts?: {
    concurrency?: number;
    resolveShas?: (paths: string[]) => Promise<Map<string, { sha: string; ref: string }>>;
    onProgress?: (done: number, total: number, path: string, ok: boolean) => void;
  }
) {
  const r = await syncArticleMarkdowns(repo, articles, fetchOne, opts);
  return { ok: r.fetched, fail: r.fail, skip: r.kept };
}

// ——— 配图 ———

export async function loadArticleImage(
  repo: string,
  imagePath: string
): Promise<ArticleImageCache | null> {
  if (!repo || !imagePath) return null;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_IMG, "readonly");
    const req = tx.objectStore(STORE_IMG).get(imageKey(repo, imagePath));
    req.onsuccess = () => resolve((req.result as ArticleImageCache | undefined) || null);
    req.onerror = () => reject(req.error || new Error("IndexedDB img get failed"));
    tx.oncomplete = () => db.close();
  });
}

export async function saveArticleImage(
  repo: string,
  imagePath: string,
  blob: Blob,
  ref: string,
  sha = ""
): Promise<ArticleImageCache> {
  const name = imagePath.split("/").pop() || "image.png";
  const row: ArticleImageCache = {
    key: imageKey(repo, imagePath),
    repo,
    imagePath,
    name,
    mime: guessMime(imagePath, blob.type),
    blob,
    sha: sha || undefined,
    ref,
    fetchedAt: Date.now(),
  };
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_IMG, "readwrite");
    tx.objectStore(STORE_IMG).put(row);
    tx.oncomplete = () => {
      db.close();
      resolve(row);
    };
    tx.onerror = () => reject(tx.error || new Error("IndexedDB img put failed"));
  });
}

export async function listCachedImagePaths(repo: string): Promise<string[]> {
  if (!repo) return [];
  const prefix = `${repo}::img::`;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_IMG, "readonly");
    const req = tx.objectStore(STORE_IMG).getAll();
    req.onsuccess = () => {
      const rows = (req.result || []) as ArticleImageCache[];
      resolve(
        rows
          .filter((r) => r.repo === repo || (r.key || "").startsWith(prefix))
          .map((r) => r.imagePath)
          .filter(Boolean)
      );
    };
    req.onerror = () => reject(req.error || new Error("IndexedDB img list failed"));
    tx.oncomplete = () => db.close();
  });
}

export async function pruneOrphanImages(
  repo: string,
  articles: Article[]
): Promise<number> {
  if (!repo) return 0;
  const keepSet = new Set<string>();
  for (const a of articles) {
    for (const p of a.images || []) {
      const t = String(p || "").trim();
      if (t) keepSet.add(t);
    }
  }
  const existing = await listCachedImagePaths(repo);
  const toPrune = existing.filter((p) => !keepSet.has(p));
  if (!toPrune.length) return 0;

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_IMG, "readwrite");
    const store = tx.objectStore(STORE_IMG);
    for (const p of toPrune) store.delete(imageKey(repo, p));
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => reject(tx.error || new Error("IndexedDB img prune failed"));
  });
  return toPrune.length;
}

export async function syncArticleImages(
  repo: string,
  articles: Article[],
  fetchOne: (imagePath: string) => Promise<{ blob: Blob; ref: string; sha?: string }>,
  opts?: {
    concurrency?: number;
    resolveShas?: (paths: string[]) => Promise<Map<string, { sha: string; ref: string }>>;
    onProgress?: (done: number, total: number, path: string, ok: boolean) => void;
  }
): Promise<SyncStats> {
  const keepPaths = [
    ...new Set(
      articles.flatMap((a) => (a.images || []).map((p) => String(p || "").trim()).filter(Boolean))
    ),
  ];
  const pruned = await pruneOrphanImages(repo, articles);
  const shaMap = opts?.resolveShas ? await opts.resolveShas(keepPaths) : new Map();

  const stale: string[] = [];
  let kept = 0;
  for (const p of keepPaths) {
    const hit = await loadArticleImage(repo, p);
    const has = !!(hit?.blob && hit.blob.size > 0);
    const remoteSha = shaMap.get(p)?.sha;
    if (cacheMatchesSha(hit?.sha, has, remoteSha)) {
      kept++;
      continue;
    }
    stale.push(p);
  }

  const total = stale.length;
  if (!total) return { fetched: 0, fail: 0, kept, pruned };

  let fetched = 0;
  let fail = 0;
  await runPool(stale, opts?.concurrency ?? 4, async (imagePath) => {
    try {
      const { blob, ref, sha } = await fetchOne(imagePath);
      const finalSha = sha || shaMap.get(imagePath)?.sha || "";
      await saveArticleImage(repo, imagePath, blob, ref, finalSha);
      fetched++;
      opts?.onProgress?.(fetched + fail, total, imagePath, true);
    } catch {
      fail++;
      opts?.onProgress?.(fetched + fail, total, imagePath, false);
    }
  });

  return { fetched, fail, kept, pruned };
}

// ——— toc 文本 ———

export async function loadTocText(
  repo: string,
  tocPath: string
): Promise<TocTextCache | null> {
  if (!repo || !tocPath) return null;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TOC, "readonly");
    const req = tx.objectStore(STORE_TOC).get(tocKey(repo, tocPath));
    req.onsuccess = () => resolve((req.result as TocTextCache | undefined) || null);
    req.onerror = () => reject(req.error || new Error("IndexedDB toc get failed"));
    tx.oncomplete = () => db.close();
  });
}

export async function saveTocText(
  repo: string,
  tocPath: string,
  text: string,
  ref: string,
  sha = ""
): Promise<TocTextCache> {
  const name = tocPath.split("/").pop() || tocPath;
  const row: TocTextCache = {
    key: tocKey(repo, tocPath),
    repo,
    path: tocPath,
    name,
    text,
    sha: sha || undefined,
    ref,
    fetchedAt: Date.now(),
  };
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TOC, "readwrite");
    tx.objectStore(STORE_TOC).put(row);
    tx.oncomplete = () => {
      db.close();
      resolve(row);
    };
    tx.onerror = () => reject(tx.error || new Error("IndexedDB toc put failed"));
  });
}

export async function listCachedTocFiles(repo: string): Promise<TocTextCache[]> {
  if (!repo) return [];
  const prefix = `${repo}::toc::`;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TOC, "readonly");
    const req = tx.objectStore(STORE_TOC).getAll();
    req.onsuccess = () => {
      const rows = (req.result || []) as TocTextCache[];
      resolve(
        rows.filter((r) => r.repo === repo || (r.key || "").startsWith(prefix))
      );
    };
    req.onerror = () => reject(req.error || new Error("IndexedDB toc list failed"));
    tx.oncomplete = () => db.close();
  });
}

export async function pruneOrphanTocFiles(
  repo: string,
  keepPaths: string[]
): Promise<number> {
  if (!repo) return 0;
  const keepSet = new Set(keepPaths.map((p) => p.trim()).filter(Boolean));
  const existing = await listCachedTocFiles(repo);
  const toPrune = existing.filter((r) => !keepSet.has(r.path));
  if (!toPrune.length) return 0;

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_TOC, "readwrite");
    const store = tx.objectStore(STORE_TOC);
    for (const r of toPrune) store.delete(tocKey(repo, r.path));
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => reject(tx.error || new Error("IndexedDB toc prune failed"));
  });
  return toPrune.length;
}

/**
 * 同步 toc 文本：按 git sha 比对；未变跳过，变更/缺失才写入。
 * keepPaths 用于清理孤儿（通常是本次 toc/ 列表里的文件 path）。
 */
export async function syncTocTexts(
  repo: string,
  files: { path: string; name: string; text?: string; sha?: string }[],
  ref: string,
  fetchOne?: (tocPath: string) => Promise<{ text: string; ref: string; sha?: string }>
): Promise<SyncStats> {
  const keepPaths = files.map((f) => f.path).filter(Boolean);
  const pruned = await pruneOrphanTocFiles(repo, keepPaths);

  let fetched = 0;
  let fail = 0;
  let kept = 0;

  for (const f of files) {
    if (!f.path) continue;
    const hit = await loadTocText(repo, f.path);
    if (cacheMatchesSha(hit?.sha, !!hit?.text, f.sha)) {
      kept++;
      continue;
    }
    if (f.text != null && f.text !== "") {
      await saveTocText(repo, f.path, f.text, ref, f.sha || "");
      fetched++;
      continue;
    }
    if (!fetchOne) {
      fail++;
      continue;
    }
    try {
      const r = await fetchOne(f.path);
      await saveTocText(repo, f.path, r.text, r.ref || ref, r.sha || f.sha || "");
      fetched++;
    } catch {
      fail++;
    }
  }

  return { fetched, fail, kept, pruned };
}
