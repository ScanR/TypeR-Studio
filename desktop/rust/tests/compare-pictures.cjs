"use strict";
// Pixel-for-pixel comparison of the input, after opening and rendering
// the same files created by the original application.
const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs");
const {start,workspace}=require("../benchmarks/common.cjs");
const {prepare}=require("./chapter.cjs");
const {names,makePictures,openPictures}=require("./pictures.cjs");
const {launch}=require("./driver.cjs");
(async()=>{
  for(const [width,height]of [[283,197],[594,771]]){
    const source=workspace(),model=path.join(source.dir,"chapter");
    let expected;
    try{
      fs.mkdirSync(model);
      for(const name of ["electron","rust"]){
        const work=workspace(),folder=path.join(work.dir,"chapter");
        let page;
        try{
          fs.mkdirSync(folder);
          page=name==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(name,work.profile);
          await prepare(page,name,folder);
          if(name==="electron"){
            await page.evaluate(makePictures,{width,height,names},60000);
            for(const f of names)fs.linkSync(path.join(folder,f),path.join(model,f));
            expected=await page.evaluate(openPictures,{names,describe:true,cpu:true},60000);
          }else{
            for(const f of names)fs.linkSync(path.join(model,f),path.join(folder,f));
            const actual=await page.evaluate(openPictures,{names,describe:true},60000);
            for(const f of names){
              const a=expected[f],b=actual[f];
              assert.deepEqual(b.dimensions,a.dimensions);
              assert.equal(b.dpi,a.dpi);
              const x=Buffer.from(a.pixels,"base64"),y=Buffer.from(b.pixels,"base64");
              let count=0,max=0,sum=0;
              for(let i=0;i<x.length;i++){
                const d=Math.abs(y[i]-x[i]);
                if(d)count++;
                max=Math.max(max,d);sum+=d;
              }
              console.log(width,f,b.native?"native":"browser","different",count,"max",max,"average",(sum/x.length).toFixed(6));
              const cpu=a.cpuHash||a.hash;
              assert.equal(b.hash,cpu,"CPU pixels "+f);
              assert.ok(x.length===y.length&&max<=(f.endsWith(".jpg")?1:0));
            }
          }
        }finally{if(page)await page.close();work.remove();}
      }
    }finally{source.remove();}
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
