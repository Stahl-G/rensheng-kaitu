import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { writeCliBundle, writeProtocolBridges } from "../package-payload.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const cli = createRequire(join(root, "packages/cli/package.json"));
const { build } = createRequire(join(root, "packages/dsh-plugin/package.json"))("esbuild");

// Keep the real host entry points and their JS dependencies. The CLI regression
// exercises these exports without copying pnpm's optional peers and development files.
async function stageHost(archive, imports) {
  const modules = join(archive, "dsh/node_modules");
  const entries = {};
  for (const specifier of imports) {
    const name = specifier.split("/").slice(0, 2).join("/");
    const pkg = realpathSync(join(root, "packages/cli/node_modules", name));
    const input = cli.resolve(specifier);
    const output = join(name, relative(pkg, input)).replace(/\.js$/, "");
    entries[output] = input;
    mkdirSync(join(modules, name), { recursive: true });
    cpSync(join(pkg, "package.json"), join(modules, name, "package.json"));
  }
  await build({
    entryPoints: entries,
    outdir: modules,
    chunkNames: "shared/[hash]",
    splitting: true,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
  });
  mkdirSync(join(modules, "shared"), { recursive: true });
  writeFileSync(join(modules, "shared/package.json"), '{"type":"module"}');
}

// Stage only the unsigned CLI and its runtime assets. Plain Node reads the unpacked
// app.asar directory in the same location where Electron resolves its host archive.
export async function stageCli(parent) {
  const payload = join(parent, "kaitu");
  const archive = join(parent, "app.asar");
  const imports = await writeCliBundle(payload);
  await stageHost(archive, imports);
  await writeProtocolBridges(payload, imports, archive, {
    extractFile: (dir, path) => readFileSync(join(dir, path)),
  });
  for (const folder of ["schemas", "templates"])
    cpSync(join(root, folder), join(payload, folder), { recursive: true });
  cpSync(join(root, "packages/core/dist/validators"), join(payload, "dist/validators"), { recursive: true });
  cpSync(join(root, "packages/core/data"), join(payload, "data"), { recursive: true });
  writeFileSync(join(payload, "package.json"), readFileSync(join(root, "packages/dsh-plugin/package.json")));
  return join(payload, "dist/cli.mjs");
}
