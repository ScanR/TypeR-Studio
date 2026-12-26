"use strict";
const path=require("node:path"),fs=require("node:fs");
const {sample}=require("./psd-fixture.cjs");
function fixtures(profile,count,w,h){
  const folder=path.join(path.dirname(profile),"chapter");
  fs.mkdirSync(folder,{recursive:true});
  // One editable front page plus copies of a Photoshop composite. Hard
  // links keep the benchmark small and make all repeated reads warm.
  const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
  const png=new PNG({width:320,height:480});
  png.data.fill(255);
  fs.writeFileSync(path.join(folder,"000.png"),PNG.sync.write(png));
  const other=path.join(folder,"001.psd");
  sample(other,{w,h,mode:3,depth:8});
  for(let i=2;i<count;i++)fs.linkSync(other,path.join(folder,String(i).padStart(3,"0")+".psd"));
  return {folder,bytes:fs.statSync(other).size};
}
async function prepare(app,name,folder){
  if(name==="rust"){
    await app.pick(folder);
    await app.evaluate(async()=>{
      window.benchDirectory=await showDirectoryPicker({mode:"readwrite"});
    });
  }else{
    await app.evaluate(()=>{
      for(const type of ["dragenter","dragover","drop"])addEventListener(type,event=>{
        event.preventDefault();
        event.stopImmediatePropagation();
        if(type==="drop")event.dataTransfer.items[0].getAsFileSystemHandle().then(handle=>{window.benchDirectory=handle;});
      },{capture:true,once:type==="drop"});
    });
    await app.ask({cmd:"directory",folder});
    await app.waitForFunction(()=>window.benchDirectory?.kind==="directory",null,{timeout:3000});
  }
  await app.evaluate(()=>{
    window.showDirectoryPicker=async()=>window.benchDirectory;
  });
}
async function openChapter(pages){
  const time=performance.now();
  const result=TypeRApp.openPages();
  const buttons=document.querySelectorAll("#modal[open] .modal__foot button");
  if(buttons.length!==3)throw Error("Chapter dialog missing");
  buttons[1].click();
  await result;
  const elapsed=performance.now()-time;
  const count=TypeRApp.chapter()?.pages.length;
  const front=TypeRPhotoshop.app.doc?.name;
  if(count!==pages||front!=="000.png")throw Error("Incorrect import "+JSON.stringify({count,pages,front}));
  return {elapsed,count,front};
}
module.exports={openChapter,prepare,fixtures};
