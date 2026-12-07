import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
const root=path.join(process.env.RUNNER_TEMP,"t8-staging");
const browserRoot=path.join(root,"tools","node_modules","playwright-core");
const assets="packages/dsh-plugin/dist/standalone";
const sources=[
  "packages/dsh-plugin/src/client/OnboardingPage.tsx",
  "packages/dsh-plugin/src/client/onboarding-services.ts",
  "packages/dsh-plugin/src/standalone/main.tsx",
];
const sdk="packages/desktop/sdk-runtime.mjs";
const previous=process.env.T8_BEFORE;
if(process.argv[2]==="before"){
  assert.ok(previous);
  fs.mkdirSync(root,{recursive:true});
  fs.cpSync(assets,path.join(root,"after-web"),{recursive:true});
  fs.copyFileSync(sdk,path.join(root,"after-sdk.mjs"));
  fs.writeFileSync(path.join(root,"before-sdk.mjs"),execFileSync("git",["show",previous+":"+sdk]));
  for(const [i,file] of sources.entries()){
    fs.copyFileSync(file,path.join(root,"source-"+i));
    fs.writeFileSync(file,execFileSync("git",["show",previous+":"+file]));
  }
}else if(process.argv[2]==="after"){
  fs.cpSync(assets,path.join(root,"before-web"),{recursive:true});
  for(const [i,file] of sources.entries())fs.copyFileSync(path.join(root,"source-"+i),file);
  const locations = process.platform==="win32"?[
    path.join(process.env.ProgramFiles??"C:\\Program Files","Google","Chrome","Application","chrome.exe"),
    path.join(process.env["ProgramFiles(x86)"]??"C:\\Program Files (x86)","Google","Chrome","Application","chrome.exe"),
    path.join(process.env["ProgramFiles(x86)"]??"C:\\Program Files (x86)","Microsoft","Edge","Application","msedge.exe"),
  ]:["/usr/bin/google-chrome","/usr/bin/google-chrome-stable","/usr/bin/chromium"];
  const executable=locations.find(file=>fs.existsSync(file));
  assert.ok(executable,"Hosted Chromium was not found");
  fs.writeFileSync(path.join(root,"browser.json"),JSON.stringify({executable,module:browserRoot}));
}else if(process.argv[2]==="clean"){
  fs.rmSync(root,{recursive:true,force:true});
}
