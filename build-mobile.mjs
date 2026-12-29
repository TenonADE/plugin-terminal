// 手机只带 DOM 渲染器，复用桌面终端的工具栏和查找栏。
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { build, transform } from "esbuild";

const asset = "../../mobile/assets/terminal.html";
const target = ["safari15", "chrome100"];
const js = await build({
  entryPoints: ["ui/mobile.ts"], bundle: true, minify: true, write: false,
  platform: "browser", target, format: "iife", charset: "utf8", legalComments: "none",
});
const script = js.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const hash = createHash("sha256").update(script).digest("base64");
const csp = `default-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`;
const css = await readFile("node_modules/@xterm/xterm/css/xterm.css", "utf8") + await readFile("ui/mobile.css", "utf8");
const style = (await transform(css, { loader: "css", minify: true, target, charset: "utf8" })).code;
const body = (await readFile("ui/index.html", "utf8")).split("<body>")[1].split("</body>")[0].trimEnd();
const license = await readFile("node_modules/@xterm/xterm/LICENSE", "utf8");
const html = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="format-detection" content="telephone=no,email=no,address=no">
<style>${style}</style></head><body>${body}
<nav id="keys"></nav>
<script>${script}</script><!-- @xterm/xterm, addon-fit, addon-search, addon-unicode11, addon-web-links
${license}--></body></html>
`;
if (process.argv.includes("--check")) {
  if (html !== await readFile(asset, "utf8")) throw new Error("Run node build-mobile.mjs to refresh the mobile terminal");
} else await writeFile(asset, html);
