"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const screen=require("./detail-fixture.cjs");
test("Reconstruct the phase of a printed screen without painting over line art",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  const source=file.slice(file.indexOf("  const matchTones ="),file.indexOf("  const restoreSolidBackgrounds ="));
  await app.evaluate(([source,make])=>{
    const {matchTones,keepGrayscale,restoreDetail}=new Function(source+";return {matchTones,keepGrayscale,restoreDetail}")();
    const screen=eval("("+make+")");
    window.detail=async opts=>{
      const {part,page,mask}=screen(opts);
      const {width:w,height:h,data}=part;
      const expected=data.slice();
      if(opts.tones)matchTones(expected,page,mask,w,h);
      if(opts.gray)keepGrayscale(expected,page,mask,w,h);
      const before=expected.slice();
      restoreDetail(expected,page,mask,w,h);
      if(!await TypeRDesktop.matchTones(part,page,mask,!!opts.tones,!!opts.gray,null,true))throw Error("Not native");
      const changed=data.reduce((n,v,i)=>n+(v!==before[i]),0);
      const i=expected.findIndex((v,i)=>data[i]!==v);
      return i<0?{changed}:{changed,i,expected:expected[i],actual:data[i],
        max:data.reduce((m,v,i)=>Math.max(m,Math.abs(v-expected[i])),0),
        different:data.reduce((n,v,i)=>n+(v!==expected[i]),0)};
    };
  },[source,String(screen)]);
  let activated=0;
  for(const [mode,pitch=4.3,angle=11.4,ink=false,w=257,h=195,strength=36,tones=false,gray=false] of [
    ["none"],["all"],["rim"],["sparse"],["dots",2.4,0,false,1,1],["dots",5,0,false,347,1],
    ["dots",12,0,true,1,347],["smooth"],["dots",5,0],["dots",3.24,0],["dots",4.54,28],
    ["dots",6.4,14,true],["dots",8,0,true],["dots",9.2,0],["dots",11.7,30,true],["dots",14,30],
    ["lines",6,45],["lines",4.2,70],["grain"],["blurred",5.5,35],["crisp"],["block",6,29],
    ["triangle",6,0],["gradient",4.24,45],["color",6.47,45,true],["paint",5,0,true],["mixed",4.7,13],
    ["side",3.24,0],["island",7,8],["double",4.5,26,true],["warp",5,15],["light",3.2,0,false,200,200,4],
    ["diamonds",6,0],["edge",4.4,0],["dots",6,15,false,400,300,37,true,true],
    ["color",4.25,28,true,301,217,26,true],["gradient",6.9,-17,true,712,481,22,false,true],
    ...(process.env.TYPER_LARGE_TESTS?[["dots",4.1,22,true,1280,1610,32]]:[])
  ]){
    const opts={mode,pitch,angle,ink,w,h,strength,tones,gray};
    await t.test([mode,pitch,angle,w,h].join(" "),async()=>{
      const result=await app.evaluate(opts=>detail(opts),opts,120000);
      if(result.changed>0)activated++;
      assert.equal(result.i,undefined,JSON.stringify(result));
      if(["light","grain"].includes(mode)||mode==="dots"&&pitch===5&&h>1)assert.ok(result.changed>1000);
    });
  }
  assert.ok(activated>=18,"Cases with restored detail "+activated);
  assert.deepEqual(app.problems,[]);
});
