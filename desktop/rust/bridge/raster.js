// Initial previews belong to immutable canvases from the native decoders.
const firstThumbs=new WeakMap();
// A lost graphics context can be temporary. The next edit may create
// a fresh one after the immediate software fallback. Never repaint in
// a timer, and stop retrying if the replacement fails too.
function graphicsRetry(){
  let retryAt=0;
  return {
    blocked:()=>retryAt!==0&&performance.now()<retryAt,
    fail(){retryAt=retryAt?Infinity:performance.now()+800;},
    success(){retryAt=0;}
  };
}
// Rust/WebAssembly for work that must complete in the current pointer event.
// Fetch once from the native host. Each brush instance owns its tiles, so
// drawing a library thumbnail cannot damage a live stroke in another document.
{
  let raster,rasterBytes,loading;
  async function compileRaster(){
    let bytes=await call("raster");
    try{raster=await WebAssembly.compile(bytes);}
    catch{
      // Older WebViews may lack SIMD or have their JIT disabled.
      bytes=await call("raster",{scalar:true});
      raster=await WebAssembly.compile(bytes);
    }
    rasterBytes=bytes;
    crew.enlist(raster);
  }
  const load=()=>loading ||= compileRaster().catch(error=>{
    loading=null;console.warn("TypeR raster engine",error);
  });
  // Compile alongside the first styles, scripts and session reads. The
  // editor can paint immediately, including when a kernel is unsupported.
  desktop.rasterReady=load().then(()=>!!raster);

  function rasterWorker(script){
    const worker=new Worker(script+"?typer-rust=1");
    // Opening a PSD from the file manager can race the initial Wasm
    // compilation. Attach it to this worker as soon as it becomes ready.
    const attach=()=>{
      if(!raster)return;
      try{worker.postMessage({type:"raster",payload:raster});}
      catch{worker.postMessage({type:"raster",payload:rasterBytes});}
    };
    if(raster)attach(); else load().then(attach);
    return worker;
  }
  // Attach code to the first inference request. An older signed worker
  // simply ignores the extra field. Neither worker receives a file grant.
  desktop.createVisionWorker=(engine)=>{
    const worker=engine==="lama"?new Worker("lama-worker.js"):new Worker("textmask-worker.js",{name:engine});
    const post=worker.postMessage.bind(worker);
    worker.postMessage=(data,transfers)=>{
      if(!raster||data?.task)return post(data,transfers);
      try{post({...data,wasmKernels:raster},transfers);}
      catch(error){
        if(error.name!=="DataCloneError")throw error;
        post({...data,wasmKernels:rasterBytes},transfers);
      }
      worker.postMessage=post;
    };
    return worker;
  };
  desktop.createFlowWorker=()=>rasterWorker("flow-worker.js");
  desktop.screenDetector=(small,plain,reducePlain=false)=>{
    const w=small.width,h=small.height,n=w*h;
    if(n>2*1024*1024)return;
    if(reducePlain){
      if(platform!=="mac"||w>8192||h>4096||n<4096||w<12||h<12)return;
    }else if(w!==plain.width||h!==plain.height)return;
    const api=planes(n);
    if(!api)return;
    try{
      const a=api.plane(0,n),b=api.plane(1,n);
      if(!a||!b)return;
      if(reducePlain){
        // One GPU readback for both pictures. Draw the original at the
        // same origin and quality as the standalone reduced canvas.
        const ctx=gpuCanvas(w,2*h);
        try{
          ctx.imageSmoothingQuality="low";
          ctx.drawImage(plain,0,0,w,h);
          ctx.drawImage(small,0,h);
          const data=ctx.getImageData(0,0,w,2*h).data;
          if(ctx.isContextLost?.())return;
          bytes(api,a,n*4).set(data.subarray(n*4));
          bytes(api,b,n*4).set(data.subarray(0,n*4));
        }finally{ctx.canvas.width=ctx.canvas.height=0;}
      }else{
        bytes(api,a,n*4).set(small.getContext("2d").getImageData(0,0,w,h).data);
        bytes(api,b,n*4).set(plain.getContext("2d").getImageData(0,0,w,h).data);
      }
      const result=api.screen_detect(w,h);
      if(result>=0)return !!result;
    }catch{ /* A canvas may have been discarded. */ }
  };
  desktop.createPsdWorker=()=>{
    const worker=rasterWorker("psd-worker.js");
    if(platform==="mac")worker.addEventListener("message",({data})=>{
      if(data?.type==="psd-layers")desktop.prepareStack?.(data.width,data.height);
    });
    return worker;
  };
  desktop.createUpscaleWorker=()=>rasterWorker("upscale-worker.js");
  desktop.createMaterialWorker=()=>{
    const worker=rasterWorker("csp-worker.js");
    // A nested pack only supplies bytes. The worker has no file grants
    // and does not receive the native session credential.
    worker.addEventListener("message",async event=>{
      if(event.data?.type!=="archive-bytes")return;
      const reply=event.ports[0];
      if(!reply)return;
      try{
        const data=event.data.bytes;
        const pack=data instanceof Uint8Array&&await desktop.readPackage(data,"materials");
        reply.postMessage(pack?.unpacked||null,pack?[pack.bytes]:[]);
      }catch{reply.postMessage(null);}
      finally{reply.close();}
    });
    worker.postMessage({type:"archive-reader"});
    return worker;
  };

  // Reuse only a stroke the editor has explicitly finished *reading*.
  // Concurrent tools or previews must keep their own pen state and pixels.
  let idleInk,inkTimer;
  const inkCache={
    take(){
      const api=idleInk;
      idleInk=null;
      clearTimeout(inkTimer);
      return api;
    },
    put(api){
      if(idleInk||api.memory.buffer.byteLength>16*1024*1024)return;
      idleInk=api;
      inkTimer=setTimeout(()=>{idleInk=null;},1800);
    }
  };
  desktop.beginBrush=args=>window.TypeRBrushEngine?.beginNative?.(raster,args,null,inkCache);
  desktop.drawTone=(tone,ctx,w,h,left,top,color,gradient)=>{
    if(w>32768||!w||!h||!Number.isFinite(left)||!Number.isFinite(top))return false;
    const api=planes(w*Math.min(h,128));
    let x=0,y=0,dx=0,dy=0;
    if(gradient){
      [x,y]=gradient.start;
      dx=gradient.end[0]-x;dy=gradient.end[1]-y;
      const length2=dx*dx+dy*dy;
      if(!length2)return false;
      dx/=length2;dy/=length2;
    }
    if(!window.TypeRBrushEngine.toneData?.(api,tone,[x,y,dx,dy,color.r,color.g,color.b]))return false;
    for(let i=0;i<h;i+=128){
      const rows=Math.min(128,h-i);
      const ptr=api.tone_strip(w,rows,left,top+i,+!!gradient);
      if(!ptr)return false;
      const data=new Uint8ClampedArray(api.memory.buffer,ptr,w*rows*4);
      ctx.putImageData(new ImageData(data,w,rows),0,i);
    }
    return true;
  };
  // Pixel transfers here must finish within the current compositing pass.
  // Never retain an ArrayBuffer view across an allocation in WebAssembly.
  const blendNames = ["normal","linear burn","linear light","vivid light","pin light","hard mix",
    "subtract","divide","lighter color","darker color","dissolve"];
  const shapes = ["linear","radial","reflected","diamond","angle"];
  desktop.beginRetouch=(rt,tile,stride)=>{
    if(!raster||tile!==128||rt.side>2052)return;
    const {doc,sel,side,finger,range,tiles}=rt;
    const tool=["smudge","blur","sharpen","dodge","burn"].indexOf(rt.tool);
    if(tool<0)return;
    const flags=(rt.lock?1:0)|(rt.gray?2:0)|(rt.all?4:0);
    if(finger&&!finger.every(v=>Number.isInteger(v)&&v>=0&&v<=255))return;
    const color=finger?(finger[0]<<16)|(finger[1]<<8)|finger[2]:-1;
    const api=new WebAssembly.Instance(raster,{math:Math}).exports;
    const layout=api.retouch_init(doc.width,doc.height,tool,side,flags,
      range==="shadows"?-1:range==="highlights"?1:0,rt.keep,rt.radius,color);
    if(!layout)return;
    new Float32Array(api.memory.buffer,layout,side*side).set(rt.lay);
    if(sel){
      const m=sel.mask,w=m?.width||0,h=m?.height||0;
      if(m&&(!w||!h||m.data.length!==w*h||!(m.data instanceof Uint8Array||m.data instanceof Uint8ClampedArray)))return;
      const ptr=api.retouch_selection(sel.left,sel.top,sel.right||0,sel.bottom||0,w,h);
      if(!ptr)return;
      if(m)bytes(api,ptr,w*h).set(m.data);
    }
    function visit(left,top,w,h,apply){
      for(let y=Math.floor(top/tile);y*tile<top+h;y++){
        for(let x=Math.floor(left/tile);x*tile<left+w;x++)apply(y*stride+x);
      }
    }
    return {
      load(left,top,w,h,data,orig){
        const ptr=api.retouch_input(w,h),n=w*h*4;
        if(!ptr)throw Error("Retouch tile allocation");
        const values=bytes(api,ptr,orig?2*n:n);
        values.set(data);
        if(orig)values.set(orig,n);
        if(!api.retouch_load(left,top,w,h))throw Error("Retouch tile dimensions");
        visit(left,top,w,h,id=>{if(!tiles.has(id))tiles.set(id,{dirty:false});});
      },
      dab(x0,y0,left,top,w,h,ensure){
        const r=tool===0?0:rt.halo;
        ensure(rt,Math.max(0,left-r),Math.max(0,top-r),Math.min(doc.width,left+w+r),Math.min(doc.height,top+h+r));
        if(!api.retouch_dab(left,top,w,h,left-x0,top-y0))return false;
        visit(left,top,w,h,id=>{tiles.get(id).dirty=true;});
        return true;
      },
      image(left,top,w,h){
        const ptr=api.retouch_image(left,top,w,h);
        if(!ptr)throw Error("Retouch image dimensions");
        const result=new ImageData(w,h);
        result.data.set(bytes(api,ptr,w*h*4));
        return result;
      }
    };
  };

  const effectBlends=["source-over","multiply","screen","darken","lighten","exclusion","difference","overlay","hard-light"];
  const layerBlends=effectBlends.concat("lighter","soft-light","color-burn","color-dodge","hue","saturation","color","luminosity","source-atop");
  desktop.blendRgba=(dst,src,mode,alpha=1,software=false,lower=dst)=>{
    const code=layerBlends.indexOf(mode);
    if(code<0||src.length!==dst.length||lower.length!==dst.length)return false;
    const n=src.length/4,api=planes(n);
    if(!api)return false;
    const from=api.plane(0,n),to=api.plane(1,n);
    bytes(api,from,src.length).set(src);
    bytes(api,to,dst.length).set(lower);
    api.composite_rgba(code,Math.round(alpha*255),+software);
    dst.set(bytes(api,to,dst.length));
    return true;
  };
  // Pixel edits stored as patches cannot affect the rest of an empty
  // layer. Work in page coordinates, including a live move and the offset
  // of a canvas that grew when the layer was moved off the page.
  desktop.paintBounds=(ops,x,y)=>{
    if(!ops?.length||ops.length>128)return;
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    function include(part){
      if(!part)return false;
      const w=part.canvas?.width??part.width,h=part.canvas?.height??part.height;
      if(!(w>0&&h>0))return false;
      left=Math.min(left,part.x);top=Math.min(top,part.y);
      right=Math.max(right,part.x+w);bottom=Math.max(bottom,part.y+h);
      return true;
    }
    for(const op of ops){
      if(op.t==="pixels"){
        if(!op.pieces?.length||!op.pieces.every(include))return;
      }else if(!include(op.t==="fill"?op.clip:op.t==="image"?op:op.t==="patch"?op.source:null))return;
    }
    if(![left,top,right,bottom,x,y].every(Number.isSafeInteger))return;
    return {left:left+x,top:top+y,right:right+x,bottom:bottom+y};
  };
  // A local edit can cover a tiny fraction of the canvas. Keep only the
  // flattened lower region and the top patch while the user changes its
  // opacity. Each is at most 524288 pixels. Never keep a page canvas alive.
  let patchProof,proofTimer,proofUsed;
  function releaseProof(){
    const wait=proofUsed+1800-performance.now();
    if(patchProof&&wait>0){proofTimer=setTimeout(releaseProof,wait);return;}
    if(patchProof){retirePixels(patchProof.lower);retirePixels(patchProof.upper);}
    patchProof=proofTimer=null;
  }
  function sameProof(previous,base,passes,left,top,width,height){
    if(previous?.base.deref()!==base.canvas||previous.passes.length!==passes.length||
       previous.left!==left||previous.top!==top||previous.width!==width||previous.height!==height||
       previous.w!==base.canvas.width||previous.h!==base.canvas.height)return false;
    return previous.passes.every((old,i)=>{
      const p=passes[i];
      return old.src.deref()===p.src.canvas&&old.w===p.src.canvas.width&&old.h===p.src.canvas.height&&
        old.version===p.version&&old.x===p.x&&old.y===p.y&&old.dx===p.dx&&old.dy===p.dy&&
        old.width===p.width&&old.height===p.height&&old.mode===p.mode&&old.cpu===p.cpu&&
        (i===passes.length-1||old.alpha===p.alpha);
    });
  }
  // Read the affected region once and commit it after every pass succeeds.
  const renderPatches=(ctx,rows,keep,rect)=>{
    // A live edit or a fallback between two calls must stop reuse even
    // if a layer later presents the same canvas as an immutable version.
    const prior=patchProof;
    patchProof=null;
    if(platform==="windows"||!raster||!rows.length)return false;
    const {width:w,height:h}=ctx.canvas;
    const x0=Math.max(0,rect?.left??0),x1=Math.min(w,rect?.right??w);
    const y0=Math.max(0,rect?.top??0),y1=Math.min(h,rect?.bottom??h);
    if(![x0,x1,y0,y1].every(Number.isInteger)||x1<=x0||y1<=y0)return false;
    const first=rows[0];
    const base=!keep&&first.blend==="source-over"&&first.x===0&&first.y===0&&first.alpha===1&&
      first.canvas.width===w&&first.canvas.height===h&&first.canvas.getContext?.("2d");
    if(base===ctx)return false;
    const sw=softwareBlend(ctx);
    const passes=[];
    let left=x1,right=x0,top=y1,bottom=y0,count=0,area=0;
    for(let i=base?1:0;i<rows.length;i++){
      const {x,y,canvas,alpha,blend,patch}=rows[i];
      if(!(alpha>=0&&alpha<=1)||!Number.isInteger(x)||!Number.isInteger(y))return false;
      const dx=Math.max(x0,x,patch?.left??x),dy=Math.max(y0,y,patch?.top??y);
      const width=Math.min(x1,x+canvas.width,patch?.right??x1)-dx;
      const height=Math.min(y1,y+canvas.height,patch?.bottom??y1)-dy;
      if(width<=0||height<=0||alpha===0)continue;
      count+=width*height;
      area+=canvas.width*canvas.height;
      if(count>1048576||passes.length>=128)return false;
      const mode=layerBlends.indexOf(blend),src=canvas.getContext?.("2d");
      if(mode<0||!src||src===ctx)return false;
      passes.push({x,y,dx,dy,width,height,src,mode,alpha,cpu:sw&&softwareBlend(src),version:patch&&rows[i].version});
      left=Math.min(left,dx);right=Math.max(right,dx+width);
      top=Math.min(top,dy);bottom=Math.max(bottom,dy+height);
    }
    const ink=(right-left)*(bottom-top);
    if(!count||ink>524288||count*3>area||ink*2>area)return false;
    const cache=base&&first.static&&typeof WeakRef==="function"&&ink>=1024&&
      passes.every(p=>Number.isSafeInteger(p.version));
    // Include a narrow margin in the cached lower pixels. Otherwise
    // each change clears the clip, draws the entire backdrop through
    // that clip, then immediately covers it again with the patch.
    const frame=(x1-x0)*(y1-y0);
    if(cache&&rect&&frame<=524288&&frame<=ink*2&&frame*2<=area){
      left=x0;right=x1;top=y0;bottom=y1;
    }
    const width=right-left,height=bottom-top,n=width*height;
    const api=planes(n),dst=api?.plane(1,n);
    if(!dst)return false;
    const last=passes.length-1;
    const reuse=cache&&sameProof(prior,base,passes,left,top,width,height);
    if(prior&&!reuse){retirePixels(prior.lower);retirePixels(prior.upper);}
    let proof=reuse?prior:null;
    if(reuse)bytes(api,dst,n*4).set(proof.lower);
    else if(base||keep){
      const part=(base||ctx).getImageData(left,top,width,height);
      bytes(api,dst,n*4).set(part.data);
      retirePixels(part.data);
    }else bytes(api,dst,n*4).fill(0);
    for(let i=reuse?last:0;i<=last;i++){
      const p=passes[i],size=p.width*p.height;
      const data=reuse?proof.upper:p.src.getImageData(p.dx-p.x,p.dy-p.y,p.width,p.height).data;
      if(cache&&!reuse&&i===last){
        const layers=passes.map(({src,...rest})=>({...rest,src:new WeakRef(src.canvas),w:src.canvas.width,h:src.canvas.height}));
        proof={base:new WeakRef(base.canvas),w,h,passes:layers,left,top,width,height,
          lower:bytes(api,dst,n*4).slice(),upper:data};
      }
      const from=api.plane(0,size);
      if(!from)return false;
      bytes(api,from,size*4).set(data);
      if(!cache||i!==last)retirePixels(data);
      const offset=(p.dy-top)*width+(p.dx-left);
      if(!api.composite_patch(width,offset,p.width,p.mode,Math.round(p.alpha*255),!!p.cpu))return false;
    }
    const image=new ImageData(new Uint8ClampedArray(api.memory.buffer,dst,n*4),width,height);
    const margins=!keep&&(left!==x0||top!==y0||right!==x1||bottom!==y1);
    if(margins){
      ctx.save();
      try{
        ctx.clearRect(x0,y0,x1-x0,y1-y0);
        if(base){
          ctx.globalCompositeOperation="source-over";ctx.globalAlpha=1;
          ctx.drawImage(first.canvas,x0,y0,x1-x0,y1-y0,x0,y0,x1-x0,y1-y0);
        }
      }finally{ctx.restore();}
    }
    try{
      ctx.putImageData(image,left,top);
    }catch{
      // The editor clears a replacement region before calling us. A
      // second pass must not draw a translucent backdrop over itself.
      if(margins&&base)ctx.clearRect(x0,y0,x1-x0,y1-y0);
      return false;
    }
    if(proof){
      patchProof=proof;
      proofUsed=performance.now();
      proofTimer ||= setTimeout(releaseProof,1800);
    }
    return true;
  };
  desktop.paintPatches=(ctx,rows,keep,rect)=>{
    try{return renderPatches(ctx,rows,keep,rect);}
    catch{
      // A refused read or allocation can still use the ordinary painter.
      // No previous proof may survive an unsuccessful edit.
      patchProof=null;
      return false;
    }
  };
  // Write one band at a time. Effects can have a non-rectangular clip,
  // so only their final transfer needs a canvas with the clip in force.
  const blendBands=(ctx,canvas,x,y,mode,alpha,rect,effect)=>{
    if(!raster||!canvas?.getContext||!layerBlends.includes(mode)||!Number.isFinite(alpha)||alpha<0||alpha>1)return false;
    const {a,b,c,d,e,f}=ctx.getTransform();
    if(a!==1||b!==0||c!==0||d!==1||!Number.isInteger(x+e)||!Number.isInteger(y+f))return false;
    const left=Math.max(x,-e,rect?.left??-Infinity),top=Math.max(y,-f,rect?.top??-Infinity);
    const right=Math.min(x+canvas.width,ctx.canvas.width-e,rect?.right??Infinity);
    const bottom=Math.min(y+canvas.height,ctx.canvas.height-f,rect?.bottom??Infinity);
    const w=right-left,h=bottom-top,dx=left+e,dy=top+f;
    if(w<=0||h<=0||alpha===0)return true;
    if(w>32767||![w,h,dx,dy].every(Number.isInteger))return false;
    const src=canvas.getContext("2d");
    if(!src||src===ctx)return false;
    const sw=!effect&&softwareBlend(src)&&softwareBlend(ctx);
    const step=Math.min(h,Math.floor(524288/w),effect?8192:h);
    let tile,temp,i=0;
    try{
      if(effect){
        tile=document.createElement("canvas");
        tile.width=w;
        tile.height=step;
        temp=tile.getContext("2d",{willReadFrequently:true});
        if(!temp)return false;
      }
      for(;i<h;i+=step){
        const rows=Math.min(step,h-i);
        const above=src.getImageData(left-x,top-y+i,w,rows);
        const dst=ctx.getImageData(dx,dy+i,w,rows);
        // Both inputs are copied into the kernel before its output is
        // read. Use the source buffer for the result, keeping the original
        // destination available to restore a failed transfer.
        if(!desktop.blendRgba(above.data,above.data,mode,alpha,sw,dst.data))break;
        if(!effect){
          ctx.putImageData(above,dx,dy+i);
        }else{
          temp.putImageData(above,0,0);
          ctx.save();
          try{
            ctx.resetTransform();
            ctx.globalCompositeOperation="source-over";
            ctx.clearRect(dx,dy+i,w,rows);
            try{
              ctx.drawImage(tile,0,0,w,rows,dx,dy+i,w,rows);
            }catch{
              ctx.putImageData(dst,dx,dy+i);
              break;
            }
          }finally{ctx.restore();}
        }
        retirePixels(dst.data);
        retirePixels(above.data);
      }
    }catch{
      // The completed prefix is already on the destination.
    }finally{
      if(tile)tile.width=0;
    }
    if(i>=h)return true;
    if(!i)return false;
    // Returning false now would make the caller blend the prefix twice.
    // Draw the same source through the browser, clipped to the remainder.
    const rest=new Path2D();
    rest.rect(dx,dy+i,w,h-i);
    ctx.save();
    try{
      ctx.resetTransform();
      ctx.clip(rest);
      ctx.globalAlpha=alpha;
      ctx.globalCompositeOperation=mode;
      ctx.drawImage(canvas,x+e,y+f);
    }finally{ctx.restore();}
    return true;
  };
  // putImageData bypasses the state stack. Use this only when the editor
  // knows the rectangular clip and the source is untransformed.
  desktop.composeLayer=(ctx,canvas,x,y,mode,alpha=1,rect)=>blendBands(ctx,canvas,x,y,mode,alpha,rect,false);
  desktop.placeLayer=(ctx,canvas,x,y,mode,alpha,rect)=>{
    if(platform==="windows")return false;
    // Leave common, already bit-identical display operations on the GPU.
    if(alpha===1&&["source-over","screen","darken","lighten","overlay","lighter"].includes(mode))return false;
    return desktop.composeLayer(ctx,canvas,x,y,mode,alpha,rect);
  };
  desktop.drawEffect=(ctx,canvas,x,y,mode)=>
    (mode==="multiply"||mode==="hard-light")&&blendBands(ctx,canvas,x,y,mode,1,null,true);

  // A layer's alpha crosses the bridge once. Each effect uses that same
  // coverage and a reusable mask. Only the finished RGBA planes come back.
  desktop.layerEffects=(w,h,sw,sh,ox,oy,pixels)=>{
    if(!raster||w*h>16*1024*1024||sw*sh*4!==pixels.length)return;
    const api=new WebAssembly.Instance(raster,{math:Math}).exports;
    const src=api.fx_begin(w,h,sw,sh,ox,oy);
    if(!src)return;
    bytes(api,src,pixels.length).set(pixels);
    const dst=api.fx_shape();
    const update=(out,fn)=>{
      const view=bytes(api,dst,out.length);
      view.set(out);fn();out.set(view);
    };
    const number=v=>Number.isFinite(v)?Math.max(0,Math.min(255,v)):0;
    return {
      get coverage(){return new Float32Array(api.memory.buffer,api.fx_coverage(),w*h);},
      filter(x,y,invert,grow,blur){api.fx_filter(x,y,+invert,grow,blur);},
      paint(out,kind,flag,opacity,color,a=0,b=0){
        const mode={shadow:0,inner:1,solid:2,satin:3,bevel:4}[kind];
        update(out,()=>api.fx_paint(mode,+!!flag,number(color?.r),number(color?.g),number(color?.b),opacity,a,b));
      },
      gradient(out,table,opacity,info){
        const address=api.fx_palette(1025,1);
        new Float32Array(api.memory.buffer,address,4100).set(table);
        const {style,reverse,cx,cy,c,s,turn,half,chord}=info;
        const mode=["linear","radial","diamond","reflected","angle"].indexOf(style);
        update(out,()=>api.fx_gradient(mode,+reverse,cx,cy,c,s,turn,half,chord,opacity));
      },
      pattern(out,data,pw,ph,c,s,scale,fx,fy,px,py,opacity){
        if(pw*ph*4!==data.length)return false;
        const address=api.fx_palette(pw,ph);
        if(!address)return false;
        new Float32Array(api.memory.buffer,address,data.length).set(data);
        update(out,()=>api.fx_pattern(pw,ph,c,s,scale,fx,fy,px,py,opacity));
        return true;
      },
      stack(items,fill){
        const codes=items.map(item=>effectBlends.indexOf(item.blend));
        if(codes.includes(-1))return false;
        api.fx_start_stack(fill);
        items.forEach(({image},i)=>{
          bytes(api,dst,image.data.length).set(image.data);
          api.fx_add(codes[i]);
        });
        api.fx_stack();
        return true;
      },
      finish(out,done,fill){
        if(done)bytes(api,api.fx_overlay_bytes(),done.length).set(done);
        update(out,()=>api.fx_finish(fill));
      }
    };
  };

  // A single, weakly held stack. Wait for a repeated pointer query so a
  // click after switching pages does not need to measure every type layer.
  let picks;
  desktop.hitStack=(doc,generation,bounds)=>{
    const layers=doc.state.layers,n=layers.length;
    if(!raster||n<32||n>65536)return;
    const {width,height,resolution}=doc;
    if(picks?.layers.deref()!==layers||picks.width!==width||picks.height!==height||
        picks.generation!==generation||picks.resolution!==resolution){
      picks={layers:new WeakRef(layers),width,height,resolution,generation,api:picks?.api};
      return;
    }
    if(picks.ready)return picks.api.hit_next;
    const api=picks.api ||= new WebAssembly.Instance(raster,{math:Math}).exports;
    const address=api.hit_boxes(n);
    if(!address)return;
    const boxes=new Float64Array(api.memory.buffer,address,4*n);
    const tree=picks;
    for(let i=0;i<n;i++){
      const box=bounds(layers[i],doc);
      if(box===false)continue; // empty, not pickable
      if(box){
        const {left,top,right,bottom}=box;
        boxes[4*i]=left-6;boxes[4*i+1]=top-6;
        boxes[4*i+2]=right+6;boxes[4*i+3]=bottom+6;
      }else{
        // Non-rectangular text or pixels require their original precise test.
        boxes[4*i]=boxes[4*i+1]=-Infinity;
        boxes[4*i+2]=boxes[4*i+3]=Infinity;
      }
    }
    if(picks!==tree||doc.state.layers!==layers||tree.generation!==generation)return;
    api.hit_index();
    tree.ready=true;
    return api.hit_next;
  };

  let shared, release, lastUsed;
  function collect() {
    if(!shared)return;
    const remaining = lastUsed + 2000 - performance.now();
    if(remaining>0){release=setTimeout(collect,remaining);return;}
    release=null;
    shared=null;
  }
  function planes(n) {
    if(!raster || !Number.isSafeInteger(n) || n<1 || n>32*1024*1024)return;
    // Keep a reusable module during a drag. Large canvases should be
    // collectible as soon as the tool stops, even if the document stays open.
    const api=shared ||= new WebAssembly.Instance(raster,{math:Math}).exports;
    lastUsed=performance.now();
    if(!release&&(n>=262144||api.memory.buffer.byteLength>4*1024*1024))release=setTimeout(collect,2000);
    return api;
  }
  // Paint complete-coverage segments with round ends. Only translation
  // is supported here. The original path still handles scaled previews.
  let lastInk,inkNumber;
  const inkTiles=new Map();
  desktop.roundStroke=(ctx,op,points)=>{
    if(!raster||!points?.length||points.length>2)return false;
    const r=op.size*.5;
    if(!(r>=.5&&r<=65536))return false;
    const [a,b]=points;
    const ax=a[0],ay=a[1],bx=b?b[0]:ax+.01,by=b?b[1]:ay;
    if(!(Math.abs(ax)<1e8&&Math.abs(ay)<1e8&&Math.abs(bx)<1e8&&Math.abs(by)<1e8))return false;
    const m=ctx.getTransform();
    if(m.a!==1||m.b||m.c||m.d!==1||!Number.isInteger(m.e)||!Number.isInteger(m.f))return false;
    // A diagonal hard cap can cover the first pixel just beyond the
    // geometric radius. Use the same bounds as the tiled Rust renderer.
    const reach=Math.sqrt(r*r+.25);
    const left=Math.max(-m.e,Math.floor(Math.min(ax,bx)-reach));
    const top=Math.max(-m.f,Math.floor(Math.min(ay,by)-reach));
    const right=Math.min(ctx.canvas.width-m.e,Math.ceil(Math.max(ax,bx)+reach));
    const bottom=Math.min(ctx.canvas.height-m.f,Math.ceil(Math.max(ay,by)+reach));
    if(left>=right||top>=bottom)return true;
    const style=ctx.strokeStyle;
    if(lastInk!==style){
      if(typeof style!=="string"||!/^#[0-9a-f]{6}$/i.test(style))return false;
      inkNumber=parseInt(style.slice(1),16);lastInk=style;
    }
    const width=Math.min(right-left,512),height=Math.min(bottom-top,512);
    const api=planes(width*height);
    if(!api?.round_ink)return false;
    const tile=inkBuffer(ctx,width,height);
    for(let y=top;y<bottom;y+=height){
      const h=Math.min(height,bottom-y);
      for(let x=left;x<right;x+=width){
        const w=Math.min(width,right-x);
        const address=api.round_ink(w,h,ax-x,ay-y,bx-x,by-y,r,inkNumber);
        if(!address)return false;
        inkDraw(ctx,tile,api,address,x,y,w,h);
      }
    }
    return true;
  };
  function inkBuffer(ctx,width,height){
    // Crossing between software and accelerated surfaces can invalidate
    // earlier draws from the same stamp in a deferred WebKit command list.
    const cpu=!!(ctx.getContextAttributes?.().willReadFrequently??desktop.softwarePaint);
    let tile=inkTiles.get(cpu);
    if(!tile){
      const canvas=document.createElement("canvas");
      canvas.width=canvas.height=32;
      tile=canvas.getContext("2d",{willReadFrequently:cpu});
      inkTiles.set(cpu,tile);
    }
    const canvas=tile.canvas;
    if(canvas.width<width)canvas.width=2**Math.ceil(Math.log2(width));
    if(canvas.height<height)canvas.height=2**Math.ceil(Math.log2(height));
    return tile;
  }
  function inkDraw(ctx,inkTileCtx,api,address,x,y,w,h){
    const pixels=new Uint8ClampedArray(api.memory.buffer,address,4*w*h);
    // WebKit can reuse the previous GPU snapshot across putImageData
    // calls. A draw into the same allocation invalidates that snapshot.
    inkTileCtx.clearRect(0,0,w,h);
    inkTileCtx.putImageData(new ImageData(pixels,w,h),0,0);
    ctx.drawImage(inkTileCtx.canvas,0,0,w,h,x,y,w,h);
  }
  // For a live preview, restore only tiles already exposed in an earlier
  // frame. The first update borrows the same snapshots as Undo. If the
  // stroke exhausted the undo budget the preview keeps its own copy.
  // Unpainted tiles need no readback. A direct patch replaces every
  // pixel in its rectangle, including transparent pixels at the edges.
  const blankPaper={canvas:null,before:null};
  function onBlank(live,left,top,right,bottom){
    const tiles=live?.savedTiles;
    if(!tiles?.size||tiles.has(-1))return false;
    for(let ty=top>>8;ty*256<bottom;ty++)for(let tx=left>>8;tx*256<right;tx++){
      if(tiles.get(ty*65536+tx)?.canvas!==null)return false;
    }
    return true;
  }
  function inkRestore(ctx,live,left,top,right,bottom,done,canvasLike,empty){
    if(done&&!live.fade)return;
    const {tiles}=live.fade||={tiles:new Map()};
    ctx.globalCompositeOperation="source-over";ctx.globalAlpha=1;
    for(let ty=top>>8;ty*256<bottom;ty++)for(let tx=left>>8;tx*256<right;tx++){
      const key=ty*65536+tx;
      const x=tx*256,y=ty*256;
      const tile=tiles.get(key);
      if(tile){
        if(empty)continue;
        const l=Math.max(x,left),t=Math.max(y,top);
        const w=Math.min(x+256,right)-l,h=Math.min(y+256,bottom)-t;
        ctx.clearRect(l,t,w,h);
        if(tile.base)ctx.drawImage(tile.base,l-x,t-y,w,h,l,t,w,h);
      }else if(!done){
        const saved=live.savedTiles?.get(key);
        if(saved)tiles.set(key,{base:saved.canvas,sharedBase:!!saved.canvas});
        else{
          const base=canvasLike(ctx.canvas,Math.min(256,ctx.canvas.width-x),Math.min(256,ctx.canvas.height-y));
          const c=base.getContext("2d");
          c.drawImage(ctx.canvas,x,y,base.width,base.height,0,0,base.width,base.height);
          tiles.set(key,{base});
        }
      }
    }
  }
  // New selections already own this coverage. Restored sessions may
  // have only the canvas; in that case read just the intersecting tile.
  const inkSelections=new WeakMap();
  desktop.rememberSelection=(canvas,mask)=>{
    if(!mask||mask.width!==canvas.width||mask.height!==canvas.height)return;
    const alpha=mask.alpha||mask.data;
    if(alpha?.length===canvas.width*canvas.height&&alpha.BYTES_PER_ELEMENT===1)
      inkSelections.set(canvas,{alpha,binary:!mask.alpha});
  };
  function inkSelection(api,canvas,x,y,w,h){
    const from=inkSelections.get(canvas);
    const ptr=api.plane(5,w*h);
    const alpha=new Uint8Array(api.memory.buffer,ptr,w*h);
    if(from){
      for(let i=0;i<h;i++){
        const at=(i+y)*canvas.width+x;
        if(from.binary){
          for(let j=0;j<w;j++)alpha[i*w+j]=from.alpha[at+j]?255:0;
        }else alpha.set(from.alpha.subarray(at,at+w),i*w);
      }
    }else{
      const data=canvas.getContext("2d").getImageData(x,y,w,h).data;
      for(let i=0;i<alpha.length;i++)alpha[i]=data[i*4+3];
    }
  }
  // A preview paints the new bounds once. Rebuild coverage over the
  // original pixels there, so this frame and a later replay are identical.
  // A replay can contain hundreds of strokes over a small part of the
  // same layer. Keep these pixels in Rust until the next checkpoint,
  // always flushing before a different kind of edit needs the canvas.
  function paperRead(api,ctx,x,y,w,h,cache){
    const offset=api.round_paper(w*h);
    if(!offset)throw Error("Invalid paint surface");
    const buffer=bytes(api,offset,4*w*h);
    if(cache&&!cache.before&&!cache.canvas)buffer.fill(0);
    else buffer.set((cache?.before||ctx.getImageData(x,y,w,h)).data);
    return {api,offset,x,y,w,h};
  }
  function paperWrite(ctx,{api,offset,x,y,w,h}){
    const data=new Uint8ClampedArray(api.memory.buffer,offset,4*w*h);
    ctx.putImageData(new ImageData(data,w,h),x,y);
  }
  desktop.strokeReplay=(ctx,draw)=>{
    if(!raster||!desktop.pixelUndo||!ctx.getContextAttributes?.().willReadFrequently)return;
    let left,top,right,bottom,painted=0;
    const queue=[];
    const submit=()=>{
      if(!queue.length)return;
      if(queue.length>1){
        try{
          const w=right-left,h=bottom-top;
          const paper=paperRead(planes(w*h),ctx,left,top,w,h);
          for(const [,render] of queue)render(null,true,paper);
          paperWrite(ctx,paper);
          queue.length=0;
        }catch{/* Retry individually. Nothing touched the layer yet. */}
      }
      for(const [op]of queue)draw(ctx,op);
      queue.length=painted=0;
    };
    return (op,box,checkpoint)=>{
      // The soft sampler also filters the outer half pixel of a
      // one-pixel tip. Include this halo in the batch, even at edges.
      if(box&&op.size<2&&op.hardness<100)box={
        left:Math.max(0,box.left-1),top:Math.max(0,box.top-1),right:box.right,bottom:box.bottom};
      const area=box&&(box.right-box.left)*(box.bottom-box.top);
      const render=area>0&&area<=1024*1024&&box.left<box.right&&box.top<box.bottom&&
          op.t==="stroke"&&op.points.length&&desktop.roundPath(ctx,op);
      if(!render){
        submit();
        draw(ctx,op);
        return;
      }
      if(queue.length){
        const pixels=(Math.max(box.right,right)-Math.min(box.left,left))*(Math.max(box.bottom,bottom)-Math.min(box.top,top));
        if(pixels>1024*1024||pixels>2*(painted+area)||queue.length>=1024)submit();
      }
      if(!queue.length)({left,top,right,bottom}=box);
      else{
        left=Math.min(box.left,left);top=Math.min(box.top,top);
        right=Math.max(box.right,right);bottom=Math.max(box.bottom,bottom);
      }
      painted+=area;
      queue.push([op,render]);
      if(checkpoint)submit();
    };
  };
  let liveCoverage;
  desktop.roundPath=(ctx,op,canvasLike,mask=false)=>{
    const soft=op.hardness<100;
    if(!raster||op.source||!(op.hardness>=0)||!(op.size>=1&&op.size<=(soft?4096:131072)))return;
    if(op.opacity!=null&&!(Number.isFinite(op.opacity)&&op.opacity>=0&&op.opacity<=1))return;
    const direct=desktop.pixelUndo&&!mask&&ctx.getContextAttributes?.().willReadFrequently;
    const stencil=op.clip?.canvas;
    const clip=stencil?{x:op.clip.x,y:op.clip.y,width:stencil.width,height:stencil.height}:op.clip;
    if(clip&&![clip.x,clip.y,clip.width,clip.height].every(Number.isInteger))return;
    const m=ctx.getTransform();
    if(m.a!==1||m.b||m.c||m.d!==1||!Number.isInteger(m.e)||!Number.isInteger(m.f))return;
    const color=op.erase?null:op.color;
    const channel=v=>Math.max(0,Math.min(255,Math.round(v||0)));
    const rgb=color?(channel(color.red??color.r)<<16)|(channel(color.green??color.g)<<8)|channel(color.blue??color.b):0;
    const radius=op.size*.5;
    const reach=soft?radius+1:Math.sqrt(radius*radius+.25);
    let trail;
    let sent=0;
    return (live,done=true,paper=null)=>{
      const points=op.points,n=points.length;
      if(sent===n)return;
      const previous=sent;
      let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
      for(let i=sent?sent-1:0;i<n;i++){
        const [x,y]=points[i];
        if(x<left)left=x;if(y<top)top=y;
        if(x>right)right=x;if(y>bottom)bottom=y;
      }
      sent=n;
      left=Math.max(0,m.e+Math.max(Math.floor(left-reach),clip?clip.x:-Infinity));
      top=Math.max(0,m.f+Math.max(Math.floor(top-reach),clip?clip.y:-Infinity));
      right=Math.min(ctx.canvas.width,m.e+Math.min(Math.ceil(right+reach+.01),clip?clip.x+clip.width:Infinity));
      bottom=Math.min(ctx.canvas.height,m.f+Math.min(Math.ceil(bottom+reach),clip?clip.y+clip.height:Infinity));
      if(!(right>left&&bottom>top)){trail=null;return;}
      const width=Math.min(right-left,512),height=Math.min(bottom-top,512);
      const api=paper?.api||planes(width*height);
      // A live gesture owns the ink coverage until another stroke starts
      // or the module is reclaimed. Never apply the accumulated opacity
      // twice. On a miss, redraw the entire path over the saved paper.
      if(trail&&(trail!==liveCoverage||trail.instance.deref()!==api))trail=null;
      const resume=!!trail,begin=resume?previous-1:0;
      if(!previous&&!done&&live&&op.size<=512&&ctx.canvas.width<=131072&&ctx.canvas.height<=131072&&api.round_reset){
        api.round_reset();
        trail=liveCoverage={instance:new WeakRef(api)};
      }
      const tile=(direct||paper)?null:inkBuffer(ctx,width,height);
      const save=!!tile||!!(live&&(!done||live.fade));
      if(save)ctx.save();
      try{
        if(save)ctx.setTransform(1,0,0,1,0,0);
        const empty=direct&&onBlank(live,left,top,right,bottom);
        if(live&&save)inkRestore(ctx,live,left,top,right,bottom,done,canvasLike,empty);
        const mode=mask||op.erase?"destination-out":op.atop?"source-atop":"source-over";
        const copy=(i,count)=>{
          const ptr=api.round_points(count);
          const values=new Float64Array(api.memory.buffer,ptr,count*2);
          for(let k=0;k<count;k++){
            values[k*2]=points[i+k][0];values[k*2+1]=points[i+k][1];
          }
        };
        if(n-begin<=65536)copy(begin,n-begin);
        const rest=trail?.space;
        for(let y=top;y<bottom;y+=height)for(let x=left;x<right;x+=width){
          const h=Math.min(height,bottom-y),w=Math.min(width,right-x);
          if(stencil)inkSelection(api,stencil,x-m.e-clip.x,y-m.f-clip.y,w,h);
          let ptr;
          if(resume&&!api.round_load(x,y,w,h,rgb))throw Error("Invalid ink tile");
          for(let i=begin;i<n;){
            const count=Math.min(65536,n-i);
            if(n-begin>65536)copy(i,count);
            ptr=soft?api.round_soft(w,h,x-m.e,y-m.f,op.size,op.hardness,rgb,!resume&&!i,!!stencil,resume&&i===begin?rest:NaN):
              api.round_layer(w,h,x-m.e,y-m.f,radius,rgb,!resume&&!i,!!stencil);
            if(i+count===n)break;
            i+=count-1;
          }
          if(trail&&!done){
            if(soft)trail.space=api.round_spacing();
            if(!api.round_store(x,y,w,h))trail=null;
          }
          if(direct||paper){
            let base=paper;
            if(!base){
              const cache=live?.savedTiles?.get(-1);
              base=cache&&x>=cache.x&&y>=cache.y&&x+w<=cache.x+cache.w&&y+h<=cache.y+cache.h?
                paperRead(api,ctx,cache.x,cache.y,cache.w,cache.h,cache):paperRead(api,ctx,x,y,w,h,empty?blankPaper:null);
            }
            if(!api.round_apply(base.w,x-base.x,y-base.y,w,h,op.opacity??1,op.erase?2:op.atop?1:0))
              throw Error("Inconsistent ink rectangle");
            if(!paper)paperWrite(ctx,base);
            continue;
          }
          ctx.globalCompositeOperation=mode;
          ctx.globalAlpha=op.opacity??1;
          inkDraw(ctx,tile,api,ptr,x,y,w,h);
          if(mask&&op.gray>0){
            ctx.globalCompositeOperation="lighter";
            ctx.globalAlpha=(op.opacity??1)*op.gray/255;
            ctx.drawImage(tile.canvas,0,0,w,h,x,y,w,h);
          }
        }
      }finally{if(save)ctx.restore();}
    };
  };
  // Chunk the SIMD input so an 11 MP page never pins an extra page in
  // WebAssembly memory. Keep the original data until all chunks agree.
  desktop.psdFilterData=(data,stride,left,top,width,height,gray)=>{
    if(![stride,left,top,width,height].every(x=>Number.isSafeInteger(x)&&Math.abs(x)<0x40000000))return;
    if(!(stride>0&&width>0&&height>0&&width<=300000&&height<=300000))return;
    const count=data.length/4;
    if(!raster||data.BYTES_PER_ELEMENT!==1||count%stride||count>32*1024*1024||width*height>128*1024*1024)return;
    const api=planes(Math.max(count,Math.min(width*height,262144)));
    if(!api?.psd_filter)return;
    const src=api.plane(0,count);
    if(!src)return;
    bytes(api,src,data.length).set(data);
    const n=api.psd_filter(width,height,left,top,stride,gray?1:0);
    if(!n)return;
    const encoded=bytes(api,api.psd_channel_data(),n).slice();
    const lengths=new DataView(encoded.buffer);
    let at=(gray?3:5)*4,offset=0;
    function plane(){
      const len=lengths.getUint32(offset,true);
      offset+=4;
      at+=len;
      return {compressionMode:1,data:encoded.subarray(at-len,at)};
    }
    const channels=new Array(26);
    channels[0]=plane();
    if(!gray){channels[1]=plane();channels[2]=plane();}
    channels[25]=plane();
    const extra=Object.assign({top:0,left:0,bottom:height,right:width},plane());
    if(at===encoded.length)return {channels,extra};
  };
  desktop.psdHasColour=(data,levels)=>{
    if(!raster||data.length<65536||data.length%4||data.BYTES_PER_ELEMENT!==1||!(levels>0&&levels<=255))return;
    const block=65536;
    const api=planes(block);
    if(!api?.transfer_colour)return;
    const at=api.plane(0,block);
    const src=new Uint8Array(api.memory.buffer,at,4*block);
    for(let i=0;i<data.length;i+=src.length){
      const part=data.subarray(i,i+src.length);
      src.set(part);
      if(api.transfer_colour(part.length/4,levels))return true;
    }
    return false;
  };
  compactCanvas=(data,grayOnly=false)=>{
    const count=data.byteLength/4;
    if(count<262144||count>32*1024*1024||!Number.isInteger(count)||data.BYTES_PER_ELEMENT!==1)return;
    const block=65536,api=planes(block);
    if(!api?.transfer_pack)return;
    const src=api.plane(0,block),dst=api.plane(1,block);
    if(!src||!dst)return;
    const pixels=bytes(api,src,block*4);
    let channels=grayOnly?1:0,packed;
    for(let i=0;i<count;i+=block){
      const size=Math.min(block,count-i);
      pixels.set(data.subarray(i*4,(i+size)*4));
      channels=api.transfer_pack(size,channels);
      if(!channels){retirePixels(packed);return;}
      if(!packed)packed=new Uint8Array(count*channels);
      packed.set(bytes(api,dst,size*channels),i*channels);
    }
    return {channels,data:packed};
  };
  // A full RGBA staging buffer would hold another 32 MiB for an 8 MP
  // scan. Put about 2 MiB at a time straight from Wasm onto the page.
  // Whole rows of a page can come in several parts, from the top.
  let thumbRun=0;
  drawPicture=(canvas,side=0)=>{
    const {width:w,height:h}=canvas,block=Math.max(1,Math.floor(524288/w))*w;
    if(!raster||w*h>32*1024*1024)return;
    const api=planes(block),ctx=canvas.getContext("2d");
    if(!api?.transfer_unpack||!ctx||!api.plane(0,block)||!api.plane(1,block))return;
    // Gather the initial preview while the scan is already in memory.
    // Once the layer is edited the ordinary partial repaint takes over.
    let thumb,row=0;
    if(side>0&&side<=160&&api.thumb_scan){
      const long=Math.max(w,h);
      const tw=Math.max(1,Math.round(side*w/long)),th=Math.max(1,Math.round(side*h/long));
      if(api.thumb_start(long,side,w,h,0,0,tw,th,0,0,w,h))thumb={long,side,tw,th,run:++thumbRun};
    }
    return (data,channels)=>{
      const count=data.length/channels;
      if(![1,2,3,4].includes(channels)||count%w||row+count/w>h)return false;
      if(channels!==1&&channels!==3)thumb=null;
      for(let i=0;i<count;i+=block){
        const size=Math.min(block,count-i),part=data.subarray(i*channels,(i+size)*channels);
        let pixels;
        if(channels===4)pixels=new Uint8ClampedArray(part.buffer,part.byteOffset,part.length);
        else{
          // Another page may have used the same memory between two parts.
          const src=api.plane(0,block),dst=api.plane(1,block);
          bytes(api,src,part.length).set(part);
          if(thumb?.run!==thumbRun)thumb=null;
          if(thumb&&!api.thumb_scan(size,w,channels))thumb=null;
          if(!api.transfer_unpack(size,channels))return false;
          pixels=new Uint8ClampedArray(api.memory.buffer,dst,size*4);
        }
        ctx.putImageData(new ImageData(pixels,w,size/w),0,row);
        row+=size/w;
      }
      const ptr=thumb?.run===thumbRun&&row===h&&api.thumb_pixels();
      if(ptr){
        const {tw,th}=thumb;
        const copy=new Uint8ClampedArray(api.memory.buffer,ptr,tw*th*4).slice();
        firstThumbs.set(canvas,{...thumb,image:new ImageData(copy,tw,th)});
      }
      return true;
    };
  };
  expandPicture=(data,count)=>{
    const channels=data.length/count;
    if(!raster||!Number.isInteger(channels)||channels<1||channels>3||count>32*1024*1024)return;
    const block=Math.min(count,65536),api=planes(block);
    if(!api?.transfer_unpack)return;
    const src=api.plane(0,block),dst=api.plane(1,block);
    if(!src||!dst)return;
    const rgba=new Uint8ClampedArray(count*4),input=bytes(api,src,block*4);
    for(let i=0;i<count;i+=block){
      const size=Math.min(block,count-i);
      input.set(data.subarray(i*channels,(i+size)*channels));
      if(!api.transfer_unpack(size,channels))return;
      rgba.set(bytes(api,dst,size*4),i*4);
    }
    return rgba;
  };
  supportsCompactPicture=()=>!!raster;
  // Pixels are already in RGBA order in the editor. The same visible
  // rectangle must be used for gradient origins and for the saved layer.
  desktop.inkBounds=(data,w,h)=>{
    const count=w*h,api=planes(count);
    if(!api||data.length!==count*4)return;
    const ptr=api.plane(0,count);
    if(!ptr)return;
    bytes(api,ptr,data.length).set(data);
    const extent=api.rgba_bounds(w,h);
    if(!extent)return;
    const [left,top,width,height]=new Uint32Array(api.memory.buffer,extent,4);
    return width?{left,top,right:left+width,bottom:top+height}:null;
  };
  // A one-row drawImage in WebKit can copy the entire source. Probe
  // thin bands directly, including a small transparent margin common
  // around pasted art. Each result is conclusive only if the underlying
  // pixels reach that band. Otherwise use the full-page scanner.
  if(platform!=="windows")desktop.frameEdges=canvas=>{
    if(!canvas?.getContext||!raster)return;
    const {width:w,height:h}=canvas;
    const ctx=canvas.getContext("2d");
    if(!ctx||w*h<16384)return;
    const band=(x,y,w,h)=>desktop.inkBounds(ctx.getImageData(x,y,w,h).data,w,h);
    const rows=Math.min(8,h),cols=Math.min(8,w);
    const first=band(0,0,w,rows);
    if(!first)return null;
    const end=h-rows;
    const last=end?band(0,end,w,rows):first;
    if(!last)return null;
    let left=Math.min(first.left,last.left),right=Math.max(first.right,last.right);
    if(left>0){
      const edge=band(0,0,cols,h);
      if(!edge)return null;
      left=edge.left;
    }
    if(right<w){
      const edge=band(w-cols,0,cols,h);
      if(!edge)return null;
      right=w-cols+edge.right;
    }
    return {left,top:first.top,right,bottom:end+last.bottom};
  };
  // Match editable Photoshop text to the bitmap saved with its layer.
  desktop.inkRows=(data,width,first,lead,size,scale,dx,dy)=>{
    const n=data.length/4;
    const api=planes(n);
    if(!api)return;
    const ptr=api.plane(0,n);
    if(!ptr)return;
    bytes(api,ptr,n*4).set(data);
    const count=api.ink_rows(width,first,lead,size,scale,dy);
    if(count<=0)return [];
    const extents=new Uint32Array(api.memory.buffer,api.ink_edges(),2*count);
    const rows=[];
    for(let i=0;i<extents.length;i+=2){
      rows.push(extents[i+1]?{left:dx+extents[i],right:dx+extents[i+1]}:null);
    }
    return rows;
  };

  // A soft selection at the page boundary must fade into transparent
  // pixels. WebKit's fallback clamps the edge and rounds tiny radii up.
  // A full-density mask is already its final alpha. A read extending
  // outside its canvas supplies the transparent border for free. When
  // the mask reveals the exterior, set only the ring around the picture.
  desktop.featherMask=(source,canvas,pad,outside,sigma)=>{
    if(platform==="windows"||!Number.isInteger(pad)||pad<=0||(outside!==0&&outside!==1)||
        source.width+pad*2!==canvas.width||source.height+pad*2!==canvas.height)return false;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    return !!ctx&&soften(source,ctx,canvas.width,canvas.height,sigma,pad,outside);
  };
  desktop.featherAlpha=(source,ctx,w,h,sigma)=>soften(source,ctx,w,h,sigma,0,0);
  function soften(source,ctx,w,h,sigma,pad,outside){
    const n=w*h;
    if(platform==="windows"||!(sigma>0&&sigma<=1200)||w>60000||h>60000)return false;
    const api=planes(n);
    if(!api)return false;
    try{
      const data=source.getContext("2d").getImageData(-pad,-pad,w,h).data;
      const ptr=api.plane(0,n);
      if(!ptr)return false;
      bytes(api,ptr,n*4).set(data);
      if(outside){
        const border=new Uint32Array(api.memory.buffer,ptr,n);
        border.fill(0xffffffff,0,pad*w+pad);
        for(let i=pad+1;i<h-pad;i++)border.fill(0xffffffff,i*w-pad,i*w+pad);
        border.fill(0xffffffff,n-pad*w-pad);
      }
      retirePixels(data);
      if(!api.feather_alpha(w,h,sigma))return false;
      const pixels=new Uint8ClampedArray(api.memory.buffer,ptr,n*4);
      ctx.putImageData(new ImageData(pixels,w,h),0,0);
      return true;
    }catch{return false;}
  }

  const bytes=(api,ptr,n)=>new Uint8Array(api.memory.buffer,ptr,n);
  // Use one area integral for both the initial image and a later
  // thumbnail patch. Every band reads at most two MiB from the layer.
  desktop.layerThumb=(target,canvas,vx,vy,long,pixels,dirty)=>{
    if(!canvas||!desktop.pixelUndo||!Number.isInteger(vx)||!Number.isInteger(vy))return false;
    const initial=firstThumbs.get(canvas);
    if(initial){
      firstThumbs.delete(canvas);
      if(!dirty&&!vx&&!vy&&pixels===initial.side&&long===initial.long&&
          target.width===initial.tw&&target.height===initial.th){
        target.getContext("2d",{willReadFrequently:true}).putImageData(initial.image,0,0);
        return true;
      }
    }
    const source=canvas.getContext("2d");
    // From an accelerated page WebKit builds every smaller copy first, for
    // ten times the cost of reading the pixels once.
    if(!source.getContextAttributes?.().willReadFrequently&&(dirty||canvas.width*canvas.height<1e6))return false;
    const api=planes(512*1024);
    if(!api?.thumb_start)return false;
    const {width:w,height:h}=canvas;
    const {left,top,right,bottom}=dirty||{left:0,top:0,right:w,bottom:h};
    if(left>=right||top>=bottom)return true;
    try{
      thumbRun++;
      const ptr=api.thumb_start(long,pixels,w,h,vx,vy,target.width,target.height,left,top,right,bottom);
      if(!ptr)return false;
      const [x,y,sw,sh,dx,dy,dw,dh]=new Uint32Array(api.memory.buffer,ptr,8);
      const rows=Math.floor(512*1024/sw);
      for(let j=0;j<sh;j+=rows){
        const n=Math.min(rows,sh-j),amount=n*sw;
        const dest=api.plane(0,amount);
        const block=source.getImageData(x,y+j,sw,n);
        bytes(api,dest,4*amount).set(block.data);
        retirePixels(block.data);
        if(!api.thumb_rows())return false;
      }
      const result=api.thumb_pixels();
      if(!result)return false;
      const data=new Uint8ClampedArray(api.memory.buffer,result,dw*dh*4);
      target.getContext("2d",{willReadFrequently:true}).putImageData(new ImageData(data,dw,dh),dx,dy);
      return true;
    }catch{return false;}
  };
  // Put computed bands on a canvas. The staging array is reused, since a
  // canvas never accepts shared memory.
  function bandPainter(ctx,width,limit){
    let stage;
    return (bytes,y)=>{
      if(!(bytes instanceof Uint8ClampedArray)){
        stage??=new Uint8ClampedArray(limit);
        const part=stage.subarray(0,bytes.length);
        part.set(bytes);
        bytes=part;
      }
      ctx.putImageData(new ImageData(bytes,width,bytes.length/(4*width)),0,y);
    };
  }
  // Compute a picture on every thread, band by band. `rows` comes from the
  // kernel, which knows what its filter reads. Sheared bands overlap in the
  // source, so their rows are read once and shared.
  function crewStrips(api,source,ctx,w,h,rows,kernel,grain=524288){
    if(!crew.present())return false;
    const sw=source.width,sh=source.height,src=source.getContext("2d");
    if(w*h+sw*sh<393216)return false;
    const step=Math.max(8,Math.min(h,Math.floor(grain/Math.max(w,sw*sh/h))));
    const bands=[];
    let own=0,read=0,size=4*w*step+64;
    for(let y=0;y<h;y+=step){
      const end=Math.min(h,y+step),range=rows(y,end),first=range&65535,stop=range>>>16;
      if(stop<=first||stop>sh)return false;
      bands.push([y,end,first,stop]);
      read+=stop-first;
      own=Math.max(own,4*sw*(stop-first));
    }
    if(bands.length<2)return false;
    const overlap=read>sh*1.25;
    if(overlap?sw*sh>24*1024*1024:own>16*1024*1024)return false;
    const part=Math.max(1,Math.ceil(1048576/sw));
    const paint=bandPainter(ctx,w,4*w*step);
    let painted=false;
    const complete=crew.run(api,{count:bands.length,size:overlap?size:size+own,
      common:overlap&&{bytes:4*sw*sh,parts:Math.ceil(sh/part),needs:i=>Math.ceil(bands[i][3]/part),
        load:(i,view)=>view.set(src.getImageData(0,i*part,sw,Math.min(part,sh-i*part)).data,4*sw*i*part)},
      prepare(i,job){
        const [y,end,first,stop]=bands[i],n=sw*(stop-first);
        if(overlap)job.share(0,n,4*sw*first,4*n);
        else job.input(0,n,src.getImageData(0,first,sw,stop-first).data);
        job.size(1,w*(end-y));
        kernel(job,y,end);
        job.output(1,4*w*(end-y));
      },
      finish(i,bytes){painted=true;paint(bytes,bands[i][0]);}
    });
    // Workers paint out of order. If even the single-threaded retry
    // fails, the editor draws with source-over on this same canvas.
    if(!complete&&painted)ctx.clearRect(0,0,w,h);
    return complete;
  }
  // Page-sized canvases would otherwise need two additional full copies
  // in WebAssembly. A strip includes its own filter halo. On an accelerated
  // source extract the pixels once, to avoid a GPU sync at every boundary.
  function scaleStrips(api,source,target,dx,dy,dw,dh,half){
    const sw=source.width,sh=source.height,w=target.width,h=target.height;
    const ctx=target.getContext("2d",platform==="windows"?undefined:{willReadFrequently:true});
    // Like a decoded scan this layer must keep the original sampling
    // and blend rules, including after an autosave or mask edit.
    if(platform!=="windows")cachedScans.add(target);
    // At exactly 50%, each output row reads two disjoint input rows.
    // A worker copy costs more than these four-pixel SIMD averages.
    if(!half&&crewStrips(api,source,ctx,w,h,(y,end)=>api.scale_source(sw,sh,w,h,dx,dy,dw,dh,y,end),
      (job,y,end)=>job.call("scale_strip",sw,sh,w,h,dx,dy,dw,dh,y,end)))return true;
    const sourceCtx=source.getContext("2d");
    // For a half-size page keep each pair of rows in the same read.
    // Share the ordinary 4 MiB read budget and retain no full-page copy.
    const chunk=Math.max(1,Math.floor(1048576/(half?2*sw:w+sw*sh/h)));
    const full=half||sw*sh>16*1024*1024||sourceCtx.getContextAttributes?.().willReadFrequently?null:
      sourceCtx.getImageData(0,0,sw,sh).data;
    let painted=0;
    try{
      for(let y=0;y<h;y+=chunk){
        const end=Math.min(h,y+chunk),m=w*(end-y);
        const range=api.scale_source(sw,sh,w,h,dx,dy,dw,dh,y,end);
        const first=range&65535,stop=range>>>16,n=sw*(stop-first);
        if(stop<=first||stop>sh||n>2*1024*1024)return false;
        const src=api.plane(0,n),dst=api.plane(1,m);
        if(!src||!dst)return false;
        const raw=full?full.subarray(first*sw*4,stop*sw*4):sourceCtx.getImageData(0,first,sw,stop-first).data;
        bytes(api,src,n*4).set(raw);
        if(half)retirePixels(raw);
        if(!api.scale_strip(sw,sh,w,h,dx,dy,dw,dh,y,end))return false;
        const out=new Uint8ClampedArray(api.memory.buffer,dst,m*4);
        ctx.putImageData(new ImageData(out,w,end-y),0,y);
        painted=end;
      }
      return true;
    }finally{
      if(painted&&painted<h)ctx.clearRect(0,0,w,painted);
    }
  }
  // The low quality of WebKit is the plain texture unit which the kernel
  // reproduces. A page is then reduced without leaving the graphics
  // process, one level away where a sum falls between two values.
  // Never use a higher quality: once a page has been displayed it is drawn
  // from filtered copies, up to 79 levels away. The running system is
  // checked against the kernel, which remains for anything else.
  let reduces;
  function gpuCanvas(w,h){
    const canvas=document.createElement("canvas");
    canvas.width=w;canvas.height=h;
    return canvas.getContext("2d");
  }
  function reduce(source,target){
    const ctx=target.getContext("2d");
    ctx.imageSmoothingEnabled=true;
    ctx.imageSmoothingQuality="low";
    ctx.drawImage(source,0,0,target.width,target.height);
    return true;
  }
  function checkReduction(){
    const w=320,h=240,api=planes(w*h);
    if(platform!=="mac"||!api)return false;
    const from=gpuCanvas(w,h),data=from.createImageData(w,h),words=new Uint32Array(data.data.buffer);
    let seed=20261;
    for(let i=0;i<words.length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      words[i]=i%w<w/2?seed|0xff000000:seed;
    }
    from.putImageData(data,0,0);
    for(const [dw,dh]of [[160,120],[247,186],[105,76]]){
      const at=api.plane(0,w*h),out=api.plane(1,dw*dh);
      bytes(api,at,4*w*h).set(from.getImageData(0,0,w,h).data);
      if(!api.scale_pixels(w,h,dw,dh,0,0,dw,dh))return false;
      const exact=bytes(api,out,4*dw*dh),to=gpuCanvas(dw,dh);
      reduce(from.canvas,to.canvas);
      const got=to.getImageData(0,0,dw,dh).data;
      for(let i=0;i<got.length;i+=4){
        const a=got[i+3],b=exact[i+3];
        // Associated colours carry one more rounding than opaque ones.
        const limit=255*(a===255&&b===255?2:3);
        if(Math.abs(a-b)>2)return false;
        for(let k=0;k<3;k++)if(Math.abs(got[i+k]*a-exact[i+k]*b)>limit)return false;
      }
    }
    return true;
  }
  const reducible=(source,w,h,dx,dy,dw,dh)=>{
    const sw=source.width,sh=source.height;
    if(platform!=="mac"||!(source instanceof HTMLCanvasElement)||dx||dy||Math.abs(dw-w)>1e-6||Math.abs(dh-h)>1e-6||w>sw&&h>sh||
      sw*sh<1024*1024||Math.max(sw,sh,w,h)>16384)return false;
    try{return reduces ??= checkReduction();}catch{return reduces=false;}
  };
  // Match the sampling of Image Size for the pixels and their masks. Keep
  // a direct copy for unscaled layers and for artwork beyond the work budget.
  desktop.scalePicture=(source,target,dx,dy,dw,dh)=>{
    const sw=source.width,sh=source.height,w=target.width,h=target.height;
    if(!source.getContext || (sw===w&&sh===h&&!dx&&!dy&&dw===sw&&dh===sh))return false;
    const n=sw*sh,m=w*h;
    if(source===target||!n||!m||Math.max(n,m)>64*1024*1024||Math.max(sw,sh,w,h)>60000)return false;
    // A hardware linear sample can round a 2x2 average one level either
    // way. Image Size must retain the same rounding on a later export.
    const half=platform==="mac"&&sw===2*w&&sh===2*h&&!dx&&!dy&&dw===w&&dh===h;
    if(!half&&reducible(source,w,h,dx,dy,dw,dh))return reduce(source,target);
    const strips=n+m>=1024*1024;
    const api=planes(strips?1024*1024:Math.max(n,m));
    if(!api)return false;
    try{
      if(strips)return scaleStrips(api,source,target,dx,dy,dw,dh,half&&n<=16*1024*1024&&source instanceof HTMLCanvasElement);
      const src=api.plane(0,n),dst=api.plane(1,m);
      if(!src||!dst)return false;
      const data=source.getContext("2d").getImageData(0,0,sw,sh).data;
      bytes(api,src,n*4).set(data);
      if(!api.scale_pixels(sw,sh,w,h,dx,dy,dw,dh))return false;
      const out=new Uint8ClampedArray(api.memory.buffer,dst,m*4);
      target.getContext("2d").putImageData(new ImageData(out,w,h),0,0);
      return true;
    }catch{return false;}
  };

  // Reading a canvas first is three times faster than handing it to WebGL,
  // which redraws it on the CPU. Strips keep the graphics process busy
  // while the rest of the page is still on its way. A new texture takes
  // its pixels in one call, or WebGL clears it before the first strip.
  const uploadPixels=(gl,{data,width,height},fresh)=>{
    const rows=fresh?height:Math.max(1,Math.floor(524288/width));
    for(let y=0;y<height;y+=rows){
      const n=Math.min(rows,height-y);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,y,width,n,gl.RGBA,gl.UNSIGNED_BYTE,
        new Uint8Array(data.buffer,data.byteOffset+y*width*4,n*width*4));
    }
  };
  desktop.uploadPixels=uploadPixels;
  // The result can be saved, sampled or edited in this very event.
  // Never publish an incomplete frame or repaint a committed layer later.
  desktop.checkSurface=gl=>{
    if(gl.isContextLost()||gl.getError()!==gl.NO_ERROR)throw Error("Incomplete frame");
  };
  // A full-size tilted layer can stay on the GPU. Compile on the
  // first preview and use the scalar or SIMD sampler until it is ready.
  function transformSurface(api){
    const sheet=document.createElement("canvas");
    sheet.width=sheet.height=1;
    const gl=sheet.getContext("webgl2",{alpha:true,antialias:false,premultipliedAlpha:true,preserveDrawingBuffer:false,depth:false,stencil:false});
    if(!gl)throw Error("No GL context");
    const parallel=gl.getExtension("KHR_parallel_shader_compile");
    const limit=gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const code=new TextDecoder().decode(bytes(api,api.transform_shader(),api.transform_shader_size()));
    function build(define){
      const program=gl.createProgram();
      for(const [type,source]of [
        [gl.VERTEX_SHADER,"#version 300 es\nvoid main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}"],
        [gl.FRAGMENT_SHADER,"#version 300 es\n"+define+code]]){
        const shader=gl.createShader(type);
        gl.shaderSource(shader,source);
        gl.compileShader(shader);
        gl.attachShader(program,shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      return program;
    }
    const whole=build(""),edge=build("#define RIM\n");
    let at,timer,texture,held="";
    function ready(){
      if(gl.isContextLost())throw Error("Lost GPU surface");
      if(at)return true;
      const programs=[whole,edge];
      if(parallel&&!programs.every(p=>gl.getProgramParameter(p,parallel.COMPLETION_STATUS_KHR)))return false;
      for(const p of programs)if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));
      gl.disable(gl.DITHER);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,gl.NONE);
      const find=name=>gl.getUniformLocation(edge,name);
      at={whole:gl.getUniformLocation(whole,"mapping[0]"),edge:find("mapping[0]"),
        sides:find("sides"),extent:find("extent"),shift:find("shift"),erase:find("erase")};
      gl.useProgram(edge);
      gl.uniform1i(find("rows"),0);
      gl.uniform1i(find("columns"),1);
      return true;
    }
    function release(){
      clearTimeout(timer);
      if(texture)gl.deleteTexture(texture);
      texture=null;held="";
      sheet.width=sheet.height=1;
      timer=null;
    }
    function plane(){
      const tex=gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,tex);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      return tex;
    }
    function open(w,h){
      if(sheet.width!==w)sheet.width=w;
      if(sheet.height!==h)sheet.height=h;
      if(gl.drawingBufferWidth!==w||gl.drawingBufferHeight!==h)throw Error("Unsupported GPU size");
      gl.viewport(0,0,w,h);
      gl.activeTexture(gl.TEXTURE0);
      clearTimeout(timer);
      timer=setTimeout(release,2400);
    }
    function draw(source,target,params){
      const w=target.width,h=target.height;
      if(Math.max(w,h,source.width,source.height)>limit||!ready())return false;
      open(w,h);
      const size=source.width+"x"+source.height,fresh=held!==size;
      if(fresh){
        if(texture)gl.deleteTexture(texture);
        texture=plane();
        gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,source.width,source.height);
        held=size;
      }else gl.bindTexture(gl.TEXTURE_2D,texture);
      uploadPixels(gl,source.getContext("2d").getImageData(0,0,source.width,source.height),fresh);
      gl.useProgram(whole);
      gl.uniform4fv(at.whole,params);
      gl.drawArrays(gl.TRIANGLES,0,3);
      desktop.checkSurface(gl);
      target.getContext("2d").drawImage(sheet,0,0);
      return true;
    }
    // Disjoint boxes around the four sides, one band of rows at a time.
    // Only these parts of the sheet have to be put on the picture.
    function outline([a,b,c,d,e,f],w,h,width,height,step){
      const corners=[[e,f],[a*w+e,b*w+f],[a*w+c*h+e,b*w+d*h+f],[c*h+e,d*h+f]],boxes=[],reach=4;
      for(let top=0;top<height;top+=step){
        const bottom=Math.min(height,top+step),spans=[];
        for(let i=0;i<4;i++){
          const [x0,y0]=corners[i],[x1,y1]=corners[(i+1)%4];
          const low=top-reach,high=bottom+reach;
          if(Math.max(y0,y1)<low||Math.min(y0,y1)>high)continue;
          const at=y=>Math.abs(y1-y0)<1e-6?x0:x0+(x1-x0)*Math.max(0,Math.min(1,(y-y0)/(y1-y0)));
          const ends=Math.abs(y1-y0)<1e-6?[x0,x1]:[at(low),at(high)];
          spans.push([Math.max(0,Math.floor(Math.min(...ends))-reach),Math.min(width,Math.ceil(Math.max(...ends))+reach)]);
        }
        spans.sort((p,q)=>p[0]-q[0]);
        let last;
        for(const [left,right]of spans){
          if(right<=left)continue;
          if(last&&left<=last[2])last[2]=Math.max(last[2],right);
          else boxes.push(last=[left,top,right,bottom]);
        }
      }
      return boxes;
    }
    // The plain filter of WebKit is the one of the kernel, except for the
    // pixels crossed by a side, where each has its own antialiasing. Draw
    // the picture inside the graphics process and put exact sides on it.
    function frame(source,target,params,[sx,sy,w,h],matrix,fill){
      const width=target.width,height=target.height,sw=source.width,sh=source.height;
      if(Math.max(width,height,sw,sh)>limit||Math.min(w,h)<48||!ready())return false;
      // Pack both the erase mask and the new pixels into one small
      // surface. A shelf holds one band of the outline, in canvas order.
      const step=64,boxes=outline(matrix,w,h,width,height,step);
      const span=Math.min(limit,2048);
      let pitch=0,x=0,row=0;
      for(const r of boxes){
        const n=r[2]-r[0];
        if(x&&x+n>span){row+=step;x=0;}
        r.push(x,row);
        x+=n;
        pitch=Math.max(pitch,x);
      }
      const half=row+step,tall=2*half;
      if(tall>limit||!pitch)return false;
      open(pitch,tall);
      const near=(edge,size)=>Math.max(0,Math.min(size-16,edge-8));
      const top=near(sy,sh),bottom=Math.max(top+16,near(sy+h,sh)),left=near(sx,sw),right=Math.max(left+16,near(sx+w,sw));
      const from=source.getContext("2d"),bands=[];
      const strip=(unit,width,height,parts)=>{
        gl.activeTexture(gl.TEXTURE0+unit);
        bands.push(plane());
        gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,width,height);
        for(const [x,y,...box]of parts)gl.texSubImage2D(gl.TEXTURE_2D,0,x,y,gl.RGBA,gl.UNSIGNED_BYTE,from.getImageData(...box));
      };
      try{
        strip(0,sw,32,[[0,0,0,top,sw,16],[0,16,0,bottom,sw,16]]);
        strip(1,32,sh,[[0,0,left,0,16,sh],[16,0,right,0,16,sh]]);
        gl.useProgram(edge);
        gl.uniform4fv(at.edge,params);
        gl.uniform4i(at.sides,top,bottom,left,right);
        gl.uniform2i(at.extent,sw,sh);
        const ctx=target.getContext("2d");
        ctx.save();
        try{
          if(fill){ctx.fillStyle=fill;ctx.fillRect(0,0,width,height);}
          ctx.imageSmoothingEnabled=true;
          ctx.imageSmoothingQuality="low";
          ctx.setTransform(...matrix);
          ctx.drawImage(source,sx,sy,w,h,0,0,w,h);
          ctx.resetTransform();
          gl.clearColor(0,0,0,0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          // WebGL viewports start at the bottom of the sheet. 'shift'
          // restores the page coordinates in each packed rectangle.
          for(let offset=0;offset<tall;offset+=half){
            gl.uniform1i(at.erase,offset?0:1);
            for(const [x,y,right,bottom,dx,dy]of boxes){
              const stripHeight=bottom-y,top=tall-dy-offset;
              gl.viewport(dx,top-stripHeight,right-x,stripHeight);
              gl.uniform2i(at.shift,x-dx,y+top);
              gl.drawArrays(gl.TRIANGLES,0,3);
            }
          }
          desktop.checkSurface(gl);
          for(let offset=0;offset<tall;offset+=half){
            ctx.globalCompositeOperation=offset?"lighter":"destination-out";
            for(const [x,y,right,bottom,dx,dy]of boxes)ctx.drawImage(sheet,dx,dy+offset,right-x,bottom-y,x,y,right-x,bottom-y);
          }
        }finally{ctx.restore();}
        return true;
      }finally{for(const tex of bands)gl.deleteTexture(tex);}
    }
    return {draw,frame,release,ready};
  }
  let transformer;
  const transformRetry=graphicsRetry();
  function discardTransform(){
    transformRetry.fail();
    try{transformer?.release();}catch{ /* Lost context. */ }
    transformer=null;
  }
  desktop.prepareTransform=()=>{
    if(platform!=="mac"||transformer||transformRetry.blocked())return;
    const api=planes(1);
    if(!api)return;
    try{transformer=transformSurface(api);}catch{discardTransform();}
  };

  // The first drawing with a program costs the graphics process several
  // frames. Pay for it once the editor is idle, on a tiny picture.
  const idle=(ms=0)=>new Promise(resolve=>setTimeout(resolve,ms));
  // The memory of a new context is temporary, like that of the whole
  // start: both are returned together, two seconds later.
  desktop.rehearse=async()=>{
    if(platform!=="mac"||!raster)return;
    desktop.prepareTransform();
    for(let i=0;i<40&&transformer;i++){
      try{
        if(transformer.ready()){
          const api=planes(4096),a=gpuCanvas(64,64),b=gpuCanvas(64,64);
          const ptr=api.transform_setup(64,64,0,0,64,64,.9,.2,-.2,.9,3,3,0);
          const params=new Float32Array(api.memory.buffer,ptr,20).slice();
          transformer.draw(a.canvas,b.canvas,params);
          transformer.frame(a.canvas,b.canvas,params,[0,0,64,64],[.9,.2,-.2,.9,3,3]);
          // Not on a timer: any later call would wake the graphics driver.
          transformer.release();
          break;
        }
      }catch{discardTransform();}
      await idle(25);
    }
    await idle();
    await desktop.rehearseStack?.(gpuCanvas,idle);
  };
  // Threads and their compiled kernels wait for a page.
  desktop.preparePage=()=>{
    if(!raster)return;
    crew.present();
    try{reduces ??= checkReduction();}catch{reduces=false;}
  };

  // Geometry is in page coordinates. Retain the pixels just outside
  // a trimmed box as well, so alpha fades into the original border.
  desktop.transformPicture=(source,target,left,top,x,y,w,h,matrix,fill)=>{
    const sw=source.width,sh=source.height,width=target.width,height=target.height;
    const sx=left-x,sy=top-y,n=sw*sh,m=width*height;
    if(!source.getContext||!n||!m||n+m>40*1024*1024||Math.max(sw,sh,width,height)>60000||
       ![sx,sy,w,h].every(Number.isInteger)||sx<0||sy<0||sx+w>sw||sy+h>sh||
       fill!==undefined&&fill!=="#000"&&fill!=="#fff")return false;
    const [a,b,c,d,e,f]=matrix,tx=e+a*left+c*top,ty=f+b*left+d*top;
    // A mirror or quarter-turn moves whole pixels. A direct blit
    // preserves them and keeps the original surface on the GPU.
    const ints=[a,b,c,d,tx,ty].map(Math.round),[ca,cb,cc,cd]=ints;
    if(Math.abs(ca*cd-cb*cc)===1&&ca*ca+cb*cb+cc*cc+cd*cd===2&&
       [a,b,c,d,tx,ty].every((v,i)=>Math.abs(v-ints[i])<1e-8)){
      const ctx=target.getContext("2d");
      ctx.save();
      try{
        if(fill){ctx.fillStyle=fill;ctx.fillRect(0,0,width,height);}
        ctx.imageSmoothingEnabled=false;
        ctx.setTransform(...ints);
        ctx.drawImage(source,sx,sy,w,h,0,0,w,h);
        return true;
      }finally{ctx.restore();}
    }
    const api=planes(Math.max(n,m));
    if(!api)return false;
    const background=fill==="#fff"?2:fill==="#000"?1:0;
    const layout=[sw,sh,width,height,sx,sy,w,h,a,b,c,d,tx,ty,background];
    function compute(){
      if(crew.present()){
        cacheScan(target);
        if(crewStrips(api,source,target.getContext("2d"),width,height,(y,end)=>api.transform_source(...layout,y,end),
          (job,y,end)=>job.call("transform_strip",...layout,y,end,left,top),262144))return true;
      }
      const src=api.plane(0,n),dst=api.plane(1,m);
      if(!src||!dst)return false;
      const data=source.getContext("2d").getImageData(0,0,sw,sh).data;
      bytes(api,src,n*4).set(data);
      if(!api.transform_pixels(...layout,left,top))return false;
      const out=new Uint8ClampedArray(api.memory.buffer,dst,m*4);
      cacheScan(target);
      target.getContext("2d").putImageData(new ImageData(out,width,height),0,0);
      return true;
    }
    if(platform==="mac"&&m>=512*1024&&m*4>=n&&m+n<=24*1024*1024&&!transformRetry.blocked()){
      const ptr=api.transform_setup(width,height,sx,sy,w,h,a,b,c,d,tx,ty,background);
      if(ptr){
        desktop.prepareTransform();
        const params=new Float32Array(api.memory.buffer,ptr,20).slice();
        try{
          // An enlargement uses the cubic filter, which only the shader has.
          // A strong reduction loses precision in the texture unit.
          const plain=!params[18]&&Math.min(params[6],params[7])>=.4&&(reduces ??= checkReduction());
          if(plain?transformer?.frame(source,target,params,[sx,sy,w,h],[a,b,c,d,tx,ty],fill):
            transformer?.draw(source,target,params)){
            transformRetry.success();
            return true;
          }
        }catch{
          discardTransform();
          // The interior may have been drawn before the edge pass failed.
          target.getContext("2d").clearRect(0,0,width,height);
        }
      }
    }
    try{return compute();}
    catch{return false;}
  };

  function anchors(data,at,n){
    const points=[];
    for(let i=0;i<n;++i,at+=7)points.push([
      data[at],data[at+1],data[at+2],data[at+3],data[at+4],data[at+5],data[at+6]
    ]);
    return points;
  }
  // Geometry is batched per word. Grapheme boundaries, joining and
  // typeface resolution belong to the same code as the text editor.
  function sfxBuffer(length){
    const api=planes(Math.max(1,length));
    if(!api)return;
    const ptr=api.sfx_buffer(length);
    if(!ptr)return;
    // The Rust call can grow its heap. Resolve the view again afterwards.
    const view=()=>new Float64Array(api.memory.buffer,ptr,length);
    return {api,view};
  }
  // Geometry is evaluated separately from pixel storage. Only one map
  // is active in Wasm at a time. Each JS closure carries its own immutable
  // control net, so nested layouts may freely alternate between maps.
  let geometryAPI,activeMap;
  // A work path is replaced as a unit on undo, dragging and point edits.
  // Keep the index across moves and zoom changes, independently of handles.
  const penDecoder=new TextDecoder();
  let pen,penReady,penLast,penTimer;
  function collectPen(){
    const remaining=penLast+4500-performance.now();
    if(remaining>0){penTimer=setTimeout(collectPen,remaining);return;}
    pen=penReady=penTimer=null;
  }
  function pathIndex(subs){
    if(!raster||!subs.length||subs.length>131072)return;
    penLast=performance.now();
    if(!penTimer)penTimer=setTimeout(collectPen,4500);
    if(penReady?.source.deref()===subs)return penReady;
    penReady=null;
    const offsets=new Uint32Array(subs.length+1);
    let count=0;
    for(let i=0;i<subs.length;i++){
      count+=subs[i].knots.length;
      if(count>131072)return;
      offsets[i+1]=count;
    }
    const api=pen ||= new WebAssembly.Instance(raster,{math:Math}).exports;
    const n=count*6+subs.length,input=api.pen_input(n);
    if(!input)return;
    const data=new Float64Array(api.memory.buffer,input,n);
    let i=0;
    for(const {knots,open} of subs){
      data[i++]=open?-knots.length:knots.length;
      for(const knot of knots){
        if(knot.points.length!==6)return;
        data.set(knot.points,i);i+=6;
      }
    }
    if(!api.pen_build(subs.length))return;
    return penReady={api,source:new WeakRef(subs),offsets,count};
  }
  desktop.pen={
    pick(subs,at,view,reach){
      const shape=pathIndex(subs);
      if(!shape||!(view.zoom>0))return;
      const {api}=shape;
      const ptr=api.pen_pick(at[0],at[1],view.x,view.y,view.zoom,reach);
      const [hit,sub,index,t]=new Float64Array(api.memory.buffer,ptr,4);
      if(hit===1)return {kind:"knot",sub,knot:index};
      return hit===2?{kind:"segment",sub,index,t}:null;
    },
    flatten(subs,index,tolerance){
      const shape=pathIndex(subs);
      if(!shape)return;
      const {api}=shape,n=api.pen_flatten(index,tolerance);
      // Stroke events can re-enter the editor and grow the Wasm memory.
      if(n)return new Float64Array(api.memory.buffer,api.pen_points(),n*2).slice();
    },
    overlay(subs,view,size,picked,drawing,end){
      const shape=pathIndex(subs);
      if(!shape)return;
      const {api,offsets,count}=shape;
      const selected=new Uint8Array(api.memory.buffer,api.pen_select(),count);
      function add(s,k){
        if(k>=0&&offsets[s]+k<offsets[s+1])selected[offsets[s]+k]=1;
      }
      if(size){
        for(const ref of picked)add(ref.sub,ref.knot);
        if(drawing)add(drawing.sub,end);
      }
      const ptr=api.pen_svg(view.x,view.y,view.zoom,size);
      if(!ptr)return;
      const info=new Uint32Array(api.memory.buffer,ptr,6);
      const part=i=>penDecoder.decode(bytes(api,info[i],info[i+1]));
      return {line:part(0),plain:part(2),chosen:part(4)};
    }
  };

  const geometry=()=>raster&&(geometryAPI ||= new WebAssembly.Instance(raster,{math:Math}).exports);
  function controls(style,bend,h,v,vertical,k){
    const api=geometry();
    if(!api)return;
    const ptr=api.warp_controls(style,bend,h,v,+vertical,k);
    if(ptr)return new Float64Array(api.memory.buffer,ptr,32);
  }
  function geometryMap(box,spin,mode,data){
    const api=geometry();
    if(!api||!data||data.length>128)return;
    const input=new Float64Array(8+data.length);
    input.set([box.left,box.top,box.width,box.height]);
    input.set(spin||[1,0,0,1],4);
    input.set(data,8);
    const ptr=api.warp_input();
    function select(){
      if(activeMap===input)return true;
      activeMap=null;
      new Float64Array(api.memory.buffer,ptr,input.length).set(input);
      if(!api.warp_begin(mode))return false;
      activeMap=input;
      return true;
    }
    if(!select())return;
    let answer;
    const at=(x,y,flat=0)=>{
      select();
      const p=api.warp_point(x,y,flat);
      if(!answer?.length)answer=new Float64Array(api.memory.buffer,p,2);
      return [answer[0],answer[1]];
    };
    at.grid=(x,y,w,h,cols,rows,onlyBounds=false)=>{
      select();
      const p=api.warp_grid(x,y,w,h,cols,rows,+(!onlyBounds&&mode!==1));
      if(!p)return;
      const stats=new Float64Array(api.memory.buffer,p,5);
      const mesh=onlyBounds?null:new Float64Array(api.memory.buffer,p+40,2*(cols+1)*(rows+1)).slice();
      return {left:stats[0],top:stats[1],right:stats[2],bottom:stats[3],stretch:stats[4],mesh};
    };
    return at;
  }
  desktop.textWarp={
    controls(...args){
      const net=controls(...args);
      if(net)return Array.from({length:16},(_,i)=>[net[2*i],net[2*i+1]]);
    },
    envelope(warp,styles,box,spin){
      const k=(box.width||1)/(box.height||1);
      const net=controls(styles.indexOf(warp.style),warp.bend/100,warp.horizontal/100,warp.vertical/100,warp.rotate==="vertical",k);
      return geometryMap(box,spin,0,net);
    },
    mesh(mesh,box,spin){
      if(!mesh||!geometry())return;
      const points=new Float64Array(mesh.n*mesh.n*2);
      let i=0;
      for(const [x,y]of mesh.p){points[i++]=x;points[i++]=y;}
      return geometryMap(box,spin,mesh.n,points);
    },
    surface(warp){
      if(!geometry()||!warp.bendTop||!warp.bendBottom||warp.corners?.length!==4)return;
      const points=new Float64Array(14);
      let i=0;
      for(const [x,y]of [...warp.corners,warp.bendTop,warp.bendBottom]){points[i++]=x;points[i++]=y;}
      points[i]=warp.wrap||0;
      const at=geometryMap(warp.source||{left:0,top:0,width:1,height:1},null,1,points);
      if(at)return {at,flat:(x,y)=>at(x,y,1)};
    }
  };

  desktop.sfx={
    // A native word receives its own path coordinates, even if the
    // hand-drawn guide is edited while the effect is being placed.
    guide(points){
      if(!Array.isArray(points)||!points.length||points.length>262144||points.toJSON)return;
      const copy=new Array(points.length);
      for(let i=0;i<points.length;i++){
        const p=points[i];
        if(!Array.isArray(p)||p.length!==2||!Number.isFinite(p[0])||!Number.isFinite(p[1])||p.toJSON)return;
        copy[i]=[p[0]||0,p[1]||0];
      }
      return copy;
    },
    relink(old,chars){
      if(old.length>60||chars.length>60||!chars.length)return;
      const buf=sfxBuffer(old.length+chars.length);
      if(!buf)return;
      const ids=new Map(),values=buf.view();
      const code=ch=>{
        if(!ids.has(ch))ids.set(ch,ids.size);
        return ids.get(ch);
      };
      for(let i=0;i<old.length;i++)values[i]=code(old[i].ch);
      for(let i=0;i<chars.length;i++)values[old.length+i]=code(chars[i]);
      if(buf.api.sfx_relink(old.length,chars.length))return buf.view().slice(0,chars.length);
    },
    settle(r,pairs,refont){
      if(!pairs.length||pairs.length>60)return;
      const buf=sfxBuffer(6+pairs.length*13);
      if(!buf)return;
      const data=buf.view();
      data.set([r.origin[0],r.origin[1],r.angle,r.scale,r.source?.at?.[0]??0,r.source?.at?.[1]??0]);
      for(let k=0;k<pairs.length;k++){
        const pair=pairs[k],{a,e}=pair;
        data.set([e.center[0],e.center[1],e.rot,e.skew,e.size,e.sx,
          a.center[0],a.center[1],a.rot,a.skew,a.size,a.sx,+!!refont(pair)],6+k*13);
      }
      const result=buf.api.sfx_settle(pairs.length);
      const values=buf.view();
      if(result===1)return {same:true};
      if(result===2)return {origin:[values[0],values[1]],angle:values[2],scale:values[3],source:[values[4],values[5]]};
      if(result!==3)return;
      const changed=[];
      for(let k=0;k<pairs.length;k++){
        const i=6+k*13;
        if(!values[i])continue;
        changed.push({...pairs[k],delta:{
          actual:[values[i+1],values[i+2]],expected:[values[i+3],values[i+4]],
          angle:values[i+5],scale:values[i+6],stretch:values[i+7]
        }});
      }
      return {changed};
    },
    layout(r,resolution,shown,rtl,pathKind,curveKind){
      const path=r.path,curve=r.curve,j=r.jitter,source=r.source;
      const points=path.kind==="free"&&Array.isArray(path.points)?path.points:[];
      const n=shown.length;
      if(n>60||points.length>262144||pathKind<0||curveKind<0)return;
      // Word header, 18 values per measured letter and any hand-drawn path.
      // Result reuses that space for 33 guide points and 29 values per letter.
      const buf=sfxBuffer(Math.max(36+n*18+points.length*2,69+n*29));
      if(!buf)return;
      const v=buf.view();
      v.set([resolution,r.size,r.seed>>>0,r.chaos,r.perspective,r.bulge,r.zigzag,r.slant,Number(r.turn)||0,
        r.spacing,+!!r.follow,+!!rtl,r.origin[0],r.origin[1],r.angle,r.scale,
        pathKind,path.bend,path.amp,path.waves,path.step,path.length,
        curveKind,curve.amount,curve.peak,j.size,j.stretch,j.rotate,j.shift,j.skew,Number(j.warp)||0,
        +!!source,source?.at?.[0]??0,source?.at?.[1]??0,source?.amount??0,source?.radial??0]);
      let i=36;
      for(let k=0;k<n;k++,i+=18){
        const {letter,m,spaceAfter,joinsNext}=shown[k];
        const {o,lock}=letter;
        v[i]=letter.key>>>0; v[i+1]=m.w; v[i+2]=m.h;
        v[i+3]=+!!joinsNext; v[i+4]=spaceAfter||0;
        v[i+5]=o?.dx||0; v[i+6]=o?.dy||0; v[i+7]=o?.rot||0;
        v[i+8]=o?.scale||1; v[i+9]=o?.sx||1;
        v[i+10]=+!!lock;
        if(lock){
          v[i+11]=lock.x; v[i+12]=lock.y; v[i+13]=lock.rot; v[i+14]=lock.skew;
          v[i+15]=lock.size; v[i+16]=lock.sx; v[i+17]=lock.sy;
        }
      }
      for(const pt of points){v[i++]=pt[0];v[i++]=pt[1];}
      if(!buf.api.sfx_place(n,points.length))return;
      const a=buf.view(),guide=[],items=[];
      for(i=3;i<69;i+=2)guide.push([a[i],a[i+1]]);
      for(let k=0;k<n;k++,i+=29){
        const local={x:a[i],y:a[i+1],rot:a[i+2],skew:a[i+3],size:a[i+4],sx:a[i+5],sy:a[i+6]};
        let mesh=null;
        if(!shown[k].letter.lock&&!shown[k].letter.outline&&+j.warp>0&&r.chaos>0){
          const p=[];
          for(let t=i+11;t<i+29;t+=2)p.push([a[t],a[t+1]]);
          mesh={n:3,p};
        }
        items.push({local,center:[a[i+7],a[i+8]],rot:a[i+9],size:a[i+10],mesh});
      }
      return {total:a[0],fit:a[1],unit:a[2],items,guide};
    },
    axis(rings){
      const count=rings.reduce((n,part)=>n+part.length,0);
      if(count<3||count>262144)return;
      const buf=sfxBuffer(2*count);
      if(!buf)return;
      const v=buf.view();let i=0;
      for(const ring of rings)for(const pt of ring){v[i++]=pt[0];v[i++]=pt[1];}
      if(!buf.api.sfx_axis())return;
      const a=buf.view();
      return {angle:a[0],length:a[1],across:a[2],center:[a[3],a[4]]};
    },
    simplify(points,tolerance){
      if(points.length<3||points.length>262144)return;
      const buf=sfxBuffer(points.length*2);
      if(!buf)return;
      const v=buf.view();let i=0;
      for(const pt of points){v[i++]=pt[0];v[i++]=pt[1];}
      const count=buf.api.sfx_simplify(tolerance);
      if(!count)return;
      const a=buf.view(),out=[points[0]];
      for(i=1;i<count-1;i++)out.push([a[i*2],a[i*2+1]]);
      out.push(points[points.length-1]);
      return out;
    }
  };

  desktop.outline={
    trace(alpha,w,h,{iso,speck,tolerance=.6,angle=.8,reach=4,forced},raw=false){
      if(forced?.length || w*h!==alpha.length || !(alpha instanceof Uint8Array||alpha instanceof Uint8ClampedArray))return;
      const api=planes(w*h);
      const input=api?.outline_mask(alpha.length);
      if(!input)return;
      bytes(api,input,alpha.length).set(alpha);
      const offset=api.outline_trace(w,h,iso||128,speck||3,tolerance,angle,reach,+raw);
      if(!offset)return;
      const data=new Float64Array(api.memory.buffer,offset);
      const result=[];
      for(let i=1;i<data[0];){
        const n=data[i++];
        result.push(raw?Array.from(data.subarray(i,i+n*2)):anchors(data,i,n));
        i+=n*(raw?2:7);
      }
      return result;
    },
    fit(points,tolerance,angle,reach,forced){
      if(points.length<3)return;
      const n=points.length*2+(forced?.length||0),api=planes(n);
      const input=api?.outline_points(n);
      if(!input)return;
      const src=new Float64Array(api.memory.buffer,input,n);
      let i=0;
      for(const p of points){src[i++]=p[0];src[i++]=p[1];}
      if(forced?.length)src.set(forced,i);
      const offset=api.outline_fit(points.length,tolerance,angle,reach);
      if(!offset)return;
      const out=new Float64Array(api.memory.buffer,offset);
      return anchors(out,1,out[0]);
    },
    nearest(contours,x,y){
      let n=0;
      for(const c of contours)n+=1+c.length*7;
      if(n<28)return;
      const api=planes(n);
      const input=api?.outline_points(n);
      if(!input)return;
      const src=new Float64Array(api.memory.buffer,input,n);
      let i=0;
      for(const c of contours){
        src[i++]=c.length;
        for(const p of c){
          src[i++]=p[0];src[i++]=p[1];src[i++]=p[2];src[i++]=p[3];
          src[i++]=p[4];src[i++]=p[5];src[i++]=p[6];
        }
      }
      const offset=api.outline_nearest(x,y);
      if(!offset)return;
      const r=new Float64Array(api.memory.buffer,offset,7);
      return {c:r[0],i:r[1],t:r[2],x:r[3],y:r[4],d2:r[5],distance:r[6]};
    }
  };
  function bubbleMask(mask,w,h,apply){
    const api=planes(w*h);
    if(!api||mask.length!==w*h||w>500000||h>500000)return;
    const ptr=api.plane(5,w*h);
    bytes(api,ptr,mask.length).set(mask);
    return apply(api,ptr);
  }
  // Geometry uses measured word widths and kerning from the editor, so
  // fallback fonts and language-specific punctuation keep the same metrics.
  desktop.lettering={
    fit(op,text,room,k,n=0,clear=0,extra){
      const m=text.words.length, h=room?.half.length||0;
      if(!m||m>1024||n>64||n>m||h>65536||!Number.isFinite(k)||k<=0)return;
      const len=6+3*m+h+n;
      const api=planes(len);
      if(!api)return;
      const ptr=api.lettering_input(len);
      if(!ptr)return;
      const src=new Float64Array(api.memory.buffer,ptr,len);
      src[0]=text.lead;src[1]=text.asc;src[2]=text.desc;src[3]=text.hyphen||0;
      src[4]=room?.top||0;src[5]=room?.cy||0;
      let j=6;
      for(let i=0;i<m;i++){
        const w=text.words[i];
        src[j++]=w.w;src[j++]=w.gap;src[j++]=+!!w.hy;
      }
      if(h)src.set(room.half,j);
      if(extra)src.set(extra,j+h);
      const ret=api.lettering_fit(op,m,h,k,n,clear);
      if(!ret)return;
      const data=new Float64Array(api.memory.buffer,ret,op===0?2:1);
      const value=data[0];
      if(op===0)return data[1] ? {n:data[1],clear:value} : {clear:value,n:0};
      if(op===4)return value===1;
      if(op!==1)return value;
      if(!Number.isFinite(value))return null;
      const lines=new Float64Array(api.memory.buffer,ret+8,4*n);
      const ends=[],widths=[],bands=[];
      for(let i=0;i<lines.length;i+=4){
        ends.push(lines[i]);widths.push(lines[i+1]);bands.push([lines[i+2],lines[i+3]]);
      }
      return {ends,cost:value,widths,bands};
    },
    shared(bubble,cx,cy,own,others,lent){
      if(!own||!others?.length||others.length>1024||bubble.height>65536)return;
      const boxes=[own,...others];
      let len=4*boxes.length+bubble.height;
      for(let y=0;y<bubble.height;y++)len+=bubble.runs[y].length;
      const api=planes(len);
      if(!api)return;
      const ptr=api.lettering_input(len);
      if(!ptr)return;
      const data=new Float64Array(api.memory.buffer,ptr,len);
      let i=0;
      for(const b of boxes){
        data[i++]=b.left;data[i++]=b.top;data[i++]=b.right;data[i++]=b.bottom;
      }
      for(let y=0;y<bubble.height;y++){
        const line=bubble.runs[y];
        data[i++]=line.length;data.set(line,i);i+=line.length;
      }
      const ret=api.lettering_room(others.length,cx,bubble.top,lent||0,bubble.height);
      if(ret)return {top:bubble.top,half:new Float32Array(new Float64Array(api.memory.buffer,ret,bubble.height)),cx,cy};
    }
  };
  desktop.textMask={
    paper(area,rgba,w,h,all,band,margin){
      const {left:x,top:y,width:aw,height:ah,data}=area;
      if(![x,y,aw,ah,band,margin,w,h].every(Number.isSafeInteger)||
         aw<1||ah<1||aw*ah!==data.length||x<0||y<0||x+aw>w||y+ah>h||
         rgba.length!==4*w*h||all&&all.length!==w*h||band<2||band>128||margin<0||margin>1024)return;
      const pad=Math.max(12,band),left=Math.max(0,x-pad),top=Math.max(0,y-pad);
      const bw=Math.min(w,x+aw+pad)-left,bh=Math.min(h,y+ah+pad)-top,n=bw*bh;
      if(n>2097152)return;
      const api=planes(n);
      if(!api)return;
      const page=api.plane(0,n),omit=api.plane(5,n),selected=api.paper_area(data.length);
      const pixels=bytes(api,page,n*4),skip=bytes(api,omit,n);
      bytes(api,selected,data.length).set(data);
      if(!all)skip.fill(0);
      for(let j=0,i=top*w+left;j<bh;j++,i+=w){
        pixels.set(rgba.subarray(i*4,(i+bw)*4),j*bw*4);
        if(all)skip.set(all.subarray(i,i+bw),j*bw);
      }
      const code=api.paper_check(bw,bh,x-left,y-top,aw,ah,band,margin);
      if(!code)return;
      if(code===1)return {plain:false,colour:null};
      const colour={r:code>>>8&255,g:code>>>16&255,b:code>>>24};
      const result={plain:true,colour,data:bytes(api,selected,data.length).slice()};
      if(code&1)result.pixels=new Uint8ClampedArray(bytes(api,api.paper_paint(),data.length*4));
      return result;
    },
    process(op,mask,w,h,rgba,r=0,least=0,cores=null){
      const size=w*h;
      if(!Number.isInteger(r)||r<0||r>500000||least<0||!Number.isInteger(least)||mask.length!==size ||
        (op>1&&rgba?.length!==4*size)||w>500000||h>500000)return;
      const api=planes(size);
      if(!api)return;
      const input=api.plane(5,size);
      bytes(api,input,size).set(mask);
      if(op>1)bytes(api,api.plane(0,size),size*4).set(rgba);
      if(op===4){
        if(!cores||cores.length!==size||size>16*1024*1024)return;
        bytes(api,api.text_scope(size),size).set(cores);
      }
      const ret=api.text_mask(op,w,h,r,least);
      if(!ret)return;
      if(op===0)return bytes(api,ret,size).slice();
      if(op===2)return new Int32Array(api.memory.buffer,ret,size).slice();
      if(op===3){mask.set(bytes(api,ret,size));return mask;}
      const n=api.text_areas(),out=[];
      const bounds=new Uint32Array(api.memory.buffer,ret,n*6);
      const data=api.text_data();
      for(let j=0;j<bounds.length;j+=6){
        const left=bounds[j],top=bounds[j+1],width=bounds[j+2],height=bounds[j+3];
        out.push({left,top,width,height,data:bytes(api,data+bounds[j+5],width*height).slice(),count:bounds[j+4]});
      }
      return out;
    },
    block(data,stride,left,top,w,h,model,kind,scope){
      if(left<0||top<0||w<1||h<1||left+w>stride||(top+h)*stride*4>data.length)return;
      const size=w*h,api=planes(size);
      if(!api)return;
      const input=api.plane(5,size),page=api.plane(0,size);
      const isOutline=kind===-1;
      const selected=isOutline&&scope?.mask;
      const clip=selected?api.text_scope(size):0;
      const hasMask=model?.length===size;
      if(hasMask)bytes(api,input,size).set(model);
      const roi=bytes(api,page,size*4);
      const bits=selected&&bytes(api,clip,size);
      for(let i=0;i<h;i++){
        const at=(top+i)*stride+left;
        roi.set(data.subarray(at*4,(at+w)*4),i*w*4);
        if(selected)bits.set(selected.subarray(at,at+w),i*w);
      }
      const ret=api.text_block(w,h,kind,isOutline?+!!selected:+hasMask);
      if(ret)return bytes(api,ret,size).slice();
    }
  };
  // Page samples stay immutable until the editor changes the composite.
  // Keep one upload across the five probes per box and release it on idle.
  let sampled,probeApi,probeWidth,probeTimer,probeTime;
  function collectPage(){
    const remaining=probeTime+1700-performance.now();
    if(remaining>0){probeTimer=setTimeout(collectPage,remaining);return;}
    sampled=probeApi=probeTimer=null;
  }
  desktop.rooms={
    luminance(data,w,h,b,polygon){
      if(data.length!==4*w*h||data.byteOffset%4||!Number.isInteger(w)||!Number.isInteger(h))return;
      const n=polygon?.length||0;
      const api=planes(2304+n*2);
      if(!api)return;
      const addr=api.room_polygon(n);
      if(n){
        if(!addr)return;
        const vertices=new Float64Array(api.memory.buffer,addr,n*2);
        for(let i=0;i<n;i++){vertices[i*2]=polygon[i][0];vertices[i*2+1]=polygon[i][1];}
      }
      const rgba=api.plane(0,2304);
      const offsets=api.room_sample(w,h,b.left,b.top,b.right,b.bottom);
      if(!offsets||!rgba)return;
      const source=new Uint32Array(data.buffer,data.byteOffset,w*h);
      const pixel=new Uint32Array(api.memory.buffer,rgba,2304);
      const index=new Uint32Array(api.memory.buffer,offsets,2304);
      for(let i=0;i<2304;i++)pixel[i]=source[index[i]]||0;
      const result=api.room_darkness();
      return result<0?null:result;
    },
    shape(mask,n){
      const {data,width:w,height:h}=mask;
      if(data.length!==w*h||!Number.isInteger(w)||!Number.isInteger(h)||!Number.isInteger(n))return;
      const api=planes(n*w);
      if(!api)return;
      const offsets=api.room_shape(w,h,n);
      if(!offsets)return;
      const image=api.plane(5,w*n);
      const pixels=bytes(api,image,w*n);
      const bounds=new Uint32Array(api.memory.buffer,offsets,n*3);
      for(let i=0;i<n;i++){
        const from=bounds[i*3];
        pixels.set(data.subarray(from,from+w),i*w);
      }
      if(!api.room_sides(w))return;
      const rows=[];
      for(let i=0;i<n;i++){
        const y=n===1 ? .5 : i/(n-1),start=bounds[i*3+1],end=bounds[i*3+2];
        rows.push(end?{y,left:start/w,right:end/w,width:(end-start)/w}:{y,left:.5,right:.5,width:0});
      }
      return rows;
    },
    island(data,pageWidth,mask){
      const {data:bits,width:w,height:h,left,top}=mask;
      if(left<0||top<0||left+w>pageWidth||(top+h)*pageWidth*4>data.length||
          !Number.isInteger(left)||!Number.isInteger(top)||w*h>6*1024*1024)return;
      return bubbleMask(bits,w,h,api=>{
        const src=api.plane(0,w*h);
        const dst=bytes(api,src,w*h*4);
        for(let y=0;y<h;y++){
          const start=((y+top)*pageWidth+left)*4;
          dst.set(data.subarray(start,start+w*4),y*w*4);
        }
        const ok=api.bubble_island(w,h,data.length/4);
        if(ok>=0)return !!ok;
      });
    },
    closeGap(m,w,h,x,y,accept){
      if(!raster||m.width*m.height!==m.data.length||!Number.isInteger(m.left)||
          !Number.isInteger(m.top)||!Number.isInteger(m.width)||!Number.isInteger(m.height)||
          m.data.length>32*1024*1024||!m.data.length)return;
      // The callback also uses the shared instance for contours and
      // exclusion tests. Keep the iterator in its own short-lived instance.
      const api=new WebAssembly.Instance(raster,{math:Math}).exports;
      const source=api.plane(5,m.data.length);
      if(!source)return;
      bytes(api,source,m.data.length).set(m.data);
      const ready=api.leak_prepare(w,h,m.left,m.top,m.width,m.height,x,y);
      if(ready<0)return;
      if(!ready)return null;
      for(let ptr=api.leak_next();ptr;ptr=api.leak_next()){
        const [left,top,bw,bh]=new Uint32Array(api.memory.buffer,api.plane(7,0),4);
        const result=accept(bytes(api,ptr,bw*bh).slice(),left,top,bw,bh);
        if(result)return result;
      }
      return null;
    },
    probe(data,w,h,x,y,tolerance){
      const n=w*h;
      if(!raster||data.length!==n*4||n>16*1024*1024||!n||w>300000||h>300000||
          !Number.isInteger(x)||!Number.isInteger(y)||typeof WeakRef!=="function")return;
      probeTime=performance.now();
      if(!probeTimer)probeTimer=setTimeout(collectPage,1700);
      if(!probeApi||sampled?.deref()!==data||probeWidth!==w){
        const api=new WebAssembly.Instance(raster,{math:Math}).exports;
        const ptr=api.plane(0,n);
        if(!ptr||!api.plane(5,n))return;
        bytes(api,ptr,n*4).set(data);
        probeApi=api;
        probeWidth=w;
        sampled=new WeakRef(data);
      }
      const api=probeApi,ptr=api.room_probe(w,h,x,y,tolerance);
      if(!ptr)return;
      const [left,top,right,bottom]=new Uint32Array(api.memory.buffer,api.plane(7,0),4);
      const seen=bytes(api,ptr,(right-left)*(bottom-top)).slice();
      return {seen,left,top,right,bottom};
    },
    body(mask,w,h,radius){
      if((w+2)*(h+2)>8*1024*1024)return;
      return bubbleMask(mask,w,h,api=>{
        const value=api.room_body(w,h,radius);
        if(value<0)return;
        if(!value)return null;
        const n=(w+2)*(h+2);
        return {filled:bytes(api,api.room_field(0),n).slice(),body:bytes(api,api.room_field(1),n).slice(),
          depth:new Float32Array(api.memory.buffer,api.room_field(2),n).slice(),radius:value-1};
      });
    },
    open(mask,w,h,radius,min){
      if(Math.min(w,h)>8000)return;
      return bubbleMask(mask,w,h,api=>{
        if(api.room_open(w,h,radius,min))return Array.from(new Uint32Array(api.memory.buffer,api.plane(7,0),4));
      });
    }
  };
  function bubbleRays(api){
    const dirs=new Float64Array(api.memory.buffer,api.bubble_rays(),32);
    for(let i=0;i<16;i++){
      const angle=i*Math.PI/8;
      dirs[2*i]=Math.cos(angle);
      dirs[2*i+1]=Math.sin(angle);
    }
  }
  desktop.cleanBubble=(data,stride,box,tolerance,margin,fence,x,y)=>{
    const {left,top,right,bottom}=box,w=right-left,h=bottom-top,n=w*h;
    const click=x!==undefined;
    if(!Number.isFinite(tolerance)||!Number.isInteger(margin)||margin<0||margin>20||
        n>(click?16:4)*1024*1024||left<0||top<0||right>stride||bottom*stride*4>data.length||
        (fence&&fence.length!==n))return;
    const api=planes(n);
    if(!api)return;
    const src=api.plane(0,n),mask=api.plane(5,n);
    if(!src||!mask)return;
    const target=bytes(api,src,n*4);
    if(w===stride)target.set(data.subarray(top*stride*4,bottom*stride*4));
    else for(let j=0;j<h;j++){
      const i=((top+j)*stride+left)*4;
      target.set(data.subarray(i,i+w*4),j*w*4);
    }
    if(click)bubbleRays(api);
    else if(fence)bytes(api,mask,n).set(fence);
    else bytes(api,mask,n).fill(0);
    const result=api.clean_bubble(w,h,+click,x||0,y||0,Math.floor(tolerance),margin);
    if(result<0){
      const error=["","nothing","plain","open","background"][-result];
      return error?{error}:undefined;
    }
    const [dx,dy,width,height]=new Uint32Array(api.memory.buffer,api.plane(7,0),4);
    const [painted,flat,r,g,b]=new Uint32Array(api.memory.buffer,api.clean_info(),5);
    const pixels=new Uint8ClampedArray(api.memory.buffer,api.clean_patch(),width*height*4).slice();
    return {left:left+dx,top:top+dy,width,height,pixels,painted,flat:!!flat,colour:[r,g,b]};
  };
  function bubbleModel(api,w,h){
    const addr=api.bubble_inspect(w,h);
    if(!addr)return;
    try{
      if(addr===1)return {error:"small"};
      const b=api.memory.buffer;
      const [x,y,width,height,src,cover,back,count,pts,dir,mix,endsAt,r,g,blue,ir,ig,ib,
        stroke,line,two,halo,edge,or,og,ob,plain,fillLuma,left,top,right,bottom,corner,
        baseAt,angleAt,valleysAt,n,amplitude,hollow,strong,kind,start,length,ax,ay,tipIndex,
        maskAt,rx,ry,anchorIndex,tx,ty,flat]=new Float64Array(b,addr,53);
      const points=new Float64Array(b,pts,2*count).slice();
      const at=i=>[points[2*i],points[2*i+1]];
      const area=width*height;
      const tail=length?{start,length,anchor:[ax,ay],a:at((start+count-1)%count),
        b:at((start+length)%count),tip:at(tipIndex),tipIndex}:null;
      const spike=maskAt?{mask:new Float32Array(b,maskAt,area).slice(),root:[rx,ry],
        anchorIndex,tip:[tx,ty]}:null;
      const pattern={base:new Float64Array(b,baseAt,2*count).slice(),
        baseAngle:new Float64Array(b,angleAt,count).slice(),valleys:Array.from(new Uint32Array(b,valleysAt,n)),
        amplitude,hollow,strong:!!strong};
      return {
        page:{width:w,height:h},points,angle:new Float64Array(b,dir,count).slice(),count,
        weight:new Float32Array(b,mix,count).slice(),tail,box:{left,top,right,bottom},
        fill:[r,g,blue],flat:!!flat,ink:[ir,ig,ib],stroke,line,double:!!two,halo,edge,inner:3,
        outside:[or,og,ob],plainOutside:!!plain,
        source:{left:x,top:y,width,height,rgba:new Uint8ClampedArray(b,src,area*4).slice()},
        footprint:new Uint8Array(b,cover,area).slice(),ends:new Float32Array(b,endsAt,count).slice(),
        spike,fillLuma,under:back?new Uint8ClampedArray(b,back,area*3).slice():null,
        corner,pattern,kind:["smooth","corners","pattern"][kind],
      };
    }finally{api.bubble_release();}
  }
  desktop.bubbles={
    pick(data,w,h,x,y,tolerance,analyze=false){
      const n=w*h,api=planes(n);
      if(!api||n*4!==data.length||w>500000||h>500000||!(tolerance>=0&&tolerance<=255))return;
      const src=api.plane(0,n),mask=api.plane(5,n);
      bytes(api,src,n*4).set(data);
      bubbleRays(api);
      const result=api.bubble_region(w,h,x,y,tolerance);
      if(!result)return;
      const [id,left,top,right,bottom]=new Uint32Array(api.memory.buffer,result,5);
      if(id===0||id===256)return {error:id?"small":"background"};
      if(analyze&&api.bubble_inspect){
        const model=bubbleModel(api,w,h);
        if(model)return {model};
      }
      return {labels:bytes(api,mask,n).slice(),region:{id,box:{left,top,right,bottom}}};
    },
    shape(model,params){
      const {count:n,box:a,tail:t,pattern}=model,kind=params.kind||model.kind;
      const {box:b,angle,tip,pulls=[]}=params,marks=kind==="pattern"?pattern?.valleys||[]:[];
      const api=planes(n);
      if(!api?.bubble_shape_data||n<8||n>65536||!pattern)return;
      const at=api.bubble_shape_data(n,marks.length,pulls.length);
      if(!at)return;
      const input=new Float64Array(api.memory.buffer,at,26+n*6+marks.length+pulls.length*5);
      input.set([a.left,a.top,a.right,a.bottom,b.left,b.top,b.right,b.bottom,
        model.corner,angle||0,kind==="corners"?1:kind==="pattern"?2:0,
        +!!tip,tip?.[0]||0,tip?.[1]||0,+!!t]);
      if(t)input.set([t.start,t.length,...t.anchor,...t.tip,...t.a||[0,0],...t.b||[0,0],t.joined&&t.a?2:+!!t.a],15);
      else input.fill(0,15,26);
      input.set(model.points,26);
      input.set(model.weight,26+2*n);
      if(marks.length>=4){
        input.set(pattern.base,26+3*n);
        input.set(pattern.baseAngle,26+5*n);
        input.set(marks,26+6*n);
      }else input.fill(0,26+3*n,26+6*n+marks.length);
      for(let i=0;i<pulls.length;i++){
        const {u,v,dx,dy,r}=pulls[i];
        if(!(r>0))return;
        input.set([u,v,dx,dy,r],26+6*n+marks.length+i*5);
      }
      const ptr=api.bubble_shape_map();
      if(!ptr)return;
      const [m,inverted,tx,ty]=new Float64Array(api.memory.buffer,ptr,4);
      const all=new Float64Array(api.memory.buffer,ptr+32,m*4).slice();
      const out={x:all.subarray(0,m),y:all.subarray(m,2*m),src:all.subarray(2*m,3*m),
        angle:all.subarray(3*m),n:m};
      if(inverted)out.inverted=true;
      if(t)out.tipAt=[tx,ty];
      return out;
    },
    complete(rgb,known,w,h){
      const n=w*h;
      if(n>8*1024*1024||rgb.length!==3*n)return;
      return bubbleMask(known,w,h,api=>{
        const ptr=api.bubble_paper(n);
        if(!ptr)return;
        new Float32Array(api.memory.buffer,ptr,rgb.length).set(rgb);
        if(api.bubble_complete(w,h))return new Float32Array(api.memory.buffer,ptr,rgb.length).slice();
      });
    },
    render(model,shape,options,left,top,w,h,spike,allocate){
      const {source,under,footprint}=model;
      const N=model.count,n=shape.n,sw=source.width,sh=source.height,a=w*h,b=sw*sh;
      if(a>8*1024*1024||b>8*1024*1024||sw<2||sh<2||source.rgba.length!==4*b||footprint.length!==b)return;
      const api=planes(Math.max(a,b));
      if(!api)return;
      const src=api.plane(0,b),dst=api.plane(1,a),mask=api.plane(5,b);
      const addr=api.bubble_layout(N,n,b,a,(under?1:0)|(spike?2:0));
      if(!addr)return;
      const [meta,contour,background,sprite,gaps,coveredAt]=new Uint32Array(api.memory.buffer,addr,6);
      const header=new Float64Array(api.memory.buffer,meta,28);
      header.set([left,top,source.left,source.top,model.stroke,model.edge,model.line,model.inner,
        ...model.ink,...model.fill,...model.outside,model.fillLuma]);
      if(spike){
        header.set([model.spike.anchorIndex,...spike.anchor,...spike.anchorNew,...spike.tip,...spike.tipNew,spike.turnBy],18);
        new Float32Array(api.memory.buffer,sprite,b).set(model.spike.mask);
      }else{
        header.fill(0,18);
        // Joined tails share the sprite slot. The renderer follows both
        // sides of the contour all the way to their common tip.
        const tail=model.tail;
        if(tail?.joined)header.set([tail.start,tail.length,(tail.tipIndex-tail.start+N)%N+1,tail.stroke??model.stroke],18);
      }
      const coords=new Float64Array(api.memory.buffer,contour,3*N+4*n);
      coords.set(model.points);coords.set(model.angle,N*2);
      coords.set(shape.x,N*3);coords.set(shape.y,N*3+n);coords.set(shape.src,N*3+2*n);coords.set(shape.angle,N*3+3*n);
      bytes(api,src,4*b).set(source.rgba);
      bytes(api,mask,b).set(footprint);
      if(under)bytes(api,background,3*b).set(under);
      const quick=!!options.quick,painted=(model.plainOutside||!!under)&&options.paintGap!==false;
      const flags=(shape.inverted?1:0)|(model.plainOutside?2:0)|(model.flat||quick?4:0)|(options.cleared?8:0)|
        (model.halo?16:0)|(painted?32:0)|(model.tail?.joined?64:0)|(model.double?128:0);
      const gapCount=api.bubble_render(w,h,sw,sh,flags);
      if(gapCount<0)return;
      const out=(key,Type,ptr,len)=>{
        const result=quick?allocate(key,Type,len):new Type(len);
        result.set(bytes(api,ptr,len));
        return result;
      };
      return {left,top,width:w,height:h,rgba:out("rgba",Uint8ClampedArray,dst,4*a),
        gap:out("gap",Uint8Array,gaps,a),gapCount,covered:out("covered",Uint8Array,coveredAt,a),painted,quick};
    },
    distance(mask,w,h){
      return bubbleMask(mask,w,h,api=>{
        const out=api.bubble_distances(w,h,0);
        if(out)return new Float32Array(api.memory.buffer,out,w*h).slice();
      });
    },
    morph(mask,w,h,amount,shrink){
      return bubbleMask(mask,w,h,(api,ptr)=>{
        if(api.bubble_morph(w,h,amount,+shrink))return bytes(api,ptr,w*h).slice();
      });
    },
    fill(mask,w,h){
      return bubbleMask(mask,w,h,(api,ptr)=>{
        if(api.bubble_holes(w,h))return bytes(api,ptr,w*h).slice();
      });
    },
    pieces(mask,w,h){
      return bubbleMask(mask,w,h,api=>{
        const labels=api.bubble_pieces(w,h);
        if(!labels)return;
        const label=new Int32Array(api.memory.buffer,labels,w*h).slice();
        const sizes=Array.from(new Uint32Array(api.memory.buffer,api.bubble_sizes(),api.bubble_count()));
        return {label,sizes};
      });
    }
  };
  desktop.layMesh=(out,w,h,pixels,sw,sh,destX,destY,cols,rows)=>{
    const count=(cols+1)*(rows+1);
    const api=planes(Math.max(w*h,sw*sh));
    if(!api||out.length!==w*h*4||pixels.length!==sw*sh*4||!Number.isSafeInteger(count)||count>65536)return false;
    const source=api.plane(0,sw*sh),target=api.plane(1,w*h),grid=api.mesh_grid(count);
    if(!source || !target || !grid)return false;
    const points=new Float64Array(api.memory.buffer,grid,count*2);
    for(let i=0;i<count;i++){
      points[2*i]=destX(i);
      points[2*i+1]=destY(i);
    }
    bytes(api,source,pixels.length).set(pixels);
    const dest=bytes(api,target,out.length);
    dest.set(out);
    if(!api.mesh_render(sw,sh,w,h,cols,rows))return false;
    out.set(dest);
    return true;
  };
  desktop.perspective=(gray,w,h,lean)=>{
    if(!raster || !(gray instanceof Uint8Array || gray instanceof Uint8ClampedArray) ||
      !Number.isInteger(w) || !Number.isInteger(h) || !Number.isFinite(lean) || gray.length!==w*h)return;
    const api=planes(w*h);
    if(!api)return;
    if(!release)release=setTimeout(collect,2000);
    const ptr=api.perspective_input(gray.length);
    if(!ptr)return;
    bytes(api,ptr,gray.length).set(gray);
    const out=api.perspective_detect(w,h,lean);
    if(!out)return null;
    const [a,b,c,x,y,z,along,down]=new Float64Array(api.memory.buffer,out,8);
    return {across:[a,b,c],down:[x,y,z],found:{across:!!along,down:!!down}};
  };
  desktop.blurPixels=(pixels,w,h,settings,clamp,out,weights,opaque,locked)=>{
    const n=w*h,api=planes(n);
    if(!api || !settings || w>500000 || h>500000)return false;
    const {motion,k,recursive:f}=settings;
    const coeff=motion || k || [f.n0,f.n1,f.n2,f.n3,f.m1,f.m2,f.m3,f.m4,f.d1,f.d2,f.d3,f.d4,f.causal,f.anti];
    if(coeff.length>43)return false;
    const table=api.blur_table(),buffer=out?api.plane(0,n):api.blur_channel(n);
    const mask=weights&&api.plane(5,weights.length);
    new Float64Array(api.memory.buffer,table,coeff.length).set(coeff);
    if(weights)bytes(api,mask,weights.length).set(weights);
    const view=()=>out?bytes(api,buffer,n*4):new Float32Array(api.memory.buffer,buffer,n);
    view().set(pixels);
    if(!api.blur(w,h,motion?0:coeff.length,(clamp?1:0)|(out?2:0)|(opaque?4:0)|(locked?8:0)|(weights?16:0),
      out?.left||0,out?.top||0,out?.right||w,out?.bottom||h))return false;
    pixels.set(view());
    return true;
  };
  desktop.adjustPixels=(pixels,adjustment,tables)=>{
    const api=planes(pixels.length/4);
    if(!api)return false;
    const src=api.plane(0,pixels.length/4);
    bytes(api,src,pixels.length).set(pixels);
    if(tables){
      const map=bytes(api,api.plane(2,0),3*256);
      for(let i=0;i<3;i++)map.set(tables[i],i*256);
      api.adjust_map(+(adjustment.type==="threshold"||adjustment.type==="gradient map"));
    }else{
      const {hue=0,saturation=0,lightness=0}=(adjustment.colorize?adjustment.colorization:adjustment.master)||{};
      api.adjust_hue(hue,saturation,lightness,+!!adjustment.colorize);
    }
    pixels.set(bytes(api,src,pixels.length));
    return true;
  };
  desktop.mixPixels=(pixels,backdrop,mode,limits,opacity,x,y,width)=>{
    if(!Number.isInteger(width)||width<1||pixels.length!==backdrop.length||
      limits?.length>8||mode==="dissolve"&&(!Number.isInteger(x)||!Number.isInteger(y)))return false;
    const n=pixels.length/4,api=planes(n);
    if(!api)return false;
    const src=api.plane(0,n),dst=api.plane(1,n);
    bytes(api,src,pixels.length).set(pixels);
    bytes(api,dst,pixels.length).set(backdrop);
    if(limits?.length){
      const ptr=api.plane(3,0);
      const data=new Float64Array(api.memory.buffer,ptr,limits.length*6);
      limits.forEach(({index,source,range},i)=>data.set([index,+source,...range],i*6));
    }
    if(!api.mix(Math.max(0,blendNames.indexOf(mode)),limits?.length||0,opacity,x,y,width))return false;
    pixels.set(bytes(api,src,pixels.length));
    return true;
  };
  desktop.gradientPixels=(spec,box,scale,ramp,image,cover)=>{
    const {width:w,height:h}=image,n=w*h;
    const api=planes(n);
    if(!api||ramp.length!==4100)return false;
    const src=api.plane(0,n),dst=cover&&api.plane(1,n);
    const ptr=api.plane(4,0);
    new Float32Array(api.memory.buffer,ptr,4100).set(ramp);
    const [sx,sy]=spec.start,style=shapes.indexOf(spec.type);
    const flags=(cover?1:0)|(spec.reverse?2:0)|(spec.dither!==false?4:0);
    if(!api.gradient(w,h,box.left,box.top,scale,sx,sy,spec.end[0]-sx,spec.end[1]-sy,
      style<0?0:style,spec.opacity===undefined?1:spec.opacity,flags))return false;
    image.data.set(bytes(api,src,n*4));
    if(cover)cover.data.set(bytes(api,dst,n*4));
    return true;
  };
  // Levels and Brightness/Contrast hold independent WASM memory for
  // the current dialog. Both ImageData objects are views on it. Allocate
  // everything before binding the views, never grow memory during a drag.
  desktop.beginLevels=(ctx,box,selection,visual,histogram)=>{
    const {left,top,right,bottom}=box,w=right-left,h=bottom-top,n=w*h;
    if(!raster||!n||n>32*1024*1024||![w,h,left,top].every(Number.isSafeInteger))return;
    const mask=selection?.mask;
    const dx=mask?left+visual.x-mask.left:0,dy=mask?top+visual.y-mask.top:0;
    if(mask&&(!Number.isInteger(dx)||!Number.isInteger(dy)||mask.width*mask.height!==mask.data?.length))return;
    try{
      const api=new WebAssembly.Instance(raster,{math:Math}).exports;
      const src=api.plane(0,n),dst=api.plane(1,n),tables=api.plane(2,0),inside=mask?api.plane(5,n):0;
      if(!src||!dst||!tables||mask&&!inside)return;
      bytes(api,src,n*4).set(ctx.getImageData(left,top,w,h).data);
      if(mask){
        const clip=bytes(api,inside,n);
        const first=Math.max(0,-dx),last=Math.min(w,mask.width-dx);
        if(last>first)for(let y=Math.max(0,-dy);y<Math.min(h,mask.height-dy);y++){
          const at=(y+dy)*mask.width+dx;
          clip.set(mask.data.subarray(at+first,at+last),y*w+first);
        }
      }
      const flags=api.levels_prepare(+!!mask,+!!histogram);
      if(!flags)return;
      let histograms=null;
      if(histogram){
        const at=api.levels_histogram();
        const channel=i=>new Uint32Array(api.memory.buffer,at+1024*i,256).slice();
        histograms={r:channel(0),g:channel(1),b:channel(2),rgb:channel(3)};
      }
      const image=addr=>new ImageData(new Uint8ClampedArray(api.memory.buffer,addr,n*4),w,h);
      const source=image(src),output=image(dst),map=bytes(api,tables,768);
      if(output.data.buffer!==api.memory.buffer)return;
      return {histograms,paint(lut){
        if(!lut){ctx.putImageData(source,left,top);return;}
        const same=lut[0]===lut[1]&&lut[0]===lut[2];
        map.set(lut[0]);
        if(!same||!(flags&1)){map.set(lut[1],256);map.set(lut[2],512);}
        api.levels_paint(+!!mask,same?flags&1:0,flags&2);
        ctx.putImageData(output,left,top);
      }};
    }catch{ /* A platform may require a transferable ImageData buffer. */ }
  };
  desktop.grayscalePixels=(data,includeClear=false)=>{
    const n=data.length/4,api=planes(n);
    if(!api)return;
    const src=api.plane(0,n);
    if(!src)return;
    const input=bytes(api,src,data.length);
    input.set(data);
    if(!api.grayscale(+includeClear))return null;
    if(includeClear)return new Uint8ClampedArray(input);
    data.set(input);
    return data;
  };
  function maskRings(api,w,h,left,top){
    const ptr=api.selection_rings(w,h);
    if(!ptr)return;
    const data=new Uint32Array(api.memory.buffer,ptr);
    const rings=new Array(data[0]);
    for(let i=0,k=1;i<rings.length;i++){
      const ring=rings[i]=new Array(data[k++]);
      for(let j=0;j<ring.length;j++)ring[j]=[data[k++]+left,data[k++]+top];
    }
    return rings;
  }
  desktop.selectionRings=(mask,w,h,left,top)=>{
    const n=w*h,api=planes(n);
    if(!api||mask.length!==n||!Number.isSafeInteger(left)||!Number.isSafeInteger(top)||
       Math.max(Math.abs(left),Math.abs(top))>300000)return;
    const source=api.plane(5,n);
    if(!source)return;
    bytes(api,source,n).set(mask);
    return maskRings(api,w,h,left,top);
  };
  desktop.selectionAlpha=(pixels,w,h,x0,y0,mode)=>{
    const n=w*h,api=planes(n);
    if(!api||n*4!==pixels.length||![w,h,x0,y0].every(Number.isSafeInteger)||w<1||h<1)return;
    const rgba=api.plane(0,n),slot=api.plane(5,n);
    if(!slot||!rgba)return;
    bytes(api,rgba,4*n).set(pixels);
    const ptr=api.stencil_soft(w,h,mode);
    if(!ptr)return;
    const [dx,dy,boxW,boxH]=new Uint32Array(api.memory.buffer,ptr,4);
    if(!boxW)return null;
    const count=boxW*boxH,left=x0+dx,top=y0+dy;
    if(mode){
      const canvas=TypeRPhotoshop.newCanvas(boxW,boxH);
      const ctx=canvas.getContext("2d");
      const data=new Uint8ClampedArray(api.memory.buffer,rgba,4*count);
      ctx.putImageData(new ImageData(data,boxW,boxH),0,0);
      return {canvas,left,top};
    }
    const edges=maskRings(api,boxW,boxH,left,top);
    if(!edges)return;
    const a=api.stencil_soft_alpha();
    const alpha=a?bytes(api,a,count).slice():undefined;
    return {boxW,boxH,left,top,edges,alpha,mask:bytes(api,slot,count).slice()};
  };
  desktop.selectionHistograms=(pixels,stride,box,m)=>{
    const {left,top,right,bottom}=box,w=right-left,h=bottom-top,n=w*h;
    if(n<4096||w<=0||h<=0||![left,top,w,h].every(Number.isSafeInteger)||
       m&&(!Number.isInteger(m.left)||!Number.isInteger(m.top)||m.data.length!==m.width*m.height))return;
    const api=planes(n);
    if(!api)return;
    const rgb=api.plane(0,n),slot=m?api.plane(5,n):0;
    if(!rgb||m&&!slot)return;
    function windowOf(data,step,x,y,width,dst){
      if(step===width)dst.set(data.subarray(y*step,(y+h)*step));
      else for(let j=0,at=y*step+x;j<h;j++,at+=step)dst.set(data.subarray(at,at+width),j*width);
    }
    windowOf(pixels,4*stride,left*4,top,w*4,bytes(api,rgb,n*4));
    if(m)windowOf(m.data,m.width,left-m.left,top-m.top,w,bytes(api,slot,n));
    const at=api.stencil_histograms(+!!m);
    if(at)return [0,1,2].map(i=>Array.from(new Uint32Array(api.memory.buffer,at+1024*i,256)));
  };
  desktop.selectionMask=(operation,w,h,x0,y0,first,second)=>{
    const n=w*h,api=planes(n);
    if(!api||![w,h,x0,y0].every(Number.isSafeInteger)||w<1||h<1||Math.max(w,h,Math.abs(x0),Math.abs(y0))>300000)return;
    const slot=api.plane(5,n);
    if(!slot)return;
    function apply(selection,mode){
      const m=selection?.mask,b=selection?.bounds;
      if(!b)return false;
      const left=m?m.left:Math.floor(b.left),right=m?m.left+m.width:Math.ceil(b.right);
      const top=m?m.top:Math.floor(b.top),bottom=m?m.top+m.height:Math.ceil(b.bottom);
      if(![left,right,top,bottom].every(Number.isSafeInteger))return false;
      const u=Math.max(x0,left),v=Math.max(y0,top);
      const rw=Math.min(x0+w,right)-u,rh=Math.min(y0+h,bottom)-v;
      if(rw<=0||rh<=0)return mode!==2;
      if(mode===2&&(rw!==w||rh!==h))return false;
      if(m){
        const ptr=api.stencil_input(rw*rh);
        if(!ptr||m.data.length!==m.width*m.height)return false;
        const dst=bytes(api,ptr,rw*rh);
        let at=(v-top)*m.width+u-left;
        if(rw===m.width)dst.set(m.data.subarray(at,at+rw*rh));
        else for(let j=0;j<rh;j++,at+=m.width)dst.set(m.data.subarray(at,at+rw),j*rw);
      }
      return !!api.stencil_stamp(w,h,u-x0,v-y0,rw,rh,+!m,mode);
    }
    if(operation==="crop"){
      if(first.length!==n)return;
      bytes(api,slot,n).set(first);
    }else if(operation==="alpha"||operation==="grow"){
      if(first.length!==n*4)return;
      const rgba=api.plane(0,n);
      if(!rgba)return;
      bytes(api,rgba,4*n).set(first);
      if(!api.stencil_alpha())return;
      if(operation==="alpha")return bytes(api,slot,n).slice();
    }else if(operation==="threshold"){
      if(first.length!==n)return;
      bytes(api,slot,n).fill(second?0:1);
      if(second&&!apply(second,3))return;
      const src=api.stencil_input(n);
      bytes(api,src,n).set(first);
      if(!api.stencil_stamp(w,h,0,0,w,h,0,4))return;
    }else{
      const inv=operation==="invert";
      bytes(api,slot,n).fill(+inv);
      if(!apply(first,inv?1:3))return;
      if(operation==="full")return bytes(api,slot,n).slice();
      if(!inv&&!apply(second,operation==="add"?0:operation==="subtract"?1:2))return;
    }
    const box=api.stencil_crop(w,h);
    if(!box)return;
    const [dx,dy,boxW,boxH]=new Uint32Array(api.memory.buffer,box,4);
    if(!boxW)return null;
    const left=x0+dx,top=y0+dy;
    const edges=maskRings(api,boxW,boxH,left,top);
    if(!edges)return;
    return {boxW,boxH,left,top,edges,mask:bytes(api,slot,boxW*boxH).slice()};
  };
  const rangeModes=["sampled","reds","yellows","greens","cyans","blues","magentas","shadows","midtones","highlights","skin"];
  desktop.rangeCoverage=(pixels,w,h,settings,scale)=>{
    const n=w*h,api=planes(n);
    if(!api||pixels.length!==n*4||!Number.isFinite(scale))return;
    let mode=rangeModes.indexOf(settings.mode);
    if(mode<0)return;
    const sampled=mode===0;
    const sample=sampled&&settings.range;
    if(sampled&&!sample)mode=11;
    const minus=sample?.minus||[],points=sampled&&settings.localized>0&&settings.points||[];
    if(minus.length>4096||points.length>4096)return;
    try{
      const k=6+3*minus.length+2*points.length;
      const src=api.plane(0,n),mask=api.plane(5,n),ptr=api.range_input(k);
      if(!src||!mask||!ptr)return;
      const params=new Float64Array(api.memory.buffer,ptr,k);
      params.fill(0);
      if(sample){
        params.set(sample.lo,0);params.set(sample.hi,3);
        for(let i=0;i<minus.length;i++)params.set(minus[i],6+i*3);
      }
      for(let j=0,i=6+3*minus.length;j<points.length;j++){
        params[i++]=points[j][0]*scale;params[i++]=points[j][1]*scale;
      }
      bytes(api,src,n*4).set(pixels);
      const radius=Math.max(1,(settings.localized||0)*scale);
      if(api.range_coverage(w,h,mode,Number(settings.fuzziness)||0,+!!settings.invert,radius,minus.length))
        return bytes(api,mask,n).slice();
    }catch{ /* Large or unsupported samples use the existing editor path. */ }
  };
  desktop.wandPixels=(pixels,w,h,x,y,tolerance,contiguous,alpha)=>{
    const n=w*h,api=planes(n);
    if(!api||pixels.length!==n*4||!Number.isFinite(tolerance)||tolerance<0)return null;
    const src=api.plane(0,n),mask=api.plane(5,n);
    bytes(api,src,n*4).set(pixels);
    if(!api.wand(w,h,x,y,Math.min(255,tolerance),(contiguous?1:0)|(alpha?2:0)))return null;
    const [left,top,right,bottom]=new Uint32Array(api.memory.buffer,api.plane(7,0),4);
    return {seen:bytes(api,mask,n).slice(),left,top,right,bottom};
  };
  desktop.chamfer=(dist,w,h,free)=>{
    const n=w*h,api=planes(n);
    if(!api||dist.length!==n)return false;
    const ptr=api.plane(6,n);
    const plane=new Uint16Array(api.memory.buffer,ptr,n);
    plane.set(dist);
    if(!api.chamfer(w,h,+!!free))return false;
    dist.set(plane);
    return true;
  };
}
