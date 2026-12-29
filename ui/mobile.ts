import type { PanelEnvironment, PanelToPage } from "@tenonade/protocol/panel";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import type { FromPage, State, ToPage } from "../src/messages.ts";
import { chunks, ControlKey, isReply, keys, pasted } from "./mobile-input.ts";
import { mobileWords, words } from "./text.ts";
import { terminalTheme } from "./theme.ts";

type Init = { type: "init"; environment: PanelEnvironment; cwd: string };
type Incoming = Init | PanelToPage | { type: "back" };
declare global {
  interface Window {
    TenonPanel?: { postMessage(message: string): void };
    panelReceive(message: Incoming): void;
  }
}

function post(message: object) {
  const data = JSON.stringify(message);
  if (window.TenonPanel) window.TenonPanel.postMessage(data);
  else window.parent.postMessage(data, "*");
}

let id = 0;
const send = (payload: FromPage) => post({ type: "send", id: ++id, payload });
const $ = (name: string) => document.getElementById(name)!;
const header = document.querySelector("header")!;
const screen = $("screen");
const query = $("query") as HTMLInputElement;
const ctrl = document.createElement("button");
const control = new ControlKey();
const select = document.createElement("button");
const paste = document.createElement("button");
const snapshot = document.createElement("pre");
const field = document.createElement("textarea");
const finish = document.createElement("button");
const fit = new FitAddon();
const search = new SearchAddon();
let environment: PanelEnvironment;
let term: Terminal;
let state: State | undefined;
let timeout: number;
const size = () => ({ cols: term.cols, rows: term.rows });

function render() {
  const text = words[environment.locale];
  const mobile = mobileWords[environment.locale];
  for (const name of ["find", "clear", "previous", "next", "done"] as const) {
    $(name).setAttribute("aria-label", text[name]);
  }
  $("keys").querySelectorAll("button").forEach((button, i) => {
    if (i >= 3) button.setAttribute("aria-label", mobile.directions[i - 3]);
  });
  term.textarea!.setAttribute("aria-label", text.input);
  query.placeholder = text.query;
  field.placeholder = mobile.hint;
  select.textContent = snapshot.hidden ? mobile.select : mobile.done;
  paste.textContent = mobile.paste;
  finish.textContent = mobile.done;
  $("restart").textContent = text.restart;
  const exit = state?.exit;
  $("ended").hidden = !exit;
  if (exit) $("reason").textContent = `${text.exited} · ${exit.signal ? text.signal(exit.signal) : text.code(exit.code)}`;
  $("keys").hidden = !!exit || !snapshot.hidden || !$("search").hidden || !field.hidden;
}

function apply(env: PanelEnvironment) {
  environment = env;
  const root = document.documentElement;
  root.lang = env.locale;
  root.style.colorScheme = env.appearance;
  for (const [key, value] of Object.entries(env.theme)) root.style.setProperty(key, value);
  const { theme } = env;
  // 手机 token 是 rgba，桌面选区使用的十六进制后缀不适用。
  term.options = {
    fontFamily: theme["--tn-font-mono"], fontSize: parseFloat(theme["--tn-type-code"]),
    lineHeight: Number(theme["--tn-type-code-line"]),
    theme: {
      ...terminalTheme(env), selectionBackground: theme["--tn-surface-selected"],
      scrollbarSliderBackground: theme["--tn-border-strong"],
    },
  };
  render();
}

function restart() {
  send({ type: "restart", ...size() });
  term.focus();
}

function input(data: string) {
  if (!state || !data) return;
  if (state.exit) {
    if (data === "\r") restart();
    return;
  }
  data = control.apply(data);
  ctrl.setAttribute("aria-pressed", "false");
  term.scrollToBottom();
  for (const part of chunks(data)) send({ type: "input", data: part });
}

function keyboard() {
  const area = term.textarea!;
  area.autocapitalize = "off";
  area.setAttribute("autocorrect", "off");
  area.spellcheck = false;
  // 空输入框上部分软键盘不会发退格事件。占位符不进入终端。
  const reset = () => { area.value = " "; };
  area.addEventListener("focus", () => {
    reset();
    document.body.classList.add("typing");
  });
  area.addEventListener("blur", () => document.body.classList.remove("typing"));

  // 软键盘不能只靠 onData，按键、输入法和粘贴在下面单独处理。
  // 面板打开时由网页应答程序的查询，不应答的话 fzf、Codex 这类程序会一直等。
  // Shift+F3 和光标应答长得一样，onKey 已经发过的不再发。
  let typed = "";
  term.onData(data => {
    if (state && !state.exit && data !== typed && isReply(data)) send({ type: "input", data });
    typed = "";
  });
  term.attachCustomKeyEventHandler(event => !event.isComposing && event.keyCode !== 229);
  term.onKey(({ domEvent, key }) => {
    typed = key;
    domEvent.preventDefault();
    if (domEvent.isTrusted) input(key);
    reset();
  });
  let composing = false;
  area.addEventListener("compositionstart", () => { composing = true; });
  area.addEventListener("compositionend", event => {
    composing = false;
    if (event.isTrusted) input(event.data);
    reset();
  });
  screen.addEventListener("input", event => {
    if (!(event instanceof InputEvent) || !event.isTrusted || composing || event.isComposing) return;
    switch (event.inputType) {
      case "deleteContentBackward": input("\x7f"); break;
      case "insertParagraph": case "insertLineBreak": input("\r"); break;
      case "insertReplacementText": case "insertText": input(event.data ?? ""); break;
    }
    reset();
  }, true);
  document.addEventListener("paste", event => {
    if (!event.isTrusted || (event.target !== field && event.target !== area)) return;
    event.preventDefault();
    event.stopPropagation();
    const data = event.clipboardData?.getData("text/plain");
    if (data) input(pasted(data, term.modes.bracketedPasteMode));
    closeTools();
    term.focus();
  }, true);

  for (const [label, key] of Object.entries(keys)) {
    const button = key ? document.createElement("button") : ctrl;
    button.textContent = label;
    button.onmousedown = event => event.preventDefault();
    button.onclick = event => {
      if (!event.isTrusted) return;
      term.focus();
      if (button === ctrl) {
        control.pressed = !control.pressed;
        ctrl.setAttribute("aria-pressed", String(control.pressed));
      } else input(term.modes.applicationCursorKeysMode ? key.replace("\x1b[", "\x1bO") : key);
    };
    $("keys").append(button);
  }
  ctrl.setAttribute("aria-pressed", "false");
}

function touchScroll() {
  let y = 0;
  screen.addEventListener("touchstart", event => {
    event.stopPropagation();
    y = event.touches[0].clientY;
  }, { capture: true, passive: true });
  screen.addEventListener("touchmove", event => {
    // 保留单击的鼠标事件供 xterm 处理网址和焦点，拖动时禁止合成点击。
    event.preventDefault();
    event.stopPropagation();
    const height = screen.querySelector(".xterm-screen")!.clientHeight / term.rows;
    const rows = Math.trunc((y - event.touches[0].clientY) / height);
    if (rows) {
      term.scrollLines(rows);
      y -= rows * height;
    }
  }, { capture: true, passive: false });
}

function closeTools() {
  snapshot.hidden = $("search").hidden = field.hidden = finish.hidden = true;
  snapshot.textContent = field.value = "";
  header.hidden = false;
  search.clearDecorations();
  render();
}

function tools() {
  $("find").before(select, paste);
  screen.after(snapshot);
  const pasteBar = document.createElement("header");
  header.after(pasteBar);
  pasteBar.append(field, finish);
  field.hidden = finish.hidden = snapshot.hidden = true;
  finish.onclick = closeTools;
  paste.onclick = () => {
    closeTools();
    header.hidden = true;
    field.hidden = finish.hidden = false;
    field.focus();
    render();
  };
  // xterm 的选区依赖鼠标。选字时给系统一份纯文本，输出仍在下面继续更新。
  select.onclick = () => {
    if (!snapshot.hidden) return closeTools();
    term.blur();
    const buffer = term.buffer.active;
    let text = "";
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i)!;
      if (i && !line.isWrapped) text += "\n";
      text += line.translateToString(!buffer.getLine(i + 1)?.isWrapped);
    }
    snapshot.textContent = text;
    snapshot.hidden = false;
    render();
    snapshot.scrollTop = buffer.viewportY * parseFloat(getComputedStyle(snapshot).lineHeight);
  };
  const find = (incremental = false, previous = false) => {
    const theme = environment.theme;
    const match = theme["--tn-surface-selected"];
    const active = theme["--tn-surface-mine"];
    const options = { incremental, decorations: {
      matchBackground: match, matchOverviewRuler: match, activeMatchBackground: active,
      activeMatchBorder: theme["--tn-accent-link"], activeMatchColorOverviewRuler: theme["--tn-accent-default"],
    } };
    if (previous) search.findPrevious(query.value, options);
    else search.findNext(query.value, options);
  };
  const openSearch = () => {
    closeTools();
    header.hidden = true;
    $("search").hidden = false;
    render();
    query.focus();
    query.select();
    if (query.value) find(true);
  };
  search.onDidChangeResults(({ resultIndex, resultCount }) => {
    $("matches").textContent = !query.value ? "" : resultCount ? `${resultIndex + 1}/${resultCount}` : words[environment.locale].none;
  });
  query.oninput = () => find(true);
  $("search").onsubmit = event => event.preventDefault();
  $("previous").onclick = () => find(false, true);
  $("next").onclick = () => find();
  $("done").onclick = closeTools;
  $("find").onclick = openSearch;
  window.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.metaKey && event.key === "f") openSearch();
    else if (event.key === "Escape" && !$("search").hidden) closeTools();
    else if (event.key === "Enter" && event.target === query) find(false, event.shiftKey);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  $("restart").onclick = restart;
  $("clear").onclick = () => {
    if (term.buffer.active.type === "alternate") return;
    closeTools();
    term.clear();
    send({ type: "clear" });
  };
}

function install({ cwd, environment }: Init) {
  $("cwd").textContent = `\u2066${cwd}\u2069`;
  $("cwd").title = cwd;
  term = new Terminal({ allowProposedApi: true, scrollback: 5000, minimumContrastRatio: 4.5 });
  // 屏蔽剪贴板、隐藏链接和改色。只识别画面里可见的 http(s) 地址。
  for (const code of [1, 4, 8, 10, 11, 12, 52, 104, 110, 111, 112]) term.parser.registerOscHandler(code, () => true);
  term.loadAddon(new WebLinksAddon((event, url) => {
    if (event.isTrusted && event.button === 0) post({ type: "url", url });
  }));
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  term.loadAddon(fit);
  term.loadAddon(search);
  term.open(screen);
  keyboard();
  touchScroll();
  tools();
  apply(environment);
  fit.fit();
  post({ type: "ready" });
  send({ type: "start", ...size() });
  timeout = window.setTimeout(() => post({ type: "failed" }), 30_000);
  term.onResize(({ cols, rows }) => send({ type: "resize", cols, rows }));
  // 有的 WebView 只缩小可视区域，Flutter 调整容器时则以较小的高度为准。
  const viewport = window.visualViewport;
  if (viewport) {
    const resize = () => { document.body.style.height = Math.min(innerHeight, viewport.height) + "px"; };
    viewport.addEventListener("resize", resize);
    window.addEventListener("resize", resize);
    resize();
  }
  let resizing = 0;
  new ResizeObserver(() => {
    clearTimeout(resizing);
    resizing = window.setTimeout(() => {
      fit.fit();
      if ($("search").hidden && snapshot.hidden) term.scrollToBottom();
    }, 60);
  }).observe(screen);
}

window.panelReceive = message => {
  switch (message.type) {
    case "init":
      if (!term) {
        try { install(message); } catch { post({ type: "failed" }); }
      }
      break;
    case "environment":
      apply(message.environment);
      fit.fit();
      break;
    case "sent":
      if (message.error) post({ type: "failed" });
      break;
    case "back":
      if (!snapshot.hidden || !field.hidden || !$("search").hidden) closeTools();
      else post({ type: "close" });
      break;
    case "message": {
      const payload = message.payload as object as ToPage;
      if (payload.type === "data") term.write(payload.data, () => post({ type: "received" }));
      else if (payload.type === "state") {
        clearTimeout(timeout);
        state = payload;
        render();
        post({ type: "received" });
      }
      break;
    }
  }
};
if (window.parent !== window) window.addEventListener("message", event => {
  if (event.source === window.parent && typeof event.data === "string") window.panelReceive(JSON.parse(event.data));
});
// WebRTC 不受 connect-src 限制。
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
  Object.defineProperty(window, name, { value: undefined });
}
post({ type: "loaded" });
