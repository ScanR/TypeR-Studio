"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./leak-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Magic Wand through a broken speech bubble outline",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),source.replace("    bubbleBodyAt,",
    "    bubbleBodyAt, findLeakedBubble, looksLikeBubble,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("window.makeGap="+make);
  let gaps=0,rejected=0,checks=0;
  async function check(opts){
    await t.test(JSON.stringify(opts),async()=>{
      const result=await app.evaluate(opts=>{
        const {doc,selection,cx,cy,rx,ry}=window.makeGap(opts);
        const api=TypeRDesktop,native=api.rooms,PS=TypeRPhotoshop;
        let calls=0,checks=0;
        const wrapped={
          closeGap(...args){
            const result=native.closeGap(...args);
            if(result===undefined)throw Error("Missing native gap result");
            calls++;
            return result;
          },
          island(...args){
            const result=native.island(...args);
            if(result===undefined)throw Error("No white patch test");
            checks++;
            return result;
          }
        };
        try{
          const coords=opts.big?[[cx,cy]]:[[cx,cy],[cx+rx*.91,cy-ry*.022],[cx-rx,cy],[2.5,4.2]];
          let found=0;
          for(const [x,y]of coords){
            api.rooms=null;
            const a=PS.findLeakedBubble(doc,selection,x,y);
            api.rooms=wrapped;
            const b=PS.findLeakedBubble(doc,selection,x,y);
            const summary=s=>s?[s.bounds,s.rings]:null;
            if(JSON.stringify(summary(a))!==JSON.stringify(summary(b)))throw Error(JSON.stringify({x,y,a:a?.bounds,b:b?.bounds}));
            if(a){
              const d=a.mask.data,e=b.mask.data;
              if(d.length!==e.length||d.some((v,i)=>e[i]!==v))throw Error("Interior mask changed");
              found++;
            }
          }
          return {calls,checks,found};
        }finally{api.rooms=native;PS.ops.closeDoc(doc);}
      },opts,120000);
      assert.equal(result.calls,opts.big?1:4);
      checks+=result.checks;
      gaps+=result.found;
      rejected+=result.calls-result.found;
    });
  }
  for(const kind of ["round","letter","square","cloud","diagonal","art","spot","none"]){
    for(const gap of [0,2,6,14,25,43])await check({kind,w:314,h:405,gap});
  }
  for(const [x,y]of [[.17,.54],[.39,.19],[.32,.81],[.89,.44],[.53,.61]]){
    await check({kind:"cloud",w:443,h:769,gap:9,x,y,offX:23,offY:-1});
  }
  for(const [w,h]of [[819,1329],[1463,907],[1249,1493]])await check({kind:"round",big:true,w,h,gap:17});
  if(process.env.TYPER_LARGE_TESTS){
    for(const kind of ["round","art","spot","diagonal"])await check({kind,big:true,w:1810,h:2524,gap:51});
  }
  t.diagnostic(JSON.stringify({gaps,rejected,checks}));
  assert.ok(gaps>20&&rejected>20&&checks>20);
  assert.deepEqual(app.problems,[]);
});
