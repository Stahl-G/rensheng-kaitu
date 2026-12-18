import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WorkspaceTypertGenerator } from "@deepseek-ai/dsh-typert-generator";
import { build } from "esbuild";
import { clientStyles } from "./client-styles.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const pkg = resolve(root, "packages/dsh-plugin");
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
// Link each dependency to its real directory: Windows resolves pnpm's relative workspace links
// against the link path, so a single junction to node_modules would point them outside the repo.
function linkNodeModules(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = resolve(from, entry.name);
    if (entry.name.startsWith("@")) linkNodeModules(source, resolve(to, entry.name));
    else if (statSync(source).isDirectory())
      symlinkSync(realpathSync(source), resolve(to, entry.name), "junction");
  }
}
// Typert recognizes merged protocol declarations inside its workspace inventory. Give the
// published declarations a temporary workspace identity, without importing DSH source.
const analysis = realpathSync(mkdtempSync(join(tmpdir(), "kaitu-typert-")));
try {
  const analyzedPkg = resolve(analysis, "packages/dsh-plugin");
  const protocol = resolve(analysis, "packages/protocol");
  mkdirSync(analyzedPkg, { recursive: true });
  cpSync(resolve(pkg, "src"), resolve(analyzedPkg, "src"), { recursive: true });
  cpSync(resolve(pkg, "package.json"), resolve(analyzedPkg, "package.json"));
  mkdirSync(resolve(analyzedPkg, "lib"));
  writeFileSync(resolve(analyzedPkg, "lib/typert.host.d.ts"), "export declare const TYPERT: unknown;\n");
  linkNodeModules(resolve(pkg, "node_modules"), resolve(analyzedPkg, "node_modules"));
  cpSync(resolve(pkg, "node_modules/@deepseek-ai/dsh-typert-protocol/lib/types"), resolve(protocol, "src"), {
    recursive: true,
  });
  writeFileSync(
    resolve(protocol, "package.json"),
    JSON.stringify({ name: "@deepseek-ai/dsh-typert-protocol", exports: { ".": "./src/index.d.ts" } }),
  );
  linkNodeModules(resolve(pkg, "node_modules"), resolve(protocol, "node_modules"));
  const registry = resolve(analysis, "packages/registry");
  cpSync(resolve(pkg, "node_modules/@deepseek-ai/dsh-typert-registry/lib/types"), resolve(registry, "src"), {
    recursive: true,
  });
  writeFileSync(
    resolve(registry, "package.json"),
    JSON.stringify({ name: "@deepseek-ai/dsh-typert-registry", exports: { ".": "./src/index.d.ts" } }),
  );
  linkNodeModules(resolve(pkg, "node_modules"), resolve(registry, "node_modules"));
  const options = JSON.parse(readFileSync(resolve(root, "tsconfig.base.json"), "utf8"));
  options.compilerOptions.types = ["node"];
  options.compilerOptions.paths = {
    "@deepseek-ai/dsh-typert-protocol": [resolve(protocol, "src/index.d.ts")],
    "@deepseek-ai/dsh-typert-registry": [resolve(registry, "src/index.d.ts")],
  };
  const projects = [analyzedPkg, protocol, registry];
  const scheduleRequire = createRequire(
    realpathSync(resolve(pkg, "node_modules/@deepseek-ai/dsh-schedule/package.json")),
  );
  for (const [name, exportsMap, files] of [
    [
      "llm",
      { ".": "./src/index.d.ts", "./types": "./src/types.d.ts" },
      [
        "types.d.ts",
        "brand.d.ts",
        "message.d.ts",
        "request-images.d.ts",
        "assistant-stream.d.ts",
        "call-config.d.ts",
      ],
    ],
    ["session", { "./types": "./src/types.d.ts" }, ["types.d.ts", "surface.d.ts"]],
    ["workspace", { "./types": "./src/types.d.ts" }, ["types.d.ts"]],
    ["schedule", { "./client": "./src/types.d.ts" }, ["types.d.ts"]],
  ]) {
    const packageName = `@deepseek-ai/dsh-${name}`;
    const source = dirname(scheduleRequire.resolve(`${packageName}/package.json`));
    const directory = resolve(analysis, `packages/${name}`);
    mkdirSync(resolve(directory, "src"), { recursive: true });
    for (const file of files) cpSync(resolve(source, "lib/types", file), resolve(directory, "src", file));
    if (name === "llm") {
      writeFileSync(
        resolve(directory, "src/index.d.ts"),
        [
          'export type * from "./types.ts";',
          'export type * from "./brand.ts";',
          'export type * from "./message.ts";',
          'export type * from "./assistant-stream.ts";',
          'export type * from "./call-config.ts";',
        ].join("\n"),
      );
    }
    writeFileSync(
      resolve(directory, "package.json"),
      JSON.stringify({ name: packageName, exports: exportsMap }),
    );
    linkNodeModules(resolve(source, "../.."), resolve(directory, "node_modules"));
    if (name === "llm") {
      const llmRequire = createRequire(resolve(source, "package.json"));
      const dshModules = resolve(directory, "node_modules/@deepseek-ai");
      mkdirSync(dshModules, { recursive: true });
      for (const peer of ["@deepseek-ai/dsh-attachment", "@deepseek-ai/dsh-package-manifest"]) {
        const peerTarget = resolve(dshModules, peer.split("/")[1]);
        if (!existsSync(peerTarget))
          symlinkSync(
            realpathSync(dirname(llmRequire.resolve(`${peer}/package.json`))),
            peerTarget,
            "junction",
          );
      }
    }
    for (const [subpath, target] of Object.entries(exportsMap)) {
      const key = subpath === "." ? packageName : `${packageName}/${subpath.slice(2)}`;
      options.compilerOptions.paths[key] = [resolve(directory, target)];
    }
    projects.push(directory);
  }
  writeFileSync(resolve(analysis, "tsconfig.base.json"), JSON.stringify(options));
  symlinkSync(resolve(root, "node_modules"), resolve(analysis, "node_modules"), "junction");
  for (const dir of projects) {
    writeFileSync(
      resolve(dir, "tsconfig.json"),
      JSON.stringify({
        extends: "../../tsconfig.base.json",
        include: ["src/**/*.ts"],
        exclude: ["src/client"],
      }),
    );
  }
  writeFileSync(
    resolve(analysis, "tsconfig.host.json"),
    JSON.stringify({
      extends: "./tsconfig.base.json",
      files: [],
      references: projects.map((path) => ({ path })),
    }),
  );
  const generator = new WorkspaceTypertGenerator(analysis);
  for (const artifact of generator.generate(["@kaitu/dsh-plugin"], ["host"])) {
    const base = resolve(pkg, "lib");
    mkdirSync(base, { recursive: true });
    writeFileSync(resolve(base, "typert.host.js"), artifact.js);
    writeFileSync(resolve(base, "typert.host.d.ts"), artifact.dts);
    if (artifact.remote) {
      writeFileSync(resolve(base, "typert.remote-client.js"), artifact.remote.js);
      writeFileSync(resolve(base, "typert.remote-client.d.ts"), artifact.remote.dts);
      writeFileSync(resolve(base, "typert.remote-client.d.ts.map"), artifact.remote.dtsMap);
    }
  }
} finally {
  rmSync(analysis, { recursive: true, force: true });
}
execFileSync(process.execPath, [tsc, "-p", "tsconfig.json"], { cwd: pkg, stdio: "inherit" });
execFileSync(process.execPath, [tsc, "-p", "tsconfig.client.json"], { cwd: pkg, stdio: "inherit" });
await build({
  entryPoints: [resolve(pkg, "src/index.ts")],
  outfile: resolve(pkg, "dist/index.js"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  packages: "external",
});
await build({
  entryPoints: [resolve(pkg, "src/service.ts")],
  outfile: resolve(pkg, "dist/service.js"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  packages: "external",
});
const worker = await build({
  entryPoints: [resolve(pkg, "node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs")],
  bundle: true,
  format: "iife",
  minify: true,
  write: false,
});
const styles = clientStyles(worker.outputFiles[0].text);
// DSH serves the same client.js under its workspace name or its packaged name.
// Each rc.4 combo script lists its package-relative client paths in the query.
const registerClient = `{
  const script = document.currentScript;
  const paths = script ? new URL(script.src).search.slice(2).split("&", 1)[0].split(",") : [];
  const id = paths.includes("kaitu-dsh/client.js") ? "kaitu-dsh" : "@kaitu/dsh-plugin";
  window.__ModuleLoader__.load({id, factory:(require)=>{var module={exports:{}};var exports=module.exports;`;
await build({
  entryPoints: [resolve(pkg, "src/client/index.tsx")],
  outfile: resolve(pkg, "dist/client.js"),
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "cjs",
  jsx: "automatic",
  // 隐私说明等正文写成 Markdown 文件，按文本打包。
  loader: { ".md": "text", ".svg": "dataurl", ".png": "dataurl" },
  external: ["react", "react/*", "@deepseek-ai/cordis", "@deepseek-ai/dsh-client-ui-primitives"],
  plugins: [styles.plugin],
  banner: {
    js: registerClient,
  },
  footer: { js: "return module.exports;}, __KAITU_META__});}" },
  write: false,
}).then((result) => {
  // Styles are declared via meta().stylesheets so DSH 0.3 DocumentStyles manages mount/scope/teardown.
  const meta = `meta:()=>({stylesheets:{"dist/client.css":{text:()=>${JSON.stringify(styles.css())}}}})`;
  writeFileSync(resolve(pkg, "dist/client.js"), result.outputFiles[0].text.replace("__KAITU_META__", meta));
});

await import("./build-standalone.mjs");
