import { randomUUID } from "node:crypto";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import headless from "@xterm/headless";
import type { IPty } from "node-pty";
import type { State, ToPage } from "./messages.ts";
import { foreground, hangUp, openShell } from "./shell.ts";

const SCROLLBACK = 5000;
/** 每条消息的字符数。网页最多积压 16 条，再大会拖慢 Ctrl+C 之后的反应。 */
const CHUNK = 32 * 1024;
const HIGH_WATER = 128 * 1024;
const LOW_WATER = 32 * 1024;
/** 序列化不包含的模式：光标隐藏和鼠标坐标格式。 */
const EXTRA_MODES = new Set([25, 1006, 1016]);

export type Push = (streamId: string, message: ToPage) => Promise<void>;

export interface TerminalOptions {
  cwd: string;
  sessionId?: string;
  cols: number;
  rows: number;
  /** 网页超过这么久没有收下一条，就不再让程序等它。 */
  stallMs?: number;
  onBusy: () => void;
}

/**
 * 一个终端。屏幕内容在这里另存一份，网页断开后程序照常运行，接回时整屏补发。
 * 直接重放原始输出会在截断处错乱，还会让网页重复应答其中的查询。
 */
export class Terminal {
  readonly id = randomUUID();
  readonly options;
  private readonly push;
  private readonly screen;
  private readonly serializer = new SerializeAddon();
  private readonly modes = new Map<number, boolean>();
  private pty?: IPty;
  private stream?: string;
  /** 等待发给网页的输出。live 为假时不积攒，之后整屏补发。 */
  private queue = "";
  private live = false;
  private syncing?: object;
  private flushing = false;
  private stateChanged = false;
  private parsing = 0;
  private paused = false;
  private checking?: NodeJS.Timeout;
  private watching?: NodeJS.Timeout;
  private closing?: Promise<void>;
  private title = "";
  private program = "";
  busy = false;
  private exit: State["exit"];

  constructor(options: TerminalOptions, push: Push, notice = "") {
    this.options = options;
    this.push = push;
    const { cols, rows } = options;
    this.screen = new headless.Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true });
    this.screen.loadAddon(this.serializer);
    this.screen.loadAddon(new Unicode11Addon());
    this.screen.unicode.activeVersion = "11";
    this.screen.onTitleChange(title => {
      this.title = title.trim();
      this.changed();
    });
    // 网页在时由它应答程序的查询，断开后由这里应答，避免程序一直等待。
    this.screen.onData(data => { if (!this.stream) this.pty?.write(data); });
    for (const final of ["h", "l"]) {
      this.screen.parser.registerCsiHandler({ prefix: "?", final }, params => {
        for (const mode of params) if (typeof mode === "number" && EXTRA_MODES.has(mode)) this.modes.set(mode, final === "h");
        return false;
      });
    }
    if (notice) this.output(`\x1b[2m${notice}\x1b[0m\r\n`);
    this.launch();
  }

  private launch() {
    const { cols, rows } = this.screen;
    const pty = this.pty = openShell(this.options.cwd, cols, rows);
    this.paused = false;
    pty.onData(data => this.output(data));
    pty.onExit(({ exitCode, signal }) => {
      this.pty = undefined;
      this.setBusy(false);
      this.exit = { code: exitCode, signal: signal || undefined };
      this.changed();
    });
  }

  private output(data: string) {
    if (this.closing) return;
    this.parsing += data.length;
    this.screen.write(data, () => {
      this.parsing -= data.length;
      this.throttle();
    });
    if (this.live) this.queue += data;
    this.throttle();
    this.check();
    void this.flush();
  }

  /** 来不及处理时停止读取，程序会在写满终端缓冲后自己停下。 */
  private throttle() {
    const waiting = this.parsing + this.queue.length;
    if (!this.paused && waiting > HIGH_WATER) this.pty?.pause();
    else if (this.paused && waiting < LOW_WATER) this.pty?.resume();
    else return;
    this.paused = !this.paused;
  }

  private changed() {
    this.stateChanged = true;
    void this.flush();
  }

  private state(): State {
    return { type: "state", terminalId: this.id, title: this.title || this.program, busy: this.busy, exit: this.exit };
  }

  private next(): ToPage | undefined {
    if (this.stateChanged) {
      this.stateChanged = false;
      return this.state();
    }
    if (this.syncing || !this.queue) return;
    const data = this.queue.slice(0, CHUNK);
    this.queue = this.queue.slice(CHUNK);
    return { type: "data", data };
  }

  /** 逐条发送，等网页收下再发下一条。等待期间的输出合并到一起。 */
  private async flush() {
    if (this.flushing) return;
    this.flushing = true;
    for (let message; this.stream && (message = this.next());) {
      const { stream } = this;
      let stalled = false;
      // 窗口被遮住时网页会被系统放慢，不能因此卡住用户的程序。
      const timer = setTimeout(() => {
        stalled = true;
        if (this.stream === stream) this.drop();
      }, this.options.stallMs ?? 1000);
      try {
        await this.push(stream, message);
      } catch {
        // 面板已经关闭，随后会收到通知。
        if (this.stream === stream) this.detach();
      }
      clearTimeout(timer);
      if (stalled && this.stream === stream) this.sync();
      this.throttle();
    }
    this.flushing = false;
  }

  private drop() {
    this.live = false;
    this.syncing = undefined;
    this.queue = "";
    this.throttle();
  }

  /** 等已有输出处理完，把整个屏幕排在之后的输出前面。 */
  private sync() {
    this.drop();
    this.live = true;
    const token = this.syncing = {};
    this.screen.write("", () => {
      if (this.syncing !== token) return;
      this.syncing = undefined;
      const modes = [...this.modes].map(([mode, on]) => `\x1b[?${mode}${on ? "h" : "l"}`).join("");
      this.queue = "\x1bc" + this.serializer.serialize() + modes + this.queue;
      void this.flush();
    });
  }

  attach(stream: string, cols: number, rows: number) {
    this.stream = stream;
    this.resize(cols, rows);
    this.sync();
    this.check();
    this.changed();
  }

  detach() {
    this.stream = undefined;
    this.drop();
  }

  input(data: string) {
    this.pty?.write(data);
    this.check();
  }

  resize(cols: number, rows: number) {
    if (cols === this.screen.cols && rows === this.screen.rows) return;
    this.screen.resize(cols, rows);
    this.pty?.resize(cols, rows);
  }

  clear() {
    this.screen.clear();
  }

  restart(cols: number, rows: number) {
    if (this.pty) return;
    this.resize(cols, rows);
    this.exit = undefined;
    this.title = this.program = "";
    this.modes.clear();
    this.output("\x1bc");
    this.launch();
    this.changed();
  }

  private setBusy(busy: boolean) {
    if (busy === this.busy) return;
    this.busy = busy;
    if (!this.closing) this.options.onBusy();
  }

  /** 输入输出之后看一次前台程序。有程序在跑时每 3 秒再看一次，它不出声就退出也能解除忙碌。 */
  private check() {
    if (!this.pty || this.closing || this.checking) return;
    this.checking = setTimeout(async () => {
      const { pty } = this;
      const busy = !!pty && await foreground(pty.pid) !== pty.pid;
      this.checking = undefined;
      if (this.pty !== pty || this.closing) return;
      clearTimeout(this.watching);
      if (busy) this.watching = setTimeout(() => this.check(), 3000);
      const program = busy ? pty!.process : "";
      if (busy === this.busy && program === this.program) return;
      this.setBusy(busy);
      this.program = program;
      this.changed();
    }, 300);
  }

  close() {
    return this.closing ??= this.end();
  }

  private async end() {
    this.detach();
    clearTimeout(this.checking);
    clearTimeout(this.watching);
    const { pty } = this;
    if (pty) {
      // 有输出没读完时，程序退出会卡在关闭终端这一步。
      pty.resume();
      if (process.platform === "win32") pty.kill();
      else await hangUp(pty.pid);
    }
    this.screen.dispose();
  }
}
