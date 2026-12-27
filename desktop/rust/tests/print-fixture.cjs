"use strict";
async function render({name,size,width,height,lines,stroke=0,alt,unicode,colour}){
 const F=TypeRFonts;
 const PS=TypeRPhotoshop,{ops}=PS;
 const names=[name,...(alt?[alt]:[])];
 const doc=ops.newDocument({name:"Long",width,height,resolution:72,background:"#ffffff"});
 const draw=TypeRDesktop.drawGlyphs;
 let used=0,calls=0;
 try{
  await F.ready(names);
  const primary=F.get(name);
  if(!primary)return;
  const font=f=>({fontName:f.family,fontPostScriptName:f.postScriptName,fontStyleName:f.style});
  const base={...font(primary),size,autoLeading:false,leading:size*1.25,color:{red:0,green:0,blue:0},ligature:true};
  const source=unicode?["アイウエオです?!","ABCD何番ですか","ありがとう！","おすし 21..."]:["C'EST ÇA ?!","QUE FAIS-TU ICI ?","SANS DÉCONNER...","LE MYSTÈRE, OUI.","Ça va un peu mieux !"];
  const text=Array.from({length:lines},(_,i)=>source[i%source.length]).join("\r");
  const l=ops.newText(width/2,height/2,"?"+text.slice(1));ops.setTextStyle([l.id],base);
  if(stroke)ops.setTextStroke([l.id],{enabled:true,position:"outer",size:stroke,opacity:100,color:{r:175,g:175,b:175}});
  await document.fonts.ready;
  const layer=structuredClone(doc.state.layers.find(a=>a.id===l.id));
  const lt=layer.params.layerText;
  lt.textKey=text;
  if(alt){
   let at=0;
   lt.textStyleRange=text.split("\r").map((part,i)=>{
     const from=at;at+=part.length+1;
     return {from,to:at,textStyle:{...lt.textStyleRange[0].textStyle,...font(F.get(i%2?alt:name)),color:colour&&i%2?{red:221,green:17,blue:0}:{red:18,green:18,blue:18}}};
   });
  }
  if(draw)TypeRDesktop.drawGlyphs=(...args)=>{calls++;const r=draw(...args);if(r)used++;return r;};
  const start=performance.now();
  const out=PS.visualOf(layer,doc);
  PS.settleTexts?.();
  const elapsed=performance.now()-start;
  const c=PS.newCanvas(width,height),ctx=c.getContext("2d",{willReadFrequently:true});
  ctx.fillStyle="#fff";ctx.fillRect(0,0,width,height);
  const anchor=PS.layoutLayer(layer,doc).anchor;
  ctx.drawImage(out.canvas,Math.floor(width/2)+out.x-Math.round(anchor[0]),Math.round(size*1.5)+out.y-Math.round(anchor[1]));
  const data=ctx.getImageData(0,0,width,height).data;
  const layout=PS.layoutLayer(layer,doc);
  let sample="",left=width,right=0,top=height,bottom=0,mass=0;
  for(let i=0;i<width*height;i++){
    const c=colour?(data[i*4]+data[i*4+1]+data[i*4+2]+1)/3|0:data[i*4];
    sample+=String.fromCharCode(c);
    if(c<249){left=Math.min(left,i%width);right=Math.max(right,i%width);top=Math.min(top,Math.floor(i/width));bottom=Math.max(bottom,Math.floor(i/width));}
    mass+=255-c;
  }
  return {box:[left,top,right,bottom],mass,used,calls,elapsed,dims:[out.canvas.width,out.canvas.height],anchor:layout.anchor,data:btoa(sample)};
 }finally{
  if(draw)TypeRDesktop.drawGlyphs=draw;
  ops.closeDoc(doc);
 }
}
const tasks=[];
for(const name of ["WildjessNormal","CDXAmraam-Italic","ArialMT","Bangers-Regular","HiraginoSans-W3"]){
 for(const [i,[lines,size]]of [[1,24],[4,24],[14,24],[24,18],[6,42],[10,12],[32,24]].entries())tasks.push({name,lines,size,width:size*18,height:Math.round((lines+3)*1.25*size),stroke:i%2?1.5:0,unicode:name.startsWith("Hira")});
}
for(const [name,alt]of [["WildjessNormal","Bangers-Regular"],["WildjessNormal","ArialMT"],["WildjessNormal","WildjessItalic"],["ArialMT","CDXAmraam-Italic"]])
 for(const colour of [false,true])for(const lines of [2,6,16])tasks.push({name,alt,colour,lines,size:26,width:420,height:(lines+3)*34,stroke:1.75});
module.exports={render,tasks};
