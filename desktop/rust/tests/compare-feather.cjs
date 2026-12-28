"use strict";
const assert=require("node:assert/strict");
const target=process.env.TYPER_BENCH_RELEASE?"rust":null;
const {launch,workspace}=require("./driver.cjs");
const {start}=require("./reference.cjs");
const exercise=async({list,software})=>{
  const code=await(await fetch("photoshop.js")).text(),PS=TypeRPhotoshop;
  const first=code.indexOf("  const canFilter ="),end=code.indexOf("  const softened =",first);
  if(first<0||end<0)throw Error("Feather function missing");
  const [filter,blur]=Function("newCanvas",code.slice(first,end)+"\nreturn [canFilter,blurAlpha]")(PS.newCanvas);
  const c=PS.newCanvas(551,396),ctx=c.getContext("2d",{willReadFrequently:true});
  // Generate identical pixels independent of platform shape antialiasing.
  const source=ctx.createImageData(c.width,c.height);
  const mask=source.data;
  for(let j=0;j<c.height;j++)for(let i=0;i<c.width;i++){
    const inside=(i>=55&&i<306&&j<190)||((i-418)**2+(j-79)**2<=58**2);
    const line=(i<124&&j>240&&j%9<4)||(i>350&&j>240&&Math.abs(i-j-35)<=1);
    const grad=(j>196&&i>=130&&i<344)?i-105:0;
    mask[4*(j*c.width+i)+3]=inside?255:line?221:grad;
  }
  ctx.putImageData(source,0,0);
  const results=[];
  const keep=TypeRDesktop.featherAlpha;
  if(software)TypeRDesktop.featherAlpha=null;
  try{
    for(const sigma of list){
      const b=blur(c,sigma);
      const rgba=b.getContext("2d").getImageData(0,0,c.width,c.height).data;
      const out=new Uint8Array(c.width*c.height);
      for(let i=0;i<out.length;i++)out[i]=rgba[4*i+3];
      const bytes=[];
      for(let i=0;i<out.length;i+=0x4000)bytes.push(String.fromCharCode(...out.subarray(i,i+0x4000)));
      results.push(btoa(bytes.join("")));
      b.width=b.height=1;
    }
  }finally{if(software)TypeRDesktop.featherAlpha=keep;}
  return {filter,active:!!keep,results};
};
async function run(name,list){
  const tmp=workspace();let app;
  try{
    app=name==="electron"?await start(name,tmp.profile):target?await start("rust",tmp.profile):await launch(tmp);
    const data=[];
    for(let i=0;i<list.length;i+=8){
      const sample=await app.evaluate(exercise,{list:list.slice(i,i+8),software:name==="fallback"},90000);
      assert.equal(sample.filter,name==="electron");
      if(name==="rust")assert.equal(sample.active,true);
      data.push(...sample.results.map(line=>Buffer.from(line,"base64")));
    }
    app.complete?.();
    return data;
  }finally{await app?.close();tmp.remove();}
}
(async()=>{
  const sizes=[.1,.22,.35,.55,.6,.75,1,1.3,1.5,1.9,2,2.4,3.8,4,4.1,5,6.1,7.5,8,11,13.3,16,22,25,36,55,80,113];
  const electron=await run("electron",sizes),rust=await run("rust",sizes);
  let worst=0,large=0,total=0,n=0,threshold=0;
  for(const [i,sigma]of sizes.entries()){
    const a=electron[i],b=rust[i];
    assert.equal(a.length,b.length);
    let sum=0,top=0,mid=0,pixel=0;
    for(let j=0;j<a.length;j++){
      const delta=Math.abs(a[j]-b[j]);sum+=delta;
      if(delta>top){top=delta;pixel=j;}
      if((a[j]>=128)!==(b[j]>=128))mid++;
    }
    if(sigma<=4)worst=Math.max(worst,top);else large=Math.max(large,top);
    total+=sum;n+=a.length;threshold+=mid;
    console.log("sigma",sigma,(sum/a.length).toFixed(4),top,pixel%551,Math.floor(pixel/551),mid);
  }
  console.log({worst,large,mean:total/n,pixels:n,threshold});
  assert.ok(worst<=2&&large<=3&&total/n<.06);
})().catch(err=>{console.error(err);process.exitCode=1;});
