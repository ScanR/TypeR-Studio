"use strict";
// Extract the same shared Fill command as the Material palette uses.
const fs=require("node:fs"),path=require("node:path");
const source=fs.readFileSync(path.resolve(__dirname,"../../../web/library.js"),"utf8");
const start=source.indexOf("  const drawTone ="),end=source.indexOf("  const analyse =",start);
if(start<0||end<=start)throw Error("Screentone fill not found");
async function run(screen){
  const tone=screen(5.3,.74,.5);
  const c=document.createElement("canvas");
  c.width=1800;c.height=2400;
  const ctx=c.getContext("2d",{willReadFrequently:true});
  const result={},hashes=[];
  const old=TypeRDesktop.drawTone;
  let calls=0;
  if(old)TypeRDesktop.drawTone=(...args)=>{const used=old(...args);if(used)calls++;return used;};
  try{
    for(const [name,gradient]of [["flat",null],["gradient",{start:[0,0],end:[1648,2380]}]]){
      const start=performance.now();
      drawTone(tone,c,34,-53,{r:0,g:0,b:0},gradient);
      result[name]=performance.now()-start;
      const image=ctx.getImageData(0,0,c.width,c.height).data;
      hashes.push([...new Uint8Array(await crypto.subtle.digest("SHA-256",image))].map(x=>x.toString(16).padStart(2,"0")).join(""));
    }
    if(old&&calls!==2)throw Error("No native screen fill");
    return {...result,hash:hashes.join("/")};
  }finally{if(old)TypeRDesktop.drawTone=old;}
}
module.exports="(async()=>{"+source.slice(start,end)+"\nreturn ("+run+")("+require("../tests/screen-fixture.cjs")+");})()";
