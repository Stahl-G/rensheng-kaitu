import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const base = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(),"t6-"));
const dir = path.resolve(".github/t6");
const cacheRoot=path.join(base,"cache");
const seed=path.join(base,"seed");
const small=path.join(base,"small");
const home=path.join(base,"home");
const tmp=path.join(base,"tmp");
for(const d of [home,tmp,cacheRoot])fs.mkdirSync(d);
const env = Object.fromEntries(["PATH","Path","PATHEXT","SystemRoot","SYSTEMROOT","WINDIR","COMSPEC","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE"].flatMap(k=>process.env[k]?[ [k,process.env[k]] ]:[]));
Object.assign(env,{
  HOME:home,USERPROFILE:home,APPDATA:path.join(home,"roaming"),LOCALAPPDATA:path.join(home,"local"),
  XDG_CACHE_HOME:path.join(home,"cache"),XDG_STATE_HOME:path.join(home,"state"),
  KAITU_APP_HOME:path.join(home,"app"),KAITU_LOCAL_STATE_DIR:path.join(home,"kaitu-state"),
  TMPDIR:tmp,TMP:tmp,TEMP:tmp, NODE_DISABLE_COMPILE_CACHE:"1", FORCE_COLOR:"0",
  GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform==="win32"?"NUL":"/dev/null",
  PYTHONUTF8:"1",DSH_TELEMETRY_DISABLED:"1",
});
const run = (cmd,args,childEnv=env) => {
  const r=spawnSync(cmd,args,{env:childEnv,stdio:"inherit",timeout:120000});
  if (r.error || r.status!==0) throw Error("Process failed: "+path.basename(cmd)+" status="+r.status,{cause:r.error});
};
const rows=[];
const failures=[];
const delta=(last,first)=>{
  if (!Number.isFinite(first)||!Number.isFinite(last)) return null;
  return +(last-first).toFixed(2);
};
const emptyOrFileCount=(target)=>{
  if (!fs.existsSync(target)) return 0;
  return fs.readdirSync(target,{recursive:true,withFileTypes:true}).filter(item=>item.isFile()).length;
};
const sample=(round,size,mode,cacheDir,prewarm,traced="yes")=>{
  const tag=[String(round),size,mode,prewarm,traced].join("-");
  const own=path.join(base,tag);
  fs.mkdirSync(own);
  const workspace=path.join(own,"ws");
  const startCacheFiles=emptyOrFileCount(cacheDir);
  try {
    fs.cpSync(size==="large"?seed:small,workspace,{recursive:true});
    const localHome=path.join(own,"home");
    const localTmp=path.join(own,"tmp");
    fs.mkdirSync(localHome);
    fs.mkdirSync(localTmp);
    console.log("T6 begin",JSON.stringify({round,size,mode,prewarm,traced,startCacheFiles}));
    run(process.execPath,[path.join(dir,"driver.mjs"),own,workspace,mode,cacheDir,prewarm,path.join(dir,"probe.cjs"),traced],
      {...env,HOME:localHome,USERPROFILE:localHome,APPDATA:path.join(localHome,"roaming"),LOCALAPPDATA:path.join(localHome,"local"),XDG_CACHE_HOME:path.join(localHome,"cache"),XDG_STATE_HOME:path.join(localHome,"state"),KAITU_APP_HOME:path.join(localHome,"app"),KAITU_LOCAL_STATE_DIR:path.join(localHome,"kaitu-state"),TMP:localTmp,TEMP:localTmp,TMPDIR:localTmp});
    const {marks:p,trace:c}=JSON.parse(fs.readFileSync(path.join(own,"result.json"),"utf8"));
    const m=c.marks??{};
    const row={round,size,mode,prewarm,traced,startCacheFiles,endCacheFiles:emptyOrFileCount(cacheDir),cached:c.cached,io:c.io,workspacePaths:c.workspacePaths,
      spawnToProvider:delta(p.provider,p.spawn), clickToSave:delta(p.saved,p.click),clickToProvider:delta(p.provider,p.click),
      clickToDraft:delta(p.draft,p.click),organizeToProvider:delta(p.provider,p.organize),
      prewarmToReady:delta(p.prewarmReady,p.prewarm),rssMiB:c.idleRss===undefined?null:+(c.idleRss/1048576).toFixed(2),
      nodeBoot:delta(m.preload,p.spawn),
      nodeOrigin:delta(m.nodeOrigin,p.spawn),
      probeSetup:delta(m.probeReady,m.preload),
      hostModules:delta(m["compose.begin"],m.probeReady),
      profileCompose:delta(m["compose.end"],m["compose.begin"]),
      overlayRead:delta(m["overlays.end"],m["overlays.begin"]),
      profileLayers:delta(m["profileLayers.end"],m["profileLayers.begin"]),
      composeToPluginBoot:delta(m["plugins.boot"],m["compose.end"]),
      plugins:delta(m["loader.ready"],m["profileLayers.end"]),
      kaituToolsLoad:delta(m["tools.eval.end"],m["tools.load"]),
      kaituToolsApply:delta(m["tools.apply.end"],m["tools.apply.begin"]),
      kaituHostLoad:delta(m["kaituHost.eval.end"],m["kaituHost.load"]),
      kaituHostApply:delta(m["kaituHost.apply.end"],m["kaituHost.apply.begin"]),
      rpcLoad:delta(m["rpc.eval.end"],m["rpc.load"]),
      initialize:delta(m["initialize.child.end"],m["loader.ready"]),
      readyToPrompt:delta(m["prompt.child"],m["initialize.child.end"]),
      promptToProvider:delta(p.provider,m["prompt.child"]),
      toolsOpenedWorkspace:Boolean(m["tools.workspaceOpened"]),
    };
    if (traced==="yes") {
      for (const key of ["nodeBoot","hostModules","profileCompose","overlayRead","profileLayers","plugins","initialize","promptToProvider"]) assert.ok(Number.isFinite(row[key]),"missing "+key+"; marks "+Object.keys(m).join(", "));
      assert.equal(row.cached,mode!=="off");
      if (mode==="cold") assert.equal(startCacheFiles,0);
      if (mode==="warm") assert.ok(startCacheFiles>0,"hot run did not reuse any bytecode files");
      if (prewarm==="yes") assert.ok(row.rssMiB>0,"idle RSS missing");
    }
    assert.ok(row.clickToProvider>0);
    rows.push(row);
    console.log("T6 sample",JSON.stringify(row));
  } catch(error) {
    const failure={round,size,mode,prewarm,traced,reason:String(error.message)};
    failures.push(failure);
    console.log("T6 failure",JSON.stringify(failure));
  } finally {
    fs.rmSync(own,{recursive:true,force:true});
  }
};
try {
  const smoke=process.env.T6_SMOKE==="1";
  const rounds=Number(process.env.T6_ROUNDS??10);
  const phaseStart=process.env.T6_FROM ? Number(process.env.T6_FROM) : 1;
  const selectedSizes=(process.env.T6_SIZES??"small,large").split(",");
  if(selectedSizes.includes("large")) {
    run(process.platform==="win32"?"python":"python3",[path.join(dir,"seed.py"),base]);
    const manifest=JSON.parse(fs.readFileSync(path.join(base,"seed-manifest.json"),"utf8"));
    assert.equal(manifest.jsonl_sha256_path_nul_bytes_nul,"9b271dbfaa1dc28825ea587586ccc7954828ee8fc30e5ab0a2d7bf1ca22c006f");
  }
  if(selectedSizes.includes("small")) run(process.execPath,["--input-type=module","-e",
    'import { initWorkspace } from "./packages/core/dist/index.js"; await initWorkspace(process.argv[1]);',small]);
  for(let round=phaseStart;round<phaseStart+rounds;round++){
    for(const size of (round%2?selectedSizes:[...selectedSizes].reverse())){
      const cacheDir=path.join(cacheRoot,String(round)+"-"+size);
      const pair=()=>{sample(round,size,"cold",cacheDir,"no");sample(round,size,"warm",cacheDir,"no");fs.rmSync(cacheDir,{recursive:true,force:true});};
      if(round%2){
        sample(round,size,"off",cacheDir,"no");
        if (!smoke) pair();
        sample(round,size,"off",cacheDir,"yes");
      } else {
        sample(round,size,"off",cacheDir,"yes");
        if (!smoke) pair();
        sample(round,size,"off",cacheDir,"no");
      }
      if(!smoke && round===1)sample(round,size,"off",cacheDir,"no","no");
    }
  }
  console.log("T6 complete",JSON.stringify({samples:rows.length,failures:failures.length,platform:process.platform,node:process.versions.node,head:process.env.GITHUB_SHA??null}));
  if(failures.length) process.exitCode=1;
} finally {
  fs.rmSync(base,{recursive:true,force:true});
}
