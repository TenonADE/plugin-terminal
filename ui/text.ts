export const words = {
  zh: {
    terminal: "终端", input: "终端输入",
    find: "查找（⌘F）", clear: "清屏", query: "查找", previous: "上一个", next: "下一个", done: "关闭查找", none: "没有结果",
    exited: "终端已退出", code: (code: number) => `退出码 ${code}`, signal: (signal: number) => `被信号 ${signal} 结束`, restart: "重新开始",
  },
  en: {
    terminal: "Terminal", input: "Terminal input",
    find: "Find (⌘F)", clear: "Clear", query: "Find", previous: "Previous", next: "Next", done: "Close find", none: "No results",
    exited: "Terminal exited", code: (code: number) => `exit code ${code}`, signal: (signal: number) => `ended by signal ${signal}`, restart: "Restart",
  },
};
