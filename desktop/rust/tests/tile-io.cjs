"use strict";
// Measure both sides of UpscaleR inference without timing the neural
// network. The input and result are captured exactly at the model boundary.
async function fixture({benchmark=false,scalar=false,original=false}={}){
  const script=await(await fetch("upscale-worker.js")).text();
  const part=script.slice(0,script.indexOf("self.onmessage ="));
  if(!part.includes("function draw("))throw Error("Unable to load UpscaleR worker");
  const hook=part.includes("upscale_grid")?"raster=job.api;":"";
  const run=Function("postMessage","job","return (async()=>{\n"+part+"\n"+hook+
    "\nscale=job.scale;device='WebGPU';custom=job.custom;infer=job.infer;"+
    "const geometry=grid(job.width,job.height,job.limit);"+
    "const ok=await draw(job.src,job.dst,job.mono,geometry);return {ok,geometry};})()");
  let module;
  if(hook&&!original)module=await WebAssembly.compile(await __typerTestCall("raster",{scalar}));
  const api=module&&new WebAssembly.Instance(module,{math:Math}).exports;
  const half=self.Float16Array||Uint16Array;
  const bytes=v=>new Uint8Array(v.buffer,v.byteOffset,v.byteLength);
  const digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),n=>n.toString(16).padStart(2,"0")).join("");
  const input=(w,h)=>{
    const data=new Uint32Array(w*h);
    let seed=9421;
    for(let i=0;i<data.length;i++)data[i]=seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    for(let i=0;i<Math.min(256,data.length);i++)data[i]=(255-i)*16777216+i*65793;
    return {canvas:{width:w,height:h},getImageData(x,y,width,height){
      if(x!==0||width!==w||y+height>h)throw Error("Wrong strip");
      return {data:bytes(data.subarray(y*w,(y+height)*w))};
    }};
  };
  async function one({width,height,channels=3,colors=3,nhwc=false,interleaved=false,border=24,single=false,outFloat=single,mono=false,
    scale=2,tileW=0,tileH=0,limit=400},native,repeat=1){
    const src=input(width,height);
    const step=n=>16*Math.ceil(n/Math.ceil(n/limit)/16);
    const dx=tileW?tileW-2*border:step(width),dy=tileH?tileH-2*border:step(height);
    const tw=dx+2*border,th=dy+2*border;
    const elements=tw*th*colors*scale*scale;
    const predictions=outFloat?new Float32Array(elements):new half(elements);
    if(outFloat){
      for(let i=0;i<elements;i++)predictions[i]=i%29===5?NaN:((i*937)%14493-2000)/10358;
    }else{
      const data=new Uint16Array(predictions.buffer);
      for(let i=0;i<data.length;i++)data[i]=i*39383;
    }
    const chunks=[];
    const capture=!benchmark;
    let progress=0,calls=0,rendered=0,read=0,collected=0;
    let prep=0,applied=0,rem=0;
    const engine=native&&{
      ...api,
      upscale_input(...args){const p=api.upscale_input(...args);if(!p)throw Error("input fallback");read++;return p;},
      upscale_draw(...args){const p=api.upscale_draw(...args);if(!p)throw Error("draw fallback");rendered++;return p;}
    };
    const custom={type:single?"float32":"float16",width:tileW,height:tileH,channels,colors,nhwc,interleaved,border};
    const lines=Math.ceil(height/dy),tiles=Math.ceil(width/dx),count=lines*tiles;
    const dst={createImageData:(w,h)=>new ImageData(w,h),putImageData(tile,x,y){
      applied+=performance.now()-rem;
      if(tile.width!==Math.min(dx*scale,width*scale-x)||tile.height!==Math.min(dy*scale,height*scale-y))throw Error("Tile overlap");
      if(capture)chunks.push(bytes(tile.data).slice());
      else if(calls===1||calls===count)chunks.push(bytes(tile.data).slice(0,16384));
      collected+=tile.width*tile.height;
      rem=performance.now();
    }};
    const infer=async(pixels,w,h)=>{
      prep+=performance.now()-rem;
      if(w!==tw||h!==th||pixels.length!==channels*tw*th)throw Error("Tensor shape");
      if(capture)chunks.push(bytes(pixels).slice());
      else if(calls===0||calls===count-1)chunks.push(bytes(pixels).slice(0,16384));
      calls++;
      rem=performance.now();
      return predictions;
    };
    const post=p=>{if(p.done!==++progress||p.count!==count)throw Error("Inconsistent progress");};
    const times=[];
    let geometry;
    for(let i=0;i<repeat;i++){
      progress=calls=rendered=read=collected=prep=applied=0;
      rem=performance.now();
      const start=rem;
      const result=await run(post,{scale,width,height,custom,mono,src,dst,infer,limit,api:engine||undefined});
      const ms=performance.now()-start;
      if(!result.ok||progress!==count||calls!==count||collected!==width*height*scale*scale||
          native&&(rendered!==count||read!==count||!result.geometry.compiled))throw Error("Incomplete tiles "+JSON.stringify({result,count,progress,read,rendered}));
      times.push({ms,prep,applied});geometry=result.geometry;
    }
    const aggregate=new Blob(chunks);
    const hash=await digest(await aggregate.arrayBuffer());
    const median=k=>times.map(r=>r[k]).sort((a,b)=>a-b)[Math.floor(times.length/2)];
    return {hash,count,bytes:aggregate.size,ms:median("ms"),prep:median("prep"),applied:median("applied"),work:geometry.work};
  }
  if(benchmark){
    const plans=[
      ["page",{width:1400,height:2048,mono:true}],
      ["cover",{width:1400,height:2048}],
      ["rgba",{width:848,height:1200,scale:3,limit:208,single:true,channels:4,colors:4,nhwc:true,interleaved:true}]];
    const results={};
    for(const [name,opts]of plans)results[name]=await one(opts,!!api,3);
    return {...results,hash:plans.map(([name])=>results[name].hash).join("-")};
  }
  if(!api)throw Error("Missing UpscaleR engine");
  return async spec=>{
    const ref=await one(spec,false);
    const actual=await one(spec,true);
    if(ref.hash!==actual.hash||ref.bytes!==actual.bytes||ref.work!==actual.work)throw Error(JSON.stringify({spec,ref,actual}));
    return {bytes:actual.bytes,tiles:actual.count};
  };
}
module.exports=fixture;
