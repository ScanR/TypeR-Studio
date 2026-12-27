"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict"),test=require("node:test");
test("Grayscale saves preserve a late visible colour and reuse only compatible channels",async t=>{
  const w=workspace(),app=await launch(w);
  t.after(async()=>{try{await app.close();}finally{w.remove();}});
  assert.equal(await app.evaluate(()=>TypeRDesktop.rasterReady),true);
  for(const scalar of [true,false]){
    await t.test(scalar?"portable":"SIMD if available",async()=>{
      const output=await app.evaluate(async scalar=>{
        const wasm=await __typerTestCall("raster",{scalar});
        if(!WebAssembly.validate(wasm)&&!scalar)return null;
        const api=(await WebAssembly.instantiate(wasm,{math:Math})).instance.exports;
        const ptr=api.plane(0,7),data=new Uint8Array(api.memory.buffer,ptr,28);
        let checked=0;
        for(let l=0;l<=255;l++)for(let a=0;a<=255;a++){
          for(let offset=0;offset<7;offset++){
            const start=4*offset;
            data.fill(0);
            data[start+(l%3)]=l;
            data[start+(l+1)%3]=l>>1;
            data[start+3]=a;
            for(const threshold of [1,3,155,255]){
              if(!!api.transfer_colour(7,threshold)!==(l*a>=threshold*255))throw Error([l,a,offset,threshold]);
              checked++;
            }
          }
        }
        return checked;
      },scalar,60000);
      if(output!==null)assert.equal(output,256*256*7*4);
    });
  }
  await t.test("one colour at the end of the last chunk",async()=>{
    assert.ok(await app.evaluate(()=>{
      for(let i=0;i<32;i++){
        const d=new Uint8Array((262144+i)*4+3).subarray(3);
        d[d.length-4]=255;d[d.length-1]=2;
        if(TypeRDesktop.psdHasColour(d,3)!==false)return false;
        d[d.length-1]=3;
        if(TypeRDesktop.psdHasColour(d,3)!==true)return false;
      }
      return true;
    }));
  });
  await t.test("a coloured layer switches the whole file to RGB until it is removed",async()=>{
    const result=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,w=906,h=623,name="Gray.psd";
      const lib=await TypeRPSD.library();
      const doc=ops.newDocument({name,width:w,height:h,resolution:72,background:"#ffffff"});
      const canvas=PS.newCanvas(w,h),ctx=canvas.getContext("2d");
      ctx.fillStyle="#959595";ctx.fillRect(0,0,w,h);
      const layer=PS.newRaster("Ink",{bitmap:canvas});
      PS.commitEdit(doc,"Gray",{layers:doc.state.layers.concat(layer),activeIds:[layer.id],colorMode:PS.GRAYSCALE});
      const old=Worker.prototype.postMessage;
      const used=[];
      Worker.prototype.postMessage=function(v,...args){
        if(v.type==="write"){
          const node=v.payload.psd.children.find(n=>n.name==="Ink");
          used.push([v.payload.psd.colorMode,!!node?.rawData]);
        }
        return old.call(this,v,...args);
      };
      try{
        const modes=[];
        for(const target of [name,name,name,name,name,"Next.psb","Next.psb"]){
          const i=modes.length;
          if(i===2){
            const colour=PS.newCanvas(w,h),c=colour.getContext("2d");
            c.fillStyle="#081838";c.fillRect(w-1,h-1,1,1);
            PS.commitEdit(doc,"Colour",{layers:doc.state.layers.concat(PS.newRaster("Last",{bitmap:colour}))});
          }else if(i===3)ops.undo();
          const bytes=await TypeRPSD.write(doc,target);
          const root=lib.readPsd(bytes,{useRawData:true,skipThumbnail:true,skipCompositeImageData:true});
          const scan=root.children.find(n=>n.name==="Ink");
          const pixels=lib.getLayerImageData(scan);
          if(pixels.width!==w||pixels.height!==h||pixels.data.some((v,i)=>v!==(i%4===3?255:149)))throw Error("Scan changed");
          if(i===2){
            const last=lib.getLayerImageData(root.children.at(-1));
            if(last.data[2]!==56)throw Error("colour missing");
          }
          modes.push(root.colorMode);
        }
        return {modes,used};
      }finally{Worker.prototype.postMessage=old;ops.closeDoc(doc);}
    },null,60000);
    assert.deepEqual(result.modes,[1,1,3,1,1,1,1]);
    assert.deepEqual(result.used,[[1,false],[1,true],[3,false],[1,false],[1,true],[1,false],[1,true]]);
  });
  assert.deepEqual(app.problems,[]);
});
