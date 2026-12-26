"use strict";
// Change the style of actual text layers, trigger a fresh render through
// visualOf and paint the page once more from cached letter images.
module.exports=async function typography(){
  const PS=TypeRPhotoshop,{ops}=PS;
  const texts=["MAIS…","Tu sais quoi ?","GARE !","PAM","ENCORE ?","LES DEUX.","C'EST ÇA !","VRAIMENT ?","POURQUOI","OK.","Clic !","DÉJÀ ?"];
  const doc=ops.newDocument({name:"Dialogues",width:1600,height:2100,resolution:72,background:"#ffffff"});
  const presets=[["Wildjess","WildjessNormal","Normal"],["Bangers","Bangers-Regular","Regular"],["Wildjess","WildjessItalic","Italic"]];
  await TypeRFonts.ready(presets.map(s=>s[1]));
  await document.fonts.ready;
  const ids=[];
  const surface=PS.newCanvas(doc.width,doc.height);
  const ctx=surface.getContext("2d",{willReadFrequently:true});
  for(let i=0;i<36;i++){
    const [fontName,fontPostScriptName,fontStyleName]=presets[Math.floor(i/4)%3];
    const l=ops.newText(200+400*(i%4),180+220*Math.floor(i/4),texts[i%12]);
    ids.push(l.id);
    ops.setTextStyle([l.id],{size:24+i%11,fontPostScriptName,fontName,fontStyleName});
    if(i%3===0)ops.setTextStroke([l.id],{enabled:true,position:"outer",size:3,opacity:100,color:{r:180,g:180,b:180}});
  }
  PS.paintDoc(doc,ctx);
  const start=performance.now();
  ops.setTextStyle(ids,{size:31});
  const set=performance.now();
  const anchors=[];
  for(const id of ids){
    const l=doc.state.layers.find(row=>row.id===id);
    const layout=PS.layoutLayer(l,doc);
    anchors.push(layout.anchor.map(Math.round));
    PS.visualOf(l,doc);
  }
  const visible=performance.now();
  PS.paintDoc(doc,ctx);
  const done=performance.now();
  const image=ctx.getImageData(0,0,doc.width,doc.height).data;
  let coverage=0;
  for(let i=0;i<image.length;i+=4)coverage+=255-image[i];
  if(coverage<100000||anchors.length!==36)throw Error("Text missing");
  return {ms:done-start,setMs:set-start,renderMs:visible-set,drawMs:done-visible,coverage,anchors};
};
