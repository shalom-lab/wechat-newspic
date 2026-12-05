/** Very small Markdown → WeChat-friendly HTML / plain text. */

/**
 * 贴图正文用：
 * - 去掉开头 table / HTML 图 / md 图
 * - 去掉一级标题 `# …`（文首标题不要）
 * - `##` 等只去井号，保留标题文字
 * - 去掉粗体等标记；**换行原样保留**
 */
export function markdownToPlainText(md: string): string {
  let s = (md || "").replace(/\r\n/g, "\n");

  // YAML front matter
  if (s.startsWith("---")) {
    const end = s.indexOf("\n---", 3);
    if (end >= 0) s = s.slice(end + 4);
  }

  // 整块 HTML 表 / 仅含图的块
  s = s.replace(/<table[\s\S]*?<\/table>/gi, "");
  s = s.replace(/<figure[\s\S]*?<\/figure>/gi, "");
  s = s.replace(/<p>\s*<img[\s\S]*?<\/p>/gi, "");
  s = s.replace(/<a[^>]*>\s*<img[\s\S]*?<\/a>/gi, "");
  s = s.replace(/<img\b[^>]*>/gi, "");
  // 残余简单标签剥掉（保留文字）
  s = s.replace(/<\/?(?:br|hr)\s*\/?>/gi, "\n");
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, "");

  const lines = s.split("\n");
  const out: string[] = [];
  let droppedLeadingTitle = false;

  for (const raw of lines) {
    let line = raw;

    // md 图片行整行丢掉
    if (/^\s*!\[.*\]\(.*\)\s*$/.test(line)) continue;
    // 水平线
    if (/^\s*([-*_]\s*){3,}$/.test(line)) continue;

    // 一级标题（文首 `# 标题`）整行不要；只丢第一次
    if (!droppedLeadingTitle && /^\s{0,3}#\s+/.test(line) && !/^\s{0,3}##/.test(line)) {
      droppedLeadingTitle = true;
      continue;
    }

    // ## / ### … 只去掉井号，保留文字与换行
    line = line.replace(/^\s{0,3}#{1,6}\s+/, "");

    // 引用 / 列表前缀
    line = line.replace(/^\s{0,3}>\s?/, "");
    line = line.replace(/^\s{0,3}[-*+]\s+/, "");
    line = line.replace(/^\s{0,3}\d+\.\s+/, "");

    // 行内语法 → 纯文字
    line = line.replace(/!\[([^\]]*)\]\([^)]+\)/g, "");
    line = line.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    line = line.replace(/(\*\*|__)(.*?)\1/g, "$2");
    line = line.replace(/(\*|_)(.*?)\1/g, "$2");
    line = line.replace(/~~(.*?)~~/g, "$1");
    line = line.replace(/`([^`]+)`/g, "$1");

    // HTML entity 常见项
    line = line
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"');

    out.push(line.replace(/[ \t]+$/g, ""));
  }

  // 只裁掉首尾空行，中间换行全部保留
  while (out.length && !out[0].trim()) out.shift();
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out.join("\n");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineFormat(text: string): string {
  let s = escapeHtml(text);
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  s = s.replace(
    /\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener">$1</a>'
  );
  return s;
}

/**
 * Convert markdown body to simple HTML.
 * `imageDataUrls` maps repo-relative path (or basename) → data URL.
 */
export function markdownToHtml(
  md: string,
  imageDataUrls: Record<string, string> = {}
): string {
  const lines = (md || "").replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      out.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      out.push("</ol>");
      inOl = false;
    }
  };

  const resolveImg = (src: string): string => {
    if (src.startsWith("data:") || /^https?:/i.test(src)) return src;
    const clean = src.replace(/^\.\//, "");
    return (
      imageDataUrls[clean] ||
      imageDataUrls[clean.replace(/^images\//, "")] ||
      imageDataUrls[clean.split("/").pop() || ""] ||
      src
    );
  };

  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trimEnd();
    const trimmed = line.trim();

    if (!trimmed) {
      closeLists();
      i++;
      continue;
    }

    const imgOnly = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgOnly) {
      closeLists();
      const alt = escapeHtml(imgOnly[1] || "");
      const src = resolveImg(imgOnly[2].trim());
      out.push(
        `<p style="text-align:center;margin:12px 0"><img src="${src}" alt="${alt}" style="max-width:100%"/></p>`
      );
      i++;
      continue;
    }

    const h = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (h) {
      closeLists();
      const level = h[1].length;
      out.push(`<h${level}>${inlineFormat(h[2])}</h${level}>`);
      i++;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      if (inOl) {
        out.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        out.push("<ul>");
        inUl = true;
      }
      out.push(`<li>${inlineFormat(trimmed.replace(/^[-*]\s+/, ""))}</li>`);
      i++;
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        out.push("<ol>");
        inOl = true;
      }
      out.push(`<li>${inlineFormat(trimmed.replace(/^\d+\.\s+/, ""))}</li>`);
      i++;
      continue;
    }

    if (trimmed.startsWith(">")) {
      closeLists();
      out.push(`<blockquote>${inlineFormat(trimmed.replace(/^>\s?/, ""))}</blockquote>`);
      i++;
      continue;
    }

    closeLists();
    out.push(`<p>${inlineFormat(trimmed)}</p>`);
    i++;
  }
  closeLists();

  // Append any images not already referenced in markdown
  const used = new Set<string>();
  for (const src of Object.values(imageDataUrls)) {
    if (out.some((chunk) => chunk.includes(src))) used.add(src);
  }
  for (const [path, dataUrl] of Object.entries(imageDataUrls)) {
    if (used.has(dataUrl)) continue;
    const name = escapeHtml(path.split("/").pop() || path);
    out.push(
      `<p style="text-align:center;margin:12px 0"><img src="${dataUrl}" alt="${name}" style="max-width:100%"/></p>`
    );
  }

  return out.join("\n");
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("readAsDataURL failed"));
    reader.readAsDataURL(blob);
  });
}
