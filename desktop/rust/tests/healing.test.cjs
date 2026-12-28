"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const sample=require("./healing-fixture.cjs");
test("Spot Healing Brush keeps the interior, dot field and soft stroke edge",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("window.healSample=("+sample+")");
  await app.evaluate(async()=>{
    const source=await (await fetch("photoshop.js")).text();
    const begin=source.indexOf("const TONE_RING = 10"),end=source.indexOf("const isTiff =",begin);
    if(!(begin>0&&end>begin))throw Error("Missing editor reference");
    window.pickPaper=Function(source.slice(begin,end)+"\nreturn healSource")();
  });
  const fixtures=[
    {w:1,h:1},{w:5,h:12},{w:257,h:1},{w:1,h:553},{w:17,h:239},
    {w:22,h:35},{w:67,h:58,shift:29},{w:215,h:207,shift:-80},
    ...["gray","stripe","illusion","letter","threshold","noise","transparent","faded","ramp","isolated","open","blank","all","spotty"].map(style=>({style,w:128,h:107})),
    ...[3,4,5,6,7,10,12,14,15,19].flatMap(pitch=>["dots","diamond"].map(style=>({pitch,style})))
  ];
  if(process.env.TYPER_LARGE_TESTS)fixtures.push({w:1017,h:953,style:"diamond"},{w:362,h:388,style:"spotty"});
  const compare=async params=>{
    const input=healSample(params);
    const {width,height,mask,data}=input;
    const source=pickPaper(data,mask,width,height);
    const options={tone:params.pitch%2===1,adapt:params.shift===undefined};
    const withMask=await TypeRDesktop.inpaint({...input,source},options);
    const auto=await TypeRDesktop.inpaint({...input,heal:true},options);
    if(!auto||!withMask)throw Error("Missing native result");
    const at=withMask.findIndex((v,i)=>v!==auto[i]);
    return {at,actual:auto[at],expected:withMask[at],picked:source.reduce((n,x)=>n+x,0),max:mask.length};
  };
  let restricted=0;
  for(const params of fixtures){
    await t.test(JSON.stringify(params),async()=>{
      const diff=await app.evaluate(compare,params,120000);
      assert.equal(diff.at,-1,JSON.stringify(diff));
      if(diff.picked<diff.max)restricted++;
    });
  }
  assert.ok(restricted>18);
  const gesture=async({style,target,selection,remove})=>{
    const PS=TypeRPhotoshop,{ops}=PS,w=241,h=203;
    const {data}=healSample({w,h,style});
    const real=TypeRDesktop.inpaint;
    const attempt=async(native)=>{
      let called=0;
      TypeRDesktop.inpaint=native?async(...args)=>{
        if(!args[0].heal||args[0].source!==undefined)throw Error("Source on the UI thread");
        const out=await real(...args);
        if(out)called++;
        return out;
      }:null;
      const canvas=PS.newCanvas(w,h);
      canvas.getContext("2d").putImageData(new ImageData(data,w,h),0,0);
      const layer=PS.newRaster("Ink",{bitmap:canvas});
      const doc=ops.addDoc({name:"Heal",width:w,height:h,layers:[layer],resolution:72,path:"new://heal"});
      const picture=()=>{
        const c=PS.newCanvas(w,h);
        PS.paintDoc(doc,c.getContext("2d"));
        return new Uint32Array(c.getContext("2d").getImageData(0,0,w,h).data.buffer);
      };
      try{
        if(selection)ops.rectangle(117,16,198,181);
        const before=picture();
        const pos=doc.historyIndex;
        const task=ops.spotHeal({doc,layerId:target?layer.id:null,sampleAll:!target,points:[[112,91],[119,101],[133,112]],size:21});
        if(remove)ops.closeDoc(doc);
        const status=await task;
        if(remove)return {status,called};
        const out=picture();
        if(status==="done"){
          if(doc.historyIndex!==pos+1)throw Error("Missing history");
          ops.undo();
          if(!picture().every((v,i)=>v===before[i]))throw Error("Undo mismatch");
          ops.redo();
          if(!picture().every((v,i)=>v===out[i]))throw Error("Redo mismatch");
        }
        return {out,status,called,changed:before.reduce((n,v,i)=>n+(v!==out[i]),0)};
      }finally{if(!remove)ops.closeDoc(doc);}
    };
    try{
      const a=await attempt(false),b=await attempt(true);
      if(a.status!==b.status)throw Error("Status mismatch");
      const at=a.out?.findIndex((v,i)=>v!==b.out[i]);
      return {at,called:b.called,status:b.status,changed:b.changed};
    }finally{TypeRDesktop.inpaint=real;}
  };
  // WebKitGTK moves the canvas of the stroke to main memory after its first
  // reads, with another antialiasing. Compare two strokes drawn alike.
  await app.evaluate(gesture,{style:"stripe",target:true},120000);
  for(const params of [{style:"gray",target:true},{style:"dots"},{style:"diamond",target:true,selection:true},
    {style:"letter",selection:true},{style:"transparent",target:true},{style:"ramp",target:true,remove:true}]){
    await t.test("Editor "+JSON.stringify(params),async()=>{
      const result=await app.evaluate(gesture,params,120000);
      assert.equal(result.status,params.remove?"gone":params.style==="transparent"?"none":"done");
      assert.equal(result.called,result.status!=="none"?1:0);
      if(!params.remove)assert.equal(result.at,-1);
      if(result.status==="done")assert.ok(result.changed>0);
    });
  }
  assert.deepEqual(app.problems,[]);
});
