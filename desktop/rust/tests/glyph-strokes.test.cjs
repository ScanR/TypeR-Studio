"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const {fonts}=require("./glyph-fixture.cjs");

async function layers({position,font,opacity,size,mode,vertical}){
  const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop;
  const [fontName,fontPostScriptName,fontStyleName]=font;
  await TypeRFonts.ready([fontPostScriptName]);
  const w=vertical?180:384,h=vertical?384:180;
  const doc=ops.newDocument({name:"Mixed ink",width:w,height:h,resolution:72,background:"#ffffff"});
  const text=ops.newText(w/2,h/2,"HMH");
  if(vertical)ops.setTextOrientation([text.id],"vertical");
  ops.setTextStyle([text.id],{size,fontName,fontPostScriptName,fontStyleName,tracking:330,color:{red:0,green:0,blue:0}});
  ops.setTextAntiAlias([text.id],"antiAlias"+mode);
  const draw=D.drawGlyphs,passes=[];
  let overlayChecks=0;
  try{
    D.drawGlyphs=function(...args){
      const ok=draw(...args);
      const stroke=args[7];
      if(stroke)passes.push([stroke.part||"whole",ok]);
      // Run without the geometry key too, forcing a fresh rasterization.
      const overlayKey=15;
      if(ok&&args[overlayKey]){
        const ctx=args[0],{width,height}=ctx.canvas;
        const ref=PS.newCanvas(width,height).getContext("2d",{willReadFrequently:true});
        const undoKey=args.slice();
        undoKey[0]=ref;undoKey[overlayKey]=null;
        if(!draw(...undoKey))throw Error("Missing contour reference");
        const a=ctx.getImageData(0,0,width,height).data,b=ref.getImageData(0,0,width,height).data;
        const where=a.findIndex((v,i)=>v!==b[i]);
        if(where!==-1)throw Error("Recolour changed channel "+where+" from "+b[where]+" to "+a[where]);
        overlayChecks++;
      }
      return ok;
    };
    const layer=structuredClone(doc.state.layers.find(l=>l.id===text.id));
    const lt=layer.params.layerText;
    const range=lt.textStyleRange[0];
    lt.textStyleRange=[0,1,2].map(n=>({...range,from:n,to:n===2?range.to:n+1,
      textStyle:{...range.textStyle,...(n===1?{strokeTint:{r:0,g:255,b:0}}:{})}}));
    layer.stroke={enabled:true,size:size/18,position,opacity,color:{r:0,g:0,b:255}};
    ops.setLayers([doc.state.layers[0],layer],"Tints",{activeIds:[text.id]});
    const canvas=PS.newCanvas(w,h),ctx=canvas.getContext("2d",{willReadFrequently:true});
    const read=()=>{
      ctx.clearRect(0,0,w,h);PS.paintDoc(doc,ctx);
      return ctx.getImageData(0,0,w,h).data;
    };
    const before=read();
    ops.setLayerEffects([text.id],{colorOverlay:{enabled:true,opacity:100,blend:"normal",color:{r:255,g:0,b:0}}});
    const next=read(),solidCount=passes.length;
    let blue=0,green=0,changed=0,total=0,diff=0,max=0;
    for(let i=0;i<next.length;i+=4){
      if(before[i]===255&&next[i+1]===255&&next[i+2]===255)continue;
      total++;
      if(next[i]-before[i]>20)changed++;
      if(next[i+1]>next[i+2]+45)green++;
      if(next[i+2]>next[i+1]+45)blue++;
      for(const c of [1,2]){
        const d=Math.abs(next[i+c]-before[i+c]);
        diff+=d;max=Math.max(max,d);
      }
    }
    const match=a=>a.every((v,i)=>v===next[i]);
    ops.undo();
    const undo=read().every((v,i)=>v===before[i]);
    ops.redo();
    const redo=match(read());
    if(position!=="outer"){
      for(const color of [{r:0,g:200,b:19},{r:44,g:21,b:15},{r:9,g:190,b:245}]){
        ops.setLayerEffects([text.id],{colorOverlay:{enabled:true,opacity:100,blend:"normal",color}});
        read();
      }
      if(overlayChecks<4)throw Error("Did not use native recolouring");
    }
    // The full effects stack needs the outside and inside planes separately.
    ops.setLayerEffects([text.id],{colorOverlay:{enabled:true,opacity:80,blend:"normal",color:{r:255,g:0,b:0}}});
    const mixed=read();
    const partial=mixed.some((v,i)=>i%4===0&&v<next[i]&&v>before[i]);
    return {passes,green,blue,changed,diff:diff/(2*total),max,undo,redo,solidCount,partial};
  }finally{D.drawGlyphs=draw;ops.closeDoc(doc);}
}

test("Per-letter stroke colours, inside edges and overlays",{
  skip:!["darwin","linux"].includes(process.platform)
},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  assert.equal(await app.evaluate(()=>TypeRDesktop.glyphReady),true);
  for(const font of [fonts[0],fonts[3]])for(const position of ["outer","center","inner"]){
    await t.test(font[1]+" "+position,async()=>{
      for(const [size,mode,opacity,vertical] of [[48,"Sharp",100,false],[61,"Strong",72,true],[72,"Smooth",100,false],[23,"Crisp",48,false]]){
        const result=await app.evaluate(layers,{font,size,position,mode,opacity,vertical});
        const problem=JSON.stringify({size,mode,opacity,vertical,...result});
        const {green,blue,changed,passes,diff,max,undo,redo}=result;
        assert.ok(green>4&&blue>8&&changed>0,problem);
        assert.ok(undo&&redo&&result.partial,problem);
        assert.ok(passes.some(([part])=>part==="whole")&&passes.every(([,ok])=>ok),problem);
        if(position!=="outer"){
          for(const kind of ["inside","outside"])assert.ok(passes.some(([part])=>part===kind),problem);
          // A black to red overlay only changes the red channel.
          assert.equal(result.solidCount,2,problem);
          assert.equal(max,0,problem);
          assert.equal(diff,0,problem);
        }
      }
    });
  }
  assert.deepEqual(app.problems,[]);
});
