"use strict";
// First use of a typeface for a paragraph or sharp anti-aliasing. Rebuild
// the two per-font caches as the editor does on a catalogue change.
module.exports=async function stems(){
  const src=await(await fetch("./photoshop.js")).text();
  const part=(from,to)=>{
    const start=src.indexOf(from),end=src.indexOf(to,start+1);
    if(start<0||end<=start)throw Error("Text helpers moved");
    return src.slice(start,end);
  };
  const maker=Function("Fonts","newCanvas","languageTagOf","measureCtx",[
    part("const FAUX_BOLD_SPACING =","// With Strong"),
    part("let measureFontKey","const sizePxOf"),
    part("const glyphsSeen =","// Where a line of a paragraph"),
    "return {inkTopOf,stemWidthOf};"
  ].join("\n"));
  const F=TypeRFonts;
  if(window.TypeRDesktop)await window.TypeRDesktop.glyphReady;
  await F.ready(F.BUILTIN.map(f=>f.postScriptName));
  await document.fonts.ready;
  const styles=F.BUILTIN.map(f=>({fontName:f.family,fontPostScriptName:f.postScriptName,fontStyleName:f.style}));
  let pixels=0,allocated=0,requests=0;
  const scratch=(w,h)=>{pixels+=w*h;allocated++;return TypeRPhotoshop.newCanvas(w,h);};
  const ctx=TypeRPhotoshop.newCanvas(1,1).getContext("2d",{willReadFrequently:true});
  const t=performance.now();
  let first=0,checksum=0;
  const records=[];
  for(let n=0;n<6;n++){
    const {inkTopOf,stemWidthOf}=maker(F,scratch,()=>"en",ctx);
    for(const style of styles){
      const values=[stemWidthOf(style),inkTopOf(style,"d"),inkTopOf(style,"E")];
      if(!n)records.push(values);
      for(const value of values){requests++;checksum+=value;}
    }
    if(!n)first=performance.now()-t;
  }
  return {ms:performance.now()-t,first,pixels,allocated,requests,checksum,records};
};
