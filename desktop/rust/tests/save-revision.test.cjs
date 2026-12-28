"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Local saves keep the revision inspected before encoding",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const folder=path.join(work.dir,"revisions");
  fs.mkdirSync(folder);
  for(const name of ["small.psd","large.psb"]){
    const file=path.join(folder,name),small=name.endsWith(".psd");
    const prepare=async()=>{
      fs.writeFileSync(file,"first");
      fs.utimesSync(file,1704240000,1704240000);
      await app.pick(file);
      await app.evaluate(async({name,w})=>{
        const {ops}=TypeRPhotoshop,handle=await showSaveFilePicker({suggestedName:name});
        const doc=ops.newDocument({name,width:w,height:w,resolution:72,background:"#ffffff"});
        doc.handle=handle;
        ops.fileWritten(doc,await handle.getFile());
        ops.newText(32,32,"Our correction");
      },{name,w:small?229:603});
    };
    const close=()=>app.evaluate(()=>TypeRPhotoshop.ops.closeDoc(TypeRPhotoshop.app.doc));
    const saved=()=>app.evaluate(async()=>{
      const PS=TypeRPhotoshop,doc=PS.app.doc;
      const ok=await TypeRApp.save(doc,{automatic:true,quiet:true});
      return {ok,dirty:PS.isDirty(doc),prompt:!!document.querySelector("dialog[open]")};
    });
    await t.test(name+" replaced with the same length and date",{skip:process.platform==="win32"},async()=>{
      await prepare();
      try{
        const temp=path.join(folder,"other.psd");
        fs.writeFileSync(temp,"other");
        fs.utimesSync(temp,1704240000,1704240000);
        fs.renameSync(temp,file);
        assert.deepEqual(await saved(),{ok:false,dirty:true,prompt:false});
        assert.equal(fs.readFileSync(file,"utf8"),"other");
      }finally{await close();}
    });
    await t.test(name+" overwritten in place with a restored modification date",{skip:process.platform==="win32"},async()=>{
      await prepare();
      try{
        fs.writeFileSync(file,"their");
        fs.utimesSync(file,1704240000,1704240000);
        assert.deepEqual(await saved(),{ok:false,dirty:true,prompt:false});
        assert.equal(fs.readFileSync(file,"utf8"),"their");
      }finally{await close();}
    });
    await t.test(name+" automatic save does not recreate a removed file",async()=>{
      await prepare();
      try{
        fs.unlinkSync(file);
        assert.deepEqual(await saved(),{ok:false,dirty:true,prompt:false});
        assert.equal(fs.existsSync(file),false);
      }finally{await close();}
    });
    await t.test(name+" edited between checking the destination and opening the writer",async()=>{
      await prepare();
      try{
        await app.evaluate(()=>{
          const D=TypeRDesktop,doc=TypeRPhotoshop.app.doc;
          const original=D.psdRevision;
          if(!original)throw Error("No native PSD revision check");
          D.psdRevision=async(...args)=>{
            const result=await original(...args);
            D.psdRevision=original;
            await new Promise(resolve=>{window.resumeSave=resolve;});
            return result;
          };
          window.pendingSave=TypeRApp.save(doc,{automatic:true,quiet:true});
        });
        await app.waitForFunction(()=>!!window.resumeSave);
        fs.writeFileSync(file,"their new file");
        const state=await app.evaluate(async()=>{
          resumeSave();delete window.resumeSave;
          const ok=await pendingSave;delete window.pendingSave;
          return {ok,dirty:TypeRPhotoshop.isDirty(TypeRPhotoshop.app.doc),prompt:!!document.querySelector("dialog[open]")};
        });
        assert.deepEqual(state,{ok:false,dirty:true,prompt:false});
        assert.equal(fs.readFileSync(file,"utf8"),"their new file");
      }finally{await close();}
    });
    await t.test(name+" manual Save respects cancellation and an explicit replacement",async()=>{
      await prepare();
      try{
        fs.writeFileSync(file,"their change");
        for(const replace of [false,true]){
          await app.evaluate(()=>{window.pendingSave=TypeRApp.save(TypeRPhotoshop.app.doc,{quiet:true});});
          await app.waitForSelector("#modal[open] .modal__foot .btn--main");
          const result=await app.evaluate(async replace=>{
            const buttons=document.querySelectorAll("#modal[open] .modal__foot button");
            if(buttons.length!==3)throw Error("Missing file conflict dialog");
            buttons[replace?2:0].click();
            const ok=await pendingSave;delete window.pendingSave;
            return {ok,dirty:TypeRPhotoshop.isDirty(TypeRPhotoshop.app.doc)};
          },replace);
          assert.deepEqual(result,{ok:replace,dirty:!replace});
          if(!replace)assert.equal(fs.readFileSync(file,"utf8"),"their change");
          else assert.equal(fs.readFileSync(file).toString("ascii",0,4),"8BPS");
        }
      }finally{await close();}
    });
    await t.test(name+" two automatic saves use the new revision each time",async()=>{
      await prepare();
      try{
        assert.deepEqual(await saved(),{ok:true,dirty:false,prompt:false});
        assert.equal(fs.readFileSync(file).toString("ascii",0,4),"8BPS");
        await app.evaluate(()=>{TypeRPhotoshop.ops.newText(60,80,"Second change");});
        assert.deepEqual(await saved(),{ok:true,dirty:false,prompt:false});
        assert.ok(await app.evaluate(async()=>{
          const lib=await TypeRPSD.library(),handle=TypeRPhotoshop.app.doc.handle;
          const raw=lib.readPsd(await (await handle.getFile()).arrayBuffer(),{useRawData:true,skipCompositeImageData:true});
          return raw.children.some(node=>node.text?.text==="Second change");
        }));
      }finally{await close();}
    });
  }
  assert.deepEqual(fs.readdirSync(folder).sort(),["large.psb","small.psd"]);
  assert.deepEqual(app.problems,[]);
});
