"use strict";
// Needs the instrumented Electron reference. Both applications receive
// exclusively synthetic profiles. Run after benchmarks/instrument-electron.
const {workspace,launch}=require("./driver.cjs");
const {start}=require("../benchmarks/common.cjs");
const {migrate}=require("../scripts/migrate.cjs");
const path=require("node:path"),fs=require("node:fs"),assert=require("node:assert/strict");
const exe=process.env.TYPER_RUST_BIN||path.resolve(__dirname,"../target/debug/typer-studio");
(async()=>{
  const source=workspace(),dest=workspace();
  let original,page;
  try{
    original=await start("electron",source.profile);
    const state=await original.evaluate(async()=>{
      const PS=window.TypeRPhotoshop;
      const doc=PS.ops.newDocument({name:"Épisode 17.psd",width:369,height:654,resolution:300,background:"#ffffff"});
      const canvas=PS.newCanvas(267,528);
      const c=canvas.getContext("2d");
      c.fillStyle="#ea5232";c.fillRect(0,0,canvas.width,canvas.height);
      c.fillStyle="#174bed";c.fillRect(12,56,70,90);
      const ink=PS.newRaster("Encre 日本語",{bitmap:canvas,left:17,top:26});
      PS.commitEdit(doc,"Add",{layers:doc.state.layers.concat(ink),activeIds:[ink.id]});
      PS.ops.newLayer("Retouche");
      await window.TypeRSession.flush();
      for(let i=0;i<200&&!TypeRSession.isKept(doc);i++)await new Promise(r=>setTimeout(r,40));
      if(!window.TypeRSession.isKept(doc))throw Error("Document not persisted");
      localStorage.setItem("typer.web.test-transfer","Français 漢字");
      localStorage.setItem("typer.web.generative",JSON.stringify({service:"gemini",keys:{example:"fixture-value"}}));
      const db=await TypeRFonts.openStore();
      await new Promise((ok,no)=>{
        const tx=db.transaction("files","readwrite");
        const values=new Float64Array([.5,NaN,Infinity,-0,23]);
        const cycle={a:values,b:values.subarray(2)};cycle.self=cycle;
        tx.objectStore("files").put({path:"/fixture",data:cycle,file:new File([new Uint8Array(9*1024*1024+777).fill(117)],"épisode.bin",{type:"application/octet-stream"})});
        tx.oncomplete=ok;tx.onabort=tx.onerror=()=>no(tx.error);
      });
      return {layers:doc.state.layers.map(l=>l.name),undo:doc.historyIndex};
    });
    await original.close({flush:true});original=null;
    const before=fs.readdirSync(path.join(source.profile,"IndexedDB"));
    console.log("Synthetic origin",before);
    const args={from:source.profile,to:dest.profile,app:exe};
    const receipt=migrate(args);
    assert.ok(receipt.rows>=3&&receipt.settings>=2);
    console.log("Receipt",receipt);
    assert.throws(()=>migrate(args),/new profile/);
    page=await launch({...dest,options:{skip:false}});
    await page.waitForFunction(()=>window.TypeRPhotoshop.app.docs.some(d=>d.name==="Épisode 17.psd"));
    const out=await page.evaluate(async()=>{
      const PS=window.TypeRPhotoshop;
      const doc=PS.app.docs.find(d=>d.name==="Épisode 17.psd");
      const layer=doc.state.layers.find(l=>l.name==="Encre 日本語");
      const ctx=layer.bitmap.getContext("2d");
      const db=await TypeRFonts.openStore();
      const item=await new Promise((ok,no)=>{
        const req=db.transaction("files").objectStore("files").get("/fixture");
        req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error);
      });
      const {file,data}=item;
      const bytes=new Uint8Array(await file.arrayBuffer());
      const report={layers:doc.state.layers.map(l=>l.name),undo:doc.historyIndex,
        pixel:[...ctx.getImageData(43,70,1,1).data],dirty:PS.isDirty(doc),
        setting:localStorage.getItem("typer.web.test-transfer"),account:JSON.parse(localStorage.getItem("typer.web.generative")),
        valid:data.self===data&&data.a.buffer===data.b.buffer&&data.a[0]===.5&&Number.isNaN(data.a[1])&&data.b[0]===Infinity&&Object.is(data.b[1],-0)&&file.name==="épisode.bin"&&bytes.length===9*1024*1024+777&&bytes.every(v=>v===117)};
      PS.ops.undo();report.afterUndo=doc.state.layers.map(l=>l.name);
      PS.ops.redo();report.afterRedo=doc.state.layers.map(l=>l.name);
      return report;
    });
    assert.deepEqual(out,{...state,pixel:[23,75,237,255],dirty:true,setting:"Français 漢字",account:{service:"gemini"},valid:true,
      afterUndo:state.layers.slice(0,-1),afterRedo:state.layers});
    assert.deepEqual(page.problems,[]);
    // A migrated tab still uses IndexedDB. Its failed cleanup must not
    // stop recovery of a page edited in the same pass on the native side.
    const mixed=await page.evaluate(async()=>{
      await TypeRSession.restoring();
      const {app,ops}=TypeRPhotoshop,imported=app.docs.find(d=>d.name==="Épisode 17.psd");
      const next=ops.newDocument({name:"Suite",width:94,height:157,resolution:72,background:"#ffffff"});
      ops.newText(11,14,"Peindre");
      await TypeRSession.flush();
      if(!TypeRSession.isKept(next))throw Error("Native page was not kept");
      const transact=IDBDatabase.prototype.transaction;
      let refused=false,saved=false;
      IDBDatabase.prototype.transaction=function(stores,mode,...rest){
        if(!refused&&mode==="readwrite"&&Array.isArray(stores)&&stores.includes("documents")){
          refused=true;
          throw new DOMException("Test unavailable store","QuotaExceededError");
        }
        return transact.call(this,stores,mode,...rest);
      };
      try{
        ops.closeDoc(imported);
        ops.newText(18,33,"Après fermeture");
        await TypeRSession.flush();
        saved=TypeRSession.isKept(next);
      }finally{IDBDatabase.prototype.transaction=transact;}
      await TypeRSession.flush();
      return {refused,saved,names:app.docs.map(d=>d.name)};
    });
    assert.deepEqual(mixed,{refused:true,saved:true,names:["Suite"]});
    await page.reload();
    assert.deepEqual(await page.evaluate(async()=>{
      await TypeRSession.restoring();
      return TypeRPhotoshop.app.docs.map(doc=>[doc.name,doc.state.layers.map(l=>l.name).slice(-2)]);
    }),[["Suite",["Peindre","Après fermeture"]]]);
    assert.deepEqual(page.problems.map(log=>log[0]),["TypeR web: could not keep the open documents"]);
    console.log("OK migrated tab cleanup retries without losing the following native edit");
    assert.deepEqual(fs.readdirSync(path.join(source.profile,"IndexedDB")),before);
    console.log("OK session, history, pixels, >8 MiB File, shared typed arrays, settings, no credentials, no overwrite");
  }finally{
    try{if(original)await original.close();if(page)await page.close();}finally{source.remove();dest.remove();}
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
