"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict"),test=require("node:test");
async function repeat({format,large=false}){
  const PS=TypeRPhotoshop,ops=PS.ops,lib=await TypeRPSD.library();
  const width=large?2400:851,height=large?3500:711;
  const src=PS.newCanvas(width,height),ctx=src.getContext("2d");
  const area={left:-11,top:21};
  const paint=format==="blank"?null:format==="full"?[0,0,width,height]:[39,114,width-115,height-129];
  if(paint){
    if(large){
      const image=ctx.createImageData(paint[2],paint[3]);
      const words=new Uint32Array(image.data.buffer);
      let seed=45;
      for(let i=0;i<words.length;i++)words[i]=(seed=(Math.imul(seed,1664525)+1013904223)>>>0)|0xff000000;
      ctx.putImageData(image,paint[0],paint[1]);
    }else{
      ctx.fillStyle="#125998";ctx.fillRect(...paint);
      ctx.fillStyle="#f25011";ctx.fillRect(paint[0]+5,paint[1]+6,100,300);
    }
  }
  const doc=ops.newDocument({name:"cache.psd",width,height,resolution:72,background:"#ffffff"});
  const layer=PS.newRaster("ink",{bitmap:src,...area});
  PS.commitEdit(doc,"Add",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
  const data=[];
  const old=Worker.prototype.postMessage;
  let reused=false;
  Worker.prototype.postMessage=function(v,...args){
    if(v.type==="write"){
      const row=v.payload.psd.children.find(n=>n.name==="ink");
      reused=!!row?.rawData;
    }
    return old.call(this,v,...args);
  };
  try{
    const story=ops.newText(180,160,"First");
    for(let i=0;i<3;i++){
      if(i)ops.setText(story.id,"Take "+i);
      const bytes=await TypeRPSD.write(doc);
      const raw=lib.readPsd(bytes,{useRawData:true,skipCompositeImageData:true,skipThumbnail:true});
      const ink=raw.children.find(n=>n.name==="ink");
      const {top,left,right,bottom}=ink;
      let error=null;
      try{
        const pic=lib.getLayerImageData(ink);
        if(paint&&(!pic||pic.width!==paint[2]||pic.height!==paint[3]))error="dimensions";
        else if(paint){
          const expected=ctx.getImageData(...paint).data;
          const bad=expected.findIndex((v,i)=>v!==pic.data[i]);
          if(bad!==-1)error="mismatch at "+bad;
        }
      }catch(e){error=e.message;}
      data.push({reused,bounds:[left,top,right,bottom],error,size:bytes.byteLength});
    }
    return data;
  }finally{Worker.prototype.postMessage=old;ops.closeDoc(doc);}
}
test("Reusing the encoded scan never expands the layer back into its transparent margins",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const samples=[{format:"full"},{format:"trim"},{format:"blank"}];
  if(process.env.TYPER_LARGE_TESTS)samples.push({format:"full",large:true});
  for(const sample of samples){
    await t.test(JSON.stringify(sample),async()=>{
      const runs=await app.evaluate(repeat,sample,80000);
      for(const [i,row] of runs.entries()){
        assert.equal(row.reused,i!==0);
        assert.equal(row.error,null);
        assert.deepEqual(row.bounds,runs[0].bounds);
        if(sample.large)assert.ok(row.size>24*1024*1024);
      }
    });
  }
  assert.deepEqual(app.problems,[]);
});
