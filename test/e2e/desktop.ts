// 用同级检出的 daemon 和桌面端，走真实的安装、启用和打开流程。桌面端的启动方式和它自己的 e2e 一致。
import { execFileSync, fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "../../../../desktop/node_modules/@playwright/test/index.mjs";

const desktop = resolve(import.meta.dirname, "../../../../desktop");
const cli = resolve(import.meta.dirname, "../../../../daemon/dist/cli.js");
const electronPath: string = createRequire(join(desktop, "package.json"))("electron");
export const shots = join(tmpdir(), "tn-w2-terminal");

export interface Runtime {
  /** 用 Electron 自带的 Node 运行 daemon，和安装包一致。 */
  electronNode?: boolean;
}

export function tenon(home: string, ...args: string[]) {
  return JSON.parse(execFileSync(process.execPath, [cli, ...args], { env: { ...process.env, TENON_HOME: home }, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }));
}

export async function startDaemon(home: string, { electronNode }: Runtime = {}): Promise<ChildProcess> {
  const env = { ...process.env, TENON_HOME: home, HOME: home };
  const script = join(desktop, "e2e/lan-daemon.mjs");
  // 这个脚本从当前目录找 ../daemon。
  const child = electronNode
    ? spawn(electronPath, [script], { cwd: desktop, env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "ignore", "inherit", "ipc"] })
    : fork(script, [], { cwd: desktop, env, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  await once(child, "message", { signal: AbortSignal.timeout(15_000) });
  return child;
}

export async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, "exit");
  child.kill("SIGTERM");
  await done;
}

export function prepare(home: string, name = "sample") {
  const project = join(home, name);
  mkdirSync(project, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: project });
  writeFileSync(join(home, ".zshrc"), "PS1='%F{blue}%1~%f %F{green}❯%f '\nunsetopt PROMPT_SP\n");
  tenon(home, "project", "add", project);
  return project;
}

export async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
}

export async function withDesktop(run: (start: () => Promise<Page>, home: string, app: () => ElectronApplication) => Promise<void>) {
  // socket 路径不能超过 104 字节。
  const home = realpathSync(mkdtempSync(join(tmpdir(), "tn-te-")));
  const connections = new Set<Socket>();
  const owner = createServer(socket => connections.add(socket));
  owner.listen(join(home, "owner.sock"));
  await once(owner, "listening");
  mkdirSync(join(home, "profile"));
  writeFileSync(join(home, "profile/settings.json"), JSON.stringify({ language: "zh", theme: { appearance: "light" }, onboarded: true }));
  let app: ElectronApplication | undefined;
  async function start() {
    await app?.close();
    app = await _electron.launch({
      executablePath: electronPath,
      args: ["--user-data-dir=" + join(home, "profile"), desktop, "--background"],
      env: { ...process.env, TENON_HOME: home, TENON_DAEMON_ENTRY: join(desktop, "e2e/daemon-entry.mjs"), TENON_E2E_OWNER: join(home, "owner.sock"), TENON_MOCK: "0" } as Record<string, string>,
      colorScheme: null, timeout: 20_000,
    });
    return app.firstWindow();
  }
  try {
    await run(start, home, () => app!);
  } catch (error) {
    const page = app?.windows()[0];
    if (page) await shot(page, "failure").catch(() => {});
    throw error;
  } finally {
    await app?.close();
    for (const socket of connections) socket.destroy();
    owner.close();
    rmSync(home, { recursive: true, force: true });
  }
}
