import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { createRequire, registerHooks, syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const [sampleDir, workspace, cacheMode, cacheDir, prewarm, probe, traced = "yes"] = process.argv.slice(2);
const startHome = process.env.HOME;
const app = path.join(sampleDir, "app");
const trace = path.join(sampleDir, "trace.json");
const marks = {};
const now = () => performance.timeOrigin + performance.now();
const stamp = (name) => { marks[name] ??= now(); };
const children = [];
const spawn = cp.spawn;
cp.spawn = function (executable, args, options, ...rest) {
  if (Array.isArray(args) && args.includes("--profile") && args[args.indexOf("--profile")+1] === "sdk" && options?.env?.KAITU_AGENT_TOOLS === "none") {
    const env = { ...options.env };
    delete env.NODE_OPTIONS;
    delete env.NODE_COMPILE_CACHE;
    delete env.NODE_DISABLE_COMPILE_CACHE;
    if (cacheMode === "off") env.NODE_DISABLE_COMPILE_CACHE = "1";
    else env.NODE_COMPILE_CACHE = cacheDir;
    env.T6_TRACE = trace;
    env.T6_PREWARM = prewarm;
    const entryArgs = traced === "yes" ? ["--require", probe, ...args] : args;
    stamp("spawn");
    const child = spawn.call(this, executable, entryArgs, { ...options, env }, ...rest);
    children.push(child);
    child.once("spawn", () => stamp("spawnEvent"));
    const callNames = new Map();
    let incoming = "";
    let outgoing = "";
    const scan = (chunk, response) => {
      let data = (response ? incoming : outgoing) + chunk.toString();
      let pos;
      while ((pos=data.indexOf("\n")) >= 0) {
        const line = data.slice(0,pos);
        data = data.slice(pos+1);
        let msg;
        try { msg=JSON.parse(line); } catch { continue; }
        if (!response && msg.id != null && msg.method) {
          callNames.set(msg.id,msg.method);
          if (["initialize","session/prompt","session/open","session/create"].includes(msg.method)) stamp(msg.method+".send");
        }
        if (response && msg.id != null && callNames.has(msg.id)) stamp(callNames.get(msg.id)+".reply");
      }
      if (response) incoming=data;
      else outgoing=data;
    };
    child.stdout.on("data", chunk=>scan(chunk,true));
    const write = child.stdin.write;
    child.stdin.write = function(chunk,...parameters) {
      scan(chunk,false);
      return write.call(this,chunk,...parameters);
    };
    return child;
  }
  return spawn.call(this, executable, args, options, ...rest);
};
syncBuiltinESMExports();

registerHooks({load(url,context,nextLoad) {
  const loaded=nextLoad(url,context);
  if (!url.endsWith("/packages/cli/dist/ui/server.js") || !loaded.source) return loaded;
  const source=loaded.source.toString();
  const portable=/(\}\s*catch\s*\(error\)\s*\{\s+)(const locale = resolvePreferences\(ws, options\.systemLocale)/;
  let found=false;
  const instrumented=source.replace(portable,(match,open,body)=>{
    found=true;
    return open + 'if (req.url?.includes("/api/product/onboardingMatter")) console.error("T6 server error", JSON.stringify({name:error?.name, code:error?.code, syscall:error?.syscall, stack:error?.stack?.split("\\n").slice(0,7)}));\n' + body;
  });
  if(!found) throw Error("Could not locate T6 response diagnostic");
  return {...loaded,source:instrumented};
}});

const file = (relative) => pathToFileURL(path.resolve(relative)).href;
const { Workspace, readOnboardingMatter } = await import(file("packages/core/dist/index.js"));
const { createSdkRuntime } = await import(file("packages/desktop/sdk-runtime.mjs"));
const { startUi } = await import(file("packages/cli/dist/ui/server.js"));
const { createAskService } = await import(file("packages/cli/dist/ui/ask.js"));
const ws = new Workspace(workspace,{deferOverview:true});
const original = "第一次提交的合成内容。API Key: sk-notARealCredential0123456789，文件在 /Users/synthetic/private-notes.md";
const draft = {goal:"合成目标",current:"待核对",next:"写第一行"};
const sentinel = "T6_SYNTHETIC_UNRELATED_WORKSPACE_INSTRUCTIONS";
ws.writeText("AGENTS.md","# Synthetic workspace instructions\n\n"+sentinel+"\n");
const calls = [];
const model = createServer(async (req,res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  stamp("provider");
  calls.push(JSON.parse(raw));
  res.setHeader("Content-Type","text/event-stream");
  for (const [delta, finish_reason] of [
    [{role:"assistant",content:JSON.stringify(draft)},null],
    [{}, "stop"],
  ]) {
    res.write("data: "+JSON.stringify({id:"synthetic",object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]})+"\n\n");
  }
  res.end("data: [DONE]\n\n");
});
await new Promise((resolve,reject)=>{model.once("error",reject);model.listen(0,"127.0.0.1",resolve);});
const localFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") return Promise.reject(Error("Loopback only"));
  return localFetch(input,{...init,redirect:"error"});
};
let ask;
let ui;
let prepared;
try {
  fs.mkdirSync(app,{recursive:true});
  fs.writeFileSync(path.join(app,"kaitu-ai.json"),JSON.stringify({
    choice:"builtin",provider:"kaitu-custom",model:"synthetic-model",api:"openai-completions",
    baseURL:"http://127.0.0.1:"+model.address().port,
  }));
  fs.writeFileSync(path.join(app,".credentials.yaml"),JSON.stringify({
    version:1,refs:{KAITU_KAITU_CUSTOM_API_KEY:"synthetic-loopback-key"},
  }),{mode:0o600});
  const entry = createRequire(path.resolve("packages/cli/package.json")).resolve("@deepseek-ai/dsh/lib/bin.js");
  const sdk = createSdkRuntime({
    executable:process.execPath, entry, modules:path.resolve("packages/cli/node_modules"),
    home:app, workspace:ws.root, plugin:path.resolve("packages/cli/dist/engine/sdk-plugin.mjs"),
    hostPlugin:path.resolve("packages/cli/dist/engine/sdk-host.mjs"),
    helper:path.resolve("packages/cli/dist/engine/sdk-credentials.mjs"),
  });
  ask = createAskService({
    state:app,workspace:ws.root,
    runtime:(mode,connection,textOnly)=>{
      if (prepared) {
        assert.deepEqual([mode,connection,textOnly],["scoped","local-ask",true]);
        const runtime=prepared;
        prepared=undefined;
        stamp("handoff");
        return Promise.resolve(runtime);
      }
      return sdk.runtime(mode,false,connection,textOnly);
    },
    settings:(images)=>sdk.settings(images), configure:(input)=>sdk.configure(input),
    models:async()=>[], dispose:()=>sdk.closeSupport(),
  });
  ui=await startUi(ws,{port:0,open:false,ask});
  const call = async (method, args) => {
    const response=await fetch(ui.url+"/api/product/"+method,
      {method:"POST",headers:{Origin:ui.url,"X-Kaitu":"1","Content-Type":"application/json"},body:JSON.stringify(args)});
    if (!response.ok) throw Error(method+" status "+response.status+": "+await response.text());
    return response.json();
  };
  if (prewarm === "yes") {
    stamp("prewarm");
    prepared=await sdk.runtime("scoped",false,"local-ask",true);
    stamp("prewarmReady");
    await wait(400);
  }
  assert.equal(calls.length,0);
  stamp("click");
  const saved=await call("onboardingMatterSave",[original]);
  stamp("saved");
  assert.equal(calls.length,0);
  stamp("organize");
  const result=await call("onboardingMatterOrganize",[saved.source,"zh-CN"]);
  stamp("draft");
  assert.deepEqual(result.draft,draft);
  assert.equal(readOnboardingMatter(ws,saved.source).text.trim(),original);
  assert.equal(ask.list().length,0);
  assert.equal(calls.length,1);
  assert.equal(calls[0].stream,true);
  assert.deepEqual(calls[0].messages.map(({role})=>role),["system","user"]);
  assert.equal(calls[0].messages[0].content,"Work only with the text in the user message.");
  assert.match(calls[0].messages[1].content,/密钥已去掉/);
  assert.match(calls[0].messages[1].content,/本机路径已去掉/);
  assert.equal(calls[0].tools?.length??0,0);
  for (const value of [sentinel,"sk-notARealCredential0123456789","/Users/synthetic/private-notes.md"]) {
    assert.ok(!JSON.stringify(calls[0]).includes(value));
  }
  assert.equal(children.length,1);
  const output = traced === "yes" ? JSON.parse(fs.readFileSync(trace,"utf8")) : {};
  fs.writeFileSync(path.join(sampleDir,"result.json"),JSON.stringify({marks,trace:output}));
} catch (error) {
  console.error("T6 terminal marks", JSON.stringify(marks));
  throw error;
} finally {
  await prepared?.close();
  if (ui) await ui.close();
  else await ask?.close();
  model.closeAllConnections();
  await new Promise(resolve=>model.close(resolve));
  assert.equal(process.env.HOME,startHome);
}
