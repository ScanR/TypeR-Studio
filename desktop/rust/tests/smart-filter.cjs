"use strict";
async function compare({benchmark=false}={}){
  const PS=TypeRPhotoshop;
  const source=await(await fetch("psd.js")).text();
  const part=source.slice(source.indexOf("  const packBits ="),source.indexOf("  const smartTextOf ="));
  if(!part.includes("const filterCacheOf"))throw Error("Missing Photoshop filter cache");
  const original=Function("window",part+"\nreturn filterCacheOf;")({});
  const local=Function(part+"\nreturn filterCacheOf;")();
  function make(w,h,pattern,seed=1){
    const data=new Uint8ClampedArray(w*h*4);
    for(let i=0;i<data.length;i+=4){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const x=(i/4)%w,y=(i/4/w)|0;
      if(pattern==="pairs"){
        data[i]=x%3?255:0;data[i+1]=y%4?25:247;data[i+2]=x%5?x:0;data[i+3]=255;
      }else if(pattern==="text"){
        data[i]=data[i+1]=data[i+2]=(x%35>17?0:255);
        data[i+3]=(y%35>25&&x%14>=3)?255-(seed&3):0;
      }else if(pattern==="round"){
        data[i]=(i>>>2)&255;data[i+1]=(i>>>10)&255;data[i+2]=(i>>>18)&255;data[i+3]=255;
      }else{
        data[i]=seed&255;data[i+1]=seed>>>8;data[i+2]=seed>>>16;data[i+3]=seed>>>24;
      }
    }
    return {width:w,height:h,getContext(){return {getImageData(){return {data};}};}};
  }
  const sources=[
    [117,95,101,63,12,10],[131,103,301,147,-100,-50],[136,137,19,21,-4,120],
    [1,1,1,1,0,0],[53,3,308,5,0,-1],[325,245,33,23,99,-122],[129,128,127,7,130,130],
    [400,315,351,295,99,36],[16384,71,15971,13,57,51],[300000,3,161,22,280101,-14]
  ];
  let count=0,total=0;
  const planes=x=>[...x.channels.filter(Boolean),x.extra].map(p=>p.data);
  function once(dims,mode,pattern,index){
    const [width,height,w,h,x,y]=dims;
    const picture=make(w,h,pattern,index);
    const args=["sample-"+index,picture,x,y,{width,height},mode];
    const expected=original(...args);
    const result=local(...args);
    const raw=planes(expected),packed=planes(result);
    if(raw.length!==packed.length||packed.length!==(mode===3?5:3))throw Error("Channel count");
    for(let k=0;k<raw.length;k++){
      const a=raw[k],b=packed[k];
      if(!(b instanceof Uint8Array)||a.length!==b.length)throw Error([index,pattern,mode,k,a.length,b.length]);
      for(let j=0;j<a.length;j++)if(a[j]!==b[j])throw Error([index,pattern,mode,k,j,a[j],b[j]]);
      total+=a.length;
    }
    count++;
  }
  if(!benchmark){
    for(const dims of sources)for(const mode of [1,3])for(const kind of ["random","text","pairs"])once(dims,mode,kind,count);
    once([4096,4096,4096,4096,0,0],1,"round",count);
    return {count,total};
  }
  // Existing TypeR text objects have a small raster but each Photoshop
  // filter cache covers an entire page, including its blank rows.
  const results={};
  for(const [key,n,w,h,mode]of [["rgb",60,736,211,3],["gray",60,736,211,1],["sheet",2,2400,3500,3]]){
    const picture=make(w,h,"text",32);
    const shapes=[];
    const start=performance.now();
    for(let i=0;i<n;i++){
      const left=w===2400?0:((i*137)%2240)-15;
      const top=h===3500?0:((i*143)%3400)-17;
      shapes.push(local("f-"+i,picture,left,top,{width:2400,height:3500},mode));
    }
    const ms=performance.now()-start;
    const hash=async b=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",b)),v=>v.toString(16).padStart(2,"0")).join("");
    const list=shapes.flatMap(planes),bytes=list.reduce((n,a)=>n+a.length,0);
    const block=new Uint8Array(bytes);
    let at=0;
    for(const a of list){block.set(a,at);at+=a.length;}
    results[key]={ms,n,bytes,hash:await hash(block)};
  }
  return results;
}
module.exports=compare;
