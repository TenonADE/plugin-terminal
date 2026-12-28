import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { spawn } from "node-pty";

export function shellEnvironment(source: NodeJS.ProcessEnv) {
  const env = Object.fromEntries(Object.entries(source)
    .filter(([key]) => key !== "ELECTRON_RUN_AS_NODE" && !key.startsWith("TENON_")));
  return {
    // 从桌面启动的程序没有语言设置，缺了它 shell 不按 UTF-8 处理中文。
    LANG: "en_US.UTF-8",
    ...env,
    LOGNAME: userInfo().username,
    COLORTERM: "truecolor",
    TERM_PROGRAM: "Tenon",
  };
}

export function openShell(cwd: string, cols: number, rows: number) {
  const windows = process.platform === "win32";
  return spawn(windows ? (process.env.ComSpec || "cmd.exe") : (userInfo().shell || "/bin/zsh"), windows ? [] : ["-l"], {
    name: "xterm-256color", cwd, cols, rows, env: shellEnvironment(process.env),
    ...(windows && { useConptyDll: true }),
  });
}

/** 终端当前的前台进程组。等于 shell 自己的 pid 时，没有程序在运行。 */
export function foreground(pid: number) {
  return new Promise<number>(resolve => {
    if (process.platform === "win32") {
      // 控制台里 shell 的子进程还没退出时，关闭终端仍要提示。
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | Select-Object -First 1 -ExpandProperty ProcessId`],
        { windowsHide: true, timeout: 3000 }, (error, out) => resolve(error ? -1 : Number(out) || pid));
      return;
    }
    execFile("/bin/ps", ["-o", "tpgid=", "-p", String(pid)], (_error, stdout) => resolve(Number(stdout) || pid));
  });
}

function signalGroup(group: number, signal: NodeJS.Signals | 0) {
  try {
    process.kill(-group, signal);
    return true;
  } catch {
    return false;
  }
}

/** 先像关闭终端窗口那样发 SIGHUP，一秒后仍未退出的强制结束。后台作业由 shell 转告。 */
export async function hangUp(pid: number) {
  const groups = [...new Set([await foreground(pid), pid])].filter(group => group > 1);
  for (const group of groups) signalGroup(group, "SIGHUP");
  for (let waited = 0; waited < 1000; waited += 50) {
    if (!groups.some(group => signalGroup(group, 0))) return;
    await delay(50);
  }
  for (const group of groups) signalGroup(group, "SIGKILL");
}
