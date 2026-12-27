"use strict";
const path=require("node:path"),fs=require("node:fs");
const code=fs.readFileSync(path.resolve(__dirname,"../../../web/breaks.js"),"utf8");
const body=code.split("const balanced = (total) => {")[1].split("/* -------------------------------- gestures")[0].trim();
const routine="(function(model,PS,app,allGaps,total){"+body.slice(0,body.lastIndexOf("};"))+"})";
async function compose(balance){
  const PS=TypeRPhotoshop,{ops}=PS,w=1800,h=2400;
  const doc=ops.newDocument({name:"Dialogues",width:w,height:h,resolution:72,background:"#ffffff"});
  const sample=ops.newText(200,100,"T");
  const style={...sample.params.layerText.textStyleRange[0].textStyle,
    fontPostScriptName:"WildjessNormal",fontName:"Wildjess",fontStyleName:"Normal",
    size:22,tracking:0,horizontalScale:100,autoKern:"opticalKern",ligature:true,
    fontCaps:"normal",syntheticItalic:false,syntheticBold:false};
  const text="On nous attendait sans doute devant cette porte depuis la veille. Personne ne nous avait dit que la rue serait vide.";
  const paragraphs=720,choices=72;
  const items=Array.from({length:paragraphs},(_,i)=>{
    const l=structuredClone(sample);
    const key="Voici la page "+(i+1)+". "+text;
    const lt=l.params.layerText;
    lt.textKey=key;
    lt.textStyleRange=[{from:0,to:key.length,textStyle:{...style,size:15+i%13,impliedFontSize:15+i%13}}];
    lt.paragraphStyleRange=[{from:0,to:key.length,paragraphStyle:{alignment:"center",firstLineIndent:i%4}}];
    lt.textShape=[{textType:"box",box:{width:170+i%161,height:600}}];
    return l;
  });
  const targets=items.slice(0,choices).map(l=>{
    const lt=l.params.layerText;
    const units=Array.from(lt.textKey,ch=>({ch,style:lt.textStyleRange[0].textStyle}));
    const gaps=[];
    for(let i=1;i<units.length;i++)if(units[i-1].ch===" ")gaps.push(i);
    return {units,gaps};
  });
  await TypeRFonts.ready(["WildjessNormal"]);
  await document.fonts.ready;
  await new Promise(requestAnimationFrame);
  const t=performance.now();
  const lines=items.map(l=>PS.layoutLayer(l,doc).relative.wrapped.map(r=>r.map(item=>item.text).join("")));
  const first=performance.now()-t;
  let calls=0;
  const api={lineWidth(slice,d){calls++;return PS.lineWidth(slice,d);},lineMeter(chars,d){
    const read=PS.lineMeter?.(chars,d);
    return read?((a,b)=>{calls++;return read(a,b);}):null;
  }};
  const at=performance.now();
  const cuts=targets.map(({units,gaps},i)=>balance({chars:units},api,{doc},()=>gaps,5+i%5));
  const balanceMs=performance.now()-at;
  const bytes=new TextEncoder().encode(JSON.stringify([lines,cuts]));
  const hash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(x=>x.toString(16).padStart(2,"0")).join("");
  return {paragraphs,choices,wrapMs:first,balanceMs,calls,lines:lines.flat().length,hash};
}
module.exports="("+compose+")("+routine+")";
