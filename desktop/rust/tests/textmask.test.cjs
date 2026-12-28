"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./textmask-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Local detection postprocessing",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const js=fs.readFileSync(path.resolve(__dirname,"../../../web/textmask.js"),"utf8");
  fs.writeFileSync(path.join(dir,"textmask.js"),js.replace("window.TypeRTextMask = {","window.TypeRTextMask = { prepareBlocks,lightRegions,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(src=>{
    const make=eval("("+src+")");
    const real=TypeRDesktop.textMask;
    const counts=[0,0,0,0,0,0,0];
    const verify=(a,b,path)=>{
      if(Object.is(a,b))return;
      if(ArrayBuffer.isView(a)){
        if(a.length!==b.length||a.constructor!==b.constructor)throw Error(path+" shape");
        const at=a.findIndex((v,i)=>v!==b[i]);
        if(at>=0)throw Error(path+" at "+at+" expected "+a[at]+" got "+b[at]);
      }else if(a&&b&&typeof a==="object"&&typeof b==="object"){
        const keys=Object.keys(a);
        if(keys.sort().join(",")!==Object.keys(b).sort().join(","))throw Error(path+" keys");
        for(const k of keys)verify(a[k],b[k],path+"."+k);
      }else throw Error(path+" expected "+a+" got "+b);
    };
    const counted={
      process(op,...args){
        const result=real.process(op,...args);
        if(!result)throw Error("Skipped op "+op);
        counts[op]++;
        return result;
      },
      block(...args){
        const result=real.block(...args);
        if(!result)throw Error("Skipped block");
        counts[args[7]===-1?6:5]++;
        return result;
      }
    };
    window.splitEvaluation=()=>{
      const tm=TypeRTextMask,w=117,h=95;
      const mask=new Uint8Array(w*h);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const edge=Math.min(x,w-1-x,y,h-1-y);
        if(edge%9===1||(edge>18&&x%3===0&&y%3===1))mask[y*w+x]=[1,2,127,255][(x+y)%4];
      }
      const initial=mask.slice();
      let total=0;
      try{
        for(const link of [0,1,2,4,50]){
          for(const least of [1,2,18,260,300,450,10000]){
            TypeRDesktop.textMask=null;
            const expected=tm.split(mask,w,h,link,least);
            TypeRDesktop.textMask=counted;
            verify(expected,tm.split(mask,w,h,link,least),"nested "+link+" "+least);
            verify(initial,mask,"input");
            total+=expected.length;
          }
        }
        return total;
      }finally{TypeRDesktop.textMask=real;}
    };
    window.maskEvaluation=([w,h,mode,r,scoped])=>{
      const tm=TypeRTextMask;
      function run(impl){
        const {page,detected,scope,blocks}=make(w,h,mode);
        TypeRDesktop.textMask=impl;
        const core=tm.ellipses(detected,page.data,w,h);
        const mask=tm.dilate(core,w,h,r);
        const light=tm.lightRegions(page.data,core,w,h);
        const split=tm.split(mask,w,h,Math.min(r,3),2);
        const prepared=tm.prepareBlocks(page,blocks,r,scoped?scope:null);
        const items=w*h>=3000000?[]:tm.textAreas(mask,page.data,w,h,2,core);
        return {core,mask,light,split,prepared,items};
      }
      try{
        const expected=run(null),actual=run(counted);
        verify(expected,actual,"mask");
        let ink=0;
        for(let y=0;y<Math.min(60,h);y++)for(let x=0;x<Math.min(150,w);x++)ink+=actual.core[y*w+x];
        return {ink,counts};
      }finally{TypeRDesktop.textMask=real;}
    };
  },make.toString());
  await t.test("Nested outlines, discarded specks and nonbinary source values",async()=>{
    assert.ok(await app.evaluate(()=>splitEvaluation())>300);
  });
  let result;
  const fixtures=[[1,1,"noise"],[55,1,"noise"],[1,91,"noise"],[111,139,"noise"],[320,123,"print"],
    [521,431,"screen"],[721,619,"print"],[417,530,"gray"],[256,261,"noise"]];
  if(process.env.TYPER_LARGE_TESTS)fixtures.push([1600,2100,"print"]);
  for(const [w,h,mode]of fixtures)for(const [r,scoped]of [[0,false],[2,true],[4,false],[7,true],[13,false]]){
    await t.test([w,h,mode,r,scoped].join(" "),async()=>{
      result=await app.evaluate(params=>maskEvaluation(params),[w,h,mode,r,scoped],90000);
      if(w===320)assert.equal(result.ink,5*5*5+5*4*4,"Two isolated runs of five dots");
    });
  }
  assert.ok(result.counts.every(n=>n>0));
  assert.deepEqual(app.problems,[]);
});
