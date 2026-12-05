# 微信贴图助手（WXT · Chrome MV3 Side Panel）

WXT 脚手架 + TypeScript。UI 全在右侧 **Side Panel**（主页 / 配置），无独立 options 页。

一套预设绑定：公众号、**Token（本预设专用）**、`owner/repo`、**数据 path**、合集、结尾语、默认创作来源。

## 开发 / 构建

```bash
npm install
npm run dev      # 开发（热更新）
npm run build    # 产出 .output/chrome-mv3
npm run zip      # 打成商店用 zip
```

加载：`chrome://extensions` → 开发者模式 → 「加载已解压的扩展程序」→ 选 `.output/chrome-mv3`（`dev` 时按终端提示目录）。

## Side Panel

| 视图 | 作用 |
|------|------|
| **主页** | 切换预设、刷新仓库文章索引、选题填参、**执行拉取**正文/图片 |
| **配置** | 预设增删改（Token + 仓库 + path + 合集 + 结尾语…） |

执行流程：预设 Token/repo/path →「刷新文章列表」→ 选题 →「执行到贴图草稿」：拉 `images[]` → **自动新建贴图**（`type=10&createType=8`，或草稿列表「新的创作 → 贴图」）→ 填标题/描述、DataTransfer 传图、合集、创作来源 → 存草稿/发表/定时。

调试要点见 `docs/tietu-flow.md`（来自此前 CDP 走通记录）。

## 预设 vs 本次参数

| 归属 | 字段 |
|------|------|
| **预设** | 公众号、Token、`owner/repo`、path、合集、结尾语、默认创作来源 |
| **本次任务** | 标题、描述、创作来源、模式（草稿/发表/定时）、定时时间 |

示例：仓库 `shalom-lab/daily-culture`，path `data/all_articles.json`。

## BYOK / localStorage

| 键 | 含义 |
|----|------|
| `newspic-presets` | 预设列表（每项含 `token` / `repo` / `path`） |
| `newspic-active-preset` | 当前预设 id |
| `gh-newspic-token` | **当前预设** Token 镜像（切换预设会改写） |
| `gh-newspic-repo` | **当前预设** 仓库镜像 |
| `gh-newspic-path` | **当前预设** path 镜像 |
| `newspic-params` | 本次发表参数 |

可在 Side Panel「配置」填写，也可事先写入 `localStorage`；启动会自动读。Token **不共用**，存在各自预设里；扁平 `gh-newspic-*` 只镜像当前启用的那一套。

## 权限

`storage`、`sidePanel`、`scripting`、`tabs`；host：`api.github.com`、`raw.githubusercontent.com`、`mp.weixin.qq.com`。
