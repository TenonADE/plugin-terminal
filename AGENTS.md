# 终端插件

先读 Tenon 根仓的 AGENTS.md 和 docs/decisions.md，面板机制见 protocol/docs/plugin-panels.md。清单位于 tenon-plugin.json，src/ 是插件进程，ui/ 是面板网页，两边的消息定义在 src/messages.ts，test/ 是单测，test/e2e/ 用真实桌面端验证。

不注入工具和说明。界面文案中英文都写在 ui/text.ts。

用 Node 24 和 pnpm，命令见 README.md。package/ 是构建产物。
