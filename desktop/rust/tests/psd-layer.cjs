"use strict";
const psd=require("../../../web/vendor/ag-psd.js");
psd.initializeCanvas(()=>{throw Error("unexpected canvas");},(width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4)}));

function fixture({big=false,gradient=false,n=72}={}){
 const width=647,height=837;
 const size=value=>({units:"Pixels",value});
 const stroke=(k,enabled=true)=>({enabled,position:["outside","center","inside"][k%3],
   fillType:"color",opacity:.78,blendMode:"normal",size:size(2+k),color:{r:72,g:0,b:49}});
 const effects=i=>{
   if(i%4===0)return;
   const layers=[stroke(i%4)];
   if(i%4>1)layers.push(stroke(6));
   if(i%4>2)layers.push(stroke(9,false));
   if(gradient)layers[0]={...layers[0],fillType:"gradient",gradient:{
       type:"solid",name:"Couleur",style:"linear",angle:97,scale:1,
       colorStops:[{location:0,color:{r:248,g:43,b:5},midpoint:.5},{location:1,color:{r:15,g:0,b:247},midpoint:.5}],
       opacityStops:[{location:0,opacity:.8,midpoint:.5},{location:1,opacity:1,midpoint:.5}]
   }};
   return {stroke:layers};
 };
 const style=i=>({
   font:{name:["WildjessNormal","ArialMT","Bangers-Regular","WildjessItalic","KozMinPr6N-Regular","⠁(Ta)\\."][i%6]},
   fontSize:24.63+i%9,ligatures:i%3===0,kerning:i%5?-20:0,language:i%11,
   fontCaps:i%3,fauxBold:i%2!==0,fauxItalic:i%3===0,autoKerning:i%3===0,
   tracking:i*11-42,baselineShift:i/15,underline:i%2===0,baselineDirection:i%3+1,
   fillColor:i%5?{r:i%230,g:20,b:185}:{k:104},horizontalScale:1.75,verticalScale:.8
 });
 const text=i=>{
    const value=["Bonjour là-haut.","Hello ( \\ )\n再见!","かすれた声","¡Hola! ¿Quién está ahí?","שלום\nمرحبا","กุ้งและปลา!","A🍬 B\u0301\nD…?","\n\n","", "مَعًا..."][i%10];
    const t={text:value,index:i,orientation:(i%4<2?"vertical":"horizontal"),
      antiAlias:["sharp","smooth","crisp","strong","none"][i%5],
      transform:[.8,.4,-.14,.91,i*3+.25,2*i+.125],style:style(i),
      shapeType:i%3?"box":"point",boxBounds:[-4.825,5.25,140.5,85],
      paragraphStyle:{justification:["left","center","right","justify-left","justify-all"][i%5],
        hanging:true,startIndent:2.5,endIndent:-.75,spaceBefore:3.75,spaceAfter:1.125,
        firstLineIndent:4.25,preHyphen:3,postHyphen:2,zone:25,hyphenatedWordSize:8,autoLeading:1.25,autoHyphenate:true}};
    if(i%4&&value.length>=4)t.styleRuns=[
        {length:2,style:style(i+3)}, {length:value.length-2,style:{...style(i+4),strikethrough:true,strokeFlag:true,outlineWidth:3.25}}];
    if(i%4===1&&value.includes("\n")){
      const first=value.indexOf("\n")+1;
      t.paragraphStyleRuns=[{length:first,style:{startIndent:20}},{length:value.length-first,style:{startIndent:10}}];
    }
    return t;
 };
 const leaf=i=>({name:"Lettre "+i+" 影",text:text(i),hidden:i%5===1,effects:effects(i),top:7,left:3});
 const groups=[];
 for(let i=0;i<n;i+=6){
   const part=Array.from({length:Math.min(6,n-i)},(_,k)=>leaf(i+k));
   groups.push({name:"Voix "+i,opened:false,hidden:i%12===0,children:[{name:"fond"},...part.slice(0,3),
       {name:"Détail "+i,opened:true,children:part.slice(3)}]});
 }
 const doc={width,height,children:groups,imageResources:{resolutionInfo:{
   horizontalResolution:299.75,horizontalResolutionUnit:"PPI",widthUnit:"Inches",
   verticalResolution:300,verticalResolutionUnit:"PPI",heightUnit:"Inches"}}};
 return Buffer.from(psd.writePsd(doc,{psb:big,generateThumbnail:false,noBackground:true}));
}
module.exports={fixture};
