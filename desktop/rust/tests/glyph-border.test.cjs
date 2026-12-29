"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const {fonts}=require("./glyph-fixture.cjs");

async function compare(names){
  const PS=TypeRPhotoshop,F=TypeRFonts,{ops}=PS,D=TypeRDesktop;
  await D.glyphReady;
  await F.ready(names.map(f=>f[1]));
  await document.fonts.ready;
  const draw=D.drawGlyphs;
  const doc=ops.newDocument({name:"Coverage",width:2400,height:1800,resolution:72,background:"#ffffff"});
  const [fontName,fontPostScriptName,fontStyleName]=names[0];
  const text=ops.newText(270,540,"La suite de notre aventure !\rBienvenue chez vous.");
  ops.setTextStyle([text.id],{size:131,fontName,fontPostScriptName,fontStyleName});
  const template=doc.state.layers.find(l=>l.id===text.id);
  const old=[],cases=[];
  const inks=[
    [255,255,255,2,121,117],[0,0,0,255,255,255],[184,41,230,160,87,76],
    [23,56,233,81,75,195],[22,32,14,143,143,199],[20,51,70,31,65,56],
    [1,2,3,48,2,3],[1,2,3,49,2,3],[56,72,23,56,24,71],[156,166,224,109,215,19],
    [255,170,0,255,150,255],[254,252,239,254,26,68],[235,45,190,54,132,90],
  ];
  for(const [red,green,blue,r,g,b]of inks)for(const size of [.125,1.15,7.625]){
    const layer=structuredClone(template),lt=layer.params.layerText;
    layer.stroke={enabled:true,size,position:"outer",opacity:100,color:{r,g,b}};
    layer.opacity=size===.125?.61:1;
    lt.textStyleRange[0].textStyle.color={red,green,blue};
    if(size===7.625){
      const full=lt.textStyleRange[0],cut=lt.textKey.indexOf("notre");
      lt.textStyleRange=[{...full,to:cut},{...full,from:cut,textStyle:{...full.textStyle,
        fontName:names[1][0],fontPostScriptName:names[1][1],fontStyleName:names[1][2]}}];
    }
    cases.push({layer,id:[red,green,blue,r,g,b,size].join("/"),fast:true});
  }
  for(const kind of ["raw","none","inner","center","faded","mixed","stripe"]){
    const layer=structuredClone(template),lt=layer.params.layerText;
    layer.stroke={enabled:true,size:6,position:"outer",opacity:100,color:{r:255,g:170,b:0}};
    if(kind==="raw")layer.unblended=true;
    if(kind==="none")lt.antiAlias="antiAliasNone";
    if(kind==="inner"||kind==="center")layer.stroke.position=kind;
    if(kind==="faded")layer.stroke.opacity=85;
    if(kind==="mixed"||kind==="stripe"){
      const full=lt.textStyleRange[0],cut=lt.textKey.indexOf("notre");
      const tint={red:125,green:15,blue:95};
      const next=kind==="mixed"?{color:tint}:{strokeTint:{r:72,g:39,b:160}};
      lt.textStyleRange=[{...full,to:cut},{...full,from:cut,textStyle:{...full.textStyle,...next}}];
    }
    cases.push({layer,id:kind,fast:false});
  }
  let current,accelerated=0,total=0;
  try{
    for(const use of [false,true]){
      F.refresh();
      D.drawGlyphs=(...args)=>{
        // Suppress the final transfer table to exercise the two canvas passes.
        if(!use)args[18]=null;
        const result=draw(...args);
        if(result==="blended"&&args[7]){
          const border=args[7];
          // A faded stroke may be drawn as a solid one, then composited
          // at partial opacity. Only its solid subpass can take the shortcut.
          if(!use||!args[18]||!args[6]||border.opacity<100||border.part||
            border.position==="center"||border.position==="inner")throw Error("Unexpected native blending for "+current.id);
          if(current.fast)accelerated++;
        }
        return result;
      };
      for(const [i,sample]of cases.entries()){
        current=sample;
        const v=PS.visualOf(sample.layer,doc),c=v.canvas;
        const bytes=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).join("-");
        const key=[v.x,v.y,c.width,c.height,hash].join("/");
        if(!use)old.push(key);
        else if(key!==old[i])throw Error("Mismatched pixels for "+sample.id+" at "+c.width+" × "+c.height);
        else total+=c.width*c.height;
      }
    }
    return {accelerated,total,cases:cases.length};
  }finally{D.drawGlyphs=draw;ops.closeDoc(doc);}
}

test("Solid outer strokes retain the original gamma and partial edge colours",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(compare,[fonts[0],fonts[3]],60000);
  t.diagnostic(JSON.stringify(report));
  assert.ok(report.total>1000000,JSON.stringify(report));
  assert.ok(report.accelerated>=24,JSON.stringify(report));
  assert.deepEqual(app.problems,[]);
});
