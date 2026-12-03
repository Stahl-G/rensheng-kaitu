import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeCliBundle, writeProtocolBridges } from "../package-payload.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));

// Use the installed host packages, preserving pnpm's per-package dependency resolution.
// All directory links point to copies inside the staged host.
function stageHost(archive, names) {
  const copied = new Map();
  function linkPackage(source, link) {
    const original = realpathSync(source);
    let copy = copied.get(original);
    if (!copy) {
      copy = join(archive, "store", String(copied.size));
      copied.set(original, copy);
      cpSync(original, copy, { recursive: true, filter: (path) => basename(path) !== "node_modules" });
      const manifest = JSON.parse(readFileSync(join(copy, "package.json"), "utf8"));
      for (const name of Object.keys({
        ...manifest.dependencies,
        ...manifest.peerDependencies,
        ...manifest.optionalDependencies,
      })) {
        for (let dir = original; ; dir = dirname(dir)) {
          const installed = join(dir, "node_modules", name);
          if (existsSync(installed)) {
            linkPackage(installed, join(copy, "node_modules", name));
            break;
          }
          if (dir === dirname(dir)) break;
        }
      }
    }
    mkdirSync(dirname(link), { recursive: true });
    if (!existsSync(link)) symlinkSync(copy, link, "junction");
  }
  for (const name of names)
    linkPackage(join(root, "packages/cli/node_modules", name), join(archive, "dsh/node_modules", name));
}

// Stage only the unsigned CLI and its runtime assets. Plain Node reads the unpacked
// app.asar directory in the same location where Electron resolves its host archive.
export async function stageCli(parent) {
  const payload = join(parent, "kaitu");
  const archive = join(parent, "app.asar");
  const imports = await writeCliBundle(payload);
  const packages = new Set([...imports].map((name) => name.split("/").slice(0, 2).join("/")));
  stageHost(archive, packages);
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
