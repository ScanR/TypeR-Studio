"use strict";
const {launch,workspace}=require("./driver.cjs");
const fs=require("node:fs");
const path=require("node:path");
const test=require("node:test");
const assert=require("node:assert/strict");
test("Native tone matching and grayscale protection vs web compositor",async t=>{
  const work=workspace(),page=await launch(work);
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  const source=fs.readFileSync(path.join(__dirname,"../../../web/photoshop.js"),"utf8");
  const original=source.slice(source.indexOf("  const matchTones ="),source.indexOf("  const restoreDetail ="));
  await page.evaluate(source=>{
    const {matchTones,keepGrayscale}=new Function(source+";return {matchTones,keepGrayscale}")();
    let seed=1;
    const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
    window.testTones=async([w,h,mode])=>{
      const part=new ImageData(w,h),mask=new Uint8ClampedArray(w*h*4),ref=new Uint8ClampedArray(mask.length);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const a=x/w,b=y/h,i=(y*w+x)*4;
        const L=(mode==="high"?230:100)+Math.floor(a*17+b*15)+random()%8;
        const dv=mode==="dark"?-90:mode==="saturated"?53:7;
        for(let k=0;k<3;k++){
          ref[i+k]=L+(mode==="color"?12*k:0);
          part.data[i+k]=L+Math.floor(a*5+b*8)+k*dv;
        }
        part.data[i+3]=random();
        ref[i+3]=255;
        const circle=(a-0.7)**2+(b-0.4)**2<0.042;
        const box=a>0.06&&a<0.4&&b>0.15&&b<0.83;
        const inside=mode==="outside"?false:mode==="edge"?a<0.65:mode==="all"?true:mode==="sparse"?random()>227:box||circle;
        mask[i+3]=inside?random()||1:0;
      }
      const expected=part.data.slice();
      const tones=mode!=="gray",gray=mode!=="fixed";
      if(tones)matchTones(expected,ref,mask,w,h);
      if(gray)keepGrayscale(expected,ref,mask,w,h);
      if(!await TypeRDesktop.matchTones(part,ref,mask,tones,gray))throw Error("Unavailable");
      const at=expected.findIndex((v,i)=>v!==part.data[i]);
      return at===-1?null:[at,expected[at],part.data[at],expected.reduce((n,v,i)=>n+(v!==part.data[i]),0)];
    };
  },original);
  for(const row of [[1,1,"all"],[5,127,"edge"],[201,1,"edge"],[90,111,"gray"],[347,283,"outside"],[182,117,"color"],[271,257,"fixed"],[480,367,"high"],[301,256,"dark"],[383,229,"saturated"],[95,128,"sparse"],[931,797,"normal"]]){
    await t.test(row.join(" "),async()=>assert.deepEqual(await page.evaluate(args=>testTones(args),row),null));
  }
});
