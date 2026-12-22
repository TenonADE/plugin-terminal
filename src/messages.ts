// 面板网页和插件进程之间的消息。

export type FromPage =
  | { type: "start" | "resize" | "restart"; cols: number; rows: number }
  | { type: "input"; data: string }
  | { type: "clear" };

export interface State {
  type: "state";
  terminalId: string;
  /** 空字符串表示没有特别的标题。 */
  title: string;
  /** 有前台程序在运行，关闭前要确认。 */
  busy: boolean;
  exit?: { code: number; signal?: number };
}

export type ToPage = State | { type: "data"; data: string };
