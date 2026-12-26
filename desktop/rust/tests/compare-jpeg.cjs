"use strict";
// Compare the new direct JPEG path to Chromium at the same requested
// quality. Use a single decoder for both streams so display profiles and
// browser chroma upsampling do not affect comparisons.
const assert=require("node:assert/strict");
const path=require("node:path");
const {jpegjs}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
const generate=async({width:w,height:h,color,quality})=>{
  const canvas=TypeRPhotoshop.newCanvas(w,h),ctx=canvas.getContext("2d");
  const pixels=ctx.createImageData(w,h);
  let seed=192;
  function noise(){return ((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24)&15;}
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=4*(y*w+x);
    const v=((x%8>1&&y%11<3?217:44)+Math.floor(Math.sqrt(((x-177)**2+(y-142)**2)*36/625))+noise())%256;
    pixels.data[i]=v;
    pixels.data[i+1]=color?((x>>2)*7+(y>>4)*23+noise())&255:v;
    pixels.data[i+2]=color?((x^y)%38)*6+noise():v;
    pixels.data[i+3]=255;
  }
  ctx.putImageData(pixels,0,0);
  const source=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",ctx.getImageData(0,0,w,h).data))).join(":");
  const t=performance.now();
  const result=TypeRDesktop.encodeImage?await TypeRDesktop.encodeImage(canvas,"image/jpeg",quality):
    await TypeRPhotoshop.optimizeImage(await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",quality/100)));
  const ms=performance.now()-t;
  if(!result||result.type!=="image/jpeg")throw Error("JPEG missing");
  return {ms,source,base64:await new Promise(resolve=>{
    const f=new FileReader();f.onload=()=>resolve(f.result.split(",")[1]);f.readAsDataURL(result);
  })};
};
(async()=>{
  const results=new Map();
  for(const name of ["electron","rust"]){
    const temp=workspace();let app;
    try{
      app=name==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(temp):await start(name,temp.profile);
      for(const [w,h]of [[283,197],[603,471]])for(const color of [false,true])for(const quality of [1,8,17,23,24,55,92,99,100]){
        const key=w+" "+(color?"color":"gray")+" q"+quality;
        const {base64,ms,source}=await app.evaluate(generate,{width:w,height:h,color,quality});
        const bytes=Buffer.from(base64,"base64"),{width,height,data}=jpegjs.decode(bytes,{useTArray:true});
        assert.deepEqual([width,height],[w,h]);
        if(process.env.TYPER_CODEC_ARTIFACTS)require("node:fs").writeFileSync(path.join(process.env.TYPER_CODEC_ARTIFACTS,name+"-"+key+".jpg"),bytes);
        if(name==="electron"){results.set(key,{data,size:bytes.length,ms,source});continue;}
        const reference=results.get(key);
        assert.equal(source,reference.source,"Input differs between engines for "+key);
        let max=0,total=0,different=0;
        for(let i=0;i<data.length;i++){
          const diff=Math.abs(data[i]-reference.data[i]);
          max=Math.max(max,diff);total+=diff;different+=diff>0;
        }
        console.log(key,"bytes",reference.size,bytes.length,"ms",reference.ms.toFixed(1),ms.toFixed(1),"different",different,"max",max,"mean",(total/(3*w*h)).toFixed(4));
        if(different>0)process.exitCode=1;
      }
    }finally{if(app)await app.close();temp.remove();}
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
