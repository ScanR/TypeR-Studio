"use strict";
const fonts=[
  ["Wildjess","WildjessNormal","Normal"],
  ["Wildjess","WildjessItalic","Italic"],
  ["Wildjess","WildjessBoldItalic","Bold Italic"],
  ["Bangers","Bangers-Regular","Regular"],
  ["Arial","ArialMT","Regular"]
];
async function render({font,size,mode,stroke,text,style={},foreground,background,native=true,channel=0,vertical=false,fixed=false}){
  const PS=TypeRPhotoshop,{ops}=PS;
  const [fontName,fontPostScriptName,fontStyleName]=font;
  const width=vertical?180:540,height=vertical?540:180;
  const doc=ops.newDocument({name:"Dialogues",width,height,resolution:72,background:background||"#ffffff"});
  const draw=TypeRDesktop.drawGlyphs;
  let used=0,attempted=0;
  try{
    if(draw)TypeRDesktop.drawGlyphs=native?function(...args){
      attempted++;
      const ok=draw(...args);
      if(ok)used++;
      return ok;
    }:null;
    const l=ops.newText(width/2,height/2,text);
    await TypeRFonts.ready([fontPostScriptName]);
    if(vertical){
      const f=TypeRFonts.get(fontPostScriptName);
      if(!f)throw Error(fontPostScriptName);
      for(let i=0;i<60&&!TypeRFonts.verticalOf(f);i++)await new Promise(requestAnimationFrame);
      ops.setTextOrientation([l.id],"vertical");
    }
    used=attempted=0;
    ops.setTextStyle([l.id],{size,fontName,fontPostScriptName,fontStyleName,autoLeading:false,leading:size*1.15,
      color:foreground||{red:0,green:0,blue:0},...style});
    await document.fonts.ready;
    if(mode)ops.setTextAntiAlias([l.id],"antiAlias"+mode);
    if(stroke)ops.setTextStroke([l.id],{enabled:true,position:"outer",size:stroke,opacity:100,color:{r:175,g:175,b:175}});
    let layer=doc.state.layers.find(e=>e.id===l.id);
    if(fixed){
      layer=structuredClone(layer);
      layer.params.layerText.textClickPoint={horizontal:50,vertical:50};
      ops.setLayers([doc.state.layers[0],layer],"Fixed",{activeIds:[l.id]});
    }
    const out=PS.newCanvas(width,height);
    const ctx=out.getContext("2d",{willReadFrequently:true});
    PS.paintDoc(doc,ctx);
    const data=ctx.getImageData(0,0,width,height).data;
    const layout=PS.layoutLayer(layer,doc);
    let sample="",left=width,right=0,top=height,bottom=0,mass=0;
    for(let i=0;i<width*height;i++){
      const c=data[i*4+channel];
      sample+=String.fromCharCode(c);
      if(c<249){left=Math.min(left,i%width);right=Math.max(right,i%width);top=Math.min(top,Math.floor(i/width));bottom=Math.max(bottom,Math.floor(i/width));}
      mass+=255-c;
    }
    return {box:[left,top,right,bottom],mass,used,attempted,anchor:layout.anchor,data:btoa(sample)};
  }finally{
    if(draw)TypeRDesktop.drawGlyphs=draw;
    ops.closeDoc(doc);
  }
}
function compare(left,right){
  const a=Buffer.from(left.data,"base64"),b=Buffer.from(right.data,"base64");
  let sum=0,pixels=0,max=0;
  for(let i=0;i<a.length;i++){
    const d=Math.abs(a[i]-b[i]);
    if(a[i]!==255||b[i]!==255)pixels++;
    sum+=d;max=Math.max(max,d);
  }
  const drift=(a,b)=>Math.max(...a.map((v,k)=>Math.abs(v-b[k])));
  return {mean:sum/pixels,max,pixels,box:drift(left.box,right.box),position:drift(left.anchor,right.anchor),ink:100*(right.mass/left.mass-1)};
}
module.exports={fonts,render,compare};
