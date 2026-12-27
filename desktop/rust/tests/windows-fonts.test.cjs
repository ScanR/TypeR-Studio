"use strict";
// This exercises the Windows recovery paths against the Rust file index
// on every host. The DirectWrite-specific tests run in cargo test on Windows.
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {launch,workspace}=require("./driver.cjs");
const hash=b=>crypto.createHash("sha256").update(b).digest("hex");

function collection(faces){
  const header=Buffer.alloc(12+4*faces.length);
  header.write("ttcf");
  header.writeUInt32BE(0x10000,4);
  header.writeUInt32BE(faces.length,8);
  let at=header.length;
  const parts=[header];
  for(const [i,b]of faces.entries()){
    const data=Buffer.from(b);
    const count=data.readUInt16BE(4);
    header.writeUInt32BE(at,12+i*4);
    for(let k=0;k<count;k++){
      const index=12+k*16+8;
      data.writeUInt32BE(data.readUInt32BE(index)+at,index);
    }
    parts.push(data);
    at+=data.length;
  }
  return Buffer.concat(parts);
}
async function createFaces(){
  const data=await(await fetch("../assets/fonts/bangers-400.woff2")).arrayBuffer();
  const writer=TypeRDesktop.createFontFixerWorker();
  const ask=data=>new Promise((resolve,reject)=>{
    writer.onmessage=e=>e.data?.error?reject(Error(e.data.error)):resolve(e.data);
    writer.onerror=e=>reject(Error(e.message));
    writer.postMessage(data);
  });
  const result={};
  try{
    const original=await ask({buffer:data});
    for(const family of ["Regular","Bold","New","Other"]){
      const ps="TStudioTest"+family;
      const name={...original.name,fontFamily:ps,fontSubFamily:"Regular",postScriptName:ps};
      const {buffer}=await ask({name,edits:new Map()});
      if(!buffer)throw Error("TTF generation failed");
      result[ps]=btoa(String.fromCharCode(...new Uint8Array(buffer)));
    }
    return result;
  }finally{writer.terminate();}
}
function inject(){
  const platform=TypeRDesktop;
  platform.platform="windows";
  delete platform.preferFontFile;
  // A stale local() lookup and an incomplete browser catalogue are two
  // separate failures. Only the direct file index sees the new collection.
  const Native=window.FontFace;
  window.FontFace=class extends Native{
    constructor(name,src,options){
      super(name,src,options);
      this.rejectName=name.includes("TStudioTest")&&typeof src==="string";
    }
    load(){return this.rejectName?Promise.reject(Error("local() unavailable")):super.load();}
  };
  const query=window.queryLocalFonts;
  const phase=sessionStorage.getItem("recoveryPhase");
  const state=window.windowsTest={phase,allow:phase!=="missing",queries:0,hidden:phase==="hidden"};
  if(state.hidden)Object.defineProperty(document,"visibilityState",{get:()=>state.hidden?"hidden":"visible"});
  window.queryLocalFonts=async()=>{
    state.queries++;
    if(state.hidden)throw new DOMException("Test window is hidden","SecurityError");
    if(phase==="warm"&&state.queries===1)await new Promise(ok=>state.resume=ok);
    return (await query()).filter(v=>!["TStudioTestNew","TStudioTestOther"].includes(v.postscriptName)).map(v=>{
      if(v.postscriptName!=="TStudioTestRegular")return v;
      return {...v,blob:async()=>{if(!state.allow)throw Error("temporary file failure");return v.blob();}};
    });
  };
  localStorage.setItem("typer.web.textTool",JSON.stringify({
    font:"TStudioTestRegular",family:"TStudioTestRegular",style:"Regular"
  }));
}
test("Windows font recovery with a late collection and a warm list",{timeout:90000},async t=>{
  const work=workspace(),folder=path.join(work.profile,"TestFonts");
  let app;
  try{
    app=await launch({...work,options:{harness:true}});
    const made=await app.evaluate(createFaces);
    const files=Object.fromEntries(Object.entries(made).map(([k,b])=>[k,Buffer.from(b,"base64")]));
    for(const key of ["TStudioTestRegular","TStudioTestBold"])fs.writeFileSync(path.join(folder,key+".ttf"),files[key]);
    await app.evaluate(init=>{
      sessionStorage.setItem("__typerInit",JSON.stringify([init]));
      sessionStorage.setItem("recoveryPhase","missing");
    },"("+inject.toString()+")()");
    await app.reload();
    const load=()=>app.evaluate(async()=>{
      const ps="TStudioTestRegular",f=TypeRFonts;
      const ready=!!await f.ensure(ps),data=f.get(ps)?.src;
      return {ready,missing:f.isMissing(ps),choice:TypeRPhotoshop.app.textDefaults.font,
        hash:data instanceof ArrayBuffer?Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),v=>v.toString(16).padStart(2,"0")).join(""):null};
    });
    const good={ready:true,missing:false,choice:"TStudioTestRegular",hash:hash(files.TStudioTestRegular)};
    await t.test("the selected face survives a failed lookup and recovers from its own bytes",async()=>{
      assert.deepEqual(await load(),{...good,ready:false,missing:true,hash:null});
      await app.evaluate(async()=>{windowsTest.allow=true;await TypeRFonts.useInstalled();});
      assert.deepEqual(await load(),good);
      assert.equal(await app.evaluate(()=>TypeRDesktop.readWindowsFont("not indexed","0")),null);
    });
    await t.test("an immediate refresh sees two new faces, stale browser list and all",async()=>{
      const before=await app.evaluate(()=>TypeRDesktop.windowsFontFiles());
      const pair=collection([files.TStudioTestNew,files.TStudioTestOther]);
      const dest=path.join(folder,"late.ttc");
      fs.writeFileSync(dest,pair);
      const result=await app.evaluate(async previous=>{
        await TypeRFonts.useInstalled();
        const next=await TypeRDesktop.windowsFontFiles();
        const added=next.filter(f=>!previous.includes(f.id));
        const first=await TypeRFonts.ensure("TStudioTestNew"),second=await TypeRFonts.ensure("TStudioTestOther");
        const a=TypeRFonts.get("TStudioTestNew")?.src,b=TypeRFonts.get("TStudioTestOther")?.src;
        return {first,second,binary:a instanceof ArrayBuffer&&b instanceof ArrayBuffer&&a!==b,
          added,source:TypeRFonts.get("TStudioTestNew")?.source};
      },before.map(f=>f.id));
      assert.ok(result.first&&result.second&&result.binary,JSON.stringify(result));
      assert.equal(result.added.length,1);
      const [added]=result.added;
      fs.appendFileSync(dest,Buffer.alloc(4));
      assert.equal(await app.evaluate(({id,revision})=>TypeRDesktop.readWindowsFont(id,revision),added),null);
    });
    await t.test("a verified cached face is usable before a new listing completes",async()=>{
      await app.evaluate(()=>sessionStorage.setItem("recoveryPhase","train"));
      await app.reload();
      assert.deepEqual(await load(),good);
      await app.waitForFunction(async()=>{
        const db=await new Promise((ok,no)=>{
          const open=indexedDB.open("typer-web-installed-v1");
          open.onsuccess=()=>ok(open.result);open.onerror=()=>no(open.error);
        });
        try{
          const store=db.transaction("cache").objectStore("cache");
          const get=key=>new Promise((ok,no)=>{
            const q=store.get(key);
            q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error);
          });
          const [list,font]=await Promise.all([get("catalog"),get("font/TStudioTestRegular")]);
          return list?.stamp&&font?.hash&&font.stamp===list.stamp;
        }finally{db.close();}
      });
      const imported=await app.evaluate(async()=>{
        const buffer=await TypeRFonts.editingBuffer("TStudioTestBold");
        const added=await TypeRFonts.addFiles([{name:"imported.ttf",buffer}]);
        sessionStorage.setItem("recoveryPhase","warm");
        return added.added[0]?.postScriptName;
      });
      assert.equal(imported,"TStudioTestBold");
      await app.reload();
      assert.equal(await app.evaluate(()=>!!windowsTest.resume),true);
      assert.deepEqual(await load(),good);
      assert.deepEqual(await app.evaluate(async()=>{
        const source=async()=>{await TypeRFonts.ensure("TStudioTestBold");return TypeRFonts.get("TStudioTestBold").source;};
        const before=await source();
        windowsTest.resume();
        await TypeRFonts.useInstalled();
        return [before,await source()];
      }),["file","file"]);
      assert.deepEqual(await load(),good);
    });
    await t.test("a hidden launch keeps the choice until the window regains visibility",async()=>{
      await app.evaluate(()=>sessionStorage.setItem("recoveryPhase","hidden"));
      await app.reload();
      assert.deepEqual(await app.evaluate(()=>[TypeRFonts.installedListed(),TypeRPhotoshop.app.textDefaults.font]),[false,good.choice]);
      await app.evaluate(()=>{
        windowsTest.hidden=false;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await app.waitForFunction(()=>TypeRFonts.installedListed()&&TypeRFonts.get("TStudioTestRegular")?.ready);
      assert.deepEqual(await load(),good);
    });
    assert.deepEqual(app.problems.filter(a=>!/temporary file failure|local\(\) unavailable|could not list installed fonts at startup|Test window is hidden/.test(String(a))),[]);
  }finally{try{if(app)await app.close();}finally{work.remove();}}
});
