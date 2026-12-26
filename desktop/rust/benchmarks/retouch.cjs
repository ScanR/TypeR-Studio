"use strict";
// This function runs verbatim in both shipped engines. Generate raw pixels,
// independent of browser antialiasing. Include worker startup and round trips
// in the timings, hash each result after the stopwatch has stopped.
module.exports=async function retouch(which){
  const [width,height]={
    selection:[1600,2100],patch:[940,820],inpaint:[483,386],align:[830,1140]
  }[which];
  const n=width*height,data=new Uint8ClampedArray(4*n),target=new Uint8ClampedArray(4*n);
  const mask=new Uint8Array(n),cx=width/2,cy=height/2,r=Math.min(cx,cy)*0.56;
  let seed=9103467;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const d=Math.hypot(x-cx,y-cy);
    const inside=d<r;
    const i=y*width+x;
    const gray=Math.abs(d-r)<2.5?0:inside?((x%7<3&&y%7<3)?107:224):248;
    const v=which==="selection"?gray:(((x%13+y%19)*5+(x>>3)*7+(y>>4)*13+rand()%18)&255);
    data[4*i]=v;data[4*i+1]=v;data[4*i+2]=v;data[4*i+3]=255;
    target[4*i]=(x*3+y*3)&255;target[4*i+1]=(x+y*5)&255;target[4*i+2]=v;target[4*i+3]=255;
    mask[i]=which==="inpaint"?(x>cx-67&&x<cx+72&&y>cy-47&&y<cy+63?1:0):inside?255:0;
  }
  let id=0,worker;
  const ask=(type,payload,transfer=[],options)=>new Promise((resolve,reject)=>{
    const seq=++id;
    worker.onmessage=({data})=>{
      if(data.id!==seq||data.progress!==undefined)return;
      if(data.error)reject(Error(data.error));else resolve(data.result);
    };
    worker.onerror=e=>reject(Error(e.message));
    worker.postMessage({id:seq,type,payload,options},transfer);
  });
  const result={};
  let start,output;
  try{
    if(which==="selection"){
      const key="selection";
      start=performance.now();
      worker=TypeRDesktop.createSelectionWorker?.()||new Worker("quick-select-worker.js");
      await ask("page",{width,height,key,data:data.buffer},[data.buffer]);
      result.prepareMs=performance.now()-start;
      const coords=[cx-6,cy,cx-3,cy-11,cx,cy-20,cx+3,cy-35,cx+4,cy-42];
      for(const final of [false,true]){
        const points=new Float32Array(coords);
        const t=performance.now();
        const region=await ask("select",{key,size:27,points,final,enhance:true},[points.buffer]);
        result[final?"finalMs":"previewMs"]=performance.now()-t;
        if(!region?.mask?.length)throw Error("No mask");
        output=region.mask;
      }
      if(worker.backend==="worker")throw Error("Native selection fallback");
    }else if(which==="patch"){
      const payload={width,height,mask,source:data,target,mode:"normal",diffusion:5};
      start=performance.now();
      if(TypeRDesktop.patchBlend)output=await TypeRDesktop.patchBlend(payload);
      else{
        worker=new Worker("patch-blend.js");
        output=await ask("patch",payload,[data.buffer,mask.buffer,target.buffer]);
      }
    }else if(which==="inpaint"){
      const source=new Uint8Array(n).fill(1);
      const payload={width,height,data,source,mask},options={mirror:true,adapt:true,tone:true};
      start=performance.now();
      if(TypeRDesktop.inpaint)output=await TypeRDesktop.inpaint(payload,options);
      else{
        worker=new Worker("inpaint.js");
        output=await ask("inpaint",payload,[data.buffer,mask.buffer,source.buffer],options);
      }
    }else{
      // Non-repeating details with a shared crop and known page offset.
      for(let j=0;j<3200;j++){
        const x0=rand()*3,y0=rand()*4,w=rand()%33+1,h=rand()%34+1,v=rand();
        for(let y=y0;y<y0+h;y++)for(let x=x0;x<x0+w;x++){
          const i=4*(y*width+x);
          data[i]=v;data[i+1]=v;data[i+2]=v;
        }
      }
      const layers=[
        {width,height,id:1,fixed:true,x:0,y:0,data:data.buffer},
        {width,height,id:2,fixed:false,x:11,y:-7,data:data.slice().buffer}
      ];
      start=performance.now();
      worker=TypeRDesktop.createAlignmentWorker?.()||new Worker("align-worker.js");
      const found=await ask("analyse",{layers,projection:"auto"},layers.map(l=>l.data));
      if(found.moves.length!==1||found.moves[0].shift?.join()!=="-11,7")throw Error(JSON.stringify(found));
      result.analyseMs=performance.now()-start;
      const t=performance.now();
      const warped=await ask("warp",{width,height,x:3,y:9,data:target.buffer,matrix:[1.02,-.023,4.1,.025,1.02,-2.1,0,0,1]},[target.buffer]);
      result.warpMs=performance.now()-t;
      output=new Uint8Array(warped.data);
    }
    result.ms=performance.now()-start;
  }finally{worker?.terminate();}
  if(!output?.byteLength)throw Error("Empty "+which);
  result.bytes=output.byteLength;
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",output));
  result.hash=Array.from(digest,x=>x.toString(16).padStart(2,"0")).join("");
  return result;
};
