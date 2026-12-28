"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const make=require("./channels.cjs");
test("Streaming host-compressed channels into the PSD worker",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=fs.readFileSync(path.resolve(__dirname,"../bridge/psd.js"),"utf8");
  const engine=fs.readFileSync(path.resolve(__dirname,"../bridge/engine.js"),"utf8");
  const code=engine.slice(engine.indexOf("function retirePixels("),engine.indexOf("function sendCanvas("))+
    file.slice(file.indexOf("  desktop.preparePsd="),file.indexOf("\n}\n// Pass one compact"));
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
          const inputs=[job.psd,job.psd.children[0]].map(node=>node.imageData.data.buffer);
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
          if(inputs.some((buffer,i)=>!!buffer.byteLength!==(mode==="none"||mode==="first"&&i===0)))
            throw Error("snapshot lifetime "+mode);
          if((tested.overlapped||0)!==(stream?.count||0)||tested.packed!==14)throw Error("incomplete "+[mode,tested.packed,tested.overlapped]);
          const result=tested.result;
          if(result.length!==reference.length||!result.every((v,i)=>v===reference[i]))throw Error("channel difference "+JSON.stringify({spec,mode}));
          bytes+=result.length;count++;
        }
      }
      // A retry is still needed if the same snapshot belongs to another
      // host job or has already left the page through the ordinary transfer.
      for(const mode of ["both","after","before","attached"]){
        const job=make({kind:"dense",width:516,height:512,layers:0});
        const data=job.psd.children[0].imageData.data;
        job.psd.imageData.data=data;
        const reference=(await save(regular,job)).result;
        const desktop={},list=[],done=[];
        const call=async()=>{if(mode!=="before")await new Promise(yes=>done.push(yes));throw Error("retry");};
        Function("desktop","call","compactCanvas",code)(desktop,call,null);
        const codec=desktop.preparePsd(job.psd,job.options);
        await codec.add(job.psd,list,-1);
        if(mode==="attached")list.push(data.buffer);
        else await codec.add(job.psd.children[0],list,0);
        if(mode==="after"){
          done.pop()();
          await new Promise(yes=>setTimeout(yes,1));
          if(list.length!==1)throw Error("first failed channel not returned");
        }
        job.pending=codec.stream(list);
        const reading=save(actual,job,list);
        done.reverse().forEach(release=>release());
        const bytes=(await reading).result;
        if(bytes.length!==reference.length||!bytes.every((v,i)=>v===reference[i]))throw Error("shared channel "+mode);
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
test("One compressed grey stream is restored into each RGB plane in saved files",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    await TypeRDesktop.rasterReady;
    const run=(worker,payload,transfer)=>new Promise((yes,no)=>{
      worker.onerror=e=>no(Error(e.message));
      worker.onmessage=({data})=>data.error?no(Error(data.error)):yes(data);
      worker.postMessage({id:1,type:"write",payload},transfer);
    });
    const create=worker=>new Promise((yes,no)=>{
      worker.onerror=e=>no(Error(e.message));
      worker.onmessage=({data})=>data.ready&&yes(data);
    });
    const a=TypeRDesktop.createPsdWorker(),b=new Worker("psd-worker.js");
    const [features]=await Promise.all([create(a),create(b)]);
    if(!features.sharedGray)throw Error("missing colour plane negotiation");
    let bytes=0,transfers=0,regular=0,saved=0;
    try{
      for(const large of [true,false])for(const simple of [false,true])for(const noBackground of [false,true]){
        const width=690,height=533;
        const picture=()=>{
          const data=new Uint8ClampedArray(width*height*4);
          for(let i=0;i<width*height;i++){
            const v=simple?177:((i*37^(i>>3))>>>0)%255;
            data[i*4]=v;data[i*4+1]=v;data[i*4+2]=v;data[i*4+3]=255;
          }
          return {width,height,data,typerImage:true};
        };
        const psd={width,height,colorMode:3,bitsPerChannel:8,imageData:picture(),
          children:[{name:"Papier",imageData:picture()},{name:"Scan",imageData:picture(),top:7,left:-3}]};
        const options={trimImageData:true,noBackground,psb:large};
        const reference=await run(b,{psd,options},[]);
        const codec=TypeRDesktop.preparePsd(psd,options,features),list=[];
        await codec.add(psd,list,-1);
        for(let i=0;i<psd.children.length;i++)await codec.add(psd.children[i],list,i);
        await codec.finish();
        const nodes=[psd,...psd.children];
        if(nodes.some((row,i)=>row.typerChannels?.[0]!==([1,noBackground?2:1,2][i])))throw Error("not compacted");
        for(const node of nodes){
          const v=node.typerChannels;
          transfers+=v.byteLength;
          saved+=new DataView(v.buffer,v.byteOffset,v.byteLength).getUint32(v[0]*4,true)*2;
        }
        const result=await run(a,{psd,options,remember:[0,1]},list);
        if(simple===result.assembled)throw Error("unexpected writer");
        const output=result.result.bytes;
        if(!result.assembled)regular++;
        const length=output.byteLength;
        if(length!==reference.result.byteLength||!output.every((v,i)=>v===reference.result[i]))throw Error("channel layout "+[large,simple,noBackground]);
        bytes+=length;
        if(!simple){
          for(let i=0;i<2;i++){
            const parts=result.result.scans[i].channels;
            const colors=parts.filter(c=>c.id>=0);
            if(colors.length!==3||colors[0].end>colors[1].start||colors[1].end>colors[2].start)throw Error("scan offsets");
          }
        }
      }
      return {bytes,transfers,saved,regular};
    }finally{a.terminate();b.terminate();}
  },null,60000);
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.regular,4);
  assert.ok(report.saved>report.transfers);
  assert.deepEqual(app.problems,[]);
});
