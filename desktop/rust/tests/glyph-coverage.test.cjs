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
  for(const [red,green,blue] of [[0,0,0],[255,255,255],[0,255,0],[255,0,0],[0,0,255],[255,0,255],[255,255,0],[0,255,255],[17,132,203],[5,46,99],[228,197,72],[254,1,128],[1,1,1],[149,149,149]]){
    for(const opacity of [1,.41,.018]){
      const layer=structuredClone(template),lt=layer.params.layerText;
      const style=lt.textStyleRange[0].textStyle;
      style.color={red,green,blue};
      layer.opacity=opacity;
      if(opacity===.41){
        const full=lt.textStyleRange[0],cut=lt.textKey.indexOf("notre");
        lt.textStyleRange=[{...full,to:cut},{...full,from:cut,textStyle:{...style,
          fontName:names[1][0],fontPostScriptName:names[1][1],fontStyleName:names[1][2]}}];
      }
      cases.push({layer,id:[red,green,blue,opacity].join("/"),fast:true});
    }
  }
  for(const kind of ["raw","none","small","edge","mixed"]){
    const layer=structuredClone(template),lt=layer.params.layerText;
    if(kind==="mixed"){
      const full=lt.textStyleRange[0],cut=lt.textKey.indexOf("notre");
      lt.textStyleRange=[{...full,to:cut},{...full,from:cut,textStyle:{...full.textStyle,color:{red:55,green:25,blue:177}}}];
    }
    if(kind==="raw")layer.unblended=true;
    if(kind==="none")lt.antiAlias="antiAliasNone";
    if(kind==="small")lt.textStyleRange[0].textStyle.size=lt.textStyleRange[0].textStyle.impliedFontSize=21;
    if(kind==="edge")layer.stroke={enabled:true,size:4,position:"outer",color:{r:255,g:0,b:0}};
    cases.push({layer,id:kind,fast:false});
  }
  let current,accelerated=0,total=0;
  try{
    for(const use of [false,true]){
      F.refresh();
      D.drawGlyphs=(...args)=>{
        // Suppress the final transfer table to exercise the two canvas passes.
        // The separate outer-stroke palette is covered in glyph-border.
        args[18]=null;
        if(!use)args[16]=null;
        const result=draw(...args);
        if(result==="blended"){
          if(!use||!current.fast)throw Error("Unexpected native blending for "+current.id);
          accelerated++;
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
    return {accelerated,total};
  }finally{D.drawGlyphs=draw;ops.closeDoc(doc);}
}

test("Native lettering coverage keeps every channel of single and mixed font runs",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(compare,[fonts[0],fonts[3]],60000);
  assert.ok(report.total>1000000,JSON.stringify(report));
  assert.ok(report.accelerated>=24,JSON.stringify(report));
  assert.deepEqual(app.problems,[]);
});
