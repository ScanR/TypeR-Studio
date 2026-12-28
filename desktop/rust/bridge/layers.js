// Large untransformed raster stacks can stay on the GPU. Every pass is
// rounded to RGBA8 before the next blend, as in the CPU kernel.
{
  const modes=["source-over","multiply","screen","darken","lighten","exclusion","difference","overlay","hard-light","lighter","soft-light","color-burn","color-dodge","hue","saturation","color","luminosity","source-atop"];
  const heavy=new Set(["color-burn","color-dodge","soft-light","hue","saturation","color","luminosity"]);
  const budget=36*1024*1024; // texels, including the output surface
  let uploads=new WeakMap();
  function compositor(){
    const surface=document.createElement("canvas");
    surface.width=surface.height=1;
    const gl=surface.getContext("webgl2",{alpha:true,premultipliedAlpha:true,preserveDrawingBuffer:true,depth:false,stencil:false,antialias:false});
    if(!gl)throw Error("No GL context");
    const limit=gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const parallel=gl.getExtension("KHR_parallel_shader_compile");
    const program=gl.createProgram();
    function attach(type,code){
      const shader=gl.createShader(type);
      gl.shaderSource(shader,code);
      gl.compileShader(shader);
      gl.attachShader(program,shader);
      gl.deleteShader(shader);
    }
    attach(gl.VERTEX_SHADER,VERTEX);
    attach(gl.FRAGMENT_SHADER,FRAGMENT);
    gl.linkProgram(program);
    const key=name=>gl.getUniformLocation(program,name);
    let mode,opacity,software,origin,extent,straightBase,started=false;
    function ready(){
      if(gl.isContextLost())throw Error("Context lost");
      if(started)return true;
      if(parallel&&!gl.getProgramParameter(program,parallel.COMPLETION_STATUS_KHR))return false;
      if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      mode=key("mode");opacity=key("opacity");software=key("software");origin=key("origin");extent=key("extent");
      straightBase=key("straightBase");
      gl.uniform1i(key("backdrop"),0);gl.uniform1i(key("source"),1);
      gl.disable(gl.DITHER);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,gl.NONE);
      started=true;
      return true;
    }
    let w=0,h=0,planes=[],frames=[],retained=[],scratch,used=0,snapshot,prefix;
    const record=rows=>rows.map(({canvas,mode,opacity,x,y,software,base})=>({
      image:new WeakRef(canvas),w:canvas.width,h:canvas.height,mode,opacity,x,y,software,base
    }));
    const matches=(old,rows)=>old.every((e,i)=>{
      const r=rows[i];
      return r.static&&e.image.deref()===r.canvas&&e.w===r.canvas.width&&e.h===r.canvas.height&&
        e.mode===r.mode&&e.opacity===r.opacity&&e.x===r.x&&e.y===r.y&&e.software===r.software&&e.base===r.base;
    });
    // A formerly static source can become a mutable edit preview and
    // later be committed again without changing its canvas identity.
    // Even a small software patch must invalidate its previous GPU data.
    function invalidate(rows){
      if(!rows.some(r=>!r.static))return;
      const mutable=new Set(rows.filter(r=>!r.static).map(r=>r.canvas));
      for(const canvas of mutable)uploads.delete(canvas);
      const outdated=e=>mutable.has(e.image.deref());
      if(snapshot?.some(outdated))snapshot=null;
      if(prefix?.rows.some(outdated))prefix=null;
      for(let i=retained.length-1;i>=0;i--){
        const e=retained[i];
        if(!mutable.has(e.ref.deref()))continue;
        gl.deleteTexture(e.texture);
        used-=e.w*e.h;
        retained.splice(i,1);
      }
    }
    const retainedFrame=(width,height)=>snapshot&&width===w&&height===h;
    function cached(width,height,rows){
      return retainedFrame(width,height)&&snapshot.length===rows.length&&
        matches(snapshot,rows)&&!gl.isContextLost()?surface:null;
    }
    function drop(){
      for(const entry of retained)gl.deleteTexture(entry.texture);
      if(scratch)gl.deleteTexture(scratch);
      for(const frame of frames)if(frame)gl.deleteFramebuffer(frame);
      for(const tex of planes)if(tex)gl.deleteTexture(tex);
      scratch=null;snapshot=prefix=null;retained=[];frames=[];planes=[];w=h=used=0;
      surface.width=surface.height=1;
    }
    function plane(width,height){
      const tex=gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,tex);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,width,height);
      return tex;
    }
    // A valid texture size doesn't guarantee a full-sized drawing buffer.
    // Avoid uploading or retaining a cropped page. Smaller pages can still
    // use this context, even after a large allocation has failed.
    let rejected;
    function resize(width,height){
      if(w===width&&h===height)return true;
      if(width>limit||height>limit)return false;
      if(rejected?.w===width&&rejected.h===height&&performance.now()<rejected.until)return false;
      drop();
      surface.width=w=width;surface.height=h=height;
      if(gl.drawingBufferWidth!==w||gl.drawingBufferHeight!==h){
        rejected={w,h,until:performance.now()+2600};
        drop();
        return false;
      }
      gl.viewport(0,0,w,h);
      return true;
    }
    // A two-layer proof goes straight to the output. Allocate a plane
    // only for a pass that another layer will sample, leaving the
    // current backdrop bound on texture unit 0.
    function prepareFrame(index){
      if(frames[index])return;
      gl.activeTexture(gl.TEXTURE1);
      const tex=planes[index] ||= plane(w,h);
      const f=frames[index]=gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER,f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error("Missing frame");
    }
    // Upload unassociated RGBA bytes. The PSD worker may have just handed
    // them to us. Otherwise read them back, which is three times faster
    // than giving WebGL the canvas to redraw on the CPU.
    function upload(row,fresh){
      const {canvas}=row,{width,height}=canvas;
      const data=row.static&&uploads.get(canvas)?.deref();
      if(data?.byteLength===width*height*4)return desktop.uploadPixels(gl,{data,width,height},fresh);
      const frame=canvas.getContext("2d").getImageData(0,0,width,height);
      desktop.uploadPixels(gl,frame,fresh);
      // texSubImage2D copies its argument before returning. Release this
      // private readback now, without detaching an imported PSD's bytes.
      try{structuredClone(null,{transfer:[frame.data.buffer]});}catch{ /* Collected normally. */ }
    }
    function bind(row){
      const {canvas}=row;
      gl.activeTexture(gl.TEXTURE1);
      let index=-1;
      if(row.static)index=retained.findIndex(entry=>entry.ref.deref()===canvas&&entry.w===canvas.width&&entry.h===canvas.height);
      if(index!==-1){
        const entry=retained.splice(index,1)[0];
        retained.push(entry);
        gl.bindTexture(gl.TEXTURE_2D,entry.texture);
        return entry.texture;
      }
      const n=canvas.width*canvas.height;
      let texture,fresh=false;
      if(row.static&&n>=65536&&n<=budget-4*w*h){
        while(retained.length&&(used+n>budget-4*w*h||retained.length>=24)){
          const old=retained.shift();
          gl.deleteTexture(old.texture);
          used-=old.w*old.h;
        }
        texture=plane(canvas.width,canvas.height);
        fresh=true;
        retained.push({ref:new WeakRef(canvas),texture,w:canvas.width,h:canvas.height});
        used+=n;
      }else{
        texture=scratch ||= plane(w,h);
        gl.bindTexture(gl.TEXTURE_2D,texture);
      }
      upload(row,fresh);
      return texture;
    }
    function render(width,height,rows,rect){
      if(!ready()||!resize(width,height))return;
      // Only a completely drawn stack of immutable page images is
      // reusable. A dirty area or a live brush must never poison the next
      // full repaint. Changing dimensions, order or opacity invalidates it.
      if(cached(width,height,rows))return surface;
      if(prefix&&(prefix.rows.length!==rows.length-1||!matches(prefix.rows,rows)))prefix=null;
      snapshot=null;
      gl.disable(gl.SCISSOR_TEST);
      if(rect){
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(rect.left,h-rect.bottom,rect.right-rect.left,rect.bottom-rect.top);
      }
      let i=0;
      // Either the destination is already known to be empty, or the
      // caller supplies its previous pixels as the first opaque pass.
      let read=0,raw=false;
      const first=rows[0];
      if(!prefix){
        // Pass 1 writes to plane 1, pass 2 to plane 0. The final pass
        // always draws into the output instead. A transparent background
        // needs plane 0 from the start for the initial clear.
        const passes=rows.length-(first.base?1:0);
        if(!first.base||passes>=3)prepareFrame(0);
        if(passes>=2)prepareFrame(1);
      }
      if(prefix){
        read=prefix.read;
        i=rows.length-1;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D,planes[read]);
      }else if(first.base){
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);
        let cached;
        // Don't evict the backdrop to make room for its own foreground.
        if(first.static&&6*w*h<=budget)cached=bind(first);
        gl.activeTexture(gl.TEXTURE0);
        if(cached&&cached!==scratch)gl.bindTexture(gl.TEXTURE_2D,cached);
        else{
          planes[0] ||= plane(w,h);
          gl.bindTexture(gl.TEXTURE_2D,planes[0]);
          upload(first);
        }
        raw=true;
        i=1;
      }else{
        gl.bindFramebuffer(gl.FRAMEBUFFER,frames[0]);
        gl.clearColor(0,0,0,0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,planes[0]);
      }
      for(;i<rows.length;i++){
        const r=rows[i];
        const last=i===rows.length-1;
        const next=1-read;
        if(last&&!rect&&!prefix&&rows.length>=3&&rows.slice(0,-1).every(row=>row.static)){
          // The penultimate texture survives the last pass. Reuse it for
          // position and opacity previews of the top layer.
          prefix={rows:record(rows.slice(0,-1)),read};
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER,last?null:frames[next]);
        bind(r);
        gl.uniform1i(straightBase,raw?1:0);
        raw=false;
        gl.uniform1ui(mode,r.mode);gl.uniform1ui(opacity,r.opacity);
        gl.uniform1i(software,r.software?1:0);
        gl.uniform2i(origin,r.x,h-r.y-r.canvas.height);gl.uniform2i(extent,r.canvas.width,r.canvas.height);
        gl.drawArrays(gl.TRIANGLES,0,3);
        if(!last){
          read=next;
          gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,planes[read]);
        }
      }
      desktop.checkSurface(gl);
      if(!rect&&rows.every(r=>r.static))snapshot=record(rows);
      return surface;
    }
    // Submit immutable uploads while the rest of the PSD is still being
    // prepared. Do not warm a texture which cannot stay in this cache.
    function stage(width,height,canvas){
      const size=canvas.width*canvas.height;
      if(canvas.width>width||canvas.height>height||size<65536||size>budget-4*width*height)return false;
      if(!resize(width,height))return false;
      bind({canvas,static:true});
      return true;
    }
    return {render,drop,invalidate,cached,retainedFrame,stage,ready,used:()=>w>0};
  }
  let gpu,release;
  const retry=graphicsRetry();
  function discardStack(){
    retry.fail();
    clearTimeout(release);
    // No immutable data may survive an edit during the software fallback.
    uploads=new WeakMap();
    try{gpu?.drop();}catch{ /* Lost context. */ }
    gpu=null;
  }
  function expire(){
    clearTimeout(release);
    release=setTimeout(()=>gpu?.drop(),2600);
  }
  desktop.prepareStack=(w,h)=>{
    if(gpu||retry.blocked()||w*h<262144||w*h>budget/4||w>16384||h>16384)return;
    try{gpu=compositor();}
    catch{discardStack();}
  };
  desktop.rehearseStack=async(make,idle)=>{
    desktop.prepareStack(512,512);
    for(let i=0;i<40&&gpu&&!gpu.used();i++){
      try{
        if(gpu.ready()){
          const row=(mode,base)=>({canvas:make(64,64).canvas,mode,opacity:128,software:false,x:0,y:0,static:false,base});
          make(64,64).drawImage(gpu.render(64,64,[row(0,true),row(1),row(11)]),0,0);
          gpu.drop();
          return;
        }
      }catch{discardStack();}
      await idle(25);
    }
  };
  desktop.layerUploads=psd=>{
    const {width:w,height:h}=psd;
    if(retry.blocked()||!psd.children?.length||w*h<262144||w*h>budget/4||w>16384||h>16384)return;
    const targets=new Set();
    let mixed=false;
    for(const node of psd.children){
      if(node.children||node.clipping||node.text||node.effects||node.adjustment||node.mask||node.vectorMask||node.placedLayer)break;
      if(node.hidden||!node.imageData)continue;
      targets.add(node);
      mixed ||= node.opacity<1||!!(node.blendMode&&node.blendMode!=="normal");
    }
    if(!mixed||targets.size<2)return;
    // Compile while the editor is creating the layer canvases. No extra
    // context at launch, for a single scan or for a plain lettering PSD.
    desktop.prepareStack(w,h);
    if(!gpu)return;
    expire();
    let remaining=budget-4*w*h;
    return node=>{
      if(!gpu||!targets.has(node))return;
      const {data,width,height}=node.imageData;
      if(!(data instanceof Uint8ClampedArray)||node.canvas?.width!==width||node.canvas.height!==height)return;
      uploads.set(node.canvas,new WeakRef(data));
      // A deferred upload still needs its unassociated RGBA bytes.
      if(width*height>remaining)return true;
      remaining-=width*height;
      try{return !gpu.stage(w,h,node.canvas);}
      catch{discardStack();}
    };
  };
  function show(ctx,canvas,left,top,right,bottom){
    const w=right-left,h=bottom-top;
    ctx.save();
    try{
      ctx.globalAlpha=1;
      // Replace the clipped region in one draw. A failed transfer must
      // leave any previous pixels intact for the software compositor.
      if(left||top||right!==ctx.canvas.width||bottom!==ctx.canvas.height){
        const clip=new Path2D();
        clip.rect(left,top,w,h);
        ctx.clip(clip);
      }
      ctx.globalCompositeOperation="copy";
      ctx.drawImage(canvas,left,top,w,h,left,top,w,h);
    }finally{ctx.restore();}
    return true;
  }
  desktop.paintStack=(ctx,rows,keep,rect)=>{
    gpu?.invalidate(rows);
    // Redrawing part of a static stack (e.g. behind a text caret) can
    // replay the already rounded frame. Check before reading each source
    // back to the CPU. Live brush pixels still take the sparse path.
    const {width:w,height:h}=ctx.canvas;
    const reuse=!!(rect&&!keep&&gpu?.retainedFrame(w,h)&&rows.every(r=>r.static));
    if(!reuse&&desktop.paintPatches(ctx,rows,keep,rect))return true;
    if(platform!=="mac"||retry.blocked())return false;
    if(w*h<262144||w*h>budget/4||w>16384||h>16384)return false;
    const left=Math.max(0,rect?.left??0),right=Math.min(w,rect?.right??w);
    const top=Math.max(0,rect?.top??0),bottom=Math.min(h,rect?.bottom??h);
    if(right<=left||bottom<=top||![left,right,top,bottom].every(Number.isInteger))return false;
    if(!gpu&&(bottom-top)*(right-left)<131072)return false;
    const sw=softwareBlend(ctx);
    const commands=[];
    let cost=0;
    for(const row of rows){
      const {canvas,blend,alpha,x,y}=row;
      const mode=modes.indexOf(blend);
      if(mode<0||!Number.isInteger(x)||!Number.isInteger(y)||!(alpha>=0&&alpha<=1)||canvas.width>w||canvas.height>h||!canvas.getContext)return false;
      if(x>=right||y>=bottom||x+canvas.width<=left||y+canvas.height<=top||alpha===0)continue;
      if(heavy.has(blend))cost+=3;
      else if(alpha<1||["multiply","exclusion","difference","hard-light"].includes(blend))cost+=2;
      if(rect&&!row.static&&canvas.width*canvas.height>8*(right-left)*(bottom-top))return false;
      commands.push({canvas,mode,opacity:Math.round(alpha*255),software:sw&&softwareBlend(canvas.getContext("2d")),
        x,y,static:row.static});
    }
    if(!cost)return reuse&&desktop.paintPatches(ctx,rows,keep,rect);
    const base=commands[0];
    if(!keep&&commands.length>1&&base.mode===0&&base.opacity===255&&base.x===0&&base.y===0&&base.canvas.width===w&&base.canvas.height===h&&base.static)base.base=true;
    else if(keep)commands.unshift({canvas:ctx.canvas,x:0,y:0,base:true,static:false});
    try{
      let canvas=reuse&&gpu.cached(w,h,commands);
      if(reuse&&!canvas&&desktop.paintPatches(ctx,rows,keep,rect))return true;
      gpu ||= compositor();
      expire();
      canvas ||= gpu.render(w,h,commands,rect&&{left,right,top,bottom});
      if(!canvas)return false;
      const painted=show(ctx,canvas,left,top,right,bottom);
      retry.success();
      return painted;
    }catch{
      discardStack();
      return false;
    }
  };
}
