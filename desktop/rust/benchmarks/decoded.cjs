"use strict";
// Decode in-memory PSD/PSB layers, as in archives, without access to the
// native local-file reader. Hash the entire returned image after timing.
module.exports=async function packedLayers(){
  const D=window.TypeRDesktop,lib=await TypeRPSD.library();
  await D?.rasterReady;
  const worker=D?.createPsdWorker?.()||new Worker("psd-worker.js");
  try{
    await new Promise((resolve,reject)=>{
      worker.onmessage=({data})=>{if(data.ready)resolve();};
      worker.onerror=e=>reject(Error(e.message));
    });
    let count=0;
    async function read(buffer){
      const id=++count;
      return new Promise((resolve,reject)=>{
        worker.onmessage=({data})=>{if(data.id===id)data.error?reject(Error(data.error)):resolve(data);};
        worker.postMessage({id,type:"read",payload:{buffer}},[buffer]);
      });
    }
    const result={};
    for(const [name,w,h,dense,psb]of [["scan",2400,3500,false,false],["photo",1741,2127,true,false],["panel",1307,2187,false,true]]){
      const imageData=new ImageData(w,h),pixels=new Uint32Array(imageData.data.buffer);
      let seed=444;
      for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i++){
        const l=(y>>2)*7+(x>>4)*13;
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        pixels[i]=dense?seed:(l&0xff)*0x10101|((l&7||!psb)?0xff000000:0x7f000000);
      }
      const packed=lib.writePsd({width:w,height:h,children:[{name,imageData}]},{psb,generateThumbnail:false});
      const times=[];
      let dig,accelerated=0;
      for(let i=0;i<4;i++){
        const buffer=packed.slice(0);
        const t=performance.now(),data=await read(buffer);
        const elapsed=performance.now()-t;
        if(i!==0)times.push(elapsed);
        accelerated+=data.packedLayers||0;
        const got=data.result.children[0].imageData;
        if(got?.width!==w||got.height!==h||got.data.length!==4*w*h)throw Error("Layer was not restored");
        const hash=bytes=>crypto.subtle.digest("SHA-256",bytes).then(v=>[...new Uint8Array(v)].map(x=>x.toString(16).padStart(2,"0")).join(""));
        dig ||= await hash(imageData.data);
        if(await hash(got.data)!==dig)throw Error(name+" decoded pixels changed");
      }
      result[name]={ms:times.sort((a,b)=>a-b)[1],times,accelerated,hash:dig,bytes:packed.byteLength};
    }
    return result;
  }finally{worker.terminate();}
};
