"use strict";
module.exports=async function vision(make){
  // Use the unmodified post-processing functions of each build with the
  // same model outputs. Neither build loads model weights for this test.
  const source=await(await fetch("textmask-worker.js")).text();
  const part=source.slice(source.indexOf("const boxesOf"),source.indexOf("const PATIENCE"));
  if(!part.includes("const blocksOf"))throw Error("Segmentation functions missing");
  const task=async(make)=>{
    const results=[],digest=async buf=>new Uint8Array(await crypto.subtle.digest('SHA-256',buf));
    let boxesTotal=0,bytes=0,duration=0,rgbMs=0;
    for(const classes of [1,4])for(let i=0;i<5;i++){
      const args=make(32+71*i,classes,true);
      const {mask,stride,tile,boxes,proto,threshold}=args,{inputW,inputH}=tile;
      const rgba=new Uint8ClampedArray(inputW*inputH*4);
      for(let j=0;j<rgba.length;j++)rgba[j]=j*197%256;
      let at=performance.now();
      const net=self.TypeRVision,planes=net?.rgb(rgba),n=inputW*inputH;
      const rgb=planes?.rgb||new Float32Array(3*n);
      if(!planes)for(let k=0;k<3;k++)for(let j=0;j<n;j++)rgb[k*n+j]=rgba[j*4+k]/255;
      rgbMs+=performance.now()-at;
      const blocks=classes>1?[]:null;
      at=performance.now();
      const hits=net?.detect(mask,stride,tile,boxes,proto,threshold,classes,blocks)
        ??paint(mask,stride,tile,blocksOf(boxes,proto,threshold,classes,inputW,inputH),blocks);
      const kept=blocks&&(net?.merge(blocks)??mergeBlocks(blocks));
      duration+=performance.now()-at;
      boxesTotal+=hits;
      const piece=kept?kept.map(b=>b.mask):[mask];
      for(const pix of piece)bytes+=pix.length;
      const buffer=new Uint8Array(rgb.byteLength+piece.reduce((sum,p)=>sum+p.length,0));
      buffer.set(new Uint8Array(rgb.buffer,rgb.byteOffset,rgb.byteLength));
      let offset=rgb.byteLength;
      for(const pix of piece){buffer.set(pix,offset);offset+=pix.length;}
      results.push(...await digest(buffer));
    }
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",Uint8Array.from(results))),b=>b.toString(16).padStart(2,"0")).join("");
    return {duration,rgbMs,boxesTotal,bytes,hash};
  };
  const proxy=TypeRDesktop.createVisionWorker;
  const adapter=proxy?(await(await fetch("onnx-worker.js")).text()).split("self.initVision = ")[1]:"";
  let worker,link;
  const raw="\"use strict\";\n"+(adapter?"self.initVision="+adapter+"\n":"")+part+
    "\nself.onmessage=async({data})=>{try{self.initVision?.(data.wasmKernels);const run=("+task+");postMessage(await run("+make+"));}catch(e){postMessage({error:e.message});}}";
  try{
    link=URL.createObjectURL(new Blob([raw],{type:"text/javascript"}));
    if(proxy){
      const workerClass=window.Worker;
      try{
        window.Worker=class extends workerClass{constructor(){super(link);}};
        worker=proxy("typer");
      }finally{window.Worker=workerClass;}
    }else worker=new Worker(link);
    return await new Promise((ok,no)=>{
      worker.onerror=e=>no(Error(e.message));
      worker.onmessage=({data})=>data.error?no(Error(data.error)):ok(data);
      worker.postMessage({});
    });
  }finally{worker?.terminate();if(link)URL.revokeObjectURL(link);}
};
