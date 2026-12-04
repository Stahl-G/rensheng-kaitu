const began = performance.timeOrigin + performance.now();
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const mod = require("node:module");
const { fileURLToPath } = require("node:url");

const marks = {nodeOrigin:performance.timeOrigin, preload:began};
const io = {};
const workspaceItems = new Set();
let idleRss;
let phase = "boot";
const now = () => performance.timeOrigin + performance.now();
const mark = (key) => { marks[key] ??= now(); };
const measure = (key, fn) => {
  mark(key+".begin");
  try { return fn(); } finally { mark(key+".end"); }
};
const measureAsync = async (key, fn) => {
  mark(key+".begin");
  try { return await fn(); } finally { mark(key+".end"); }
};
globalThis.__t6 = {
  mark, measure, measureAsync,
  loaderReady() { mark("loader.ready"); phase = "initialize"; },
  initialized() {
    mark("initialize.child.end");
    phase = "idle";
    if (process.env.T6_PREWARM==="yes") setTimeout(()=>{
      if (phase==="idle") idleRss=process.memoryUsage.rss();
    },250).unref();
  },
  prompt() { mark("prompt.child"); phase="prompt"; },
  workspace() { mark("tools.workspaceOpened"); },
};
const normalize = (v) => {
  if (v instanceof URL && v.protocol==="file:") v=fileURLToPath(v);
  if (Buffer.isBuffer(v)) v=v.toString();
  if (typeof v!=="string") return "";
  const abs=path.resolve(v);
  return process.platform==="win32"?abs.toLowerCase():abs;
};
const workspace = normalize(process.env.KAITU_DIR);
const app = normalize(process.env.DSH_HOME);
const patch = normalize(process.argv[process.argv.indexOf("--patch")+1]);
const inside = (file,root) => file===root || file.startsWith(root+path.sep);
function count(method,value) {
  const file=normalize(value);
  if (!file) return;
  const isWorkspace=inside(file,workspace);
  let kind;
  if (isWorkspace) kind="workspace";
  else if (file===patch || /(?:^|[/\\])(?:cordis(?:\.patch)?\.ya?ml|dsh\.profile(?:\.ya?ml)?|profile\.ya?ml)$/i.test(file) ||
      (inside(file,app) && file.includes(path.sep+"profiles"+path.sep) && /\.ya?ml$/i.test(file))) kind="config";
  else return;
  const key=[phase,kind,method].join(".");
  io[key] = (io[key]??0)+1;
  if (isWorkspace && workspaceItems.size<10000) workspaceItems.add(file);
}
for (const [api, methods] of [
  [fs,["readFile","readFileSync","readdir","readdirSync","stat","statSync","lstat","lstatSync","open","openSync","opendir","opendirSync","access","accessSync","existsSync"]],
  [fsp,["readFile","readdir","stat","lstat","open","opendir","access"]],
]) {
  for (const method of methods) {
    const original=api[method];
    api[method]=function (...args) {
      count(method,args[0]);
      return original.apply(this,args);
    };
  }
}
mod.syncBuiltinESMExports();

const wire = "globalThis.__t6";
const start = (key) => wire+'.mark('+JSON.stringify(key)+');';
const bracket = (body,begin,end) => {
  const newline=body.startsWith("#!")?body.indexOf("\n")+1:0;
  return body.slice(0,newline)+start(begin)+"\n"+body.slice(newline)+"\n"+start(end)+"\n";
};
const substitute = (src, token, replacement) => {
  if (!src.includes(token)) throw Error("Missing T6 source marker: "+token);
  return src.replace(token,replacement);
};
mod.registerHooks({load(url,context,nextLoad) {
  if (!url.startsWith("file:")) return nextLoad(url,context);
  const file=fileURLToPath(url).replaceAll("\\","/");
  let id;
  if (file.endsWith("/@deepseek-ai/dsh/lib/bin.js")) id="entry";
  else if (/\/@deepseek-ai\/dsh\/lib\/bin-[^/]+\.js$/.test(file)) id="host";
  else if (/\/@deepseek-ai\/dsh\/lib\/profile-boot-[^/]+\.js$/.test(file)) id="profileHost";
  else if (file.endsWith("/dist/engine/sdk-plugin.mjs")) id="tools";
  else if (file.endsWith("/dist/engine/sdk-host.mjs")) id="kaituHost";
  else if (file.endsWith("/dist/engine/sdk-rpc.mjs")) id="rpc";
  if (!id) return nextLoad(url,context);
  mark(id+".load");
  const loaded=nextLoad(url,context);
  let src=loaded.source.toString();
  mark(id+".read.end");
  if (id==="profileHost") {
    src=substitute(src,
      "const composed = await composeProfile(options.profile, options.patchFiles, options.fromDefaultProfile, options.resolvedProfile);",
      'const composed = await '+wire+'.measureAsync("compose",()=>composeProfile(options.profile, options.patchFiles, options.fromDefaultProfile, options.resolvedProfile));');
    src=substitute(src,
      "const ctx = await boot(NAME, rootConfig, readProfilePatches(NAME, profileContext, composed.profile),",
      start("plugins.boot")+'const ctx = await boot(NAME, rootConfig, '+wire+'.measure("profileLayers",()=>readProfilePatches(NAME, profileContext, composed.profile)),');
    src=substitute(src,
      "patchFiles.flatMap((file) => loadOverlayPatches(NAME, resolve(file)))",
      wire+'.measure("overlays",()=>patchFiles.flatMap((file) => loadOverlayPatches(NAME, resolve(file))))');
  }
  if (id==="tools") {
    src=substitute(src,"function apply2(ctx, config3)","function t6ApplyOriginal(ctx, config3)");
    src=substitute(src,"const getWorkspace = () => {","const getWorkspace = () => { "+wire+".workspace();");
    src+='\nfunction apply2(...args) { return '+wire+'.measure("tools.apply",()=>t6ApplyOriginal(...args)); }\n';
  }
  if (id==="kaituHost") {
    src=substitute(src,"async function apply(ctx) {","async function t6HostApplyOriginal(ctx) {");
    src+='\nfunction apply(...args) { return '+wire+'.measureAsync("kaituHost.apply",()=>t6HostApplyOriginal(...args)); }\n';
  }
  if (id==="rpc") {
    src=substitute(src,"await ctx.loader.await();",'await ctx.loader.await(); '+wire+'.loaderReady();');
    src=substitute(src,"const result = await sdk.initialize(params);",start("initialize.child.begin")+"const result = await sdk.initialize(params); "+wire+".initialized();");
    src=substitute(src,'if (method === "session/prompt") {','if (method === "session/prompt") { '+wire+".prompt();");
  }
  return {...loaded,source:bracket(src,id+".eval.begin",id+".eval.end")};
}});
mark("probeReady");
process.on("exit",()=>{
  fs.writeFileSync(process.env.T6_TRACE,JSON.stringify({
    marks, io, workspacePaths:workspaceItems.size, idleRss,
    cached:Boolean(mod.getCompileCacheDir()),
  }));
});
