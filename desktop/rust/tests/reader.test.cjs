"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {layered}=require("./psd-fixture.cjs");
test("Native layer reader against ag-psd",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(async()=>{
    const ready=worker=>new Promise((resolve,reject)=>{
      worker.onerror=e=>reject(Error(e.message));
      worker.onmessage=({data})=>data.ready&&resolve(worker);
    });
    const [regular,rust]=await Promise.all([ready(new Worker("psd-worker.js")),ready(TypeRDesktop.createPsdWorker())]);
    window.checkLayers=async(stale=false)=>{
      const file=stale?lastFile:await (await showOpenFilePicker())[0].getFile();
      window.lastFile=file;
      const decoded=async(worker,decoder)=>{
        const buffer=await file.arrayBuffer();
        return new Promise((ok,no)=>{
          worker.onmessage=({data})=>data.error?no(Error(data.error)):ok(data.result);
          worker.postMessage({id:1,type:"read",payload:{buffer,decoder}},decoder?[buffer,decoder]:[buffer]);
        });
      };
      const host=TypeRDesktop.psdReader(file),proxy=new MessageChannel();
      let calls=0,passed=0;
      proxy.port1.onmessage=({data})=>{calls++;host.port.postMessage(data);};
      host.port.onmessage=({data})=>{
        if(data.buffer)passed++;
        proxy.port1.postMessage(data,data.buffer?[data.buffer]:[]);
      };
      const expected=await decoded(regular);
      const actual=await decoded(rust,proxy.port2);
      proxy.port1.close();host.close();
      const a=actual.children[0],b=expected.children[0],results=[];
      if(!a?.imageData||!b?.imageData)throw Error("Invalid reference image");
      for(const field of ["layer","mask","realMask"]){
        const x=(field==="layer"?a:a[field])?.imageData,y=(field==="layer"?b:b[field])?.imageData;
        if(!x&&!y)continue;
        if(!x||!y||x.width!==y.width||x.height!==y.height||x.data.constructor!==y.data.constructor)throw Error(field+" format");
        const i=x.data.findIndex((v,i)=>!Object.is(v,y.data[i]));
        if(i!==-1)throw Error(JSON.stringify({field,i,v:x.data[i],expected:y.data[i]}));
        results.push([x.width,x.height,x.data.BYTES_PER_ELEMENT]);
      }
      return {calls,passed,results,slices:JSON.stringify(a.typerSlices)===JSON.stringify(b.typerSlices)};
    };
  });
  const w=561,h=473;
  for(const depth of [8,16,32])for(const compression of [0,1,2,3])for(const big of [false,true]){
    const spec={w,h,depth,compression,big,mode:big&&compression%2?1:3,mask:big||compression%2===0,alpha:compression!==0,flat:compression===1};
    await t.test(JSON.stringify(spec),async()=>{
      const file=path.join(work.dir,"ink"+depth+"-"+compression+(big?".psb":".psd"));
      fs.writeFileSync(file,layered(spec));
      await app.pick(file);
      const v=await app.evaluate(()=>checkLayers());
      const results=[[w,h,depth/8]];
      if(spec.mask)results.push([Math.ceil(w/2),Math.ceil(h/3),depth/8]);
      assert.deepEqual(v,{calls:1,passed:1,results,slices:true});
      if(depth===8&&compression===1&&big){
        fs.writeFileSync(file,"now changed");
        assert.deepEqual(await app.evaluate(()=>checkLayers(true)),{calls:1,passed:0,results,slices:true});
      }
      fs.unlinkSync(file);
    });
  }
  for(const [width,height,mode,alpha] of [[1000,655,3,true],[32768,2,1,false],[257,1027,3,false],[283,124,1,true]]){
    await t.test("Raw worker blocks "+[width,height,mode,alpha],async()=>{
      const file=path.join(work.dir,"raw"+width+".psd");
      fs.writeFileSync(file,layered({w:width,h:height,mode,compression:0,alpha,big:width>30000}));
      await app.pick(file);
      const v=await app.evaluate(()=>checkLayers());
      assert.deepEqual(v,{calls:0,passed:0,results:[[width,height,1]],slices:true});
      fs.unlinkSync(file);
    });
  }
  assert.deepEqual(app.problems,[]);
});
