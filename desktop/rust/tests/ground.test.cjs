"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const make=require("./ground-fixture.cjs");
test("Reposition generated artwork and match the original histogram",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  const source=file.slice(file.indexOf("  const mul3 ="),file.indexOf("  const matchTones ="));
  await app.evaluate(([make,source])=>{
    window.groundFixture=eval("("+make+")");
    Object.assign(window,new Function("newCanvas",source+";return {fitGround,matchLevels}")(TypeRPhotoshop.newCanvas));
  },[make.toString(),source]);
  for(const mode of ["plain","move","same","scale","scale2","border","full","small"]){
    for(const [w,h]of [[3,5],[74,79],[412,280],[221,497]]){
      await t.test("Coarse fit, subpixel corrections and score at "+[w,h,mode].join("/"),async()=>{
        const counts=await app.evaluate(async({w,h,mode})=>{
          const {page,picture,hole}=groundFixture(w,h,mode);
          const judge=fitGround(page,picture,hole,36.5,-108.25);
          const expected=judge.search();
          const native=TypeRDesktop.fitGround;
          let calls=0;
          try{
            TypeRDesktop.fitGround=async(...args)=>{
              const out=await native(...args);
              if(out===undefined)throw Error("Native search fell back");
              calls++;return out;
            };
            const actual=await judge.searchAsync();
            if(Boolean(expected)!==Boolean(actual)||
              actual&&expected.some((v,i)=>!Number.isFinite(actual[i])||Math.abs(v-actual[i])>1e-10)){
              throw Error(JSON.stringify({expected,actual}));
            }
            if(expected&&!(Math.abs(judge.error(expected)-judge.error(actual))<1e-9||judge.error(expected)===judge.error(actual)))throw Error("Score");
            return calls;
          }finally{TypeRDesktop.fitGround=native;}
        },{w,h,mode});
        assert.equal(counts,1);
      });
    }
  }
  for(const [w,h]of [[20,25],[499,1],[140,243],[719,1051]]){
    for(const cap of [1,2,7,111,256]){
      await t.test("Histogram "+[w,h,cap].join("/"),async()=>{
        assert.equal(await app.evaluate(async({w,h,cap})=>{
          const packet=new ImageData(w,h),ref=packet.data.slice(),hole=ref.slice(),selection=ref.slice();
          const data=packet.data;
          for(let i=0;i<w*h;i++){
            data.set([(i*3%cap),(i*37-47&255)%cap,255-(i%cap),i%256],i*4);
            ref.set([(i*29+74)&255,(i*391+120)&255,(i%237)+18,255],i*4);
            if(w*h>500&&i%7===0){hole[4*i+3]=1;data[i*4]=(i*139)&255;}
          }
          const expected=data.slice();
          matchLevels(expected,ref,hole);
          if(!await TypeRDesktop.matchTones(packet,ref,selection,false,false,null,false,hole))throw Error("Missing");
          return data.findIndex((v,i)=>v!==expected[i]);
        },{w,h,cap}),-1);
      });
    }
  }
  for(const mode of ["move","scale","same"]){
    await t.test("Real Generative Fill preview, commit and undo "+mode,async()=>{
      const count=await app.evaluate(async mode=>{
        const {ops}=TypeRPhotoshop;
        const {page,picture}=groundFixture(620,560,mode);
        const bitmap=TypeRPhotoshop.newRaster("Source",{bitmap:page});
        const doc=ops.addDoc({name:"Fill",path:"new://fill",width:620,height:560,resolution:72,layers:[bitmap]});
        const fit=TypeRDesktop.fitGround;
        let calls=0;
        const run=async native=>{
          TypeRDesktop.fitGround=native?async(...args)=>{
            const out=await fit(...args);
            if(out===undefined)throw Error("Missing transform");
            calls++;return out;
          }:null;
          const draw=async source=>{
            const c=TypeRPhotoshop.newCanvas(source.width,source.height);
            c.getContext("2d").drawImage(picture,0,0,c.width,c.height);return c;
          };
          const before=doc.state;
          const result=await ops.generativeFill({draw,wholePage:true,matchTones:true});
          if(result.outcome!=="done")throw Error("No patch "+JSON.stringify(result));
          const pixels=TypeRPhotoshop.newCanvas(doc.width,doc.height).getContext("2d");
          TypeRPhotoshop.paintDoc(doc,pixels);
          const out=pixels.getImageData(0,0,doc.width,doc.height).data;
          if(!ops.undo()||doc.state!==before)throw Error("Undo failed");
          return {pixels:out,how:result.how,score:result.tried};
        };
        try{
          ops.rectangle(201,83,292,183);
          const a=await run(false),b=await run(true);
          if(a.how!==b.how||JSON.stringify(a.score)!==JSON.stringify(b.score))throw Error([a.how,b.how,a.score,b.score]);
          const diff=a.pixels.findIndex((v,i)=>v!==b.pixels[i]);if(diff!==-1)throw Error("Pixels "+diff);
          return calls;
        }finally{TypeRDesktop.fitGround=fit;ops.closeDoc(doc);}
      },mode);
      assert.equal(count,1);
    });
  }
  assert.deepEqual(app.problems,[]);
});
