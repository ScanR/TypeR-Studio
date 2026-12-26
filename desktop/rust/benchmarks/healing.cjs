"use strict";
// Include both the choice of sampling area and reconstruction of the ink.
// A hand-drawn mask shared verbatim keeps antialiasing out of the comparison.
module.exports=async function heal(sample){
  const payload=sample({w:957,h:774,style:"diamond",pitch:8});
  const {width:w,height:h,data,mask}=payload;
  for(let x=261;x<w-238;x++){
    const middle=(h>>1)+Math.floor(Math.sin((x-238)/40)*76);
    for(let y=middle-8;y<=middle+8;y++){
      const i=y*w+x;mask[i]=1;
      data[4*i]=data[4*i+1]=data[4*i+2]=5;
    }
  }
  let worker,sourceOf;
  if(!TypeRDesktop.inpaint){
    const src=await(await fetch("photoshop.js")).text();
    const begin=src.indexOf("const TONE_RING = 10"),end=src.indexOf("const isTiff =",begin);
    if(!(begin>0&&end>begin))throw Error("Missing healing reference");
    sourceOf=Function(src.slice(begin,end)+"\nreturn healSource")();
  }
  const options={adapt:true};
  const start=performance.now();
  let blockMs=0,result;
  try{
    if(TypeRDesktop.inpaint){
      const job=TypeRDesktop.inpaint({...payload,heal:true},options);
      blockMs=performance.now()-start;
      result=await job;
    }else{
      const source=sourceOf(data,mask,w,h);
      worker=new Worker("inpaint.js");
      const job=new Promise((ok,no)=>{
        worker.onmessage=({data})=>{
          if(data.error)no(Error(data.error));
          if(data.result)ok(data.result);
        };
        worker.onerror=e=>no(Error(e.message));
        worker.postMessage({id:1,payload:{...payload,source},options},[data.buffer,mask.buffer,source.buffer]);
      });
      blockMs=performance.now()-start;
      result=await job;
    }
    const ms=performance.now()-start;
    if(result?.length!==4*w*h)throw Error("Empty healing result");
    const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",result));
    return {ms,blockMs,hash:Array.from(bytes,v=>v.toString(16).padStart(2,"0")).join("")};
  }finally{worker?.terminate();}
};
