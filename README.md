# plugin-terminal

Tenon 官方终端插件。在桌面端右侧边栏打开终端，直接在对话使用的文件夹里运行命令。不向 Agent 注入任何工具或说明，打开面板时才启动。

## 使用

启用插件后，按 `⌘\` 打开右侧边栏，选“终端”。可以同时开多个标签。

- macOS 启动登录 shell，Windows 使用 ConPTY 和系统命令解释器（默认 `cmd.exe`）。目录是对话实际使用的目录，包括委派任务的 worktree。已配对电脑上的对话，终端开在那台电脑上，标签标题前写明电脑名。
- 切换对话、收起边栏、重载窗口、断线或重启桌面端都不影响正在运行的程序，回来时恢复画面和最近 5000 行输出。
- 关闭标签才会结束终端，有程序在运行时先确认。停用插件、停止或重启 daemon 会结束所有终端。断开 7 天没有回来的终端自动结束。
- `⌘F` 查找，`⌘C` 和 `⌘V` 复制粘贴，点击网址用浏览器打开。清屏用右上角的按钮，因为 `⌘K` 留给了桌面端。Ctrl 组合键全部交给 shell。

目前只带 macOS arm64 的原生文件，其他平台无法启动。

## 开发与构建

用 Node 24 和 pnpm。在同一目录下检出 `protocol/` 和 `plugins/terminal/`，先构建协议。

```sh
(cd protocol && pnpm install && pnpm build)
cd plugins/terminal
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
tenon plugin install ./package
```

`package/` 是完整的安装目录：

| 路径 | 内容 |
| --- | --- |
| `dist/main.mjs` | 插件进程，单文件 |
| `ui/` | 面板网页 |
| `prebuilds/darwin-arm64/` | node-pty 的 N-API 预编译文件和辅助程序 `spawn-helper`，后者必须保留执行权限 |
| `THIRD-PARTY-LICENSES` | 打包进来的依赖的许可证 |

原生文件用 N-API，系统 Node 24 和 Electron 自带的 Node（`ELECTRON_RUN_AS_NODE=1`）都能加载。它们不能放进 asar，签名时要一并签上。

`pnpm test` 直接运行 `package/` 里的产物。`pnpm e2e` 另需同级的 `daemon/` 和 `desktop/` 已构建，使用 desktop 的 Playwright 在真实桌面端里跑完整流程，截图放在系统临时目录下的 `tn-w2-terminal/`。并行跑多份测试时，给每份设置不同的 `TMPDIR`。

## 实现要点

- **接回**：`src/terminal.ts` 用无头 xterm 另存一份屏幕，接回时整屏补发。不重放原始输出，因为截断处会错乱，网页还会重复应答其中的查询。
- **大量输出**：网页画完一条才算收下。积压超过 128K 字符就停止读取 pty，程序随之放慢。网页 1 秒没有收下一条（例如窗口被遮住时系统放慢了它），就不再让程序等，恢复后整屏补发。
- **关闭确认**：用 `ps` 比较终端的前台进程组和 shell，不同就表示有程序在运行。空闲终端只保留进程和历史，有前台程序时才向 daemon 报告忙碌，面板断开后仍更新。
- **结束**：向 shell 和前台进程组发 `SIGHUP`，1 秒后仍在的用 `SIGKILL`。用 `nohup` 等方式主动脱离终端的后台程序会保留，和系统终端一致。
