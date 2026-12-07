import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const base = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(),"t6-"));
const dir = path.resolve(".github/t8");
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
  TMPDIR:tmp,TMP:tmp,TEMP:tmp, FORCE_COLOR:"0",
  GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform==="win32"?"NUL":"/dev/null",
  PYTHONUTF8:"1",DSH_TELEMETRY_DISABLED:"1",
});
const run = (cmd,args,childEnv=env) => {
  const r=spawnSync(cmd,args,{env:childEnv,stdio:"inherit",timeout:120000});
  if (r.error || r.status!==0) throw Error("Process failed: "+path.basename(cmd)+" status="+r.status,{cause:r.error});
};
const stage=path.join(process.env.RUNNER_TEMP ?? os.tmpdir(),"t8-staging");
const sdk="packages/desktop/sdk-runtime.mjs";
const rows=[];
const failures=[];
const hash = "9b271dbfaa1dc28825ea587586ccc7954828ee8fc30e5ab0a2d7bf1ca22c006f";
function sample(round,delay,warm, scenario="", side="after") {
  const tag=[round,delay,warm,scenario,side].join("-");
  const own=path.join(base,tag);
  fs.mkdirSync(own);
  const workspace=path.join(own,"ws");
  try {
    fs.copyFileSync(path.join(stage,side+"-sdk.mjs"),sdk);
    fs.cpSync(scenario && scenario!=="idle"?small:seed,workspace,{recursive:true});
    const localHome=path.join(own,"home");
    const localTmp=path.join(own,"tmp");
    fs.mkdirSync(localHome);
    fs.mkdirSync(localTmp);
    const row={round,delay,warm,side,scenario:scenario||null};
    console.log("T8 begin",JSON.stringify(row));
    run(process.execPath,[path.join(dir,"driver.mjs"),own,workspace,warm?"yes":"no",String(delay),scenario],
      {...env,T8_STAGE:stage,T8_SIDE:side,T8_WEB_ROOT:path.join(stage,side+"-web"),HOME:localHome,USERPROFILE:localHome,APPDATA:path.join(localHome,"roaming"),LOCALAPPDATA:path.join(localHome,"local"),XDG_CACHE_HOME:path.join(localHome,"cache"),XDG_STATE_HOME:path.join(localHome,"state"),KAITU_APP_HOME:path.join(localHome,"app"),KAITU_LOCAL_STATE_DIR:path.join(localHome,"kaitu-state"),TMP:localTmp,TEMP:localTmp,TMPDIR:localTmp});
    const payload=JSON.parse(fs.readFileSync(path.join(own,"result.json"),"utf8"));
    if (scenario) {
      console.log(scenario==="keyboard"?"T8 keyboard":"T8 lifecycle",JSON.stringify(scenario==="crash"?{
        scenario, crashed:payload.evidence.crashed, children:payload.children, methods:payload.methods
      }:payload));
      return;
    }
    const {marks:m, methods, children, evidence}=payload;
    Object.assign(row,{clientMs:+(m.draft-m.click).toFixed(2),firstRequestMs:+(m.provider-m.click).toFixed(2),
      actualDelay:+(m.click-m.open).toFixed(2),spawnOffset:+(m.spawn-m.click).toFixed(2),initializedAtClick:m["initialize.reply"]<=m.click,
      methodsBeforeClick:methods.filter(x=>x.beforeClick).map(x=>x.method),sdkChildren:children.length});
    const signature=JSON.stringify({launch:evidence.launch,initialize:evidence.initialize});
    rows.push({ ...row, signature });
    console.log("T8 sample",JSON.stringify(row));
  } catch(error) {
    const issue={round,delay,warm,scenario,side,reason:String(error.message)};
    failures.push(issue);
    console.log("T8 failure",JSON.stringify(issue));
  } finally {
    fs.rmSync(own,{recursive:true,force:true});
  }
}
try {
  const lifeOnly=process.env.T7_LIFE_ONLY==="1";
  run(process.platform==="win32"?"python":"python3",[path.join(dir,"seed.py"),base]);
  const manifest=JSON.parse(fs.readFileSync(path.join(base,"seed-manifest.json"),"utf8"));
  assert.equal(manifest.jsonl_sha256_path_nul_bytes_nul,hash);
  run(process.execPath,["--input-type=module","-e",'import { initWorkspace } from "./packages/core/dist/index.js"; await initWorkspace(process.argv[1]);',small]);
  for (const side of ["before","after"]) sample(0,0,true,"keyboard",side);
  for (const scenario of ["unconfigured","leave","connection","workspace","exit","idle-timeout","crash"])
    sample(0,0,true,scenario,"after");
  for(let round=1;round<=10;round++) {
    for(const side of (round%2?["before","after"]:["after","before"])) sample(round,2000,true,"",side);
  }
  const signatures=new Set(rows.map(x=>x.signature));
  if(rows.length) {
    const mark=JSON.parse(rows[0].signature);
    console.log("T8 parity",JSON.stringify({identical:signatures.size===1,compared:rows.length,variants:signatures.size,
      executable:path.basename(mark.launch.executable),argv:mark.launch.argv,cwd:mark.launch.cwd,env:mark.launch.env,initialize:mark.initialize}));
  }
  console.log("T8 complete",JSON.stringify({samples:rows.length,failures,head:process.env.GITHUB_SHA??null}));
  if(failures.length||signatures.size>1) process.exitCode=1;
} finally {
  fs.copyFileSync(path.join(stage,"after-sdk.mjs"),sdk);
  fs.rmSync(base,{recursive:true,force:true});
}
