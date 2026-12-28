// The same asynchronous interface as studio-worker. Leave image bytes in
// typed buffers, including the optional displacement field, across the IPC.
desktop.filter=async ({mode,v,pixels,mask},signal)=>{
  const {width,height,data}=pixels;
  let input=data;
  if (mask || v.map) {
    const {cols,rows,dx,dy}=v.map || {};
    const arrays=[data];
    if (mask) arrays.push(mask.data);
    if (v.map) {
      arrays.push(new Uint8Array(dx.buffer,dx.byteOffset,dx.byteLength),new Uint8Array(dy.buffer,dy.byteOffset,dy.byteLength));
      v={cols,rows};
    }
    input=new Uint8Array(arrays.reduce((n,a)=>n+a.byteLength,0));
    let offset=0;
    for (const array of arrays) {input.set(array,offset);offset+=array.byteLength;}
  }
  const bytes=await call("engine/filter",{mode,v,width,height,mask:!!mask},input,signal);
  return new ImageData(new Uint8ClampedArray(bytes.buffer),width,height);
};
desktop.createFilterWorker=()=>{
  const controller=new AbortController();
  return {
    postMessage(data,options){
      // Fetch synchronously takes its own copy of the input bytes. Once
      // it has done so, honour the caller's transfer list just like the
      // web worker, instead of keeping a second page until a later GC.
      const request=desktop.filter(data,controller.signal);
      const transfer=Array.isArray(options)?options:options?.transfer;
      if(transfer?.length){
        try{structuredClone(null,{transfer});}
        catch(error){request.catch(()=>{});throw error;}
      }
      request.then(result=>{
        if (!controller.signal.aborted) this.onmessage?.({data:result});
      },error=>{if (!controller.signal.aborted) this.onerror?.(error);});
    },
    terminate(){controller.abort();}
  };
};
let compactCanvas,expandPicture,drawPicture,supportsCompactPicture;
// Only scratch arrays that we allocated here. fetch snapshots its body
// before returning and a Blob constructor has already copied its bytes.
// UpscaleR and the model workers can still reuse their original pixels.
function retirePixels(bytes){
  if(bytes?.byteLength>=262144){
    try{structuredClone(null,{transfer:[bytes.buffer]});}catch{ /* Collected normally. */ }
  }
}
function sendCanvas(method,args,pixels,signal){
  const packed=args.jpeg?null:compactCanvas?.(pixels);
  if(packed)args.channels=packed.channels;
  const request=call(method,args,packed?.data||pixels,signal);
  retirePixels(packed?.data);
  return request;
}
desktop.encodeImage=async(canvas,type,quality)=>{
  const {width,height}=canvas;
  if((type!=="image/png" && type!=="image/jpeg") || !width || !height || width>60000 ||
      height>60000 || width*height>32*1024*1024)return null;
  try{
    const {data}=canvas.getContext("2d").getImageData(0,0,width,height);
    const request=sendCanvas("encode/canvas",{width,height,quality,jpeg:type==="image/jpeg"},data);
    retirePixels(data);
    const bytes=await request;
    if(!bytes)return null;
    const blob=new Blob([bytes],{type});
    retirePixels(bytes);
    return blob;
  }catch{return null;}
};
desktop.optimizePng=async(blob,signal)=>{
  if(blob.size>128*1024*1024||signal?.aborted)return blob;
  const bytes=await call("encode/png",{},await blob.arrayBuffer(),signal);
  return bytes?.byteLength && bytes.byteLength<blob.size ? new Blob([bytes],{type:blob.type}):blob;
};
// Fit a generated crop without blocking the editor. Two grey previews
// and their validity masks are enough to test all relative positions.
desktop.fitGround=async(coarse,fine,signal)=>{
  const sizes=[coarse.w,coarse.h,fine.w,fine.h];
  if(sizes.some((s,i)=>s<8||s>(i<2?96:320)||!Number.isInteger(s)))return;
  const bytes=new Uint8Array(9*(coarse.w*coarse.h+fine.w*fine.h));
  let i=0;
  for(const image of [coarse,fine]){
    for(const src of [image.ref,image.pic,image.valid]){
      bytes.set(new Uint8Array(src.buffer,src.byteOffset,src.byteLength),i);
      i+=src.byteLength;
    }
  }
  try{
    const reply=await call("engine/ground",{sizes},bytes,signal);
    return reply?.transform;
  }catch{signal?.throwIfAborted();}
};
desktop.matchTones=async(part,page,mask,tones,gray,signal,detail=false,histogram=null)=>{
  const {width,height,data}=part;
  if(width*height>4194304 || detail&&Math.max(width,height)>131072 || page?.length!==data.length || mask?.length!==data.length)return false;
  // A Blob can arrive as an unreadable HTTPBodyStream on WebKit.
  if(histogram&&histogram.length!==data.length)return false;
  const bytes=new Uint8Array((histogram?4:3)*data.length);
  bytes.set(data);bytes.set(page,data.length);bytes.set(mask,data.length*2);
  if(histogram)bytes.set(histogram,data.length*3);
  const result=await call("engine/tones",{width,height,tones,gray,detail,histogram:!!histogram},bytes,signal).catch(()=>{signal?.throwIfAborted();return null;});
  if(!result || result.byteLength!==data.byteLength)return false;
  data.set(result);
  return true;
};
// Keep the source on the Rust side for the stroke's whole lifetime. Serialize
// operations so a fast pointer cannot reach the CPU before its page is ready.
desktop.createSelectionWorker=()=>{
  const owner=crypto.randomUUID?.()||String(Math.random());
  const keyOf=key=>owner+":"+key;
  let queue=Promise.resolve(),current,stopped=false,fallback=null;
  const dispatch=async({id,type,payload})=>{
    if(stopped)return;
    if(type==="page"){
      fallback?.terminate();
      fallback=null;
      current=keyOf(payload.key);
      const {width,height,data}=payload;
      try{
        return await call("quick/page",{key:current,width,height},new Uint8Array(data));
      }catch(error){
        // Some system webviews have a limit per IPC body on very tall pages.
        fallback=new Worker("quick-select-worker.js");
        fallback.onmessage=e=>{if(!stopped)worker.onmessage?.(e);};
        fallback.onerror=e=>{if(!stopped)worker.onerror?.(e);};
      }
    }
    if(fallback){
      fallback.postMessage({id,type,payload},type==="page"?[payload.data]:[]);
      return;
    }
    if(type==="clear")return current?call("quick/clear",{key:current}):true;
    const {size,enhance,points}=payload;
    const bytes=await call("quick/select",{key:keyOf(payload.key),size,enhance,final:payload.final},points);
    if(!(bytes instanceof Uint8Array))return bytes;
    const [left,top,width,height,rough]=new Uint32Array(bytes.buffer,0,5);
    return {left,top,width,height,rough:Boolean(rough),mask:bytes.subarray(20)};
  };
  const worker={
    postMessage(data){
      queue=queue.then(()=>dispatch(data)).then(result=>{
        if(!stopped&&result!==undefined)worker.onmessage?.({data:{id:data.id,result}});
      },error=>{if(!stopped)worker.onmessage?.({data:{id:data.id,error:error.message}});});
    },
    terminate(){
      stopped=true;
      fallback?.terminate();
      queue.finally(()=>{if(current)call("quick/clear",{key:current}).catch(()=>{});});
    },
    get backend(){return fallback?"worker":"rust";}
  };
  return worker;
};
let lastPatch=0;
desktop.patchBlend=async({width,height,target,source,mask,mode,diffusion},progress)=>{
  const n=width*height;
  if(n>16*1024*1024)return null;
  const bytes=new Uint8Array(9*n);
  bytes.set(target);
  bytes.set(source,4*n);
  bytes.set(mask,8*n);
  const id=++lastPatch;
  const stop=listen("patch-progress",msg=>{if(msg.id===id)progress?.(msg.progress);});
  try{
    const reply=await call("engine/patch",{width,height,mode,diffusion:Math.round(diffusion)||5,id},bytes);
    return reply?new Uint8ClampedArray(reply.buffer):null;
  }finally{stop();}
};
let lastFill=0;
desktop.inpaint=async({width,height,data,mask,source,heal=false},{mirror,adapt,tone}={},progress)=>{
  const n=width*height;
  if(n>4*1024*1024)return null;
  const bytes=new Uint8Array((heal?5:6)*n);
  bytes.set(data);
  bytes.set(mask,4*n);
  if(!heal)bytes.set(source,5*n);
  const id=++lastFill;
  const stop=listen("inpaint-progress",msg=>{if(msg.id===id)progress?.(msg.progress);});
  try{
    const reply=await call("engine/inpaint",{width,height,mirror,adapt,tone,heal,id},bytes);
    return reply?new Uint8ClampedArray(reply.buffer):null;
  }finally{stop();}
};
desktop.copyScreentone=({width,height,left,top,data})=>
  width*height<=4*1024*1024 ? call("engine/copy-tone",{width,height,left,top},data) : null;
// Keep the same request IDs and progress channel as align-worker. Very
// large chapters can still use the worker and transfer individual buffers.
desktop.align=async(type,payload,progress,signal)=>{
  if(type==="warp"){
    const {data,...info}=payload;
    if(data.byteLength>192*1024*1024)return null;
    const bytes=await call("align/warp",info,new Uint8Array(data),signal);
    if(!bytes)return null;
    const end=bytes.byteLength-16;
    const header=new DataView(bytes.buffer,end);
    return {data:bytes.buffer.slice(0,end),left:header.getInt32(0,true),top:header.getInt32(4,true),
      width:header.getInt32(8,true),height:header.getInt32(12,true)};
  }
  if(type!=="analyse")throw new TypeError("Unknown align operation");
  const {layers,projection}=payload;
  const length=layers.reduce((total,layer)=>total+layer.data.byteLength,0);
  if(layers.length<2 || layers.length>64 || length>192*1024*1024)return null;
  const job=crypto.randomUUID();
  const cancel=()=>call("align/cancel",{job}).catch(()=>{});
  const data=new Uint8Array(length);
  let offset=0;
  const info=layers.map(({data:rgba,...layer})=>{
    data.set(new Uint8Array(rgba),offset);offset+=rgba.byteLength;return layer;
  });
  let received=0;
  const done=listen("align-progress",msg=>{
    if(msg.job===job){received++;progress?.(msg.percent);}
  });
  signal?.addEventListener("abort",cancel,{once:true});
  try{
    const reply=await call("align/analyse",{layers:info,projection,job},data,signal);
    if(!reply)return null;
    const {steps,...result}=reply;
    for(;received<steps.length;received++)progress?.(steps[received]);
    return result;
  }
  finally{done();signal?.removeEventListener("abort",cancel);}
};
desktop.createAlignmentWorker=()=>{
  const controller=new AbortController();
  const {signal}=controller;
  let fallback;
  const deliver=data=>{if(!signal.aborted)worker.onmessage?.({data});};
  const worker={
    terminate(){controller.abort();fallback?.terminate();},
    async postMessage({type,payload,id},transfer){
      try{
        const result=await desktop.align(type,payload,progress=>deliver({id,progress}),signal);
        if(signal.aborted)return;
        if(result){deliver({id,result});return;}
        if(!fallback){
          fallback=new Worker("align-worker.js");
          fallback.onmessage=({data})=>{if(!data.ready)deliver(data);};
          fallback.onerror=event=>worker.onerror?.(event);
        }
        fallback.postMessage({id,type,payload},transfer);
      }catch(error){deliver({id,error:error.message});}
    }
  };
  queueMicrotask(()=>deliver({ready:true}));
  return worker;
};
