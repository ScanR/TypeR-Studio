"use strict";
// Time discovery of Free Transform handles, excluding creation of the
// source artwork. Include a scan and a page with no ink in the corners.
module.exports=async function handleBounds(){
  const PS=TypeRPhotoshop,w=1800,h=2400;
  const doc=PS.ops.newDocument({name:"Bounds",width:w,height:h,resolution:72});
  const result={};
  try{
    for(const name of ["scan","cross","margin","empty"]){
      const samples=[];
      let extents="";
      for(let i=0;i<10;i++){
        const canvas=(PS.pixelCanvas||PS.newCanvas)(w,h),ctx=canvas.getContext("2d");
        ctx.fillStyle="#132";
        if(name==="scan")ctx.fillRect(0,0,w,h);
        if(name==="margin")ctx.fillRect(1,2,w-5,h-3);
        if(name==="cross"){
          ctx.fillRect(0,h>>1,w,1);
          ctx.fillRect(w>>1,0,1,h);
        }
        const item=PS.newRaster("B"+i,{bitmap:canvas,dx:-4,dy:7});
        const start=performance.now();
        const box=PS.ops.pixelBox(item,doc);
        const elapsed=performance.now()-start;
        if(i>0)samples.push(elapsed);
        const s=box?[box.left,box.top,box.right,box.bottom].join():"empty";
        if(i&&extents!==s)throw Error("Inconsistent transform handles");
        extents=s;
        canvas.width=0;
      }
      result[name]={ms:samples.reduce((n,x)=>n+x,0),samples,extents};
    }
    return result;
  }finally{PS.ops.closeDoc(doc);}
};
