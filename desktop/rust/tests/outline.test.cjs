"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./outline-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Convert to Shape, curves and handle positions",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(async src=>{
    const code=await(await fetch("outline.js")).text();
    const make=eval("("+src+")");
    const reference=Function("window",code+"\nreturn window.TypeROutline;")({});
    const native=TypeRDesktop.outline;
    const compare=(x,y,label)=>{
      if(x===y)return;
      if(typeof x==="number"&&typeof y==="number"&&Math.abs(x-y)<1e-10)return;
      if(x&&y&&typeof x==="object"&&typeof y==="object"){
        const keys=Object.keys(x);
        if(keys.join(",")!==Object.keys(y).join(","))throw Error(label+" sizes "+keys.length+" and "+Object.keys(y).length);
        for(const k of keys)compare(x[k],y[k],label+"."+k);
        return;
      }
      throw Error(label+" "+x+" vs "+y);
    };
    const optimized=TypeROutline;
    window.testOutlines=([seed,w,h,iso])=>{
      const a=make(seed,w,h);
      const opts={iso,tolerance:seed%3*.57+.44,speck:seed%2?0.04:3,reach:2+seed%9,angle:.75};
      const edges=reference.traceEdges(a,w,h,iso);
      compare(edges,native.trace(a,w,h,opts,true),"traceEdges");
      const expected=reference.trace(a,w,h,opts),actual=native.trace(a,w,h,opts);
      compare(expected,actual,"trace");
      if(actual.length){
        for(const [x,y] of [[w/2,h/2],[.02,.58],[-13,h+87],[w-1,5]]){
          const near=reference.nearest(expected,x,y);
          const hit=optimized.nearest(actual,x,y);
          compare(near,hit,"nearest");
        }
        if(actual.length<25)compare(reference.simplify(expected,.6,{reach:3}),optimized.simplify(actual,.6,{reach:3}),"simplify");
      }
      for(const path of edges.slice(0,3)){
        const points=Array.from({length:path.length/2},(_,i)=>[path[2*i],path[2*i+1]]);
        for(const forced of [[],[0],[1,1,2],points.map((_,i)=>i).filter(i=>!(i%8))]){
          compare(reference.fitLoop(points,{...opts,forced}),native.fit(points,opts.tolerance,opts.angle,opts.reach,forced),"fitLoop");
        }
      }
      return true;
    };
    window.testLetters=(ch)=>{
      const PS=TypeRPhotoshop;
      const doc=PS.ops.newDocument({name:"Letters",width:1600,height:1700,resolution:300,background:"transparent"});
      const layer=PS.ops.newText(560,300,ch);
      try{
        const original=PS.traceText(layer,doc);
        TypeRDesktop.outline=null;
        const expected=PS.traceText(layer,doc);
        if(!original||!expected)throw Error("Text did not outline");
        compare(original,expected,"letter "+ch);
        return original.c.map(c=>c.length);
      }finally{TypeRDesktop.outline=native;PS.ops.closeDoc(doc);}
    };
  },make.toString());
  for(const [w,h] of [[1,1],[17,19],[58,49],[241,107],[487,361]])for(let seed=0;seed<8;seed++){
    if(w>75&&[1,2,4,5].includes(seed))continue;
    await t.test(w+"×"+h+" scene "+seed,async()=>{
      assert.equal(await app.evaluate("testOutlines("+JSON.stringify([seed,w,h,seed%2?128:107])+")",null,30000),true);
    });
  }
  await t.test("all 512 binary patterns and ties in saddle cells",async()=>{
    assert.equal(await app.evaluate(async()=>{
      const code=await(await fetch("outline.js")).text();
      const js=Function("window",code+"\nreturn window.TypeROutline;")({});
      for(let bits=0;bits<512;bits++)for(const iso of [127,127.5,128]){
        const a=Uint8Array.from({length:9},(_,i)=>bits&(1<<i)?255:0);
        const ref=js.traceEdges(a,3,3,iso);
        const result=TypeRDesktop.outline.trace(a,3,3,{iso},true);
        if(JSON.stringify(ref)!==JSON.stringify(result))throw Error("Pattern "+bits+" threshold "+iso);
      }
      return true;
    }),true);
  });
  for(const ch of ["BAM!","P","8","O","R","É!?","BOOM","S","@","…","あ"])await t.test("letter "+ch,async()=>{
    const result=await app.evaluate(ch=>testLetters(ch),ch);
    assert.ok(result.length);
    if(ch==="8")assert.ok(result.length>2);
  });
});
