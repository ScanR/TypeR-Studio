"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const make=require("./channels.cjs");
test("The worker and host share PackBits and keep the original layer records",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  assert.equal(await app.evaluate(()=>TypeRDesktop.rasterReady),true);
  await app.evaluate(async source=>{
    const make=Function("return ("+source+")")();
    const ready=worker=>new Promise((resolve,reject)=>{
      worker.onerror=e=>reject(Error(e.message));
      worker.onmessage=({data})=>data.ready&&resolve(worker);
    });
    const [regular,rust]=await Promise.all([ready(new Worker("psd-worker.js")),ready(TypeRDesktop.createPsdWorker())]);
    window.runChannels=async spec=>{
      const save=async(worker,host)=>{
        const job=make(spec),transfers=[];
        if(host){
          const codec=TypeRDesktop.preparePsd(job.psd,job.options);
          if(job.psd.imageData)await codec.add(job.psd,transfers,-1);
          const scan=async(node,i)=>{
            if(node.children){
              for(const child of node.children)await scan(child,1);
            }else if(!await codec.add(node,transfers,i)&&node.typerChannels){
              throw Error("Double compression");
            }
          };
          for(const [i,node]of job.psd.children.entries())await scan(node,i);
          await codec.finish();
        }
        const start=performance.now();
        return new Promise((ok,no)=>{
          worker.onmessage=({data})=>data.error?no(Error(data.error)):ok({bytes:data.result,parts:data.packed,packed:data.assembled,
            packets:transfers.length,time:performance.now()-start});
          worker.postMessage({id:1,type:"write",payload:job},transfers);
        });
      };
      const a=await save(regular,false),b=await save(rust,!!spec.host);
      const at=a.bytes.findIndex((v,i)=>v!==b.bytes[i]);
      return {bytes:a.bytes.length,expected:a.bytes.slice(at,at+12).join(),actual:b.bytes.slice(at,at+12).join(),
        size:b.bytes.length,at,assembled:b.packed,packets:b.packets,parts:b.parts??null,web:a.time,desktop:b.time};
    };
  },String(make));
  let bytes=0,cases=0;
  for(const kind of ["tiny","pin","groups","runs","colours","dense"])for(const gray of [false,true])for(const large of [false,true]){
    const layers=kind==="dense"?24:kind==="tiny"?53:17;
    const opts={kind,gray,large,width:kind==="runs"?1031:large?667:207,height:large?431:137,
      layers,host:large&&kind!=="groups",trim:!large||kind!=="pin",root:kind!=="groups"};
    await t.test(JSON.stringify(opts),async()=>{
      const row=await app.evaluate(spec=>runChannels(spec),opts,40000);
      assert.equal(row.packets,opts.host?2:0);
      assert.equal(row.parts,layers+(opts.root?2:0));
      if(kind==="dense"||opts.host&&kind!=="runs")assert.ok(row.assembled,"Layout did not run");
      if(kind==="groups")assert.equal(row.assembled,false);
      assert.ok(row.at===-1&&row.bytes===row.size,JSON.stringify(row));
      bytes+=row.bytes;cases++;
    });
  }
  t.diagnostic(cases+" complete PSD and PSB files, "+bytes+" bytes");
  assert.deepEqual(app.problems,[]);
});
