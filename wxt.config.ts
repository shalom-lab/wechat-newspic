import { defineConfig } from "wxt";

export default defineConfig({
  manifest: {
    name: "微信贴图助手",
    description: "多公众号预设（Token/仓库/path/合集/结尾语）+ Side Panel 贴图参数",
    permissions: ["storage", "sidePanel", "scripting", "tabs", "debugger"],
    host_permissions: [
      "https://api.github.com/*",
      "https://raw.githubusercontent.com/*",
      "https://mp.weixin.qq.com/*",
    ],
    action: {
      default_title: "微信贴图助手",
      default_icon: {
        "16": "icon/16.png",
        "48": "icon/48.png",
        "128": "icon/128.png",
      },
    },
    icons: {
      "16": "icon/16.png",
      "48": "icon/48.png",
      "128": "icon/128.png",
    },
  },
});
