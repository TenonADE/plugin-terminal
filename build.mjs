import { chmod, cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { build } from "esbuild";

const out = "package";
await rm(out, { recursive: true, force: true });
const options = { bundle: true, minify: true, metafile: true, legalComments: "none", logLevel: "info" };
const results = [await build({
  ...options, entryPoints: ["src/main.ts"], outfile: `${out}/dist/main.mjs`, platform: "node", target: "node24", format: "esm",
  // node-pty 是 CommonJS，按自身位置查找 ../prebuilds 里的原生文件。
  banner: { js: `import{createRequire}from"node:module";const require=createRequire(import.meta.url),__dirname=import.meta.dirname;` },
}), await build({
  ...options, entryPoints: ["ui/main.ts", "ui/main.css"], outdir: `${out}/ui`, platform: "browser", target: "chrome140", format: "esm",
})];
await cp("ui/index.html", `${out}/ui/index.html`);
await cp("tenon-plugin.json", `${out}/tenon-plugin.json`);
await cp("LICENSE", `${out}/LICENSE`);

const platform = `${process.platform}-${process.arch}`;
const native = `${out}/prebuilds/${platform}`;
if (process.platform === "linux") {
  // node-pty 只发布 Mac 和 Windows 的预编译文件，Linux 使用本机编译的 N-API 模块。
  await cp("node_modules/node-pty/build/Release/pty.node", `${native}/pty.node`);
} else {
  await cp(`node_modules/node-pty/prebuilds/${platform}`, native, { recursive: true });
}
if (process.platform === "win32") {
  // node-pty 在运行中按文件名启动 worker 和子进程，esbuild 不会自动带上。
  await writeFile(`${out}/dist/package.json`, '{"type":"commonjs"}');
  for (const file of ["worker/conoutSocketWorker.js", "shared/conout.js"]) {
    await cp(`node_modules/node-pty/lib/${file}`, `${out}/dist/${file}`);
  }
} else if (process.platform === "darwin") {
  await chmod(`${native}/spawn-helper`, 0o755);
}

// 列出实际打包进来的每个依赖的许可证。
const packages = new Set(results.flatMap(({ metafile }) => Object.keys(metafile.inputs))
  .map(path => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0]).filter(Boolean));
const licenseIn = async path => {
  const file = (await readdir(path)).find(file => /^licen[cs]e/i.test(file));
  return file && readFile(join(path, file), "utf8");
};
const notices = await Promise.all([...packages].sort((a, b) => basename(a).localeCompare(basename(b))).map(async path => {
  const { name, version } = JSON.parse(await readFile(join(path, "package.json"), "utf8"));
  // xterm 的部分组件不带许可证文件，它们和主包同一个仓库、同一份许可证。
  const source = (await licenseIn(path)) ?? (name.startsWith("@xterm/") && await licenseIn("node_modules/@xterm/xterm"));
  if (!source) throw new Error(`Missing license: ${name}`);
  return `${name} ${version}\n\n${source.trim()}\n`;
}));
await writeFile(`${out}/THIRD-PARTY-LICENSES`, notices.join("\n" + "-".repeat(72) + "\n\n"));
