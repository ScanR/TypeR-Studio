"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const make=require("./levels-fixture.cjs");
test("Levels, Brightness/Contrast and grayscale with selections",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("window.levelsScene="+make);
  for(const mode of ["color","color-alpha","gray","gray-alpha"])for(const type of ["all","rect","small","mask","stripes","outside"]){
    for(const histogram of [true,false]){
      const options={w:type==="small"?530:211,h:type==="small"?600:239,type,mode,histogram,
         dx:type==="mask"?-50:type==="rect"?39:0,dy:type==="mask"?41:type==="rect"?-35:0};
      await t.test(JSON.stringify(options),async()=>{
        const result=await app.evaluate(opts=>{
          const {ops}=TypeRPhotoshop,{doc,layer,lookup,read}=levelsScene(opts);
          const native=TypeRDesktop.beginLevels;
          const before=read(layer.bitmap);
          const compare=(x,y,label)=>{
            const at=x.findIndex((v,i)=>y[i]!==v);
            if(x.length!==y.length||at!==-1)throw Error([label,at,x[at],y[at]]);
          };
          try{
            TypeRDesktop.beginLevels=null;
            const plain=ops.levelsBegin({histogram:opts.histogram});
            if(plain.error){
              TypeRDesktop.beginLevels=native;
              return {first:plain.error,second:ops.levelsBegin().error};
            }
            const frames=[lookup(1),lookup(3),null,lookup(8,true),lookup(1),lookup(11,true),null];
            const expected=frames.map(t=>{ops.levelsPreview(t);return read(doc.preview.bitmap);});
            ops.levelsEnd(null);
            const baseline=doc.state,history=doc.historyIndex;
            TypeRDesktop.beginLevels=native;
            const made=ops.levelsBegin({histogram:opts.histogram});
            if(!doc.levels.native)throw Error("Fell back to canvas");
            if(opts.histogram){
              for(const key of ["rgb","r","g","b"])compare(plain.histograms[key],made.histograms[key],key);
            }else if(made.histograms!==null)throw Error("Unexpected histogram");
            frames.forEach((tables,i)=>{
              ops.levelsPreview(tables);
              compare(expected[i],read(doc.preview.bitmap),"preview "+i);
            });
            ops.levelsEnd(frames[3],"Brightness/Contrast");
            compare(expected[3],read(doc.state.layers[0].bitmap),"committed pixels");
            const steps=doc.historyIndex-history;
            ops.undo();compare(before,read(doc.state.layers[0].bitmap),"undo");
            const back=doc.state===baseline;
            ops.redo();compare(expected[3],read(doc.state.layers[0].bitmap),"redo");
            return {steps,back,masked:made.selection};
          }finally{TypeRDesktop.beginLevels=native;ops.closeDoc(doc);}
        },options);
        assert.deepEqual(result,type==="outside"?{first:"outside",second:"outside"}:{steps:1,back:true,masked:type!=="all"});
      });
    }
  }
  for(const mode of ["color","color-alpha","gray","gray-alpha"]){
    await t.test("Grayscale layer conversion, undo and pattern bytes "+mode,async()=>{
      assert.deepEqual(await app.evaluate(mode=>{
        const {ops}=TypeRPhotoshop,{doc,read,layer}=levelsScene({w:887,h:1021,mode});
        const orig=TypeRDesktop.grayscalePixels;
        const before=read(layer.bitmap);
        let calls=0;
        try{
          TypeRDesktop.grayscalePixels=null;
          ops.convertColorMode(1);
          const expected=read(doc.state.layers[0].bitmap);
          const reused=layer.bitmap===doc.state.layers[0].bitmap;
          ops.undo();
          TypeRDesktop.grayscalePixels=(...args)=>{calls++;return orig(...args);};
          ops.convertColorMode(1);
          const pixels=read(doc.state.layers[0].bitmap);
          const result={reused:(layer.bitmap===doc.state.layers[0].bitmap)===reused,
            same:expected.every((v,i)=>pixels[i]===v),native:calls>=3};
          const input=new Uint8ClampedArray([255,0,0,0,0,255,0,1,1,2,3,255]);
          const p=orig(input,true);
          result.pattern=input[0]===255&&p[0]===76&&p[1]===76&&p[3]===0&&p[5]===150&&p[8]===2;
          ops.undo();
          const readBack=read(doc.state.layers[0].bitmap);
          result.undo=before.every((v,i)=>pixels.length===before.length&&readBack[i]===v);
          return result;
        }finally{TypeRDesktop.grayscalePixels=orig;ops.closeDoc(doc);}
      },mode),{reused:true,same:true,native:true,pattern:true,undo:true});
    });
  }
  assert.deepEqual(app.problems,[]);
});
