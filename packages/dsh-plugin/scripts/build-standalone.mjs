import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { clientStyles } from "./client-styles.mjs";
const pkg = fileURLToPath(new URL("..", import.meta.url));
const output = resolve(pkg, "dist/standalone");
mkdirSync(resolve(output, "assets"), { recursive: true });
const worker = await build({
  entryPoints: [resolve(pkg, "node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs")],
  bundle: true,
  format: "iife",
  minify: true,
  write: false,
});
const styles = clientStyles(worker.outputFiles[0].text);
await build({
  entryPoints: [resolve(pkg, "src/standalone/main.tsx")],
  outfile: resolve(output, "assets/product.js"),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  // 隐私说明等正文写成 Markdown 文件，按文本打包。
  loader: { ".md": "text", ".svg": "dataurl", ".png": "dataurl" },
  plugins: [styles.plugin],
});
writeFileSync(
  resolve(output, "assets/product.css"),
  `${readFileSync(resolve(pkg, "src/standalone/base.css"), "utf8")}\n${styles.css()}`,
);
copyFileSync(resolve(pkg, "src/standalone/index.html"), resolve(output, "index.html"));
copyFileSync(resolve(pkg, "src/standalone/startup.js"), resolve(output, "assets/startup.js"));
