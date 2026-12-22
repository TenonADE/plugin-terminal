import type { PanelEnvironment } from "@tenonade/protocol/panel";
import type { ITheme } from "@xterm/xterm";

const ansi: Record<PanelEnvironment["appearance"], ITheme> = {
  light: {
    black: "#23252a", red: "#c4372d", green: "#1c7d3c", yellow: "#8c6200", blue: "#2461c4", magenta: "#8d3eb3", cyan: "#0f7381", white: "#6c7078",
    brightBlack: "#70747c", brightRed: "#d24a3f", brightGreen: "#258a47", brightYellow: "#9a6d05", brightBlue: "#3a76dc", brightMagenta: "#a04fc6", brightCyan: "#19818f", brightWhite: "#4a4d54",
  },
  dark: {
    black: "#3b3c43", red: "#ee766b", green: "#6bc583", yellow: "#dfb35b", blue: "#79a8f5", magenta: "#c593e8", cyan: "#62c3cf", white: "#c8cad0",
    brightBlack: "#7d7f88", brightRed: "#fd948a", brightGreen: "#8ada9e", brightYellow: "#eeca7c", brightBlue: "#9bbffd", brightMagenta: "#d9b0f4", brightCyan: "#85dae4", brightWhite: "#f3f4f6",
  },
};

export function terminalTheme({ appearance, theme }: PanelEnvironment): ITheme {
  const text = theme["--tn-text-primary"];
  const background = theme["--tn-surface-app"];
  return {
    ...ansi[appearance], background, foreground: text, cursor: text, cursorAccent: background,
    selectionBackground: theme["--tn-accent-default"] + "40",
    scrollbarSliderBackground: theme["--tn-border-default"],
    scrollbarSliderHoverBackground: theme["--tn-border-strong"],
    scrollbarSliderActiveBackground: theme["--tn-border-strong"],
  };
}

/** 查找结果的底色，只接受 #RRGGBB。 */
export const searchColors = {
  light: { matchBackground: "#fbe7a1", activeMatchBackground: "#f5b83d" },
  dark: { matchBackground: "#5c4a1a", activeMatchBackground: "#9a7212" },
};
