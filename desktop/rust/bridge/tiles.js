// On WebKit, drawing a cropped source can send a full page to the GPU
// process or resample the whole layer to update a two-pixel thumbnail.
// Crop first, on the same side of the process boundary as the source.
if(platform==="mac"){
  const buffers=new Map();
  let idle,lastWidth=0,lastHeight=0;
  const release=()=>{
    for(const canvas of buffers.values())canvas.width=canvas.height=0;
    buffers.clear();
    lastWidth=lastHeight=0;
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
    // Even assigning its current width clears a canvas. In particular,
    // small brush marks should keep the same 64-pixel backing tile.
    const width=Math.ceil(w/64)*64,height=Math.ceil(h/64)*64;
    if(patch.width!==width&&(patch.width<w||patch.width>2*w))patch.width=width;
    if(patch.height!==height&&(patch.height<h||patch.height>2*h))patch.height=height;
    clearTimeout(idle);
    idle=setTimeout(release,2400);
    const tile=patch.getContext("2d",{willReadFrequently:cpu});
    if(cpu){
      // A filtered draw can sample pixels just beyond the source rect.
      // Reset the padding before putting a smaller patch over the last.
      if(w<lastWidth||h<lastHeight)tile.clearRect(0,0,lastWidth,lastHeight);
      tile.putImageData(source.getImageData(sx,sy,w,h),0,0);
      lastWidth=w;lastHeight=h;
    }else{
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

// An undo checkpoint of a software paint layer. Empty tiles are already
// tracked to undo individual strokes. Keep just the occupied runs if
// strokes are far apart, without allocating a second page-sized canvas.
if(desktop.pixelUndo){
  desktop.capturePaint=(ctx,tiles,step,ink)=>{
    const {width:w,height:h}=ctx.canvas;
    const keys=tiles?.size?Array.from(tiles).sort((a,b)=>a-b):null;
    const blocks=[];
    if(keys){
      // Merge touching tiles horizontally and identical runs vertically.
      // A dense rectangle still needs just one read and one restore.
      const above=new Map();
      for(let i=0;i<keys.length;i++){
        const key=keys[i];
        const x=key%65536*step,y=Math.floor(key/65536)*step;
        while(keys[i+1]===keys[i]+1&&keys[i+1]%65536!==0)i++;
        const width=Math.min(w-x,(keys[i]-key+1)*step),height=Math.min(h-y,step);
        if(width<=0||height<=0||x<0||y<0)return null;
        const prev=above.get(x);
        if(prev&&prev.y+prev.h===y&&prev.w===width)prev.h+=height;
        else{
          const block={x,y,w:width,h:height};
          above.set(x,block);
          blocks.push(block);
        }
      }
    }else blocks.push({x:0,y:0,w,h});
    // Clip after coalescing so a stroke spanning adjacent tiles still
    // needs just one read. Keep these bounds immutable across restores.
    const boxes=ink&&keys&&keys.length<=32&&keys.every(k=>ink.has(k))?new Map(ink):null;
    let bytes=0;
    for(const r of blocks){
      if(boxes){
        let left=r.x+r.w,top=r.y+r.h,right=r.x,bottom=r.y;
        for(let y=r.y;y<r.y+r.h;y+=step)for(let x=r.x;x<r.x+r.w;x+=step){
          const box=boxes.get(y/step*65536+x/step);
          left=Math.min(left,box.left);top=Math.min(top,box.top);
          right=Math.max(right,box.right);bottom=Math.max(bottom,box.bottom);
        }
        right=Math.min(r.x+r.w,right);bottom=Math.min(r.y+r.h,bottom);
        r.x=Math.max(r.x,left);r.y=Math.max(r.y,top);
        if(!(r.x<right&&r.y<bottom))return null;
        r.w=right-r.x;r.h=bottom-r.y;
      }
      r.pixels=ctx.getImageData(r.x,r.y,r.w,r.h);
      bytes+=r.pixels.data.byteLength;
    }
    return {
      keys,bytes,boxes,
      draw(to){
        for(const r of blocks)to.putImageData(r.pixels,r.x,r.y);
      },
      release(){
        try{structuredClone(null,{transfer:blocks.map(r=>r.pixels.data.buffer)});}catch{ /* Collected normally. */ }
        blocks.length=0;
      }
    };
  };
}
