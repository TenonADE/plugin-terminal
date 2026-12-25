import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import type { PluginContext } from "@tenonade/protocol";
import { decodePluginRpc, type PluginRpcRequest } from "@tenonade/protocol/plugin-rpc";
import type { FromPage } from "./messages.ts";
import { closePanel, push, receive, send } from "./rpc.ts";
import { Terminal } from "./terminal.ts";

/** 断开后多久没有接回就结束。关掉的电脑、删掉的任务不会再来通知。 */
const ABANDONED_MS = 7 * 24 * 3600 * 1000;

interface Panel {
  context: PluginContext;
  /** 网页带着上次的标识回来。 */
  returning: boolean;
  terminal?: Terminal;
}

const panels = new Map<string, Panel>();
const terminals = new Map<string, Terminal>();
const abandoned = new Map<string, NodeJS.Timeout>();

function keepAlive() {
  const busy = [...terminals.values()].some(terminal => terminal.busy);
  send({ jsonrpc: "2.0", method: "keepAlive", params: { active: terminals.size > 0, busy } });
}

function close(terminal: Terminal) {
  clearTimeout(abandoned.get(terminal.id));
  terminals.delete(terminal.id);
  keepAlive();
  return terminal.close();
}

function detach(terminal: Terminal) {
  terminal.detach();
  clearTimeout(abandoned.get(terminal.id));
  abandoned.set(terminal.id, setTimeout(() => void close(terminal), ABANDONED_MS));
}

function open(streamId: string, context: PluginContext, state: unknown) {
  const id = (state as { terminalId?: string } | undefined)?.terminalId;
  let terminal = id ? terminals.get(id) : undefined;
  // 标识来自网页，只接回同一个任务和目录里的终端。
  if (terminal && (terminal.options.cwd !== context.cwd || terminal.options.sessionId !== context.sessionId)) terminal = undefined;
  if (terminal) {
    // 断线重连时，新的打开可能先于旧的断开到达。
    for (const panel of panels.values()) if (panel.terminal === terminal) panel.terminal = undefined;
    detach(terminal);
  }
  panels.set(streamId, { context, returning: !!id, terminal });
}

function start(streamId: string, panel: Panel, cols: number, rows: number) {
  const { cwd, sessionId, locale } = panel.context;
  const text = (zh: string, en: string) => locale === "zh" ? zh : en;
  if (!panel.terminal) {
    if (!existsSync(cwd!)) throw new Error(text("文件夹不存在：", "Folder not found: ") + cwd);
    const notice = panel.returning ? text("之前的终端已经结束，这是新开的。", "The previous terminal has ended. This is a new one.") : "";
    panel.terminal = new Terminal({ cwd: cwd!, sessionId, cols, rows, onBusy: keepAlive }, push, notice);
    terminals.set(panel.terminal.id, panel.terminal);
    keepAlive();
  }
  clearTimeout(abandoned.get(panel.terminal.id));
  panel.terminal.attach(streamId, cols, rows);
}

function onMessage(streamId: string, message: FromPage) {
  const panel = panels.get(streamId);
  if (!panel) return;
  try {
    switch (message.type) {
      case "start": return start(streamId, panel, message.cols, message.rows);
      case "input": return panel.terminal?.input(message.data);
      case "resize": return panel.terminal?.resize(message.cols, message.rows);
      case "clear": return panel.terminal?.clear();
      case "restart": return panel.terminal?.restart(message.cols, message.rows);
    }
  } catch (error) {
    onClose(streamId, "detached");
    closePanel(streamId, (error as Error).message).catch(() => {});
  }
}

function onClose(streamId: string, reason: "closed" | "detached") {
  const terminal = panels.get(streamId)?.terminal;
  panels.delete(streamId);
  if (!terminal) return;
  if (reason === "closed") void close(terminal);
  else detach(terminal);
}

function respond({ id, method, params }: PluginRpcRequest) {
  if (method === "panel.open") open(params.streamId, params.context, params.state);
  else if (method !== "initialize" && method !== "shutdown") {
    return send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown method: " + method } });
  }
  send({ jsonrpc: "2.0", id, result: null });
  if (method === "shutdown") void quit();
}

let quitting: Promise<void> | undefined;
/** 停用、daemon 退出或崩溃时，先结束全部终端再退出。 */
const quit = () => quitting ??= Promise.all([...terminals.values()].map(terminal => terminal.close())).then(() => process.exit());

process.on("SIGTERM", () => void quit());
// daemon 先关掉管道，再等这里清理完。
process.stdout.on("error", () => void quit());

for await (const line of createInterface({ input: process.stdin })) {
  const message = decodePluginRpc(JSON.parse(line));
  if (!("method" in message)) receive(message);
  else if ("id" in message) respond(message);
  else if (message.method === "panel.message") onMessage(message.params.streamId, message.params.payload as FromPage);
  else if (message.method === "panel.close") onClose(message.params.streamId, message.params.reason);
}
await quit();
