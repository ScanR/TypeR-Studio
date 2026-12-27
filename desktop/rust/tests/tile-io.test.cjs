"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const fixture=require("./tile-io.cjs");
test("UpscaleR neural input and final RGBA tiles",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const load=scalar=>app.evaluate(async ([source,scalar])=>{
    window.compareTiles=await Function("return ("+source+")")()({scalar});
  },[String(fixture),scalar]);
  let samples=0,bytes=0,tiles=0;
  const exercise=async spec=>{
    const result=await app.evaluate(spec=>compareTiles(spec),spec,45000);
    samples++;bytes+=result.bytes;tiles+=result.tiles;
  };
  await load(false);
  for(const channels of [1,3,4])for(const colors of [1,3,4]){
    await t.test("Input "+channels+", output "+colors,async()=>{
      for(let i=0;i<16;i++){
        const [width,height,scale,tileW,tileH,border]=[
          [53,39,2,64,48,8],[1,1,1,0,0,24],[77,21,3,54,32,8],[3,12,8,24,16,2]
        ][(i+channels+colors)%4];
        await exercise({width,height,channels,colors,scale,tileW,tileH,border,
          mono:!!(i&1),single:!!(i&2),nhwc:!!(i&4),interleaved:!!(i&8),outFloat:!!(i&2)!==!!(i&8)});
      }
    });
  }
  await t.test("Full FP16 range, asymmetric last strip, transparent boundary and large tiles",async()=>{
    for(const opts of [{width:405,height:422,limit:400},{width:109,height:418,limit:144,mono:true},
      {width:291,height:321,channels:1,colors:4,scale:4,tileW:170,tileH:129,border:24,interleaved:true},
      {width:264,height:32,channels:4,colors:1,limit:208,scale:3,nhwc:true,single:true}])await exercise(opts);
    if(process.env.TYPER_LARGE_TESTS)for(const mono of [true,false])await exercise({width:1400,height:2048,mono});
  });
  await t.test("The portable kernel accepts FP16 buffers even if Float16Array is absent",async()=>{
    await app.evaluate(()=>{Object.defineProperty(window,"Float16Array",{value:undefined,configurable:true});});
    await load(true);
    for(const channels of [1,3,4])for(const mono of [true,false])await exercise({width:37,height:90,channels,mono});
  });
  t.diagnostic(samples+" cases, "+tiles+" tiles, "+bytes+" bytes checked");
  assert.deepEqual(app.problems,[]);
});
