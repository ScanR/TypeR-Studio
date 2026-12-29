// Shared by the browser and the embedded Rust renderer. This module has
// no access to the filesystem or desktop commands.
"use strict";
function installTypeRRaster(desktop, getRaster) {
  let shared, release, lastUsed;
  function collect() {
    if(!shared)return;
    const remaining = lastUsed + 2000 - performance.now();
    if(remaining>0){release=setTimeout(collect,remaining);return;}
    release=null;
    shared=null;
  }
  function planes(n) {
    if(!getRaster() || !Number.isSafeInteger(n) || n<1 || n>32*1024*1024)return;
    // Keep a reusable module during a drag. Large canvases should be
    // collectible as soon as the tool stops, even if the document stays open.
    const api=shared ||= new WebAssembly.Instance(getRaster(),{math:Math}).exports;
    lastUsed=performance.now();
    if(!release&&(n>=262144||api.memory.buffer.byteLength>4*1024*1024))release=setTimeout(collect,2000);
    return api;
  }
  const bytes=(api,ptr,n)=>new Uint8Array(api.memory.buffer,ptr,n);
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
  desktop.beginBrush=args=>window.TypeRBrushEngine?.beginNative?.(getRaster(),args,null,inkCache);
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
    if(!getRaster()||tile!==128||rt.side>2052)return;
    const {doc,sel,side,finger,range,tiles}=rt;
    const tool=["smudge","blur","sharpen","dodge","burn"].indexOf(rt.tool);
    if(tool<0)return;
    const flags=(rt.lock?1:0)|(rt.gray?2:0)|(rt.all?4:0);
    if(finger&&!finger.every(v=>Number.isInteger(v)&&v>=0&&v<=255))return;
    const color=finger?(finger[0]<<16)|(finger[1]<<8)|finger[2]:-1;
    const api=new WebAssembly.Instance(getRaster(),{math:Math}).exports;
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

  desktop.perspective=(gray,w,h,lean)=>{
    if(!getRaster() || !(gray instanceof Uint8Array || gray instanceof Uint8ClampedArray) ||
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
    if(!getRaster()||!n||n>32*1024*1024||![w,h,left,top].every(Number.isSafeInteger))return;
    const mask=selection?.mask;
    const dx=mask?left+visual.x-mask.left:0,dy=mask?top+visual.y-mask.top:0;
    if(mask&&(!Number.isInteger(dx)||!Number.isInteger(dy)||mask.width*mask.height!==mask.data?.length))return;
    try{
      const api=new WebAssembly.Instance(getRaster(),{math:Math}).exports;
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
  return { planes, bytes };
}
