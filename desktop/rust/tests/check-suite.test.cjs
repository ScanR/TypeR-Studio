"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {spawnSync}=require("node:child_process");
test("The application suite runs source files and skips macOS resource forks",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"typer-suite-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  for(const name of ["rust/tests","rust/scripts","scripts"])fs.mkdirSync(path.join(dir,name),{recursive:true});
  const script=path.join(dir,"rust/scripts/check.cjs");
  fs.copyFileSync(path.resolve(__dirname,"../scripts/check.cjs"),script);
  for(const name of ["local-ai","upscale-output","firefly","firefly-credits","gemini"]){
    fs.writeFileSync(path.join(dir,"scripts/test-"+name+".js"),"");
  }
  const tests=path.join(dir,"rust/tests");
  fs.writeFileSync(path.join(tests,"._pages.test.cjs"),Buffer.from("0005160700020000","hex"));
  fs.writeFileSync(path.join(tests,"pages.test.cjs"),'require("node:fs").writeFileSync("ran","ok")');
  fs.writeFileSync(path.join(tests,"._labels.test.cjs"),'require("node:fs").writeFileSync("labels","ok")');
  const env={...process.env};
  delete env.NODE_TEST_CONTEXT;
  const run=spawnSync(process.execPath,[script,"--app","--no-build"],{encoding:"utf8",env});
  assert.equal(run.status,0,run.stdout+"\n"+run.stderr);
  for(const name of ["ran","labels"])assert.equal(fs.readFileSync(path.join(dir,"rust",name),"utf8"),"ok");
});
