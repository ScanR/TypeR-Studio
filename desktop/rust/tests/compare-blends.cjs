"use strict";
// Cross-engine comparison, including transparent pixels. Exact channel
// equality is required before the canvas's own final readback conversion.
const assert=require("node:assert/strict");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
async function render({modes,w,h,native}){
  let seed=41;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
  const pixels=()=>Uint8ClampedArray.from({length:4*w*h},rand);
  const dst=pixels(),src=pixels();
  const layer=sw=>{
    const canvas=document.createElement("canvas");
    canvas.width=w;canvas.height=h;
    return canvas.getContext("2d",{willReadFrequently:sw});
  };
  const a=layer(true),b=layer(false);
  b.putImageData(new ImageData(src,w,h),0,0);
  const rows={};
  for(const mode of modes){
    let out;
    if(native){
      out=dst.slice();
      for(let i=3;i<out.length;i+=4){
        // A stored plane is premultiplied even where the upper layer is
        // entirely transparent. Compare like for like.
        if(src[i]===0){
          const alpha=out[i],inv=Math.fround(1/Math.fround(alpha/255));
          for(let c=1;c<=3;c++){
            const lower=Math.round(out[i-c]*alpha/255);
            out[i-c]=alpha?Math.round(Math.fround(Math.fround(lower/255)*inv)*255):0;
          }
        }
      }
      if(!TypeRDesktop.blendRgba(out,src,mode))throw Error("Missing "+mode);
    }else{
      a.putImageData(new ImageData(dst,w,h),0,0);
      a.globalCompositeOperation=mode;
      a.drawImage(b.canvas,0,0);
      out=a.getImageData(0,0,w,h).data;
    }
    const hash=await crypto.subtle.digest("SHA-256",out);
    rows[mode]=[...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,"0")).join("");
  }
  return rows;
}
(async()=>{
  const results={};
  for(const target of ["electron","rust"]){
    const tmp=workspace();let app;
    try{
      app=target==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(tmp):await start(target,tmp.profile);
      if(target==="rust")await app.waitForFunction(()=>TypeRDesktop.blendRgba(Uint8Array.of(0,0,0,0),Uint8Array.of(0,0,0,0),"multiply"));
      results[target]=await app.evaluate(render,{w:384,h:289,native:target==="rust",modes:[
        "source-over","multiply","screen","darken","lighten","exclusion","difference","overlay","hard-light"
      ]});
    }finally{if(app)await app.close();tmp.remove();}
  }
  assert.deepEqual(results.rust,results.electron);
  console.log("9 modes, 110976 pixels per mode, straight RGBA exact against Electron");
})().catch(err=>{console.error(err);process.exitCode=1;});
