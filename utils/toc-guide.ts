/**
 * toc 引导语：优先 `toc/toc-data.json` → GuideGroup[]
 * （再兼容旧的 混合-for贴图.html / groups JSON）
 */

export type GuideItem = {
  title: string;
  href: string;
  itemShowType: string;
};

export type GuideGroup = {
  category: string;
  items: GuideItem[];
};

/** 优先：结构化 toc-data；其次旧 html */
export const TOC_DATA_NAMES = ["toc-data.json", "toc_data.json"];
export const TOC_GUIDE_HTML_NAMES = [
  "混合-for贴图.html",
  "混合-for贴图.htm",
  "for贴图.html",
];
/** @deprecated 使用 TOC_GUIDE_HTML_NAMES；保留别名以免旧引用报错 */
export const TOC_GUIDE_NAMES = TOC_GUIDE_HTML_NAMES;

export function pickTocDataFile<T extends { name: string; path: string; text?: string }>(
  files: T[]
): T | null {
  const list = files.filter((f) => !("isDir" in f && (f as { isDir?: boolean }).isDir));
  for (const want of TOC_DATA_NAMES) {
    const hit = list.find(
      (f) => f.name === want || f.path === `toc/${want}` || f.path.endsWith(`/${want}`)
    );
    if (hit) return hit;
  }
  return list.find((f) => /toc[-_]?data\.json$/i.test(f.name)) || null;
}

export function pickTocGuideFile<T extends { name: string; path: string; text?: string }>(
  files: T[]
): T | null {
  const list = files.filter((f) => !("isDir" in f && (f as { isDir?: boolean }).isDir));
  for (const want of TOC_GUIDE_HTML_NAMES) {
    const hit = list.find(
      (f) => f.name === want || f.path === `toc/${want}` || f.path.endsWith(`/${want}`)
    );
    if (hit) return hit;
  }
  return (
    list.find((f) => /for[\s_-]*贴图/i.test(f.name) && /\.html?$/i.test(f.name)) || null
  );
}

type TocDataCategory = {
  name?: string;
  includeInToc?: boolean;
  emoji?: string;
};

type TocDataArticle = {
  content_url?: string;
  title?: string;
  displayTitle?: string;
  category?: string;
  includeInToc?: boolean;
  item_show_type?: number | string;
  publishedAt?: string;
  publishedDate?: string;
};

export type TocDataJson = {
  categories?: TocDataCategory[];
  articles?: TocDataArticle[];
};

/**
 * toc/toc-data.json → groups
 * - 只收 categories 里 includeInToc!==false 的分类
 * - 文章需 includeInToc!==false，且 category 落在上述分类
 * - 展示名优先 displayTitle
 * - 同分类同 url / 同 displayTitle 去重，保留较新 publishedAt
 */
export function tocDataToGuideGroups(data: TocDataJson): GuideGroup[] | null {
  const cats = Array.isArray(data.categories) ? data.categories : [];
  const articles = Array.isArray(data.articles) ? data.articles : [];
  if (!cats.length || !articles.length) return null;

  const orderedCats = cats
    .filter((c) => c && c.includeInToc !== false && String(c.name || "").trim())
    .map((c) => ({
      name: String(c.name).trim(),
      emoji: c.emoji ? String(c.emoji).trim() : "",
    }));
  if (!orderedCats.length) return null;

  const catSet = new Set(orderedCats.map((c) => c.name));

  type Cand = GuideItem & { sortKey: string };
  const byCat = new Map<string, Map<string, Cand>>();

  for (const a of articles) {
    if (!a || a.includeInToc === false) continue;
    const category = String(a.category || "").trim();
    if (!category || !catSet.has(category)) continue;
    const href = String(a.content_url || "").trim();
    const title = String(a.displayTitle || a.title || "").trim();
    if (!href || !title) continue;

    // 同分类同展示名去重（纠正重发的旧链），保留较新
    const dedupeKey = title;
    const sortKey = String(a.publishedAt || a.publishedDate || "");
    const item: Cand = {
      title,
      href,
      itemShowType: String(a.item_show_type ?? "8"),
      sortKey,
    };

    let map = byCat.get(category);
    if (!map) {
      map = new Map();
      byCat.set(category, map);
    }
    const prev = map.get(dedupeKey);
    if (!prev || sortKey > prev.sortKey) map.set(dedupeKey, item);
  }

  const groups: GuideGroup[] = [];
  for (const c of orderedCats) {
    const map = byCat.get(c.name);
    if (!map?.size) continue;
    const items = [...map.values()]
      .sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0))
      .map(({ title, href, itemShowType }) => ({ title, href, itemShowType }));
    // 分类名可带 emoji（与 toc 展示一致）
    const category = c.emoji ? `${c.emoji} ${c.name}` : c.name;
    groups.push({ category, items });
  }
  return groups.length ? groups : null;
}

function normalizeGroups(raw: unknown): GuideGroup[] | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const groups: GuideGroup[] = [];
  for (const g of raw) {
    const o = (g || {}) as Record<string, unknown>;
    const category = String(o.category || o.title || "").trim();
    const itemsRaw = Array.isArray(o.items) ? o.items : [];
    const items: GuideItem[] = [];
    for (const it of itemsRaw) {
      const x = (it || {}) as Record<string, unknown>;
      const title = String(x.title || x.text || "").trim();
      const href = String(x.href || x.url || "").trim();
      if (!title || !href) continue;
      items.push({
        title,
        href,
        itemShowType: String(x.itemShowType ?? x.itemshow_type ?? "8"),
      });
    }
    if (category && items.length) groups.push({ category, items });
  }
  return groups.length ? groups : null;
}

/** 解析任意 toc 源文本：优先 toc-data.json，再旧 formats */
export function parseTietuGuideSource(raw: string): GuideGroup[] | null {
  const text = String(raw || "").trim();
  if (!text) return null;

  // toc-data.json 对象
  if (text.startsWith("{")) {
    try {
      const obj = JSON.parse(text) as TocDataJson;
      if (obj && (obj.categories || obj.articles)) {
        const g = tocDataToGuideGroups(obj);
        if (g) return g;
      }
    } catch {
      /* continue */
    }
  }

  // groups 数组
  if (text.startsWith("[")) {
    try {
      const g = normalizeGroups(JSON.parse(text));
      if (g) return g;
    } catch {
      /* continue */
    }
  }

  const assign = text.match(/const\s+groups\s*=\s*(\[[\s\S]*?\])\s*;/);
  if (assign?.[1]) {
    try {
      const g = normalizeGroups(JSON.parse(assign[1]));
      if (g) return g;
    } catch {
      /* continue */
    }
  }

  const scriptJson = text.match(
    /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (scriptJson?.[1]) {
    try {
      const inner = scriptJson[1].trim();
      if (inner.startsWith("{")) {
        const g = tocDataToGuideGroups(JSON.parse(inner) as TocDataJson);
        if (g) return g;
      }
      const g = normalizeGroups(JSON.parse(inner));
      if (g) return g;
    } catch {
      /* continue */
    }
  }

  if (typeof DOMParser !== "undefined") {
    const fromDom = parseGuideHtmlDom(text);
    if (fromDom?.length) return fromDom;
  }

  return null;
}

function parseGuideHtmlDom(html: string): GuideGroup[] | null {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const groups: GuideGroup[] = [];
  let cur: GuideGroup | null = null;

  const pushCur = () => {
    if (cur && cur.items.length) groups.push(cur);
    cur = null;
  };

  const walk = (root: ParentNode) => {
    for (const node of Array.from(root.childNodes)) {
      if (node.nodeType !== 1) continue;
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (/^h[1-4]$/.test(tag) || el.classList.contains("category")) {
        pushCur();
        const category = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (category) cur = { category, items: [] };
        continue;
      }
      if (tag === "a" && cur) {
        const href = (el.getAttribute("href") || "").trim();
        const title = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (href && title) {
          cur.items.push({
            title,
            href,
            itemShowType:
              el.getAttribute("data-item-show-type") ||
              el.getAttribute("data-itemshowtype") ||
              "8",
          });
        }
        continue;
      }
      if (tag === "section" || tag === "div") {
        const head = el.querySelector("h1,h2,h3,h4,.category,strong,b");
        const links = [...el.querySelectorAll("a[href]")];
        if (head && links.length) {
          pushCur();
          const category = (head.textContent || "").replace(/\s+/g, " ").trim();
          const items: GuideItem[] = links
            .map((a) => {
              const href = (a.getAttribute("href") || "").trim();
              const title = (a.textContent || "").replace(/\s+/g, " ").trim();
              if (!href || !title) return null;
              return {
                title,
                href,
                itemShowType:
                  a.getAttribute("data-item-show-type") ||
                  a.getAttribute("data-itemshowtype") ||
                  "8",
              } as GuideItem;
            })
            .filter(Boolean) as GuideItem[];
          if (category && items.length) groups.push({ category, items });
          continue;
        }
      }
      walk(el);
    }
  };

  walk(doc.body || doc);
  pushCur();

  if (!groups.length) {
    const links = [...doc.querySelectorAll("a[href]")];
    const items: GuideItem[] = links
      .map((a) => {
        const href = (a.getAttribute("href") || "").trim();
        const title = (a.textContent || "").replace(/\s+/g, " ").trim();
        if (!href || !title) return null;
        return { title, href, itemShowType: "8" } as GuideItem;
      })
      .filter(Boolean) as GuideItem[];
    if (items.length) return [{ category: "相关阅读", items }];
  }

  return groups.length ? groups : null;
}
