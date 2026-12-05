import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { createRequire, registerHooks, syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const [sampleDir, workspace, prewarm, delay, scenario] = process.argv.slice(2);
const startHome = process.env.HOME;
const app = path.join(sampleDir, "app");
const evidence = {};
const marks = {};
const now = () => performance.timeOrigin + performance.now();
const stamp = (name) => { marks[name] ??= now(); };
const children = [];
const methods = [];
const spawn = cp.spawn;
cp.spawn = function (executable, args, options, ...rest) {
  if (Array.isArray(args) && args.includes("--profile") && args[args.indexOf("--profile")+1] === "sdk") {
    const normalize = (value) => typeof value==="string" ? value.replaceAll(sampleDir,"<sample>")
      .replace(/http:\/\/127\.0\.0\.1:\d+/g,"http://127.0.0.1:<port>") : value;
    const selectedEnv = Object.fromEntries(Object.entries(options.env).filter(([k])=>
      /^(?:DSH_|KAITU_|NODE_(?:DISABLE_)?COMPILE_CACHE|ELECTRON_RUN_AS_NODE)/.test(k)).map(([k,v])=>[k,normalize(v)]));
    const normalizePatch = (value) => Array.isArray(value) ? value.map(normalizePatch) :
      value && typeof value==="object" ? Object.fromEntries(Object.entries(value).map(([k,v])=>[k,normalizePatch(v)])) : normalize(value);
    evidence.launch = {
      executable:normalize(executable),argv:args.map(normalize),cwd:normalize(options.cwd),env:selectedEnv,
      patch:normalizePatch(JSON.parse(fs.readFileSync(args[args.indexOf("--patch")+1],"utf8"))),
    };
    stamp("spawn");
    const child = spawn.call(this, executable, args, options, ...rest);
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
          methods.push({method:msg.method, beforeClick:!marks.click});
          if (msg.method==="initialize") evidence.initialize={...msg.params,cwd:"<workspace>"};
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
const { createAgentConnection } = await import(file("packages/cli/dist/local-agents/connection.js"));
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

async function main() {
try {
  fs.mkdirSync(app,{recursive:true});
  if (scenario!=="unconfigured") fs.writeFileSync(path.join(app,"kaitu-ai.json"),JSON.stringify({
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
  const connection = createAgentConnection({
    state:app,workspace:()=>ws.root,sdk:()=>sdk,
    mcp:{command:process.execPath,args:[]},prewarmOnboarding:true,
  });
  ask = createAskService({
    state:app,workspace:ws.root,
    runtime:(mode,reader,textOnly,id)=>connection.runtime(mode,reader,textOnly,id),
    settings:(images)=>connection.settings(images),
    configure:(input)=>connection.configure(input), models:async()=>[],
    support:(method,input)=>connection.support(method,input),
    dispose:()=>sdk.closeSupport(),
  });
  ui=await startUi(ws,{port:0,open:false,ask});
  const call = async (method, args) => {
    const response=await fetch(ui.url+"/api/product/"+method,
      {method:"POST",headers:{Origin:ui.url,"X-Kaitu":"1","Content-Type":"application/json",Connection:"close"},body:JSON.stringify(args)});
    if (!response.ok) throw Error(method+" status "+response.status+": "+await response.text());
    return response.json();
  };
  const id = "t7-goal-page";
  const lifecycle = (action) => call("askSupport",["onboardingWarmup",{action,id}]);
  const processList = (pid) => {
    const platform = process.platform;
    const cmd = platform==="win32" ? "powershell.exe" : "ps";
    const args = platform==="win32"
      ? ["-NoProfile","-Command",
          "$p=Get-Process -Id "+pid+" -ErrorAction SilentlyContinue; if ($p) { [Console]::WriteLine(('{0} {1} {2}' -f $p.Id,$p.ProcessName,$p.WorkingSet64)) }"]
      : ["-p",String(pid),"-o","pid=,comm=,rss="];
    const result=cp.spawnSync(cmd,args,{encoding:"utf8"});
    assert.ifError(result.error);
    const output=result.stdout.trim();
    if (!output) return null;
    const fields=output.split(/\s+/);
    assert.equal(+fields[0],pid);
    return {pid,name:fields[1],rssMiB:+fields[2]/(platform==="win32"?1048576:1024)};
  };
  let expiry;
  if (scenario==="idle-timeout") {
    const setTimer=globalThis.setTimeout;
    globalThis.setTimeout=(handler, ms, ...args)=>{
      if (ms===600000) expiry=()=>handler(...args);
      return setTimer(handler,ms,...args);
    };
  }
  stamp("open");
  if (prewarm === "yes") await lifecycle("open");
  if (scenario==="unconfigured") {
    await wait(500);
    assert.equal(children.length,0);
    assert.equal(calls.length,0);
    fs.writeFileSync(path.join(sampleDir,"result.json"),JSON.stringify({scenario,sdkChildren:0,providerCalls:0}));
    return;
  }
  if (scenario) {
    const until = performance.now()+18000;
    while(!marks["initialize.reply"] && performance.now()<until) await wait(20);
    assert.ok(marks["initialize.reply"],"SDK never initialized");
    assert.equal(children.length,1);
    assert.equal(calls.length,0);
    assert.deepEqual(methods.map(x=>x.method),["initialize"]);
    const child=children[0];
    const before=processList(child.pid);
    assert.ok(before?.rssMiB>0);
    if (scenario==="crash") {
      const exited = new Promise(resolve=>child.once("exit",resolve));
      child.kill("SIGKILL");
      await exited;
      evidence.crashed=before;
    } else {
      if (scenario==="leave" || scenario==="idle") await lifecycle("close");
      if (scenario==="idle-timeout") {
        assert.ok(expiry);
        const first=expiry;
        await lifecycle("input");
        assert.notEqual(expiry,first);
        const exited=new Promise(resolve=>child.once("exit",resolve));
        expiry();
        await exited;
      }
      if (scenario==="connection") await call("askConfigure",[{choice:"external"}]);
      if (scenario==="workspace") await ask.prepareRelocation();
      if (scenario==="exit") { await ui.close(); ui=undefined; ask=undefined; }
      const after=processList(child.pid);
      assert.equal(after,null);
      fs.writeFileSync(path.join(sampleDir,"result.json"),JSON.stringify({scenario,before,after,methods,providerCalls:calls.length}));
      return;
    }
  } else {
    await wait(Number(delay));
  }
  assert.equal(calls.length,0);
  assert.ok(methods.every(x=>x.method==="initialize"));
  stamp("click");
  const saved=await call("onboardingMatterSave",[original]);
  stamp("saved");
  assert.equal(calls.length,0);
  stamp("organize");
  const result=await call("onboardingMatterOrganize",[saved.source,"zh-CN",prewarm==="yes"?id:null]);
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
  assert.equal(children.length,scenario==="crash"?2:1);
  fs.writeFileSync(path.join(sampleDir,"result.json"),JSON.stringify({marks,methods,evidence,children:children.map(x=>x.pid)}));
} catch (error) {
  console.error("T6 terminal marks", JSON.stringify(marks));
  throw error;
} finally {
  if (ui) await ui.close();
  else await ask?.close();
  model.closeAllConnections();
  await new Promise(resolve=>model.close(resolve));
  assert.equal(process.env.HOME,startHome);
}

}
await main();
