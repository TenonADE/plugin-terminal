export const keys = { Esc: "\x1b", Tab: "\t", Ctrl: "", "←": "\x1b[D", "↑": "\x1b[A", "↓": "\x1b[B", "→": "\x1b[C" };

/** 程序查询光标位置、终端类型和模式时 xterm 给出的应答，不含按键和焦点报告。 */
export const isReply = (data: string) => data[0] === "\x1b" &&
  /^(?:\[\??\d+;\d+(?:;\d+)?R|\[0n|\[[?>][\d;]*c|\[\??\d+;\d+\$y|P[01]\$r.*)$/s.test(data.slice(1));

export class ControlKey {
  pressed = false;

  apply(key: string) {
    if (!this.pressed) return key;
    this.pressed = false;
    return control(key);
  }
}

function control(key: string) {
  if ((key.startsWith("\x1b[") || key.startsWith("\x1bO")) && /^[ABCD]$/.test(key.slice(2))) return "\x1b[1;5" + key[2];
  if (key === " ") return "\0";
  if (/^[3-7]$/.test(key)) return String.fromCharCode(Number(key) + 24);
  if (key === "8" || key === "?") return "\x7f";
  if (key === "\x7f") return "\b";
  if (/^[a-z@-_]$/.test(key)) return String.fromCharCode(key.charCodeAt(0) & 31);
  return key;
}

// 和 xterm 的粘贴规则一致，包裹整个粘贴内容后再分帧。
export function pasted(text: string, bracketed: boolean) {
  const data = text.replace(/\r?\n/g, "\r");
  return bracketed ? "\x1b[200~" + data + "\x1b[201~" : data;
}

export function* chunks(data: string) {
  for (let at = 0; at < data.length;) {
    let end = at + 100_000;
    if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
    yield data.slice(at, end);
    at = end;
  }
}
