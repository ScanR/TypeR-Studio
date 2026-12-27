"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const make=require("./channels.cjs");
test("Streaming host-compressed channels into the PSD worker",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=fs.readFileSync(path.resolve(__dirname,"../bridge/psd.js"),"utf8");
  const code=file.slice(file.indexOf("  desktop.preparePsd="),file.indexOf("\n}\n// Pass one compact"));
  const summary=await app.evaluate(async({code,factory})=>{
    if(!await TypeRDesktop.rasterReady)throw Error("missing raster module");
    const make=Function("return ("+factory+")")();
    const settings=[false,true].flatMap(gray=>[false,true].map(large=>({gray,large})));
    const actual=TypeRDesktop.createPsdWorker();
    const regular=new Worker("psd-worker.js");
    const open=worker=>new Promise((resolve,reject)=>{
      worker.onerror=e=>reject(Error(e.message));
      worker.onmessage=({data})=>{if(data.ready)resolve(data);};
    });
    let count=0,bytes=0,pending=0,retries=0,errors=0;
    const save=(worker,payload,transfer=[])=>new Promise((ok,no)=>{
      worker.onmessage=({data})=>data.error?no(Error(data.error)):ok(data);
      worker.postMessage({id:count+1,type:"write",payload},transfer);
    });
    try{
      const [ready]=await Promise.all([open(actual),open(regular)]);
      if(!ready.channelStream)throw Error("old protocol");
      for(const spec of settings){
        const pages={...spec,kind:"dense",width:616,height:512,layers:12};
        const reference=(await save(regular,make(pages))).result;
        for(const mode of ["live","composite","background","both","first","none"]){
          const job=make(pages),transfers=[],releases=new Map();
          const call=async(method,args,input)=>{
            const gate=new Promise(resolve=>releases.set(args.target,resolve));
            const data=await __typerTestCall(method,args,input);
            if(mode==="none"||mode==="first"&&args.target==="composite")return new Uint8Array(data);
            await gate;
            if(mode==="both"||mode===args.target){retries++;throw Error("force original pixels");}
            return new Uint8Array(data);
          };
          const desktop={};
          Function("desktop","call","compactCanvas",code)(desktop,call,null);
          const codec=desktop.preparePsd(job.psd,job.options);
          const scheduled=[await codec.add(job.psd,transfers,-1),await codec.add(job.psd.children[0],transfers,0)];
          if(!scheduled.every(Boolean))throw Error("image was not sent to host");
          if(mode==="none")await codec.finish();
          if(mode==="first"){
            const start=performance.now();
            while(!job.psd.typerChannels){
              if(performance.now()-start>2000)throw Error("early transfer");
              await new Promise(resolve=>setTimeout(resolve,2));
            }
          }
          const stream=codec.stream(transfers);
          if(stream){
            if(stream.count!==(mode==="first"?1:2))throw Error(mode+" unexpected packet count "+stream.count);
            pending+=stream.count;
            job.pending=stream;
          }else if(mode!=="none")throw Error("missing stream");
          const saving=save(actual,job,transfers);
          releases.get("background")();
          await new Promise(resolve=>setTimeout(resolve,4));
          releases.get("composite")();
          const tested=await saving;
          if((tested.overlapped||0)!==(stream?.count||0)||tested.packed!==14)throw Error("incomplete "+[mode,tested.packed,tested.overlapped]);
          const result=tested.result;
          if(result.length!==reference.length||!result.every((v,i)=>v===reference[i]))throw Error("channel difference "+JSON.stringify({spec,mode}));
          bytes+=result.length;count++;
        }
      }
      for(const mode of ["bad-count","duplicate","unknown","error"]){
        const job=make({kind:"dense",width:40,height:30,layers:0});
        const {port1,port2}=new MessageChannel();
        job.pending={count:mode==="bad-count"?7:2,port:port2};
        const image=job.psd.imageData;
        delete job.psd.imageData;delete job.psd.children[0].imageData;
        job.psd.typerPending=0;job.psd.children[0].typerPending=1;
        const fail=save(actual,job,[port2]);
        port1.postMessage({id:mode==="unknown"?35:0,error:mode==="error",imageData:image});
        port1.postMessage({id:0,imageData:image});
        try{await fail;}catch(e){if(!String(e).includes("Incomplete PSD"))throw e;errors++;}
        finally{port1.close();}
      }
    }finally{regular.terminate();actual.terminate();}
    return {count,bytes,pending,retries,errors};
  },{factory:String(make),code},90000);
  t.diagnostic(JSON.stringify(summary));
  assert.equal(summary.count,24);assert.equal(summary.pending,36);assert.equal(summary.errors,4);
  assert.equal(summary.retries,16);
  assert.deepEqual(app.problems,[]);
});
test("An opaque grey scan and a colour scan that changes on its last pixel",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const values=await app.evaluate(async()=>{
    if(!await TypeRDesktop.rasterReady)throw Error("missing raster module");
    const width=783,height=557,passed=[];
    for(const mode of [0,1,2]){
      const raw=new Uint8ClampedArray(width*height*4);
      for(let i=0;i<raw.length;i+=4){
        const shade=(i*37>>3)&255;
        raw[i]=raw[i+1]=raw[i+2]=shade;
        raw[i+3]=255;
      }
      if(mode)raw[raw.length-mode]^=1;
      for(const [index,target]of [[-1,"composite"],[0,"background"],[1,"layer"]]){
        const settings={trimImageData:true,psb:index===1};
        const full=await __typerTestCall("encode/psd",{width,height,target,trim:true,gray:false,large:settings.psb},raw);
        const codec=TypeRDesktop.preparePsd({width,height},settings),list=[];
        const node={imageData:{width,height,data:raw,typerImage:true}};
        if(!await codec.add(node,list,index))throw Error("expected host");
        await codec.finish();
        const bytes=new Uint8Array(full);
        if(!node.typerChannels||list[0]!==node.typerChannels.buffer||node.typerChannels.length!==bytes.length||
          !bytes.every((v,i)=>v===node.typerChannels[i]))throw Error("wrong channel "+[mode,target]);
        passed.push(bytes.length);
      }
    }
    return passed;
  },null,40000);
  assert.equal(values.length,9);
  assert.deepEqual(app.problems,[]);
});
