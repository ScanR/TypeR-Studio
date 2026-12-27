"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const compare=require("./smart-filter.cjs");

test("PSD Smart Filters retain unfiltered pixels, text and editable settings",{timeout:180000},async t=>{
  const w=workspace(),app=await launch(w);
  try{
    await t.test("same bytes as the shared writer, including every RGB shade converted to gray",async()=>{
      await app.evaluate(async()=>{
        const desktop=window.TypeRDesktop;
        await desktop.rasterReady;
        const pack=desktop.psdFilterData;
        window.cachesWritten=0;
        desktop.psdFilterData=(...args)=>{
          const result=pack(...args);
          if(result)window.cachesWritten++;
          return result;
        };
      });
      const {count,total}=await app.evaluate(compare,{},120000);
      assert.equal(count,61);
      assert.equal(await app.evaluate(()=>window.cachesWritten),count);
      t.diagnostic(count+" entries, "+total+" matching bytes");
    });
    for(const extension of ["psd","psb"])for(const gray of [false,true]){
      await t.test(extension+(gray?" grayscale":" RGB")+" with two filters, move and text change",async()=>{
        const saved=await app.evaluate(async({gray,extension})=>{
          const ps=TypeRPhotoshop,ops=ps.ops,ag=await TypeRPSD.library();
          const name="Smart."+extension;
          let doc=ops.newDocument({name,width:882,height:673,resolution:72,background:"#ffffff"});
          if(gray)ps.commitEdit(doc,"Gray",{colorMode:ps.GRAYSCALE});
          const a=ops.newText(97,116,"Effet !");
          const b=ops.newText(680,586,"Mouvement");
          const ids=[a.id,b.id];
          const count=ops.convertToSmartObject(ids);
          const x=ops.setSmartFilter(ids,{type:"gaussianBlur",radius:2.25});
          const y=ops.setSmartFilter([b.id],{type:"motionBlur",distance:12,angle:37});
          const sequence=[];
          const start=window.cachesWritten;
          for(let index=0;index<2;index++){
            const encoded=await TypeRPSD.write(doc,name);
            const bytes=new Uint8Array(encoded.buffer||encoded,encoded.byteOffset||0,encoded.byteLength);
            const file=ag.readPsd(bytes,{skipThumbnail:true,skipLayerImageData:true,skipCompositeImageData:true});
            const masks=file.filterEffectsMasks;
            const objects=file.children.filter(n=>!!n.placedLayer);
            const copies=objects.map(n=>{
              const m=masks.find(v=>v.id===n.placedLayer.placed);
              if(!m||m.extra.bottom!==673||m.extra.right!==882)throw Error("FEid extent");
              return m.channels.filter(Boolean).length;
            });
            ops.closeDoc(doc);
            doc=await ops.openBlob(new File([bytes],name),name);
            const texts=doc.state.layers.filter(l=>l.kind==="text");
            const state=texts.map(l=>[l.params.layerText.textKey,l.filters?.map(p=>p.type)]);
            sequence.push({mode:file.colorMode,masks:masks.length,copies,state});
            if(!index){
              const first=texts.find(v=>v.params.layerText.textKey==="Effet !");
              if(!first)throw Error(JSON.stringify(sequence));
              ops.setText(first.id,"Nouveau !");
              ops.setSmartFilter([first.id],{type:"gaussianBlur",radius:4});
              ops.moveLayer(first.id,5,-9);
            }
          }
          ops.closeDoc(doc);
          return {changes:[count,x,y],sequence,written:window.cachesWritten-start};
        },{gray,extension},24000);
        assert.deepEqual(saved.changes,[2,2,1]);
        assert.ok(saved.written>=3,JSON.stringify(saved));
        for(const [i,row]of saved.sequence.entries()){
          assert.equal(row.mode,gray?1:3);
          assert.equal(row.masks,2);
          assert.deepEqual(row.copies,gray?[2,2]:[4,4]);
          assert.deepEqual(row.state,[[i?"Nouveau !":"Effet !",["gaussianBlur"]],["Mouvement",["gaussianBlur","motionBlur"]]]);
        }
      });
    }
    assert.deepEqual(app.problems,[]);
  }finally{await app.close();w.remove();}
});
