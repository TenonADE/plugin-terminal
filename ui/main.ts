import type {} from "@tenonade/protocol/panel";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import type { FromPage, State, ToPage } from "../src/messages.ts";
import { words } from "./text.ts";
import { searchColors, terminalTheme } from "./theme.ts";

const panel = window.tenonPanel;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const query = $<HTMLInputElement>("query");

// 断线时面板会整个重新打开，发送失败不用处理。
const send = (message: FromPage) => void panel.send({ ...message }).catch(() => {});
const openUrl = (_event: MouseEvent, url: string) => panel.open({ type: "url", url });
// 终端主题里的图标字体，装了才用得上。
const fontFamily = () => `${panel.environment.theme["--tn-font-mono"]}, 'MesloLGS NF', 'Symbols Nerd Font Mono'`;

const term = new Terminal({
  allowProposedApi: true, fontFamily: fontFamily(), fontSize: 12, lineHeight: 1.25, scrollback: 5000,
  theme: terminalTheme(panel.environment), minimumContrastRatio: 4.5, linkHandler: { activate: openUrl },
});
const fit = new FitAddon();
const search = new SearchAddon();
term.loadAddon(fit);
term.loadAddon(search);
term.loadAddon(new WebLinksAddon(openUrl));
term.loadAddon(new Unicode11Addon());
term.unicode.activeVersion = "11";
term.open($("screen"));
try {
  const webgl = new WebglAddon();
  // 同时打开的终端太多时，系统会收回最早的，退回普通渲染。
  webgl.onContextLoss(() => webgl.dispose());
  term.loadAddon(webgl);
} catch {
  // 没有可用的显卡加速，用普通渲染。
}

let state: State | undefined;
/** 终端开在别的电脑上时才有，标题里写明，免得在错误的电脑上运行命令。 */
let computer: string | undefined;
const size = () => ({ cols: term.cols, rows: term.rows });

function restart() {
  send({ type: "restart", ...size() });
  term.focus();
}

function rename() {
  const title = state?.title ?? "";
  panel.update({ title: computer ? `${computer} · ${title || words[panel.environment.locale].terminal}` : title });
}

function render() {
  const text = words[panel.environment.locale];
  for (const id of ["find", "clear", "previous", "next", "done"] as const) {
    $(id).title = text[id];
    $(id).ariaLabel = text[id];
  }
  term.textarea!.ariaLabel = text.input;
  query.placeholder = query.ariaLabel = text.query;
  $("restart").textContent = text.restart;
  const exit = state?.exit;
  $("ended").hidden = !exit;
  if (exit) $("reason").textContent = `${text.exited} · ${exit.signal ? text.signal(exit.signal) : text.code(exit.code)}`;
}

panel.onEnvironment(environment => {
  term.options.theme = terminalTheme(environment);
  term.options.fontFamily = fontFamily();
  render();
  // 本机的标题没有随语言变化的文字，由桌面端显示。
  if (computer) rename();
  if (!$("search").hidden) find(true);
});

panel.onMessage(payload => {
  const message = payload as unknown as ToPage;
  // 画到屏幕上才算收下，插件据此控制输出速度。
  if (message.type === "data") return new Promise(resolve => term.write(message.data, resolve));
  if (message.terminalId !== state?.terminalId) panel.update({ state: { terminalId: message.terminalId } });
  const previous = state;
  state = message;
  if (message.title !== previous?.title) rename();
  if (message.busy !== previous?.busy) panel.update({ confirmClose: message.busy });
  render();
});

term.onData(data => {
  if (state?.exit) {
    if (data === "\r") restart();
    return;
  }
  // 粘贴的内容可能很长，单条消息不能超过 1 MiB。
  for (let at = 0; at < data.length; at += 100_000) send({ type: "input", data: data.slice(at, at + 100_000) });
});
term.onResize(({ cols, rows }) => send({ type: "resize", cols, rows }));

let resizing = 0;
new ResizeObserver(() => {
  clearTimeout(resizing);
  // 拖动宽度时每变一次，shell 都会重画提示符，停下来再调整。
  resizing = window.setTimeout(() => fit.fit(), 60);
}).observe($("screen"));

function find(incremental: boolean, back = false) {
  const { matchBackground, activeMatchBackground } = searchColors[panel.environment.appearance];
  const options = { incremental, decorations: { matchBackground, activeMatchBackground, matchOverviewRuler: matchBackground, activeMatchColorOverviewRuler: activeMatchBackground } };
  if (back) search.findPrevious(query.value, options);
  else search.findNext(query.value, options);
}

function closeSearch() {
  $("search").hidden = true;
  search.clearDecorations();
  term.focus();
}

search.onDidChangeResults(({ resultIndex, resultCount }) => {
  $("matches").textContent = !query.value ? "" : resultCount ? `${resultIndex + 1}/${resultCount}` : words[panel.environment.locale].none;
});

function openSearch() {
  $("search").hidden = false;
  query.focus();
  query.select();
}

query.addEventListener("input", () => find(true));
$("search").addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (event.key === "Escape") closeSearch();
  else if (event.key === "Enter" && event.target === query) find(false, event.shiftKey);
  else return;
  event.preventDefault();
});
$("previous").addEventListener("click", () => find(false, true));
$("next").addEventListener("click", () => find(false));
$("done").addEventListener("click", closeSearch);
$("find").addEventListener("click", openSearch);
$("restart").addEventListener("click", restart);
$("clear").addEventListener("click", () => {
  term.focus();
  // 全屏程序自己管理画面。
  if (term.buffer.active.type === "alternate") return;
  term.clear();
  send({ type: "clear" });
});
window.addEventListener("keydown", event => {
  if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key !== "f") return;
  event.preventDefault();
  event.stopPropagation();
  openSearch();
}, true);

render();
const { context, state: saved } = await panel.ready;
if (context.computer && !context.computer.local) computer = context.computer.name;
// 整行从右向左排，只为在左边省略。前后的标记让路径本身保持原样。
$("cwd").textContent = `\u2066${context.cwd}\u2069`;
$("cwd").title = context.cwd!;
fit.fit();
send({ type: "start", ...size() });
// 接回时不抢走输入框的焦点。
if (!saved) term.focus();
