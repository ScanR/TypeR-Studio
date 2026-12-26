"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./paper-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Automatic paper restoration, including protection of panel borders and screens",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const suite=fs.readFileSync(path.resolve(__dirname,"../../../scripts/test-plain-background.js"),"utf8");
  await t.test("The original test of outlined captions on pale screentone",async()=>{
    assert.ok(await app.evaluate(source=>{
      const check=(v,error)=>{if(!v)throw Error(error||"Assertion");};
      const assert={ok:check,equal:(x,y)=>check(x===y,x+" vs "+y),deepEqual:(x,y)=>check(JSON.stringify(x)===JSON.stringify(y))};
      let calls=0;
      const real=TypeRDesktop.textMask.paper;
      TypeRDesktop.textMask.paper=(...args)=>{const out=real(...args);if(!out)throw Error("Fallback");calls++;return out;};
      try{
        new Function("assert","areasOf",source)(assert,TypeRTextMask.areasOf);
        return calls;
      }finally{TypeRDesktop.textMask.paper=real;}
    },suite.slice(suite.indexOf("const w =")))>15);
  });
  await app.evaluate(code=>{
    const make=eval("("+code+")");
    const verify=(a,b,path)=>{
      if(a===b)return;
      if(ArrayBuffer.isView(a)){
        if(a.length!==b?.length||a.constructor!==b.constructor)throw Error(path+" shape");
        const at=a.findIndex((v,i)=>v!==b[i]);
        if(at>=0)throw Error(path+" @"+at+" expected "+a[at]+" got "+b[at]);
      }else if(a&&b&&typeof a==="object"&&typeof b==="object"){
        const keys=Object.keys(a);
        if(keys.sort().join(",")!==Object.keys(b).sort().join(","))throw Error(path+" keys "+Object.keys(a)+" vs "+Object.keys(b));
        for(const k of keys)verify(a[k],b[k],path+"."+k);
      }else throw Error(path+" expected "+a+" got "+b);
    };
    window.auditPaper=opts=>{
      const api=TypeRDesktop.textMask,tm=TypeRTextMask,original=api.paper;
      const {rgba,full,w,h}=make(opts);
      const stats={plain:0,shaded:0,protected:0};
      let count=0;
      const all=opts.grid?[7]:[1,3,6,9,13];
      try{
        for(const grow of all){
          const check=fn=>{
            api.paper=null;
            const expected=fn();
            api.paper=(...args)=>{count++;const result=original(...args);
              if(!result)throw Error("Not processed "+args[0].height);
              if(!result.plain)stats.protected++;
              else if(result.pixels)stats.shaded++;
              else stats.plain++;
              return result;
            };
            const actual=fn();
            verify(expected,actual,opts.kind+" grow "+grow);
          };
          check(()=>tm.areasOf(full,rgba,w,h,4,grow));
          if(!opts.grid){
            const one=tm.split(full,w,h,3,1)[0];
            if(one)check(()=>tm.plainOf(one,rgba,w,h,null,Math.max(3,3+grow),grow));
          }
        }
        return {count,...stats};
      }finally{api.paper=original;}
    };
  },make.toString());
  const stats={plain:0,shaded:0,protected:0};
  const check=async options=>{
    const result=await app.evaluate(opts=>auditPaper(opts),options,90000);
    assert.ok(result.count>0);
    for(const k in stats)stats[k]+=result[k];
  };
  for(const kind of ["white","black","flat","shade","gradient","linked","many","noise","screen","faint","mesh","skew","frame","edge","rule","vertical","line","cross","thick","dust","seam","thin","ellipse"]){
    for(let variant=0;variant<5;variant++){
      await t.test(kind+" at "+variant,async()=>check({kind,variant}));
    }
  }
  await t.test("Mixture of plain, shaded and illustrated captions",async()=>check({w:927,h:715,grid:true}));
  if(process.env.TYPER_LARGE_TESTS){
    await t.test("Chapter page",async()=>check({w:1768,h:2320,grid:true}));
    for(const kind of ["shade","white","rule","noise","gradient","vertical"])await t.test("Full width "+kind,async()=>check({kind,w:1341,h:438}));
  }
  console.log("Caption areas",stats);
  for(const k in stats)assert.ok(stats[k]>=40,k);
  assert.deepEqual(app.problems,[]);
});
