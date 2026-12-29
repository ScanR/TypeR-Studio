"use strict";
// Navigate to six unopened, annotated pages in the actual Reading View.
// Time each turn before reading the pixels back for comparison.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {start,workspace,monitor,wait,finish}=require("./common.cjs");
const {prepare,fixtures,openChapter}=require("../tests/chapter.cjs");
const {sample}=require("../tests/psd-fixture.cjs");
const {archive}=require("../tests/zip-fixture.cjs");
const {rar5}=require("../tests/rar-fixture.cjs");

const containers=["folder","zip","rar"];
const names=Array.from({length:6},(_,i)=>String(i+1).padStart(3,"0")+(i%2?".psb":".psd"));
const w=1432,h=1941;

function build(work){
  const {folder}=fixtures(work.profile,2,47,63);
  const pages=["000.png",...names].map((name,i)=>{
    const file=path.join(folder,name);
    if(i){
      const data={notes:[{x:0.21,y:0.46,text:"Note 章 "+i}],approved:!!(i%2)};
      const note=Buffer.from(JSON.stringify([{kind:"reading",data}])).toString("base64");
      const metadata=Buffer.from('<xmpmeta typer:studio="'+note+'"/>');
      sample(file,{w,h,big:name.endsWith(".psb"),mode:i%3===0?1:3,depth:i%3===0?16:8,pack:i%3!==1,metadata});
    }
    return {name:"Été/"+name,data:fs.readFileSync(file)};
  });
  fs.writeFileSync(path.join(folder,"chapter.zip"),archive(pages).bytes);
  fs.writeFileSync(path.join(folder,"chapter.rar"),rar5(pages));
  return folder;
}

async function loadArchive(name){
  const handle=await benchDirectory.getFileHandle(name);
  await TypeRApp.openFiles([{handle,file:await (window.TypeRDesktop?.openSource?.(handle)||handle.getFile())}]);
  if(!TypeRPhotoshop.app.doc?.handle?.archive)throw Error("No archive");
}

async function pulse({names,w,h}){
  const {app}=TypeRPhotoshop;
  const see=async page=>{
    const begin=performance.now();
    while(document.querySelector(".letter-side strong")?.textContent!==page){
      if(performance.now()-begin>12000)throw Error("Page not displayed "+page);
      await new Promise(ok=>setTimeout(ok,1));
    }
  };
  if(app.doc?.name!=="000.png"||TypeRApp.chapter().pages.length!==1+names.length)throw Error("Chapter incomplete");
  const cmd=TypeRApp.MENUS.flatMap(([,items])=>items).find(i=>i?.label==="Reading View…");
  const done=cmd.action();
  await see("000.png");
  const timings=[],hashes=[];
  for(const [index,name]of names.entries()){
    const t=performance.now();
    document.querySelector(".letter-nav button:nth-child(3)").click();
    await see(name);
    timings.push(performance.now()-t);
    const canvas=document.querySelector(".letter-page canvas");
    if(document.querySelector(".letter-note textarea")?.value!=="Note 章 "+(index+1))throw Error("Note lost on "+name);
    if(canvas.width!==w||canvas.height!==h||app.docs.length!==1)throw Error("Unexpected state after "+name);
    const rgba=canvas.getContext("2d").getImageData(0,0,w,h).data;
    // The PSD composites have no transparent pixels.
    for(let i=3;i<rgba.length;i+=4)if(rgba[i]!==255)throw Error("Transparent pixel in "+name);
    const hash=await crypto.subtle.digest("SHA-256",rgba);
    hashes.push(Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join(""));
  }
  document.querySelector("dialog[open] .modal__foot button:last-child").click();
  await done;
  return {timings,hashes};
}

async function run(source,type,name,index){
  const temp=workspace();
  let app,stop;
  try{
    const folder=path.join(temp.dir,"chapter");
    fs.mkdirSync(folder);
    const files=type==="folder"?["000.png",...names]:["chapter."+type];
    for(const file of files)fs.linkSync(path.join(source,file),path.join(folder,file));
    app=await start(name,temp.profile);
    await prepare(app,name,folder);
    if(type==="folder")await app.evaluate(openChapter,names.length+1,90000);
    else await app.evaluate(loadArchive,"chapter."+type,90000);
    await wait(1600);
    const before=app.memory();
    stop=await monitor(before.processes.map(p=>p.pid));
    const at=performance.now();
    const data=await app.evaluate(pulse,{names,w,h},120000);
    const totalMs=performance.now()-at;
    const sample=await stop();stop=null;
    const after=app.memory();
    assert.deepEqual(app.problems,[]);
    const hash=createHash("sha256").update(JSON.stringify(data.hashes)).digest("hex");
    return {name,index,type,hash,turnMs:data.timings.reduce((a,b)=>a+b),totalMs,
      baselineMiB:before.physical/1048576,peakMiB:sample.peak/1048576,
      cpuMs:(after.cpu_ns-before.cpu_ns)/1e6,errors:app.problems};
  }finally{await finish(temp,app,stop);}
}

async function main(runs,report){
  const source=workspace(),samples=[];
  try{
    const folder=build(source);
    fs.mkdirSync(path.dirname(report),{recursive:true});
    for(const type of containers){
      for(let index=0;index<runs;index++){
        const targets=index%2?["rust","electron"]:["electron","rust"];
        for(const name of targets){
          const sample=await run(folder,type,name,index);
          samples.push(sample);
          console.log(type,name,index,sample);
          fs.writeFileSync(report,JSON.stringify({samples,meta:{pages:names.length,w,h}},null,2)+"\n");
          assert.equal(sample.hash,samples[0].hash,"Reading View pixels differ");
        }
      }
    }
  }finally{source.remove();}
}

module.exports={containers};
if(require.main===module)main(Number(process.argv[2]||3),path.resolve(process.argv[3]||"reports/reading.json"))
  .catch(error=>{console.error(error);process.exitCode=1;});
