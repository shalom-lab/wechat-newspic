export interface ArticleSource {
  title: string;
  url: string;
  supports?: string;
}

export interface Article {
  id: string;
  date: string;
  title: string;
  summary: string;
  category?: string;
  tags?: string[];
  article_path: string;
  status?: string;
  images: string[];
  sources?: ArticleSource[];
}

export interface RepoFile {
  path: string;
  content: string;
  encoding: string;
  sha: string;
  size: number;
  download_url: string | null;
  html_url?: string | null;
  type?: string;
  name?: string;
}

/** GitHub Contents 列目录条目 */
export interface RepoDirEntry {
  name: string;
  path: string;
  type: "file" | "dir" | string;
  size: number;
  sha: string;
  html_url: string | null;
  download_url: string | null;
}

/** 刷新时拉到的 toc 文件（展示 + 可选正文缓存） */
export interface TocFile {
  name: string;
  path: string;
  size: number;
  htmlUrl: string;
  downloadUrl: string | null;
  /** git blob sha（列目录可得，用于本地缓存比对） */
  sha?: string;
  /** 文本内容；目录项 / 过大 / 二进制则为空 */
  text?: string;
  isDir?: boolean;
}

export type RepoShaHit = { sha: string; ref: string };

function splitRepo(repo: string): { owner: string; name: string } {
  const [owner, name] = repo.split("/");
  if (!owner || !name) throw new Error("仓库格式应为 owner/name");
  return { owner, name };
}

export function isValidGithubRepo(repo: string): boolean {
  return /^[^/\s]+\/[^/\s]+$/.test((repo || "").trim());
}

/** 仓库内文件的 GitHub 网页地址（blob） */
export function githubBlobUrl(repo: string, filePath: string, ref = "master"): string {
  const r = (repo || "").trim();
  const path = (filePath || "").replace(/^\/+/, "").trim();
  if (!isValidGithubRepo(r) || !path) return "";
  const enc = path
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `https://github.com/${r}/blob/${encodeURIComponent(ref || "master")}/${enc}`;
}

async function githubFetch(url: string, token: string): Promise<Response> {
  const res = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  return res;
}

async function fetchContentsJson(
  owner: string,
  name: string,
  path: string,
  token: string,
  ref: string
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; body: string }> {
  const encPath = path
    .split("/")
    .filter(Boolean)
    .map((p) => encodeURIComponent(p))
    .join("/");
  const url = `https://api.github.com/repos/${owner}/${name}/contents/${encPath}?ref=${encodeURIComponent(ref)}`;
  const res = await githubFetch(url, token);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    return { ok: false, status: res.status, body };
  }
  return { ok: true, data: await res.json() };
}

async function fetchContents(
  owner: string,
  name: string,
  path: string,
  token: string,
  ref: string
): Promise<RepoFile> {
  const r = await fetchContentsJson(owner, name, path, token, ref);
  if (!r.ok) {
    throw new Error(`GitHub ${r.status}: ${path}${r.body ? ` · ${r.body.slice(0, 160)}` : ""}`);
  }
  if (Array.isArray(r.data)) {
    throw new Error(`期望文件却拿到目录: ${path}`);
  }
  return r.data as RepoFile;
}

/**
 * 列目录；404 → null（没有该目录）。
 * path 例：`toc` / `toc/sub`
 */
export async function listRepoDir(
  repo: string,
  path: string,
  token: string,
  refPrefer = "master"
): Promise<{ entries: RepoDirEntry[]; ref: string } | null> {
  const { owner, name } = splitRepo(repo);
  const refs = refPrefer === "main" ? ["main", "master"] : ["master", "main"];
  for (const ref of refs) {
    const r = await fetchContentsJson(owner, name, path, token, ref);
    if (!r.ok) {
      if (r.status === 404) continue;
      throw new Error(`GitHub ${r.status}: ${path}${r.body ? ` · ${r.body.slice(0, 160)}` : ""}`);
    }
    const raw = r.data;
    if (!Array.isArray(raw)) {
      // 是文件不是目录
      return null;
    }
    const entries: RepoDirEntry[] = raw.map((item) => {
      const x = item as Record<string, unknown>;
      return {
        name: String(x.name || ""),
        path: String(x.path || ""),
        type: String(x.type || "file"),
        size: Number(x.size || 0),
        sha: String(x.sha || ""),
        html_url: x.html_url ? String(x.html_url) : null,
        download_url: x.download_url ? String(x.download_url) : null,
      };
    });
    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name, "zh");
    });
    return { entries, ref };
  }
  return null;
}

const TOC_TEXT_MAX = 200_000;
const TOC_TEXT_EXT = /\.(md|markdown|txt|json|ya?ml|csv|tsv|html?|xml|svg)$/i;

/**
 * 检查仓库根目录是否有 `toc/`，有则列出并尽量拉取文本内容。
 * 无目录 → present:false。
 */
export async function fetchRepoToc(
  repo: string,
  token: string,
  refPrefer = "master",
  opts?: {
    /** 返回 false 则不拉远程正文（本地 sha 未变时可跳过） */
    shouldFetchText?: (
      path: string,
      name: string,
      sha: string
    ) => Promise<boolean> | boolean;
  }
): Promise<{ files: TocFile[]; ref: string; present: boolean }> {
  const listed = await listRepoDir(repo, "toc", token, refPrefer);
  if (!listed) return { files: [], ref: refPrefer, present: false };

  const { entries, ref } = listed;
  const files: TocFile[] = [];

  for (const ent of entries) {
    const htmlUrl =
      ent.html_url ||
      `https://github.com/${repo}/${ent.type === "dir" ? "tree" : "blob"}/${ref}/${ent.path}`;

    if (ent.type === "dir") {
      files.push({
        name: ent.name + "/",
        path: ent.path,
        size: 0,
        htmlUrl,
        downloadUrl: null,
        isDir: true,
      });
      continue;
    }

    const item: TocFile = {
      name: ent.name,
      path: ent.path,
      size: ent.size,
      htmlUrl,
      downloadUrl: ent.download_url,
      sha: ent.sha || undefined,
    };

    if (ent.size > 0 && ent.size <= TOC_TEXT_MAX && TOC_TEXT_EXT.test(ent.name)) {
      const want =
        opts?.shouldFetchText == null
          ? true
          : await opts.shouldFetchText(ent.path, ent.name, ent.sha || "");
      if (want) {
        try {
          const { text, sha } = await fetchRepoText(repo, ent.path, token, ref);
          item.text = text;
          if (sha) item.sha = sha;
        } catch {
          /* 展示仍可用链接 */
        }
      }
    }
    files.push(item);
  }

  return { files, ref, present: true };
}

/** 只取 Contents 元数据（含 git blob sha），不跟 download_url 下正文/图 */
export async function fetchRepoMeta(
  repo: string,
  path: string,
  token: string,
  refPrefer = "master"
): Promise<{ sha: string; ref: string; size: number; downloadUrl: string | null }> {
  const { owner, name } = splitRepo(repo);
  const refs = refPrefer === "main" ? ["main", "master"] : ["master", "main"];
  let lastErr: Error | null = null;
  for (const ref of refs) {
    try {
      const file = await fetchContents(owner, name, path, token, ref);
      if (!file.sha) throw new Error(`无 sha: ${path}`);
      return {
        sha: file.sha,
        ref,
        size: Number(file.size || 0),
        downloadUrl: file.download_url,
      };
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      if (!String(lastErr.message).includes("404")) break;
    }
  }
  throw lastErr || new Error(`读取元数据失败: ${path}`);
}

/**
 * 批量解析 path → sha：按父目录 list 一次，避免每文件都打 Contents。
 * 列不出的再回退单文件 meta。
 */
export async function fetchRepoShas(
  repo: string,
  paths: string[],
  token: string,
  refPrefer = "master"
): Promise<Map<string, RepoShaHit>> {
  const out = new Map<string, RepoShaHit>();
  const unique = [...new Set(paths.map((p) => p.trim()).filter(Boolean))];
  if (!unique.length) return out;

  const byDir = new Map<string, string[]>();
  for (const p of unique) {
    const i = p.lastIndexOf("/");
    const dir = i >= 0 ? p.slice(0, i) : "";
    const arr = byDir.get(dir);
    if (arr) arr.push(p);
    else byDir.set(dir, [p]);
  }

  for (const [dir, dirPaths] of byDir) {
    const fillMissing = async () => {
      for (const p of dirPaths) {
        if (out.has(p)) continue;
        try {
          const m = await fetchRepoMeta(repo, p, token, refPrefer);
          out.set(p, { sha: m.sha, ref: m.ref });
        } catch {
          /* 留给上层：无 sha 则保留本地 */
        }
      }
    };

    if (!dir) {
      await fillMissing();
      continue;
    }

    try {
      const listed = await listRepoDir(repo, dir, token, refPrefer);
      if (listed) {
        const want = new Set(dirPaths);
        for (const ent of listed.entries) {
          if (ent.type === "file" && want.has(ent.path) && ent.sha) {
            out.set(ent.path, { sha: ent.sha, ref: listed.ref });
          }
        }
      }
    } catch {
      /* 回退单文件 */
    }
    await fillMissing();
  }

  return out;
}

/** Try master then main */
export async function fetchRepoText(
  repo: string,
  path: string,
  token: string,
  refPrefer = "master"
): Promise<{ text: string; ref: string; sha: string; downloadUrl: string | null }> {
  const { owner, name } = splitRepo(repo);
  const refs = refPrefer === "main" ? ["main", "master"] : ["master", "main"];
  let lastErr: Error | null = null;
  for (const ref of refs) {
    try {
      const file = await fetchContents(owner, name, path, token, ref);
      const sha = file.sha || "";
      if (file.encoding === "base64" && file.content) {
        const text = decodeBase64Utf8(file.content.replace(/\n/g, ""));
        return { text, ref, sha, downloadUrl: file.download_url };
      }
      if (file.download_url) {
        const res = await githubFetch(file.download_url, token);
        if (!res.ok) throw new Error(`下载失败 ${res.status}: ${path}`);
        return { text: await res.text(), ref, sha, downloadUrl: file.download_url };
      }
      throw new Error(`无法读取文件内容: ${path}`);
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      if (!String(lastErr.message).includes("404")) break;
    }
  }
  throw lastErr || new Error(`读取失败: ${path}`);
}

export async function fetchRepoBlob(
  repo: string,
  path: string,
  token: string,
  refPrefer = "master"
): Promise<{ blob: Blob; ref: string; sha: string; downloadUrl: string | null }> {
  const { owner, name } = splitRepo(repo);
  const refs = refPrefer === "main" ? ["main", "master"] : ["master", "main"];
  let lastErr: Error | null = null;
  for (const ref of refs) {
    try {
      const file = await fetchContents(owner, name, path, token, ref);
      const sha = file.sha || "";
      if (file.download_url) {
        const res = await githubFetch(file.download_url, token);
        if (!res.ok) throw new Error(`图片下载失败 ${res.status}: ${path}`);
        return { blob: await res.blob(), ref, sha, downloadUrl: file.download_url };
      }
      if (file.encoding === "base64" && file.content) {
        const raw = atob(file.content.replace(/\n/g, ""));
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return { blob: new Blob([bytes]), ref, sha, downloadUrl: null };
      }
      throw new Error(`无法读取二进制: ${path}`);
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      if (!String(lastErr.message).includes("404")) break;
    }
  }
  throw lastErr || new Error(`读取失败: ${path}`);
}

export async function fetchArticlesIndex(
  repo: string,
  path: string,
  token: string
): Promise<{ articles: Article[]; ref: string }> {
  const { text, ref } = await fetchRepoText(repo, path, token);
  const data = JSON.parse(text) as unknown;
  if (!Array.isArray(data)) throw new Error("索引不是数组 JSON");
  const articles = data.map(normalizeArticle).filter((a) => a.id && a.title);
  return { articles, ref };
}

function normalizeArticle(raw: unknown): Article {
  const r = (raw || {}) as Record<string, unknown>;
  const images = Array.isArray(r.images)
    ? r.images.map((x) => String(x || "").trim()).filter(Boolean)
    : [];
  // 兼容若干常见字段名，避免索引里有 md 路径却读不到正文
  const articlePath = String(
    r.article_path || r.articlePath || r.md_path || r.mdPath || r.markdown_path || ""
  ).trim();
  return {
    id: String(r.id || ""),
    date: String(r.date || ""),
    title: String(r.title || ""),
    summary: String(r.summary || r.digest || ""),
    category: r.category ? String(r.category) : undefined,
    tags: Array.isArray(r.tags) ? r.tags.map((t) => String(t)) : undefined,
    article_path: articlePath,
    status: r.status ? String(r.status) : undefined,
    images,
    sources: Array.isArray(r.sources)
      ? (r.sources as ArticleSource[]).map((s) => ({
          title: String(s?.title || ""),
          url: String(s?.url || ""),
          supports: s?.supports ? String(s.supports) : undefined,
        }))
      : undefined,
  };
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

export function truncateTitle(title: string, max = 20): string {
  const t = title.trim();
  if ([...t].length <= max) return t;
  return [...t].slice(0, max).join("");
}
