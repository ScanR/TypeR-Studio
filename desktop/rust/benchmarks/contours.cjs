"use strict";
// First paint and a colour change on a complete lettering sheet. Use
// the same text size and distribution for every host, including exports.
module.exports=async function contours(options){
  const {cpu,compare}=options||{};
  const PS=TypeRPhotoshop,{ops}=PS;
  const samples=["DÉJÀ ?!","Bam !","Regarde ça...","Oui, c’est lui !","MÊME PAS !","Saku, vite !"];
  const fonts=[["Wildjess","WildjessNormal","Normal"],["Bangers","Bangers-Regular","Regular"]];
  const doc=ops.newDocument({name:"Contours",width:1440,height:1600,resolution:72,background:"#ffffff"});
  await TypeRFonts.ready(fonts.map(f=>f[1]));
  await document.fonts.ready;
  const base=ops.newText(200,100,"A");
  const texts=Array.from({length:96},(_,i)=>{
    const l=structuredClone(base);
    const [fontName,fontPostScriptName,fontStyleName]=fonts[Math.floor(i/6)%2];
    const lt=l.params.layerText;
    l.id=PS.newId();l.name="T"+i;
    lt.textKey=samples[i%6]+" "+(i+1);
    lt.paragraphStyleRange[0].to=lt.textKey.length+1;
    lt.paragraphStyleRange[0].paragraphStyle.alignment="left";
    lt.textClickPoint={horizontal:2+i%4*25,vertical:2.8+Math.floor(i/4)*4.1};
    const range=lt.textStyleRange[0];
    const size=28+i%5;
    Object.assign(range.textStyle,{size,impliedFontSize:size,fontPostScriptName,fontName,fontStyleName,
      tracking:15,color:{red:0,green:0,blue:0}});
    lt.textStyleRange=[{...range,to:3,textStyle:{...range.textStyle,strokeTint:{r:39,g:81,b:190}}},
      {...range,from:3,to:lt.textKey.length+1}];
    l.stroke={enabled:true,size:i%3===0?1:1.55,position:i%2?"center":"inner",opacity:i%4?100:75,color:{r:0,g:35,b:83}};
    l.effects={colorOverlay:{enabled:true,opacity:100,blend:"normal",color:{r:220,g:15,b:12}}};
    return l;
  });
  const canvas=PS.newCanvas(doc.width,doc.height),ctx=canvas.getContext("2d",{willReadFrequently:true});
  const ids=texts.map(l=>l.id);
  ops.setLayers([doc.state.layers[0],...texts],"Add",{activeIds:ids});
  const proto=HTMLCanvasElement.prototype,context=proto.getContext;
  if(cpu)proto.getContext=function(mode,o){return mode==="2d"?context.call(this,mode,{...o,willReadFrequently:true}):context.call(this,mode,o);};
  try{
    let length=0;
    const t=performance.now();
    for(const l of texts)length+=PS.layoutLayer(l,doc).relative.lines[0].m.advance;
    const placed=performance.now();
    PS.paintDoc(doc,ctx);
    const read=()=>ctx.getImageData(0,0,doc.width,doc.height).data;
    const one=read();
    const painted=performance.now();
    const image=compare?canvas.toDataURL("image/png"):undefined;
    const copies=texts.map(l=>({...l,effects:{colorOverlay:{...l.effects.colorOverlay,color:{r:25,g:180,b:120}}}}));
    ops.setLayers([doc.state.layers[0],...copies],"Recolour",{activeIds:ids});
    PS.paintDoc(doc,ctx);
    const two=read();
    const done=performance.now();
    let ink=0,changed=0,samples=0;
    for(let i=0;i<one.length;i+=4){
      if(one[i]===255&&one[i+1]===255&&one[i+2]===255)continue;
      ink+=765-one[i]-one[i+1]-one[i+2];
      if(one[i]!==two[i])changed++;
      samples++;
    }
    if(!Number.isFinite(length)||ink<100000||changed<20000)throw Error("Text missing");
    return {image,ms:done-t,layoutMs:placed-t,paintMs:painted-placed,recolorMs:done-painted,length,ink,samples,changed,count:texts.length};
  }finally{proto.getContext=context;}
};
