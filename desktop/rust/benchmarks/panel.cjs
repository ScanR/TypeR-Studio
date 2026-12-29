"use strict";
// Replay the closed-page panel scans and four actual opens in each
// container. One pair of documents supplies identical input to both apps.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {start,workspace,monitor,wait,finish}=require("./common.cjs");
const {prepare,fixtures,openChapter}=require("../tests/chapter.cjs");
const {makeSource}=require("../tests/scan.cjs");
const {archive}=require("../tests/zip-fixture.cjs");
const {rar5}=require("../tests/rar-fixture.cjs");

const containers=["folder","zip","rar"];
const names=Array.from({length:10},(_,i)=>String(i+1).padStart(3,"0")+(i%2?".psb":".psd"));
const w=1600,h=2111,n=6;

async function build(work){
  const {folder}=fixtures(work.profile,2,127,141);
  const editor=await start("electron",work.profile);
  try{
    await prepare(editor,"electron",folder);
    for(const name of names.slice(0,2)){
      const size=await editor.evaluate(makeSource,{name,w,h,n},45000);
      assert.equal(fs.statSync(path.join(folder,name)).size,size);
      assert.deepEqual(fs.readFileSync(path.join(folder,name)).subarray(0,6),
        Buffer.from([56,66,80,83,0,name.endsWith(".psb")?2:1]));
    }
    assert.deepEqual(editor.problems,[]);
  }finally{await editor.close();}
  for(const [i,name]of names.entries()){
    if(i>=2)fs.linkSync(path.join(folder,names[i%2]),path.join(folder,name));
  }
  const pages=["000.png",...names].map(name=>({name,data:fs.readFileSync(path.join(folder,name)),store:true}));
  fs.writeFileSync(path.join(folder,"chapter.zip"),archive(pages).bytes);
  fs.writeFileSync(path.join(folder,"chapter.rar"),rar5(pages));
  return folder;
}

async function loadArchive(name){
  const handle=await benchDirectory.getFileHandle(name);
  await TypeRApp.openFiles([{handle,file:await (window.TypeRDesktop?.openSource?.(handle)||handle.getFile())}]);
  if(!TypeRPhotoshop.app.doc?.handle?.archive)throw Error("No archive");
}

async function pulse({names,n,w,h}){
  const {ops,host,app}=TypeRPhotoshop;
  const row=async(key)=>{
    const a=JSON.parse(await host.scanPsdFonts(key));
    if(a.error||a.layers?.length!==n)throw Error("Scan fonts "+key+" "+JSON.stringify(a).slice(0,200));
    const b=JSON.parse(await host.scanTextShapeRTraining(key));
    if(b.error||b.entries?.length!==n)throw Error("Scan training "+key+" "+JSON.stringify(b).slice(0,200));
    return [a.layers.map(l=>[l.layerName,l.runs.map(r=>r.fontPostScriptName),l.antiAlias]),b.entries.map(e=>[e.name,e.layerPath,e.visible,e.text,e.error||null])];
  };
  const t=performance.now(),results=[];
  for(const name of names)results.push(await row("web-file://"+name));
  if(app.docs.length!==1)throw Error("Scan opened a document");
  const scans=performance.now()-t;
  const rendered=[];
  let paint=0;
  for(const name of names.slice(0,4)){
    const at=performance.now();
    const res=JSON.parse(await host.openFile("web-file://"+name,true));
    const doc=app.doc;
    if(!res.ok||doc.name!==name||doc.width!==w||doc.height!==h)throw Error("Opening "+name);
    paint+=performance.now()-at;
    const scan=doc.state.layers.find(l=>l.name==="Scan");
    const c=scan?.bitmap||scan?.raw?.canvas;
    if(c?.width!==w||c.height!==h)throw Error("No scan");
    if(doc.state.layers.length!==n+2)throw Error("Incomplete layers");
    const {data}=c.getContext("2d").getImageData(0,0,c.width,c.height);
    if(data[0]!==0||data[3]!==255||data[32]!==137)throw Error("Wrong scan layer");
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),n=>n.toString(16).padStart(2,"0")).join("");
    rendered.push([doc.name,doc.state.layers.map(l=>l.name),hash]);
    ops.closeDoc(doc);
  }
  return {scans,paint,rendered,results};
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
    await wait(2300);
    const before=app.memory();
    stop=await monitor(before.processes.map(p=>p.pid));
    const at=performance.now();
    const data=await app.evaluate(pulse,{names,w,h,n},120000);
    const totalMs=performance.now()-at;
    const sample=await stop();stop=null;
    const after=app.memory();
    assert.deepEqual(app.problems,[]);
    const hash=createHash("sha256").update(JSON.stringify([data.results,data.rendered])).digest("hex");
    return {name,index,type,hash,scanMs:data.scans,openMs:data.paint,totalMs,
      baselineMiB:before.physical/1048576,peakMiB:sample.peak/1048576,
      cpuMs:(after.cpu_ns-before.cpu_ns)/1e6,errors:app.problems};
  }finally{await finish(temp,app,stop);}
}

async function main(runs,report){
  const source=workspace(),samples=[];
  try{
    const folder=await build(source);
    fs.mkdirSync(path.dirname(report),{recursive:true});
    for(const type of containers){
      for(let index=0;index<runs;index++){
        const targets=index%2?["rust","electron"]:["electron","rust"];
        for(const name of targets){
          const sample=await run(folder,type,name,index);
          samples.push(sample);
          console.log(type,name,index,sample);
          fs.writeFileSync(report,JSON.stringify({samples,meta:{pages:names.length,w,h,n,opened:4}},null,2)+"\n");
          assert.equal(sample.hash,samples[0].hash,"Panel text, fonts, layers or pixels differ");
        }
      }
    }
  }finally{source.remove();}
}

module.exports={containers};
if(require.main===module)main(Number(process.argv[2]||3),path.resolve(process.argv[3]||"reports/panel.json"))
  .catch(error=>{console.error(error);process.exitCode=1;});
