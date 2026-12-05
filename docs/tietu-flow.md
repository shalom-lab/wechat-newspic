# 微信「贴图」自动化要点（来自 CDP 调试）

本仓库要发的是 **贴图**，不是图文文章。

## 新建入口

从草稿列表 `action=list_card&type=77`：

1. 点「新的创作」
2. 下拉里选第三项 **贴图**（DOM：`.icon-svg-editor-tietu` 或文案「贴图」）

直达 URL（已登录、有 token）：

```
https://mp.weixin.qq.com/cgi-bin/appmsg
  ?t=media/appmsg_edit_v2
  &action=edit
  &isNew=1
  &type=10
  &createType=8
  &token=<TOKEN>
  &lang=zh_CN
```

注意：

- 创建：`type=10` + `createType=8`
- 草稿列表筛选：`type=77`
- 保存后 URL 常变成 `type=77&appmsgid=...`

## 编辑页字段（CDP 已跑通）

| 用途 | 做法 |
|------|------|
| 顺序 | **先传图 → 再标题 → 再正文**（传图后重新定位 PM） |
| 标题 | 扩展 `chrome.debugger` 附加后：CDP 点中心 → Ctrl+A → `Input.insertText`；再同步 `textarea#title` |
| 描述 | md → `markdownToPlainText` 保换行 → CDP 点高 PM → **按行 `Input.insertText`，行间 `Enter`（可信键盘）**；可拼结尾语 |
| 合集 / 创作来源 | 读**当前预设**合集名、创作来源。CDP 点入口 → 等弹层 → 选项 → **确认 enabled** → click |
| 图片 | `input[type=file]`（`multiple` + webuploader 容器）DataTransfer + `change` |
| 新建 | 关旧编辑页 → 直达 `type=10&createType=8`（不点「新的创作」菜单，避免点空/双开） |
| 定时 | **状态门闩**：①设置弹层关完且底栏可点 → 点底栏「发表」（弹层已开则不再点底栏）→ ②弹层稳定 → ③等 switch 非 loading 再拨 → ④日期下拉「今天/明天/M月D日」→ 时分 → footer「发表」→ **优先等扫码窗 15s**（`.dialog_wrp` / `img.js_qrcode`，对齐旧 CDP `detectScanDialog`）→ `fetch(safeqrcode)` 抓到侧栏；有码不回草稿列表 |
| 立即发表 | 同弹层、开关 OFF → footer「发表」→ 中间确认 → 同上抓码；侧栏「扫码确认」常驻（Log 上方），有码显示图+标题 |
| 多篇串行 | ≥2 篇：逐篇开贴图页 + CDP 填写（草稿/立即/定时都用；并行易点空合集/声明）；立即/定时提交后 **末尾集中扫码**，并保留已收码 tab |
| 侧栏扫码 | `#qrCard` 常驻可折；多码列表一起扫；抓码后视觉隐藏微信页验证窗；「本篇已扫」/「全部已扫码」或自动「我知道了」 |
| 存草稿 | 点「保存为草稿」→ 等已保存 → 扩展侧 navigate `list_card`（CDP `backToDraftList`）等到「新的创作」 |
| 遮罩 | 关「我知道了」；`display:none` 藏掉「切换账号」等挡点击弹层 |

## 图片

远程 URL 不能跳过微信上传；需把本地/GitHub 拉到的图变成 `File`，写入 file input 并 `change`，走 `filetransfer?action=upload_material`。

## 刷新仓库

文章列表刷新时同步到 IndexedDB（**git blob sha 比对**：未变跳过，变更/缺失才拉；孤儿按索引清理）：

1. 最新文章索引
2. `toc/` 文本（含 `toc-data.json`）— 列目录即得 sha
3. 各篇 `article_path` 的 md — 按父目录批量取 sha
4. 各篇配图 — 同上

发表/草稿优先读本地：md / 图 / toc；仅缓存缺失时才回源 GitHub。文章列表下方可折叠展示 toc；无目录则隐藏。

## toc 引导语（toc-data.json）

贴图的「描述」与「引导语」是同一块 `#guide_words_main`（约 1000 字）。发贴图时优先读 `toc/toc-data.json`（按 `includeInToc` 过滤）→ `groups[]`；若无则回退 `toc/混合-for贴图.html`。用 Vue/ProseMirror **一次写入**：正文 md 纯文本在前，toc 真 link mark 在后（`href` + `itemShowType` + `uniqueId`）。**不要**先 CDP 写正文再 Vue 整段 replace（会把正文盖掉）；**不要**塞 HTML。

## 策略

优先 DOM 操作 + 点官方「保存为草稿」，不要手搓 `operate_appmsg`（fingerprint / req 难复刻）。
