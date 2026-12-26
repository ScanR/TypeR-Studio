// On WebKit, drawing a cropped source can send a full page to the GPU
// process or resample the whole layer to update a two-pixel thumbnail.
// Crop first, on the same side of the process boundary as the source.
if(platform==="mac"){
  const buffers=new Map();
  let idle;
  const release=()=>{
    for(const canvas of buffers.values())canvas.width=canvas.height=0;
    buffers.clear();
  };
  desktop.drawPatch=(ctx,src,sx,sy,w,h,x,y,dw,dh)=>{
    const total=src.width*src.height;
    if(!desktop.stageDirtyPixels||total<2e6||w*h>1600000||w*h*3>total||
        !Number.isInteger(sx)||!Number.isInteger(sy)||!Number.isInteger(w)||!Number.isInteger(h))return false;
    // Compositing a whole translucent layer can round differently from
    // drawing the same pixels via a tile in Core Graphics (e.g. Multiply).
    if(ctx.globalAlpha!==1||ctx.globalCompositeOperation!=="source-over")return false;
    const source=src.getContext("2d");
    const cpu=!!source.getContextAttributes?.().willReadFrequently;
    // The usual accelerated, unscaled layer copy is already efficient.
    if(!cpu&&w===dw&&h===dh)return false;
    let patch=buffers.get(cpu);
    if(!patch){
      patch=document.createElement("canvas");
      buffers.set(cpu,patch);
    }
    if(patch.width<w||patch.width>2*w)patch.width=Math.ceil(w/64)*64;
    if(patch.height<h||patch.height>2*h)patch.height=Math.ceil(h/64)*64;
    clearTimeout(idle);
    idle=setTimeout(release,2400);
    const tile=patch.getContext("2d",{willReadFrequently:cpu});
    if(cpu)tile.putImageData(source.getImageData(sx,sy,w,h),0,0);
    else{
      tile.globalCompositeOperation="copy";
      tile.drawImage(src,sx,sy,w,h,0,0,w,h);
    }
    ctx.drawImage(patch,0,0,w,h,x,y,dw,dh);
    return true;
  };
  // The preset brush has already captured these pixels before its first
  // dab. Keep those same arrays for in-place undo, subject to the budget
  // of the other brush. Their coordinates are relative to the document.
  desktop.presetUndo=(pt,entry,size,stride,limit)=>{
    if(!desktop.stageDirtyPixels||entry.canvas.width*entry.canvas.height<2e6||
        !Number.isInteger(entry.cx0+pt.ox)||!Number.isInteger(entry.cy0+pt.oy))return;
    const tiles=[];
    let bytes=0;
    for(const [key,{data,width:w}] of pt.tiles){
      bytes+=data.byteLength;
      if(bytes>limit)return;
      const x=key%stride*size-pt.ox-entry.cx0,y=Math.floor(key/stride)*size-pt.oy-entry.cy0;
      const h=data.length/(w*4);
      if(x<0||y<0||x+w>entry.canvas.width||y+h>entry.canvas.height)return;
      tiles.push({x,y,w,h,before:new ImageData(data,w,h)});
    }
    if(bytes)return {tiles,bytes};
  };
}
