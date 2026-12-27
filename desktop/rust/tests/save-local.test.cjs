"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const path=require("node:path"),fs=require("node:fs");
const {launch,workspace}=require("./driver.cjs");
const exercise=require("./save-local.cjs");
test("Local PSD and PSB saves use the granted atomic writer",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const samples=[];
  for(const extension of ["psd","psb"]){
    for(const kind of ["color","mono","gray","trim","flat","blank","mask"]){
      samples.push({kind,extension});
    }
    for(const kind of ["color","mono","gray","mask"]){
      samples.push({kind,extension,reopen:true});
    }
    samples.push({kind:"color",extension,mode:"fallback"});
    samples.push({kind:"mono",extension,layers:0});
  }
  if(process.env.TYPER_LARGE_TESTS){
    samples.push({kind:"color",extension:"psb",large:true,reopen:true});
    samples.push({kind:"mono",extension:"psd",large:true});
  }
  const folder=path.join(work.dir,"local");
  fs.mkdirSync(folder);
  for(const [index,sample]of samples.entries()){
    await t.test(JSON.stringify(sample),async()=>{
      const f=path.join(folder,index+"."+sample.extension);
      await app.pick(f);
      const results=await app.evaluate(exercise,sample,120000);
      const last=results.at(-1),fallback=sample.mode==="fallback";
      assert.equal(last.size,fs.statSync(f).size);
      assert.equal(last.sha,last.reference,"the complete output differs from an in-memory export at byte "+last.diff);
      assert.equal(results.length,3);
      for(const [i,row] of results.entries()){
        assert.equal(row.mode,sample.kind==="gray"?1:3);
        assert.equal(row.psb,sample.extension==="psb");
        assert.ok(row.exact&&row.file&&!row.modified);
        assert.equal(row.direct,!fallback);
        assert.deepEqual(row.rect,results[0].rect);
        if(fallback)continue;
        assert.ok(row.plan>20&&row.slots>0);
        assert.ok(row.registered&&!row.dirty);
        if(sample.kind==="color"||sample.kind==="trim"||sample.kind==="mono"||sample.kind==="gray"){
          assert.ok(row.plan<row.size*.1,"unexpected return of full RGB channels");
          assert.equal(row.borrowed,i>0);
        }
      }
      fs.unlinkSync(f);
      assert.deepEqual(fs.readdirSync(folder),[]);
    });
  }
  await t.test("the compatibility writer also keeps its initial lease for large files",async()=>{
    const file=path.join(folder,"fallback.psd");
    fs.writeFileSync(file,"old");
    await app.pick(file);
    const result=await app.evaluate(async()=>{
      const dest=await showSaveFilePicker({suggestedName:"Save.psd"});
      const writer=TypeRDesktop.psdWriter(dest);
      const data=new Uint8Array(17*1024*1024+53);
      data[0]=23;data[data.length-1]=91;
      try{
        const saved=await writer.storeBytes(data);
        const first=await saved.slice(0,1).arrayBuffer();
        const last=await saved.slice(data.length-1,data.length).arrayBuffer();
        return [saved.size,new Uint8Array(first)[0],new Uint8Array(last)[0]];
      }finally{await writer.abort();}
    });
    assert.deepEqual(result,[17*1024*1024+53,23,91]);
    assert.equal(fs.statSync(file).size,result[0]);
    fs.unlinkSync(file);
  });
  const file=path.join(folder,"Conflicting save.psd");
  fs.writeFileSync(file,"before");
  await app.pick(file);
  await app.evaluate(async()=>{
    window.outgoing=await showSaveFilePicker({suggestedName:"Save.psd"});
    window.before=await outgoing.getFile();
  });
  await t.test("the private writer does not replace a custom save stream",async()=>{
    assert.ok(await app.evaluate(()=>{
      const method=outgoing.createWritable;
      outgoing.createWritable=(...args)=>method.call(outgoing,...args);
      const refused=!TypeRDesktop.psdWriter(outgoing);
      delete outgoing.createWritable;
      return refused&&!TypeRDesktop.psdWriter({kind:"file",name:"Q.psd",key:outgoing.key,typerRustHandle:1});
    }));
  });
  await t.test("a stale receipt, rejected assembly or abort leaves the destination and file snapshot intact",async()=>{
    const result=await app.evaluate(async()=>{
      const w=TypeRDesktop.psdWriter(outgoing),id=await w.reserve();
      const request={writer:id,target:"layer",width:1024,height:43,trim:false};
      const data=new Uint32Array(1024*43);
      for(let i=0;i<data.length;i++)data[i]=0xff000000|(i*1931&0xffffff);
      const bytes=new Uint8Array(data.buffer);
      const receipt=await __typerTestCall("encode/psd",request,bytes);
      const conflict=await outgoing.createWritable().then(()=>false,e=>e.name);
      const failed=await w.store(receipt).then(()=>false,e=>e.name);
      await w.abort();
      const stale=await __typerTestCall("encode/psd",request,bytes).then(()=>false,e=>e.name);
      return [receipt.length,receipt[3],conflict,failed,stale,await before.text()];
    });
    assert.deepEqual(result,[44,128,"NoModificationAllowedError","DataError","InvalidStateError","before"]);
    assert.equal(fs.readFileSync(file,"utf8"),"before");
    assert.deepEqual(fs.readdirSync(folder),[path.basename(file)]);
  });
  await t.test("an external edit after the save starts is never overwritten",async()=>{
    await app.evaluate(async()=>{
      window.lease=TypeRDesktop.psdWriter(outgoing);
      await lease.reserve();
    });
    fs.writeFileSync(file,"changed elsewhere");
    const result=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,doc=PS.ops.newDocument({name:"Scan.psd",width:812,height:751,resolution:72,background:"#ffffff"});
      try{
        const result=await TypeRPSD.write(doc,doc.name,lease).then(()=>false,e=>e.name);
        return [result,await before.text(),lease.started];
      }finally{await lease.abort();PS.ops.closeDoc(doc);}
    });
    assert.deepEqual(result,["InvalidModificationError","before",true]);
    assert.equal(fs.readFileSync(file,"utf8"),"changed elsewhere");
    assert.deepEqual(fs.readdirSync(folder),[path.basename(file)]);
  });
  assert.deepEqual(app.problems,[]);
});
