import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "../../../../desktop/node_modules/@playwright/test/index.mjs";
import { prepare, shot as capture, startDaemon, stop, tenon, withDesktop } from "./desktop.ts";

const sidebar = (page: Page) => page.getByRole("complementary", { name: "右侧边栏" });
const body = (page: Page) => sidebar(page).getByRole("tabpanel").filter({ visible: true });
const web = (page: Page) => body(page).frameLocator("iframe");
const input = (page: Page) => web(page).locator(".xterm-helper-textarea");

function install(home: string) {
  tenon(home, "plugin", "install", resolve(import.meta.dirname, "../../package"), "--yes");
  tenon(home, "plugin", "enable", "terminal");
}

async function newTab(page: Page) {
  await sidebar(page).getByRole("button", { name: "打开面板" }).click();
  await page.getByRole("menuitem", { name: "终端" }).click();
}

/** 全选再复制，读出屏幕上的全部文字。不经过系统剪贴板。 */
async function screen(page: Page) {
  await input(page).press("Meta+a");
  return input(page).evaluate(node => {
    const clipboardData = new DataTransfer();
    node.dispatchEvent(new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }));
    return clipboardData.getData("text/plain");
  });
}
const shows = (page: Page, text: string | RegExp, timeout = 15_000) => expect.poll(() => screen(page), { timeout }).toMatch(text);

/** 读屏幕时留下的全选会盖住画面，点一下空白处取消。 */
async function shot(page: Page, name: string) {
  await web(page).locator(".xterm-screen").click({ position: { x: 150, y: 4 } });
  await page.waitForTimeout(150);
  await capture(page, name);
}

async function type(page: Page, text: string) {
  await input(page).focus();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

const paste = (page: Page, text: string) => input(page).evaluate((node, value) => {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", value);
  node.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
}, text);

const file = (path: string) => expect.poll(() => existsSync(path) ? readFileSync(path, "utf8").trim() : "").not.toBe("").then(() => readFileSync(path, "utf8").trim());
const running = (pid: string) => {
  try {
    return execFileSync("ps", ["-o", "stat=", "-p", pid], { encoding: "utf8" }).trim() !== "";
  } catch {
    return false;
  }
};

test("终端 · 输入输出、多标签、全屏程序、大量输出、尺寸、接回、关闭和停用", async () => {
  test.setTimeout(240_000);
  await withDesktop(async (start, home, app) => {
    const project = prepare(home);
    const daemon = await startDaemon(home);
    try {
      install(home);
      let page = await start();
      await app().evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800));
      const nav = page.getByRole("navigation");
      await expect(nav.getByText("sample")).toBeVisible();
      await page.keyboard.press("Meta+Backslash");
      await sidebar(page).getByRole("button", { name: "终端" }).click();
      await shows(page, /sample ❯/);
      // 新开的终端直接可以输入。
      await page.keyboard.type("pwd; print -P '%F{red}红%f %F{green}绿%f %F{yellow}黄%f %F{blue}蓝%f %F{magenta}紫%f %F{cyan}青%f'; echo 宽字符对齐│");
      await page.keyboard.press("Enter");
      await shows(page, project);
      await type(page, "for i in {0..60}; do printf '\\e[48;2;%d;80;%dm ' $((i*4)) $((255-i*4)); done; printf '\\e[0m\\n'; ls -la; echo https://example.com/docs");
      await shows(page, /example\.com\/docs\n/);
      await shot(page, "light");

      // 链接由用户点击打开。
      await app().evaluate(({ shell }) => {
        const opened: string[] = [];
        Object.assign(globalThis, { opened });
        shell.openExternal = async (url: string) => { opened.push(url); };
      });
      const box = (await web(page).locator(".xterm-screen").boundingBox())!;
      await type(page, "stty size > size");
      const [rowCount, colCount] = (await file(join(project, "size"))).split(" ").map(Number);
      await type(page, "clear; echo https://example.com/docs");
      await shows(page, /^https:/);
      const first = { x: box.x + 60, y: box.y + box.height / rowCount! / 2 };
      await page.mouse.move(first.x, first.y + 100);
      await page.mouse.move(first.x, first.y, { steps: 3 });
      await page.waitForTimeout(300);
      await capture(page, "link");
      await page.mouse.click(first.x, first.y);
      await expect.poll(() => app().evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(["https://example.com/docs"]);

      // 多行粘贴只进入输入行，按回车才执行。
      await paste(page, "echo 第一行\necho 第二行 > pasted");
      await page.waitForTimeout(500);
      expect(existsSync(join(project, "pasted"))).toBe(false);
      await page.keyboard.press("Enter");
      expect(await file(join(project, "pasted"))).toBe("第二行");

      // 中文输入法组字。
      const cdp = await page.context().newCDPSession(page);
      await input(page).focus();
      await page.keyboard.type("echo ");
      await cdp.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
      await expect(web(page).locator(".composition-view")).toHaveText("zhong");
      await capture(page, "ime");
      await cdp.send("Input.insertText", { text: "中文输入" });
      await page.waitForTimeout(100);
      await page.keyboard.type(" > typed");
      await page.keyboard.press("Enter");
      expect(await file(join(project, "typed"))).toBe("中文输入");

      // 查找、清屏。
      await page.keyboard.press("Meta+f");
      await page.keyboard.type("example");
      await expect(web(page).locator("#matches")).toHaveText(/^\d\/[1-9]\d*$/);
      await capture(page, "find");
      await page.keyboard.press("Escape");
      await web(page).getByRole("button", { name: "清屏" }).click();
      await expect.poll(() => screen(page)).not.toContain("example");

      // 全屏程序，并跟随深浅色和语言。
      await type(page, "vim -u NONE -c 'set mouse=a nu' /etc/zshrc");
      await shows(page, /zshrc/);
      await expect(sidebar(page).getByRole("tab", { name: "vim" })).toBeVisible();
      await page.evaluate(() => (window as unknown as { tenon: { setTheme(theme: object): void } }).tenon.setTheme({ appearance: "dark" }));
      await expect(web(page).locator("html")).toHaveAttribute("data-appearance", "dark");
      await page.waitForTimeout(300);
      await capture(page, "vim-dark");

      // 第二个标签互不影响。
      await newTab(page);
      await shows(page, /sample ❯/);
      await type(page, "echo $$ > second; sleep 1000");
      const second = await file(join(project, "second"));
      await expect(sidebar(page).getByRole("tab", { name: "sleep" })).toBeVisible();
      await sidebar(page).getByRole("tab", { name: "vim" }).click();
      await shows(page, /zshrc/);

      // 收起、重载窗口后接回，vim 画面还在，仍能操作。
      await page.keyboard.press("Meta+Backslash");
      await expect(sidebar(page)).toBeHidden();
      await page.keyboard.press("Meta+Backslash");
      await page.reload();
      await shows(page, /zshrc/);
      await capture(page, "reattached");
      await input(page).focus();
      await page.keyboard.type(":q!");
      await page.keyboard.press("Enter");
      await shows(page, /sample ❯/);
      expect(await screen(page)).toContain("vim -u NONE");

      // 调整宽度时同步尺寸。
      const handle = sidebar(page).getByRole("separator", { name: "调整右侧边栏宽度" });
      const edge = (await handle.boundingBox())!;
      await page.mouse.move(edge.x + 4, edge.y + 300);
      await page.mouse.down();
      await page.mouse.move(edge.x + 144, edge.y + 300, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(400);
      await type(page, "stty size > narrow; ls -la /");
      expect(Number((await file(join(project, "narrow"))).split(" ")[1])).toBeLessThan(colCount!);
      await shot(page, "narrow-dark");

      // 大量输出时界面照常响应，Ctrl+C 马上停下。
      await type(page, "yes 大量输出大量输出大量输出");
      await page.waitForTimeout(3000);
      const memory = () => web(page).locator("body").evaluate(() => (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize);
      const heap = await memory();
      const toggled = Date.now();
      await page.keyboard.press("Meta+b");
      await expect(page.getByRole("navigation")).toBeHidden();
      await page.keyboard.press("Meta+b");
      await expect(page.getByRole("navigation")).toBeVisible();
      expect(Date.now() - toggled).toBeLessThan(2000);
      await page.waitForTimeout(4000);
      expect(await memory()).toBeLessThan(heap + 60e6);
      await input(page).focus();
      const stopped = Date.now();
      await page.keyboard.press("Control+c");
      await type(page, "echo done > stopped");
      await file(join(project, "stopped"));
      await shows(page, /echo done > stopped/);
      const elapsed = Date.now() - stopped;
      console.log(`yes 之后 Ctrl+C 到新命令完成并显示：${elapsed} ms`);
      expect(elapsed).toBeLessThan(2000);
      const from = Date.now();
      await type(page, "seq -f %.0f 1 2000000; echo 全部完成 > counted");
      await expect.poll(() => existsSync(join(project, "counted")), { timeout: 60_000 }).toBe(true);
      await shows(page, /2000000\n/, 30_000);
      console.log(`15 MB 输出：${Date.now() - from} ms`);

      // 退出后显示退出码，可以重新开始。
      await type(page, "exit 3");
      await expect(web(page).getByRole("status").filter({ hasText: "退出码 3" })).toBeVisible();
      await page.waitForTimeout(300);
      await capture(page, "exited");
      await web(page).getByRole("button", { name: "重新开始" }).click();
      await shows(page, /^sample ❯/);

      // 重启整个应用后接回。
      page = await start();
      await sidebar(page).getByRole("tab", { name: "sleep" }).click();
      await shows(page, /sleep 1000/);
      expect(running(second)).toBe(true);

      // 有程序在运行时先确认，确认后结束。
      await sidebar(page).getByRole("button", { name: "关闭 sleep" }).click();
      const confirm = page.getByRole("dialog", { name: "关闭“sleep”？" });
      await confirm.getByRole("button", { name: "取消" }).click();
      expect(running(second)).toBe(true);
      await sidebar(page).getByRole("button", { name: "关闭 sleep" }).click();
      await confirm.getByRole("button", { name: "关闭", exact: true }).last().click();
      await expect.poll(() => running(second)).toBe(false);
      await expect(sidebar(page).getByRole("tab")).toHaveCount(1);

      // 停用后没有残留进程。
      await type(page, "echo $$ > last; sleep 1000");
      const last = await file(join(project, "last"));
      tenon(home, "plugin", "disable", "terminal");
      await expect(sidebar(page)).toContainText("已停用");
      expect(running(last)).toBe(false);
      expect(execFileSync("ps", ["-axo", "command"], { encoding: "utf8" })).not.toContain(join(home, "plugins/terminal"));
    } finally {
      await stop(daemon);
    }
  });
});

test("终端 · 切换任务后接回，任务之间互不影响", async () => {
  await withDesktop(async (start, home) => {
    const project = prepare(home);
    const daemon = await startDaemon(home);
    try {
      install(home);
      const page = await start();
      const nav = page.getByRole("navigation");
      await expect(nav.getByText("sample")).toBeVisible();
      for (const text of ["任务甲", "任务乙"]) {
        await page.getByRole("textbox", { name: "消息" }).fill(text);
        await page.getByRole("button", { name: "发送" }).click();
        await expect(nav.locator("[data-session-id]").filter({ hasText: text })).toBeVisible();
        if (text === "任务甲") await page.keyboard.press("Meta+n");
      }
      const task = (text: string) => nav.locator("[data-session-id]").filter({ hasText: text });
      await task("任务甲").click();
      await page.keyboard.press("Meta+Backslash");
      await sidebar(page).getByRole("button", { name: "终端" }).click();
      await shows(page, /❯/);
      await type(page, "echo $$ > first; for i in {1..200}; do echo 第 $i 次; sleep 0.1; done");
      const pid = await file(join(project, "first"));
      await shows(page, /第 3 次/);
      await task("任务乙").click();
      await expect(sidebar(page).locator("iframe")).toHaveCount(0);
      await page.waitForTimeout(1500);
      await task("任务甲").click();
      await shows(page, /第 1 次\n第 2 次\n[^]*第 1\d 次/);
      expect(running(pid)).toBe(true);
      await shot(page, "task-return");
    } finally {
      await stop(daemon);
    }
  });
});

test("终端 · daemon 用 Electron 自带的 Node 运行，窄窗口和英文界面", async () => {
  await withDesktop(async (start, home, app) => {
    const project = prepare(home);
    const daemon = await startDaemon(home, { electronNode: true });
    try {
      install(home);
      const page = await start();
      await expect(page.getByRole("navigation").getByText("sample")).toBeVisible();
      await page.keyboard.press("Meta+Backslash");
      await sidebar(page).getByRole("button", { name: "终端" }).click();
      await shows(page, /sample ❯/);
      await type(page, "echo ${ELECTRON_RUN_AS_NODE-none} $(ps -o comm= -p $PPID) > node; exit");
      expect(await file(join(project, "node"))).toMatch(/^none .*Electron$/);
      await expect(web(page).getByRole("status").filter({ hasText: "退出码 0" })).toBeVisible();

      // 切换语言时，读屏标签跟着变。
      const label = page.locator("aside iframe").contentFrame().locator(".xterm-helper-textarea");
      await expect(label).toHaveAttribute("aria-label", "终端输入");
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("combobox", { name: "语言" }).click();
      await page.locator('[data-open] [role="listbox"]').getByRole("option", { name: "English", exact: true }).click();
      await expect(label).toHaveAttribute("aria-label", "Terminal input");
      const english = await start();
      await app().evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(800, 640));
      // 放不下三栏时先收起右侧边栏，点开后终端还在。
      await english.getByRole("button", { name: "Right sidebar" }).click();
      const frame = english.getByRole("complementary").locator("iframe").first().contentFrame();
      await expect(frame.getByRole("button", { name: "Find" })).toBeVisible();
      await frame.getByRole("button", { name: "Restart" }).click();
      await expect(frame.getByRole("button", { name: "Restart" })).toBeHidden();
      await english.keyboard.type("exit 1");
      await english.keyboard.press("Enter");
      await expect(frame.getByRole("button", { name: "Restart" })).toBeVisible();
      await frame.getByRole("button", { name: "Find" }).click();
      await english.keyboard.type("nothing-here");
      await capture(english, "english-narrow");
    } finally {
      await stop(daemon);
    }
  });
});

test("终端 · 已配对的电脑，远端重启后重新开始", async () => {
  await withDesktop(async (start, home) => {
    prepare(home, "local");
    const remote = join(home, "host");
    const project = prepare(remote, "remote");
    const port = 20_000 + process.pid % 20_000;
    tenon(remote, "lan", "enable", "--port", String(port));
    let daemon = await startDaemon(remote);
    install(remote);
    try {
      const page = await start();
      const nav = page.getByRole("navigation");
      await expect(nav.getByText("local")).toBeVisible();
      const { name, link } = tenon(remote, "pair");
      const url = new URL(link);
      url.searchParams.set("addr", `127.0.0.1:${port}`);
      await page.getByRole("button", { name: /^远程连接/ }).click();
      await page.getByRole("menuitem", { name: "添加电脑", exact: true }).click();
      await page.getByLabel("配对链接", { exact: true }).fill(url.toString());
      await page.getByRole("button", { name: "配对并连接" }).click();
      const group = nav.getByRole("group", { name });
      await expect(group).toContainText("remote");
      await page.getByRole("button", { name: `${name} 的更多操作` }).click();
      await page.getByRole("menuitem", { name: "在这台电脑上新建对话" }).click();
      await page.keyboard.press("Meta+Backslash");
      await sidebar(page).getByRole("button", { name: "终端" }).click();
      await shows(page, /remote ❯/);
      // 标题写明在哪台电脑上，本机的不写。
      const tab = sidebar(page).getByRole("tab");
      await expect(tab).toContainText(`${name} · `);
      await type(page, "echo $$ > pid; echo 远端");
      const pid = await file(join(project, "pid"));
      await shot(page, "remote");

      await stop(daemon);
      await expect.poll(() => running(pid)).toBe(false);
      daemon = await startDaemon(remote);
      await shows(page, /之前的终端已经结束/, 30_000);
    } finally {
      await stop(daemon);
    }
  });
});
