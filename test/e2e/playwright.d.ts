// ESM 入口没有单独的声明，沿用 desktop 安装的 Playwright 类型。
declare module "*/@playwright/test/index.mjs" {
  export * from "@playwright/test";
}
