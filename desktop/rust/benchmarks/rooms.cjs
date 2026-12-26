"use strict";
module.exports=async function rooms(){
  const PS=TypeRPhotoshop,w=1920,h=2688,c=PS.newCanvas(w,h),ctx=c.getContext("2d");
  ctx.fillStyle="#aaa";ctx.fillRect(0,0,w,h);
  const pts=[];
  // Hard edges keep the same input on Skia, Core Graphics and Cairo.
  const data=ctx.getImageData(0,0,w,h);
  for(let y=0;y<7;y++)for(let x=0;x<5;x++){
    const cx=192+384*x,cy=176+384*y;
    pts.push([cx,cy]);
    for(let b=-155;b<=175;b++)for(let a=-140;a<=140;a++){
      const d=(a/132)**2+(b/143)**2;
      if(d>1&&!(b>124&&Math.abs(a-.48*b+44)<(172-b)*.38))continue;
      const i=((cy+b)*w+cx+a)*4;
      const v=d>.925&&b<124||((a+80)%23<7&&(b+40)%27<13&&Math.abs(a)<71&&Math.abs(b)<43)?0:255;
      data.data[i]=data.data[i+1]=data.data[i+2]=v;
    }
  }
  ctx.putImageData(data,0,0);
  const layer={id:3785,kind:"raster",name:"base",visible:true,opacity:1,blend:"normal",isBackground:false,
    bitmap:c,dx:0,dy:0};
  const doc=PS.ops.addDoc({name:"Bubbles",path:"new://rooms",width:w,height:h,resolution:72,layers:[layer]});
  try{
    PS.pagePixels(doc);
    const start=performance.now(),bodies=[];
    for(const [x,y]of pts){
      const shape=PS.bubbleBodyAt(doc,x,y);
      if(!shape)throw Error("Missing speech bubble");
      bodies.push(shape);
    }
    const ms=performance.now()-start;
    const blob=new Blob(bodies.flatMap(b=>[b.body,b.depth,b.filled,new Int32Array([b.left,b.top,b.width,b.height,b.radius])]));
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await blob.arrayBuffer())),v=>v.toString(16).padStart(2,"0")).join("");
    return {ms,hash,bubbles:bodies.length};
  }finally{PS.ops.closeDoc(doc);}
};
