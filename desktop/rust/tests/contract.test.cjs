"use strict";
// Compare the public desktop contract with the project's actual preload,
// including the per-system exceptions. Electron is not loaded by this test.
const {launch,workspace}=require("./driver.cjs");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict"),test=require("node:test");
function preload(){
  let desktop;
  const electron={
    ipcRenderer:{},
    contextBridge:{exposeInMainWorld(name,value){assert.equal(name,"TypeRDesktop");desktop=value;}},
    webFrame:{setVisualZoomLevelLimits(){}}
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,"../../src/preload.js"),"utf8"),{
    process:{platform:process.platform,argv:["--typer-release-check=off"]},
    require(name){assert.equal(name,"electron");return electron;}
  });
  const contract=[];
  function read(obj,keys){
    for(const [key,value]of Object.entries(obj)){
      const path=keys.concat(key);
      if(value&&typeof value==="object")read(value,path);
      else contract.push({path,kind:typeof value,...typeof value==="function"||key==="releaseCheck"?{}:{value}});
    }
  }
  read(desktop,[]);
  return contract;
}
test("Every public preload member is present in the Rust application",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const wanted=preload();
  const result=await app.evaluate(contract=>{
    const missing=[];
    for(const {path,kind,value}of contract){
      const actual=path.reduce((obj,key)=>obj?.[key],window.TypeRDesktop);
      if(typeof actual!==kind||value!==undefined&&actual!==value)
        missing.push({path:path.join("."),kind,value,actual:typeof actual});
    }
    const panel=document.querySelector("#panel-frame")?.contentWindow;
    return {missing,checked:contract.length,node:[typeof window.require,typeof window.process,typeof window.Buffer],
      panel:!!panel,subframeDesktop:!!panel?.TypeRDesktop};
  },wanted);
  assert.deepEqual(result.missing,[]);
  assert.equal(result.checked,wanted.length);
  assert.ok(result.checked>=70);
  assert.deepEqual(result.node,Array(3).fill("undefined"));
  assert.equal(result.panel,true);
  assert.equal(result.subframeDesktop,false);
  t.diagnostic("Matched "+result.checked+" members including nested APIs");
});
