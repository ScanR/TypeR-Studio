"use strict";
// Compare encoded sample data with Chromium using an independent WebP
// decoder. Do not mix display color management into the comparison.
const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs");
const {execFileSync}=require("node:child_process");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
const generate=async({w,h,kind,q})=>{
  const canvas=TypeRPhotoshop.newCanvas(w,h),ctx=canvas.getContext("2d");
  const input=ctx.createImageData(w,h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=4*(y*w+x);
    const v=((x>>3)*7+(y>>4)*13)&255;
    input.data[i]=v;
    input.data[i+1]=kind==="gray"?v:(x+(y>>2))&255;
    input.data[i+2]=kind==="gray"?v:(x^y)%160;
    input.data[i+3]=kind==="alpha"?((x+y)%5>2?255:(x+y)%3===1?0:85):255;
  }
  ctx.putImageData(input,0,0);
  const bytes=ctx.getImageData(0,0,w,h).data;
  const source=[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].join(",");
  const start=performance.now();
  const data=TypeRDesktop.encodeWebp?await TypeRDesktop.encodeWebp(canvas,q/100):
    await new Promise(resolve=>canvas.toBlob(resolve,"image/webp",q/100));
  if(!data||data.type!=="image/webp")throw Error("WebP missing");
  const ms=performance.now()-start;
  const base64=await new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result.split(",")[1]);f.readAsDataURL(data);});
  return {ms,base64,source};
};
(async()=>{
  const results=new Map();
  const artifacts=process.env.TYPER_CODEC_ARTIFACTS;
  if(artifacts)fs.mkdirSync(artifacts,{recursive:true});
  for(const name of ["electron","rust"]){
    const temp=workspace();let app;
    try{
      app=name==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(temp):await start(name,temp.profile);
      for(const [w,h] of [[237,191],[603,471]])for(const kind of ["gray","rgb","alpha"])for(const q of [1,32,55,80,92,99,100]){
        const key=w+"-"+kind+"-"+q;
        const {base64,source,ms}=await app.evaluate(generate,{kind,w,h,q});
        const data=Buffer.from(base64,"base64"),file=path.join(artifacts||temp.dir,name+"-"+key+".webp");
        fs.writeFileSync(file,data);
        const pixels=execFileSync("dwebp",[file,"-quiet","-pam","-o","-"],{maxBuffer:32*1024*1024});
        assert.ok(pixels.subarray(0,80).toString().includes("WIDTH "+w+"\nHEIGHT "+h+"\n"));
        if(name==="electron"){results.set(key,{data,source,ms,pixels});continue;}
        const reference=results.get(key);
        assert.equal(source,reference.source,"Input differs between engines for "+key);
        let max=0,total=0,different=0;
        assert.equal(pixels.length,reference.pixels.length);
        for(let i=0;i<pixels.length;i++){
          const diff=Math.abs(pixels[i]-reference.pixels[i]);
          max=Math.max(max,diff);total+=diff;different+=diff>0;
        }
        console.log(key,"bytes",reference.data.length,data.length,"ms",reference.ms.toFixed(1),ms.toFixed(1),"different",different,"max",max,"mean",(total/pixels.length).toFixed(3));
        if(different>0)process.exitCode=1;
      }
    }finally{if(app)await app.close();temp.remove();}
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
