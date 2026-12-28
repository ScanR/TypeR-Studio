// Reuse a flattened proof on Linux when the document still refers to the
// very same immutable scans. During an opacity drag only the last pass
// changes. Never cache mutable brush canvases or a partially drawn result.
{
  // Only fresh RGBA allocations from the Rust decoder are disposable.
  // A mask can share the layer's allocation. Leave such packets to the
  // ordinary reader. Weak references never pin a second copy of a page.
  let incoming;
  desktop.layerUploads=psd=>{
    incoming=null;
    const {width:w,height:h,children}=psd;
    if(!children||children.length<2||children.length>8||w*h<262144||w*h>4194304||typeof WeakRef!=="function")return;
    if(!children.some(layer=>layer.opacity<1||layer.blendMode&&layer.blendMode!=="normal"))return;
    const seen=new Set();
    for(const node of children){
      const image=node.imageData;
      if(!image?.typerDecoded||image.width!==w||image.height!==h||node.mask||node.realMask||node.vectorMask||
          node.effects||node.text||node.children||node.placedLayer||node.clipping||node.hidden||node.adjustment)return;
      const {data}=image;
      if(!(data instanceof Uint8ClampedArray)||data.length!==4*w*h||
          data.buffer.byteLength!==data.length||seen.has(data.buffer))return;
      seen.add(data.buffer);
    }
    const pending=incoming=new WeakMap();
    return node=>{
      pending.set(node.canvas,new WeakRef(node.imageData.data));
      return true;
    };
  };
  // Three private RGBA images, at most 48 MiB between paints.
  let retained,timer,used;
  function drop(){
    if(!retained)return;
    for(const image of [retained.lower,retained.upper,retained.output])retirePixels(image.data);
    retained=null;
  }
  function expire(){
    const remaining=used+1800-performance.now();
    if(remaining>0){timer=setTimeout(expire,remaining);return;}
    drop();
    timer=null;
  }
  const full=(ctx,rows,w,h)=>rows.every(({canvas,static:fixed,x,y})=>
    fixed&&canvas!==ctx.canvas&&x===0&&y===0&&canvas.width===w&&canvas.height===h&&canvas.getContext?.("2d"));
  function matches(rows,w,h,sw){
    if(!retained||retained.w!==w||retained.h!==h||retained.entries.length!==rows.length)return false;
    return retained.entries.every(({ref,blend,alpha,software},i)=>{
      const row=rows[i];
      return ref.deref()===row.canvas&&blend===row.blend&&
        (i===rows.length-1||alpha===row.alpha)&&(!i||software===(sw&&softwareBlend(row.canvas.getContext("2d"))));
    });
  }
  function apply(image,over,row,sw,backdrop=image){
    const step=65536*4;
    const cpu=sw&&softwareBlend(row.canvas.getContext("2d"));
    const above=over.data,dst=image.data;
    for(let i=0;i<dst.length;i+=step){
      const part=dst.subarray(i,i+step);
      const lower=backdrop===image?part:backdrop.data.subarray(i,i+step);
      if(!desktop.blendRgba(part,above.subarray(i,i+step),row.blend,row.alpha,cpu,lower))return false;
    }
    return true;
  }
  function replay(ctx,rows,keep,rect){
    // A brush edit, a patch or any other stack consumes this opportunity.
    const pending=incoming;
    incoming=null;
    // A formerly static bitmap can be edited in place, then become
    // immutable again. Invalidate before any patch or ordinary repaint.
    if(retained&&rows.some(r=>!r.static))drop();
    const {width:w,height:h}=ctx.canvas,n=w*h;
    if(keep||n<262144||n>4194304||rows.length<2||rows.length>8||typeof WeakRef!=="function"||
        rows[0].blend!=="source-over"||rows[0].alpha!==1||!full(ctx,rows,w,h))
      return desktop.paintPatches(ctx,rows,keep,rect);
    // Keep using the canvas for complete-opacity modes where the editor
    // normally bypasses the kernel.
    for(let i=1;i<rows.length;i++){
      const {blend,alpha}=rows[i];
      if(!(alpha>0&&alpha<=1)||alpha===1&&["source-over","screen","darken","lighten","overlay","lighter"].includes(blend))
        return desktop.paintPatches(ctx,rows,keep,rect);
    }
    const last=rows.length-1,sw=softwareBlend(ctx);
    const same=matches(rows,w,h,sw);
    if(same&&retained.entries[last].alpha===rows[last].alpha){
      used=performance.now();
      if(rect){
        const {left,top,right,bottom}=rect;
        if(![left,top,right,bottom].every(Number.isInteger)||left>=right||top>=bottom)return desktop.paintPatches(ctx,rows,keep,rect);
        ctx.putImageData(retained.output,0,0,left,top,right-left,bottom-top);
      }else ctx.putImageData(retained.output,0,0);
      return true;
    }
    if(rect)return desktop.paintPatches(ctx,rows,keep,rect);
    const read=i=>{
      const canvas=rows[i].canvas;
      const data=pending?.get(canvas)?.deref();
      if(data?.length===4*n){
        // A duplicated layer can refer to the same canvas. Only the
        // first consumer may overwrite or transfer its decoded buffer.
        pending.delete(canvas);
        return new ImageData(data,w,h);
      }
      return canvas.getContext("2d").getImageData(0,0,w,h);
    };
    if(!same)drop();
    const base=same?retained.lower:read(0);
    if(!same){
      for(let i=1;i<last;i++){
        const part=read(i);
        const ok=apply(base,part,rows[i],sw);
        retirePixels(part.data);
        if(!ok)return false;
      }
    }
    const upper=same?retained.upper:read(last);
    const output=same?retained.output:new ImageData(w,h);
    retained=null;
    // Blend directly from the saved lower pixels into each output band.
    // Copying the entire backdrop first costs up to 16 MiB per slider tick.
    if(!apply(output,upper,rows[last],sw,base))return false;
    const entries=rows.map(({canvas,blend,alpha})=>({ref:new WeakRef(canvas),blend,alpha,software:sw&&softwareBlend(canvas.getContext("2d"))}));
    retained={w,h,entries,lower:base,upper,output};
    used=performance.now();
    timer ||= setTimeout(expire,1800);
    ctx.putImageData(output,0,0);
    return true;
  }
  desktop.paintStack=(ctx,rows,keep,rect)=>{
    try{return replay(ctx,rows,keep,rect);}
    catch{
      // The new result is private until the last write. For example, a
      // canvas allocation failure can retry one scanline band at a time.
      drop();
      return false;
    }
  };
}
