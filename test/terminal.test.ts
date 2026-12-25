// 直接运行 package/ 里的产物，连同随包的原生文件一起验证。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { decodePluginManifest } from "@tenonade/protocol/plugin-manifest";
import { decodePluginRpc, type PluginRpcMessage } from "@tenonade/protocol/plugin-rpc";
import type { FromPage, State, ToPage } from "../src/messages.ts";

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

async function until<T>(check: () => T, label: string, ms = 8000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await delay(20)) {
    const value = check();
    if (value) return value;
  }
  throw new Error("Timed out: " + label);
}

/** 模拟宿主。reply 决定何时收下一条面板消息。 */
function setup(t: TestContext, reply: (answer: () => void) => void = answer => answer()) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "tn-term-")));
  writeFileSync(join(home, ".zshrc"), "PS1='ready> '\n");
  const child = spawn(process.execPath, [resolve("package/dist/main.mjs")], {
    cwd: home, stdio: ["pipe", "pipe", "inherit"],
    env: { PATH: process.env.PATH, HOME: home, USER: process.env.USER, TMPDIR: process.env.TMPDIR, TENON_SECRET: "x", ELECTRON_RUN_AS_NODE: "1" },
  });
  child.stdin.on("error", () => {});
  t.after(async () => {
    child.stdin.destroy();
    if (child.exitCode === null) await once(child, "exit");
    rmSync(home, { recursive: true, force: true });
  });
  const write = (message: object) => child.stdin.write(JSON.stringify(decodePluginRpc({ jsonrpc: "2.0", ...message })) + "\n");
  const text = new Map<string, string>();
  const states = new Map<string, State>();
  const ended: { streamId: string; reason?: string }[] = [];
  const log: PluginRpcMessage[] = [];
  let unanswered = 0;
  createInterface({ input: child.stdout }).on("line", line => {
    const message = decodePluginRpc(JSON.parse(line));
    log.push(message);
    if (!("method" in message)) return;
    if (message.method === "host.closePanel") {
      ended.push(message.params);
      write({ id: message.id, result: null });
    }
    if (message.method !== "host.panelMessage") return;
    assert.equal(++unanswered, 1, "上一条没收下就发了下一条");
    const { streamId } = message.params;
    const payload = message.params.payload as unknown as ToPage;
    if (payload.type === "state") states.set(streamId, payload);
    else text.set(streamId, (text.get(streamId) ?? "") + payload.data);
    reply(() => {
      unanswered--;
      write({ id: message.id, result: null });
    });
  });
  let requestId = 0;
  const host = {
    home, child, text, states, ended, log, write,
    say: (streamId: string, payload: FromPage) => write({ method: "panel.message", params: { streamId, payload } }),
    type: (streamId: string, data: string) => host.say(streamId, { type: "input", data }),
    open(streamId: string, state?: object, { cwd = home, sessionId = "s1" } = {}) {
      write({ id: ++requestId, method: "panel.open", params: { streamId, viewId: "terminal", context: { cwd, sessionId, locale: "zh" }, ...(state && { state }) } });
      host.say(streamId, { type: "start", cols: 90, rows: 20 });
    },
    close: (streamId: string, reason: "closed" | "detached") => write({ method: "panel.close", params: { streamId, reason } }),
    has: (streamId: string, part: string) => until(() => text.get(streamId)?.includes(part), `${part} in ${JSON.stringify(text.get(streamId)?.slice(-300))}`),
    /** 命令写出的文件，读到内容才返回。 */
    file: (name: string, ms?: number) => until(() => existsSync(join(home, name)) && readFileSync(join(home, name), "utf8").trim(), name, ms),
    async ready(streamId: string) {
      host.open(streamId);
      await host.has(streamId, "ready> ");
      return states.get(streamId)!.terminalId;
    },
  };
  write({ id: ++requestId, method: "initialize", params: { api: 1, dataDir: home } });
  return host;
}

test("清单只贡献面板，产物带可执行的辅助程序和许可证", () => {
  const manifest = decodePluginManifest(JSON.parse(readFileSync("package/tenon-plugin.json", "utf8")));
  assert.equal(manifest.activation, "onDemand");
  assert.deepEqual(Object.keys(manifest.contributes), ["panels"]);
  accessSync("package/prebuilds/darwin-arm64/spawn-helper", constants.X_OK);
  const licenses = readFileSync("package/THIRD-PARTY-LICENSES", "utf8");
  for (const name of ["node-pty", "@xterm/xterm", "@xterm/addon-serialize", "ajv"]) assert.match(licenses, new RegExp(`^${name} \\d`, "m"));
});

test("在任务目录启动登录 shell，去掉内部变量，尺寸同步，报告前台程序和退出码", async t => {
  const host = setup(t);
  await host.ready("a");
  host.type("a", "print -r -- ${options[login]} $PWD ${ELECTRON_RUN_AS_NODE-none} ${TENON_SECRET-none} $TERM $COLORTERM $LANG > env; stty size > size\r");
  assert.equal(await host.file("env"), `on ${host.home} none none xterm-256color truecolor en_US.UTF-8`);
  assert.equal(await host.file("size"), "20 90");
  host.say("a", { type: "resize", cols: 61, rows: 17 });
  host.type("a", "stty size > size2; echo 中文=$'\\u4e2d'\r");
  assert.equal(await host.file("size2"), "17 61");
  await host.has("a", "中文=中");

  host.type("a", "sleep 30\r");
  await until(() => host.states.get("a")!.busy, "busy");
  assert.equal(host.states.get("a")!.title, "sleep");
  host.type("a", "\x03");
  await until(() => !host.states.get("a")!.busy, "idle");
  host.type("a", "printf '\\e]0;我的标题\\a'\r");
  await until(() => host.states.get("a")!.title === "我的标题", "title");

  host.type("a", "exit 7\r");
  await until(() => host.states.get("a")!.exit, "exit");
  assert.deepEqual(host.states.get("a")!.exit, { code: 7 });
  host.say("a", { type: "restart", cols: 80, rows: 24 });
  await until(() => !host.states.get("a")!.exit, "restarted");
  host.type("a", "stty size > size3\r");
  assert.equal(await host.file("size3"), "24 80");
});

test("空闲终端只保活，断开期间仍报告前台程序的开始和结束", async t => {
  const host = setup(t);
  const latest = () => host.log.flatMap(m => "method" in m && m.method === "keepAlive" ? [m.params] : []).at(-1);
  const terminalId = await host.ready("a");
  assert.deepEqual(latest(), { active: true, busy: false });
  await host.ready("b");
  host.type("a", "echo HISTORY; sleep 2\r");
  host.close("a", "detached");
  await until(() => latest()?.busy, "busy while detached");
  host.close("b", "closed");
  await until(() => latest()?.busy === false, "idle while detached");
  assert.equal(latest()?.active, true);
  host.open("c", { terminalId });
  await host.has("c", "HISTORY");
  assert.equal(host.states.get("c")!.terminalId, terminalId);
  host.close("c", "closed");
  await until(() => latest()?.active === false, "released");
});

test("断开后继续运行，接回时恢复画面和模式，不能接到别的任务", async t => {
  const host = setup(t);
  const terminalId = await host.ready("a");
  // 全屏程序：备用屏幕、鼠标、隐藏光标。断开期间改画面，并查询光标位置。
  writeFileSync(join(host.home, "app.sh"), `printf '\\e[?1049h\\e[?1002h\\e[?1006h\\e[?25l\\e[2J\\e[3;5Hbefore'
while [ ! -e go ]; do sleep 0.05; done
printf '\\e[3;5Hafter!\\e[6n'
IFS= read -rs -d R answer < /dev/tty
print -r -- "\${answer#?}" > answer
sleep 60
`);
  host.type("a", "echo 之前的输出; zsh app.sh\r");
  await host.has("a", "before");
  host.close("a", "detached");
  writeFileSync(join(host.home, "go"), "");
  assert.equal(await host.file("answer"), "[3;11");

  host.open("b", { terminalId });
  await host.has("b", "after!");
  const screen = host.text.get("b")!;
  assert.ok(screen.startsWith("\x1bc"));
  assert.match(screen, /之前的输出/);
  assert.ok(!screen.includes("before") && !screen.includes("\x1b[6n"));
  for (const mode of ["?1049h", "?1002h", "?1006h", "?25l"]) assert.ok(screen.includes("\x1b[" + mode), mode);
  assert.equal(host.states.get("b")!.terminalId, terminalId);

  host.open("c", { terminalId }, { sessionId: "s2" });
  await host.has("c", "ready> ");
  assert.notEqual(host.states.get("c")!.terminalId, terminalId);
  assert.match(host.text.get("c")!, /之前的终端已经结束/);
  // 新的打开先到，旧的关闭后到，不影响接回的终端。
  host.open("d", { terminalId });
  await host.has("d", "after!");
  host.close("b", "closed");
  await delay(300);
  host.type("d", "\x03");
  await host.has("d", "ready> ");
});

test("关闭标签结束整个终端，忽略挂断信号的程序也不残留", async t => {
  const host = setup(t);
  const terminalId = await host.ready("a");
  host.type("a", "echo $$ > shell; sleep 300 & echo $! > job; sh -c 'trap \"\" HUP; echo $$ > stubborn; while :; do sleep 0.2; done'\r");
  const pids = [await host.file("shell"), await host.file("job"), await host.file("stubborn")].map(Number);
  host.close("a", "detached");
  await delay(200);
  assert.ok(pids.every(alive));
  // 重启应用后没点开就关闭的标签：只有打开和关闭，没有 start。
  host.write({ id: "x", method: "panel.open", params: { streamId: "b", viewId: "terminal", context: { cwd: host.home, sessionId: "s1" }, state: { terminalId } } });
  host.close("b", "closed");
  await until(() => !pids.some(alive), "all gone");
  const keep = host.log.flatMap(message => "method" in message && message.method === "keepAlive" ? [message.params.active] : []);
  assert.equal(keep[0], true);
  assert.equal(keep.at(-1), false);
});

for (const how of ["shutdown", "断开管道"]) {
  test(`插件停止时结束全部终端：${how}`, async t => {
    const host = setup(t);
    await host.ready("a");
    host.type("a", "echo $$ > one; while :; do echo y; done\r");
    await host.ready("b");
    host.type("b", "echo $$ > two; sleep 300\r");
    const pids = [Number(await host.file("one")), Number(await host.file("two"))];
    if (how === "shutdown") host.write({ id: "end", method: "shutdown", params: {} });
    else host.child.stdin.end();
    await once(host.child, "exit");
    assert.deepEqual(pids.map(alive), [false, false]);
  });
}

test("网页慢时程序跟着慢，内存不涨，Ctrl+C 很快生效", async t => {
  const host = setup(t, answer => setTimeout(answer, 5));
  await host.ready("a");
  host.type("a", "yes 0123456789012345678901234567890123456789\r");
  await until(() => host.text.get("a")!.length > 3_000_000, "flood");
  const rss = Number(execFileSync("ps", ["-o", "rss=", "-p", String(host.child.pid)], { encoding: "utf8" }));
  assert.ok(rss < 300 * 1024, `rss ${rss}`);
  const at = Date.now();
  host.type("a", "\x03");
  host.type("a", "echo stopped > stopped\r");
  await host.file("stopped");
  assert.ok(Date.now() - at < 1000);
});

test("网页不再接收时不卡住程序，恢复后看到最新画面", async t => {
  let waiting: (() => void) | undefined;
  let frozen = false;
  const host = setup(t, answer => { if (frozen) waiting = answer; else answer(); });
  await host.ready("a");
  frozen = true;
  host.type("a", "seq 1 400000; echo finished > finished\r");
  await host.file("finished", 20_000);
  frozen = false;
  waiting!();
  await host.has("a", "400000");
  // 中间的输出不补发，只补保留的行数。
  assert.ok(host.text.get("a")!.length < 1_500_000);
  host.type("a", "echo go-on\r");
  await host.has("a", "\ngo-on");
});

test("目录不存在时说明原因", async t => {
  const host = setup(t);
  host.open("a", undefined, { cwd: join(host.home, "gone") });
  await until(() => host.ended.length, "closed");
  assert.deepEqual(host.ended, [{ streamId: "a", reason: "文件夹不存在：" + join(host.home, "gone") }]);
});
