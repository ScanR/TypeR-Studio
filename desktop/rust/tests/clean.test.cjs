"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./clean-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Bubble Cleaner matches the click, ray, box and lasso paths",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),source.replace("    bubbleBodyAt,","    bubbleBodyAt, planBubbleClean,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("window.dialogue="+make);
  const totals={};
  for(const kind of ["white","night","open","art","shade","grain","jpeg","gradient","blank","heavy","tiny","noise"]){
    for(const [w,h,tolerance,margin]of [[186,296,12.4,0],[431,529,48,3],[297,301,7,2],[357,397,110,20]]){
      const params={kind,w,h,tolerance,margin};
      await t.test(JSON.stringify(params),async()=>{
        const result=await app.evaluate(opts=>{
          const {doc,options}=window.dialogue(opts);
          const api=TypeRDesktop,native=api.cleanBubble,PS=TypeRPhotoshop;
          let calls=0;
          const out={};
          try{
            for(const [key,mode]of Object.entries(options)){
              const run=()=>PS.planBubbleClean(doc,{tolerance:opts.tolerance,margin:opts.margin,...mode});
              api.cleanBubble=null;
              const a=run();
              api.cleanBubble=(...args)=>{
                const plan=native(...args);
                if(!plan)throw Error("No native cleaner on "+key);
                calls++;
                return plan;
              };
              const b=run();
              const meta=o=>JSON.stringify({...o,pixels:undefined});
              if(meta(a)!==meta(b))throw Error(key+" "+meta(a)+" != "+meta(b));
              if(a.pixels){
                if(a.pixels.length!==b.pixels.length)throw Error(key+" byte count");
                const i=a.pixels.findIndex((v,j)=>v!==b.pixels[j]);
                if(i!==-1)throw Error(key+" "+JSON.stringify({i,left:a.pixels[i],right:b.pixels[i]}));
              }
              out[key]=a.error||(a.flat?"flat":"shaded");
            }
            return {out,calls};
          }finally{api.cleanBubble=native;PS.ops.closeDoc(doc);}
        },params);
        assert.equal(result.calls,5);
        for(const v of Object.values(result.out))totals[v]=(totals[v]||0)+1;
      });
    }
  }
  t.diagnostic(JSON.stringify(totals));
  for(const key of ["flat","shaded","nothing","plain","background","open"])assert.ok(totals[key]>0,key);
  await t.test("The actual clean layer is non-destructive and one undo removes it",async()=>{
    const result=await app.evaluate(()=>{
      const {doc,options}=window.dialogue({kind:"white"});
      const {ops}=TypeRPhotoshop;
      try{
        const before=doc.state.layers[0],history=doc.history.length;
        const clean=ops.cleanBubble({...options.letter,tolerance:20,margin:1},true);
        const ink=doc.state.layers.find(l=>l.clean);
        const current=doc.state.layers.includes(before)&&doc.state.activeIds.includes(ink.id);
        const after=doc.history.length-history;
        ops.undo();
        const restored=doc.state.layers.length===1&&doc.state.layers[0]===before;
        ops.redo();
        return [!!clean.ok,!!ink,current,after,restored,doc.state.layers.some(layer=>layer.clean&&layer.id===ink.id)];
      }finally{ops.closeDoc(doc);}
    });
    assert.deepEqual(result,[true,true,true,1,true,true]);
  });
  assert.deepEqual(app.problems,[]);
});
