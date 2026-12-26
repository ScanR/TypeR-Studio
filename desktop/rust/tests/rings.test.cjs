"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./rings-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Selection outlines match the Photoshop work path including saddles, winding and path budgets",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("window.ringFixture="+make);
  async function check(opts){
    await t.test(JSON.stringify(opts),async()=>{
      const count=await app.evaluate(opts=>{
        const {w,h}=opts;
        const api=TypeRDesktop,ops=TypeRPhotoshop.ops,original=api.selectionRings;
        let calls=0;
        function compare(mask,code){
          const expected=()=>ops.maskSelection(mask,w,h,-51,708).rings;
          api.selectionRings=undefined;
          const ref=expected();
          api.selectionRings=(...args)=>{
            const out=original(...args);
            if(!out)throw Error("No native result");
            calls++;
            return out;
          };
          const actual=expected();
          if(actual.length!==ref.length)throw Error("Ring count "+actual.length+" != "+ref.length+" at "+code);
          for(let i=0;i<ref.length;i++)if(JSON.stringify(actual[i])!==JSON.stringify(ref[i])){
            throw Error(JSON.stringify({code,i,n:ref[i].length,m:actual[i].length,
              expected:ref[i].slice(0,10),actual:actual[i].slice(0,10)}));
          }
        }
        try{
          if(opts.kind==="bits"){
            for(let bits=0;bits<65536;bits++)compare(Uint8Array.from({length:16},(_,i)=>(bits>>i)&1),bits);
          }else compare(window.ringFixture(opts),0);
          return calls;
        }finally{api.selectionRings=original;}
      },opts,90000);
      assert.equal(count,opts.kind==="bits"?65536:1);
    });
  }
  for(const kind of ["comic","star","saddle","cross","ladder","noise","dots","full","empty"]){
    for(const [w,h]of [[3,5],[43,37],[239,313]])await check({kind,w,h});
  }
  for(let seed=7;seed<=28;seed++)await check({kind:"noise",w:129,h:83,seed});
  for(const [w,h]of [[1,9],[17,1],[598,797],[48,10]])await check({kind:"comic",w,h});
  if(process.env.TYPER_LARGE_TESTS){
    await check({kind:"bits",w:4,h:4});
    await check({kind:"comic",w:1500,h:2133});
  }
  assert.deepEqual(app.problems,[]);
});
