const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, "t5-"));
const file = "packages/desktop/test/first-use-privacy.test.ts";
const setup = "test/isolate-home.ts";
const sources = [fs.readFileSync(file, "utf8"), fs.readFileSync(setup, "utf8")];
const probe = path.join(dir, "spawn.cjs");
fs.writeFileSync(probe, `
const spawn = require("node:child_process");
const original = spawn.spawn;
spawn.spawn = function(command, args, options) {
  const label = args?.find(a => typeof a === "string" && /sdk-credentials\\.mjs$/.test(a))
    ? "credentials." + args.at(-1)
    : args?.includes("--profile") ? require("node:path").basename(args.at(-1)) : undefined;
  if (!label) return original.apply(this, arguments);
  const start = performance.now();
  const child = original.apply(this, arguments);
  console.log("T5 child", label, "start", Date.now());
  child.once("exit", code => console.log("T5 child", label, "exit", Date.now(), (performance.now()-start).toFixed(1), code));
  return child;
};
require("node:module").syncBuiltinESMExports();
`);
const stamps = [
  ["let stage = \"setup\";", 'const stamp = (s: string) => console.log("T5 stage", s, Date.now()); stamp("setup");'],
  ['stage = body.stream ? "provider.stream.request" : "provider.request";', 'stamp(stage);'],
  ['const ws = await initWorkspace(join(root, "workspace"));', 'stamp("workspace.ready");'],
  ['await ask.configure({', null, 'stamp("configure.begin");'],
  ['stage = "configuration.saved";', 'stamp(stage);'],
  ['stage = "original.saved";', 'stamp(stage);'],
  ['const result = (await productRequest(', null, 'stamp("organize.begin");'],
  ['stage = "draft.received";', 'stamp(stage);'],
  ['await ask?.close();', 'stamp("ask.closed");', 'stamp("cleanup.begin");'],
  ['rmSync(root, { recursive: true, force: true });', 'stamp("cleanup.end");'],
];
try {
  let test = sources[0];
  for (const [line, after, before] of stamps) {
    if (!test.includes(line)) throw new Error("Missing probe point: " + line);
    test = test.replace(line, [before, line, after].filter(Boolean).join("\n"));
  }
  fs.writeFileSync(file, test);
  fs.writeFileSync(setup, sources[1].replace("afterAll(() => {", 'afterAll(() => {\nconsole.log("T5 home begin", Date.now());').replace(/\n\}\);\s*$/, '\nconsole.log("T5 home end", Date.now());\n});\n'));
  for (let round = 1; round <= 3; round++) {
    const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", file, "--reporter=verbose", "--silent=false"], {
      stdio: "inherit",
      env: {...process.env, TMP: dir, TEMP: dir, TMPDIR: dir, NODE_COMPILE_CACHE: path.join(dir, "compile-cache"), NODE_OPTIONS: (process.env.NODE_OPTIONS ?? "") + ' --require "' + probe.replaceAll("\\\\", "/") + '"'},
    });
    console.log("T5 diagnostic", round, "exit", result.status);
    if (result.error) throw result.error;
  }
} finally {
  fs.writeFileSync(file, sources[0]);
  fs.writeFileSync(setup, sources[1]);
  fs.rmSync(dir, {recursive:true, force:true});
}
