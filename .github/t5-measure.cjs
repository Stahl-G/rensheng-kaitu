const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, "t5-"));
const file = "packages/desktop/test/first-use-privacy.test.ts";
const setup = "test/isolate-home.ts";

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
  ['mkdirSync(home, { recursive: true });', null, 'stamp("configure.begin");'],
  ['stage = "configuration.saved";', 'stamp(stage);'],
  ['stage = "original.saved";', 'stamp(stage);'],
  ['const result = (await productRequest(', null, 'stamp("organize.begin");'],
  ['stage = "draft.received";', 'stamp(stage);'],
  ['await ask?.close();', 'stamp("ask.closed");', 'stamp("cleanup.begin");'],
  ['rmSync(root, { recursive: true, force: true });', 'stamp("cleanup.end");'],
];

const versions = { before: "9b24f4105b0211168cd4a735609a0c3cc46ed800", after: "e3993258444a73f48785028c75e48f746acf00f8" };
const files = [file, setup, "packages/desktop/sdk-runtime.mjs"];
const read = (revision, file) => {
  const git = spawnSync("git", ["show", revision + ":" + file], {encoding: "utf8"});
  if (git.status !== 0) throw Error(git.stderr);
  return git.stdout;
};
const originalFiles = files.map(file => fs.readFileSync(file));
const variants = Object.fromEntries(Object.entries(versions).map(([key, revision]) =>
  [key, files.map(file => read(revision, file))]));
const rows = [];
const expectedHash = "9b271dbfaa1dc28825ea587586ccc7954828ee8fc30e5ab0a2d7bf1ca22c006f";
const isolated = path.join(dir, "home");
fs.mkdirSync(isolated);
const launchEnv = {
  ...process.env, HOME: isolated, ...(process.platform === "win32" ? {
    USERPROFILE: isolated, APPDATA: path.join(isolated,"roaming"), LOCALAPPDATA: path.join(isolated,"local")
  } : {}),
  NODE_COMPILE_CACHE: path.join(dir, "runner-compile-cache"),
  FORCE_COLOR: "0",
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  NODE_OPTIONS: '--require "' + probe.replaceAll("\\", "/") + '"'
};
function run(kind, round, largeWorkspace) {
  const sources = variants[kind];
  let test = sources[0];
  for (const [line, after, before] of stamps) {
    if (!test.includes(line)) throw new Error("Missing probe point: " + line);
    test = test.replace(line, [before, line, after].filter(Boolean).join("\n"));
  }
  if (largeWorkspace) {
    test = test.replace("type OnboardingMatter, initWorkspace", "type OnboardingMatter, Workspace, initWorkspace");
    test = test.replace('await initWorkspace(join(root, "workspace"))', 'new Workspace(process.env.T5_LARGE_WORKSPACE!, { deferOverview: true })');
  }

  if (largeWorkspace) {
  test = test.replace('import { productRequest } from "../../cli/src/ui/product.js";',
    'import { startUi } from "../../cli/src/ui/server.js";');
  test = test.replace(
    '  let ask: ReturnType<typeof createAskService> | undefined;',
    `  let ask: ReturnType<typeof createAskService> | undefined;
  let ui: Awaited<ReturnType<typeof startUi>> | undefined;
  const localFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.hostname !== "127.0.0.1" || url.protocol !== "http:") {
      return Promise.reject(new Error("Synthetic benchmark allows loopback only"));
    }
    return localFetch(input, { ...init, redirect: "error" });
  };
  const call = async (method: string, args: unknown[]) => {
    if (!ui) throw new Error("Local UI must be listening");
    const res = await fetch(ui.url + "/api/product/" + method, {
      method: "POST",
      headers: { Origin: ui.url, "X-Kaitu": "1", "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    expect(res.ok).toBe(true);
    return res.json();
  };`
  );
  test = test.replace('    const credential = ', `    stamp("ui.start");
    ui = await startUi(ws, { port: 0, open: false, ask });
    stamp("ui.listening");
    const credential = `);
  test = test.replace('productRequest(ws, "onboardingMatterSave", [original], ask)', 'call("onboardingMatterSave", [original])');
  test = test.replace(/productRequest\(\s*ws,\s*"onboardingMatterOrganize",\s*\[row.source, "zh-CN"\],\s*ask,\s*\)/,
    'call("onboardingMatterOrganize", [row.source, "zh-CN"])');
  if (test.includes("productRequest(")) throw new Error("Direct product call remains");
  test = test.replace('await ask?.close();', 'try { if (ui) await ui.close(); else await ask?.close(); } finally { globalThis.fetch = localFetch; }');
  }
  fs.writeFileSync(file, test);
  fs.writeFileSync(setup, sources[1].replace("afterAll(() => {", 'afterAll(() => {\nconsole.log("T5 home begin", Date.now());').replace(/\n\}\);\s*$/, '\nconsole.log("T5 home end", Date.now());\n});\n'));
  fs.writeFileSync(files[2], sources[2]);
  const report = path.join(dir, "report.json");
  fs.rmSync(report, {force:true});
  const wall = performance.now();
  const child = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", file,
    "--reporter=verbose", "--reporter=json", "--outputFile.json="+report, "--silent=false"], {
    env: {...launchEnv, T5_LARGE_WORKSPACE: largeWorkspace ?? ""}, encoding:"utf8", maxBuffer: 4*1024*1024
  });
  if (child.error) throw child.error;
  const clean = child.stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const times = Object.fromEntries([...clean.matchAll(/T5 stage (\S+) (\d+)/g)].map(match=>[match[1],Number(match[2])]));
  const home = Object.fromEntries([...clean.matchAll(/T5 home (\S+) (\d+)/g)].map(match=>[match[1],Number(match[2])]));
  const children = [...clean.matchAll(/T5 child (\S+) exit (\d+) ([\d.]+) (\S+)/g)]
    .map(match => ({name:match[1],end:Number(match[2]),ms:Number(match[3]),exit:match[4]}));
  const sdk = Number(clean.match(/T5 child kaitu-sdk-\S+-text\.patch\.json start (\d+)/)?.[1]);
  const delta = (last, first) => Number.isFinite(last-first) ? last-first : null;
  const testResult = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report,"utf8")).testResults?.[0]?.assertionResults?.[0] : undefined;
  const row = {kind, round, fixture:largeWorkspace ? "large" : "standard",
    missingStages:!Number.isFinite(times.setup),
    status:child.status === 0 ? "pass" : testResult?.status ?? "missing", exit:child.status,
    vitest:testResult?.duration ?? delta(times["cleanup.end"], times["setup"]),
    wall:Math.round(performance.now()-wall),
    workspace:delta(times["workspace.ready"],times.setup),
    uiStartup:delta(times["ui.listening"],times["ui.start"]),
    settings:delta(times["configuration.saved"],times["configure.begin"]),
    save:delta(times["original.saved"],times["configuration.saved"]),
    organize:delta(times["draft.received"],times["organize.begin"]),
    preSdk:delta(sdk,times["organize.begin"]),
    sdkToRequest:delta(times["provider.stream.request"],sdk),
    requestToDraft:delta(times["draft.received"],times["provider.stream.request"]),
    cleanup:delta(times["cleanup.end"],times["cleanup.begin"]),
    homeCleanup:delta(home.end,home.begin), children
  };
  console.log("T5 sample", JSON.stringify(row));
  if (child.status !== 0 || row.fixture === "large") {
    process.stdout.write(child.stdout);
    process.stderr.write(child.stderr);
  }
  rows.push(row);
}
try {
  const total = Number(process.env.T5_ROUNDS ?? 10);
  for (let round=1; round<=total; round++)
    for (const kind of (round % 2 ? ["before", "after"] : ["after", "before"])) run(kind, round);
  if (process.env.T5_STANDARD_ONLY !== "1") {
    const seedBuilder = spawnSync(process.platform === "win32" ? "python" : "python3",
      [".github/t5-seed.py", dir], {env:launchEnv, encoding:"utf8"});
    process.stdout.write(seedBuilder.stdout ?? "");
    process.stderr.write(seedBuilder.stderr ?? "");
    if (seedBuilder.status !== 0) throw Error("Seed build failed", {cause:seedBuilder.error});
    const manifest = JSON.parse(fs.readFileSync(path.join(dir,"seed-manifest.json"),"utf8"));
    if (manifest.jsonl_sha256_path_nul_bytes_nul !== expectedHash) throw Error("Wrong seed hash");
    for (const kind of ["before","after"]) {
      const workspace=path.join(dir,"large-"+kind);
      fs.cpSync(path.join(dir,"seed"),workspace,{recursive:true});
      run(kind,1,workspace);
    }
  }
} finally {
  for (const [index, file] of files.entries()) fs.writeFileSync(file, originalFiles[index]);
  fs.rmSync(dir,{recursive:true,force:true});
}
for (const kind of ["before","after"]) {
  const group = rows.filter(row=>row.kind===kind && row.fixture==="standard");
  const stats = {};
  for (const field of ["vitest","workspace","settings","save","organize","preSdk","sdkToRequest","requestToDraft","cleanup","homeCleanup","wall"]) {
    const values = group.map(row=>row[field]).filter(Number.isFinite).sort((a,b)=>a-b);
    const n = values.length;
    if (n) stats[field] = {n, median:(values[Math.floor((n-1)/2)] + values[Math.floor(n/2)])/2,
      p95:values[Math.ceil(n*0.95)-1],max:values.at(-1)};
  }
  console.log("T5 summary", JSON.stringify({kind,pass:group.filter(row=>row.status==="pass").length,total:group.length,stats}));
}
if (rows.some(row => row.status !== "pass" || row.missingStages)) process.exitCode = 1;
