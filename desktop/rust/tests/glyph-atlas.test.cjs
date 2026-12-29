"use strict";
const assert=require("node:assert/strict");
const {test}=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {fonts}=require("./glyph-fixture.cjs");

async function page(font){
  const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop,F=TypeRFonts;
  const [fontName,fontPostScriptName,fontStyleName]=font;
  await F.ready([fontPostScriptName]);
  await document.fonts.ready;
  const width=1827,height=1179;
  const doc=ops.newDocument({name:"Aplat.psd",width,height,resolution:72,background:"#e1dfc3"});
  const text=ops.newText(773,461,"Une bulle colorée !\rSuite...");
  ops.setTextStyle([text.id],{size:141,fontName,fontPostScriptName,fontStyleName,color:{red:170,green:25,blue:93}});
  const find=()=>doc.state.layers.find(l=>l.id===text.id);
  const draw=D.drawGlyphs;
  const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).join("-");
  const sample=async(canvas,x=0,y=0)=>{
    const {width:w,height:h}=canvas;
    const c=PS.newCanvas(w,h),ctx=c.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(canvas,0,0);
    const bytes=ctx.getImageData(0,0,w,h).data;
    const key=[w,h,x,y,await hash(bytes)].join("/");
    c.width=0;
    return key;
  };
  const mask=PS.newCanvas(820,1040);
  const m=mask.getContext("2d");m.fillStyle="#ffffff";m.fillRect(61,62,672,860);
  const snapshots=[],counts=[];
  try{
    for(const enabled of [false,true]){
      F.refresh();
      let packed=0;
      D.drawGlyphs=(...args)=>{
        if(!enabled)args[17]=null;
        const done=draw(...args);
        const atlas=args[17]?.atlas;
        if(atlas){
          if(!atlas.parts)throw Error("Repeated uploads of one large sheet");
          const surfaces=new Set(atlas.parts.map(part=>part.canvas));
          const area=Array.from(surfaces).reduce((n,c)=>n+c.width*c.height,0);
          if(!area||area!==atlas.area||area>atlas.width*atlas.height*.8)throw Error("Oversized lettering cache");
          if(surfaces.size!==atlas.parts.length||surfaces.size>64)throw Error("Unbounded source uploads");
          packed++;
        }
        return done;
      };
      const cases={};
      const frame=async (name,options={},transform)=>{
        const c=PS.newCanvas(width,height),ctx=c.getContext("2d",{willReadFrequently:true});
        ctx.fillStyle="#0080ca";ctx.fillRect(0,0,width,height);
        if(transform)ctx.setTransform(...transform);
        PS.paintDoc(doc,ctx,options);
        cases[name]=await hash(ctx.getImageData(0,0,width,height).data);
        c.width=0;
      };
      await frame("whole");
      await frame("repeat",{screen:true});
      const isolated=PS.visualOf(find(),doc);
      if(typeof WeakRef==="function"&&PS.visualOf(find(),doc).canvas!==isolated.canvas)
        throw Error("The uncompressed layer was recreated during a single edit");
      cases.layer=await sample(isolated.canvas,isolated.x,isolated.y);
      await frame("clip",{rect:{left:225,right:935,top:294,bottom:606}});
      await frame("offset",{},[1,0,0,1,-29,42]);
      await frame("downscale",{},[.71,0,0,.71,2.1,11.3]);
      await frame("fraction",{},[1,0,0,1,7.5,29.3]);
      doc.live={ids:new Set([text.id]),dx:19,dy:-47};
      await frame("move");doc.live=null;
      doc.liveTransform={ids:new Set([text.id]),matrix:[1.02,-.08,.08,1.02,13,-21]};
      await frame("turn");doc.liveTransform=null;
      // A neighbouring live transform must not unpack every text.
      doc.liveTransform={ids:new Set([doc.state.layers[0].id]),matrix:[.92,0,0,.92,18,24]};
      await frame("neighbour");doc.liveTransform=null;
      ops.setLayers(doc.state.layers.map(l=>l.id===text.id?{...l,mask:{canvas:mask,left:115,top:22,defaultColor:0}}:l),"Mask",{activeIds:[text.id]});
      await frame("masked");
      ops.undo();
      await frame("undoMask");
      ops.setText(text.id,"Un autre texte !\rAprès...",false);
      await frame("edit");
      ops.undo();await frame("undo");
      ops.redo();await frame("redo");
      ops.undo();
      const bytes=await TypeRPSD.write(doc,"Aplat.psd");
      const saved=await TypeRPSD.read(bytes,"Aplat.psd",new File([bytes],"Aplat.psd"));
      const layer=saved.layers.find(l=>l.kind==="text");
      if(!layer?.raster?.bitmap)throw Error("No PSD text pixels");
      cases.saved=await sample(layer.raster.bitmap,layer.raster.left,layer.raster.top);
      snapshots.push(cases);counts.push(packed);
    }
    const [before,after]=snapshots;
    return {counts,mismatches:Object.keys(before).filter(key=>before[key]!==after[key]),
      checks:Object.keys(before).length,
      editing:before.edit!==before.whole&&before.redo===before.edit&&before.undo===before.whole&&before.whole===before.undoMask,
      moved:before.move!==before.whole,masked:before.masked!==before.whole};
  }finally{D.drawGlyphs=draw;doc.live=doc.liveTransform=null;ops.closeDoc(doc);}
}

test("Packed lettering matches full surfaces through clipping, transforms, masks and PSD export",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const result=await app.evaluate(page,fonts[0],90000);
  assert.deepEqual(result.mismatches,[]);
  assert.ok(result.editing&&result.moved&&result.masked,JSON.stringify(result));
  assert.equal(result.counts[0],0);
  assert.ok(result.counts[1]>0,JSON.stringify(result));
  assert.deepEqual(app.problems,[]);
});
