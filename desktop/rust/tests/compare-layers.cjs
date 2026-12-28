"use strict";
const path=require("node:path"),assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const {start}=require("./reference.cjs");
const {operators,compose,compare,page}=require("./layer-fixture.cjs");
const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
const ag=require("../../../web/vendor/ag-psd.js");
ag.initializeCanvas(()=>{throw Error("Unexpected canvas");},(width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4)}));
const scenarios=[{}, {opaque:true}, {opaque:"both"}, {sw:false,srcSw:false},{alpha:.5},{alpha:.33},{alpha:.71},{alpha:.25,opaque:true},
  {alpha:.01},{alpha:.99999},{srcSw:false},{sw:false},{srcSw:false,alpha:.5},{sw:false,srcSw:false,alpha:.5}];
const unpack=x=>Buffer.from(x,"base64");
function readPsd(x){
  const psd=ag.readPsd(unpack(x),{useImageData:true,skipLayerImageData:true,skipThumbnail:true});
  assert.ok(psd.children.length>=2);
  return Buffer.from(psd.imageData.data);
}
async function run(target){
  const work=workspace(),groups=[],exports={};
  let app;
  try{
    const rust=target==="rust";
    app=rust&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(target,work.profile);
    for(const scenario of scenarios){
      const samples=await app.evaluate(compose,{modes:operators,w:147,h:122,...scenario,via:rust?"native":"canvas"});
      groups.push(Object.fromEntries(operators.map(k=>[k,unpack(samples[k])])));
    }
    for(let i=0;i<operators.length;i+=3){
      const modes=operators.slice(i,i+3);
      const group=await app.evaluate(page,{modes,w:79,h:113,publish:true,seed:313+i});
      for(const [mode,record]of Object.entries(group.result)){
        const frame=unpack(record.raw);
        const png=PNG.sync.read(unpack(record.png)).data;
        const psd=readPsd(record.psd);
        const image=compare(png,frame);
        assert.equal(image.max,0,mode+" PNG "+JSON.stringify(image));
        if(rust)assert.equal(record.error,0,mode+" dirty redraw");
        exports[mode]={frame,png,psd};
      }
    }
    assert.deepEqual(app.problems,[]);
    app.complete?.();
    return {groups,exports};
  }finally{if(app)await app.close();work.remove();}
}
(async()=>{
  const E=await run("electron"),R=await run("rust");
  let channels=0,max=0,changed=0,worst=0;
  for(const [i,group]of R.groups.entries())for(const [mode,b]of Object.entries(group)){
    const a=E.groups[i][mode],d=compare(a,b);
    max=Math.max(max,d.max);changed+=d.changed;channels+=a.length;
    assert.ok(d.max<=1&&d.alpha===0,mode+" "+i+" "+JSON.stringify(d));
  }
  console.log(operators.length,"modes,",channels,"premultiplied components,",changed,"rounded differently, peak",max);
  for(const name of operators){
    const row={};
    for(const format of ["frame","png","psd"]){
      const d=compare(E.exports[name][format],R.exports[name][format]);
      row[format]=[d.max,d.changed];
      worst=Math.max(worst,d.max);
    }
    console.log(name,JSON.stringify(row));
  }
  assert.ok(worst<=1,"Layer export divergence "+worst);
})().catch(err=>{console.error(err);process.exitCode=1;});
