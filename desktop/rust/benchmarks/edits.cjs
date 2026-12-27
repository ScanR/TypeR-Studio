"use strict";
// Repeated words, mixed styles, manual kerning and non-BMP characters.
// Run the original Find and Replace helper in both editors without a dialog.
module.exports=async function edits(){
  const PS=TypeRPhotoshop,src=await (await fetch("./studio-tools.js")).text();
  const a=src.indexOf("  function replaced("),b=src.indexOf("  async function replace()",a);
  if(a<0||b<=a)throw Error("Find and Replace helper moved");
  const replace=Function("PS",src.slice(a,b)+"\nreturn replaced;")(PS);
  const signature=style=>JSON.stringify(style);
  let hash=0,length=0,steps=0;
  const add=output=>{
    const seq=signature(output);
    for(let i=0;i<seq.length;i++)hash=(Math.imul(hash,33)+seq.charCodeAt(i))>>>0;
    steps++;
  };
  function sample(n){
    const textKey="Saku est ici. Pour ça, 先輩 dit « Oui ! » 🖋\r".repeat(n);
    const paragraphStyleRange=[],textStyleRange=[];
    for(let i=0;i<textKey.length;i+=34)paragraphStyleRange.push({from:i,to:Math.min(textKey.length,i+34),paragraphStyle:{alignment:i%3?"left":"right"}});
    for(let i=0;i<textKey.length;i+=19){
      const textStyle={size:i%2?34:27,fontPostScriptName:"WildjessNormal",color:{red:82,green:23,blue:159},autoKern:"optical"};
      if(i%3===0)textStyle.syntheticItalic=true;
      if(i%5===0)textStyle.kerning=-30;
      textStyleRange.push({from:i,to:Math.min(textKey.length,i+19),textStyle});
    }
    return {textKey,textStyleRange,paragraphStyleRange};
  }
  const input=sample(16),large=sample(62),after=input.textKey.slice(0,86)+"?!"+input.textKey.slice(92);
  const hits=[...large.textKey.matchAll(/Saku|Oui/gu)].map(m=>({start:m.index,end:m.index+m[0].length}));
  const layer={name:"Dialogue",params:{layerText:large}};
  const t=performance.now();
  const samples=[];
  for(let i=0;i<220;i++){
    const start=(i*17)%617;
    const value=i%2?input.textKey.slice(0,start)+"ñ"+input.textKey.slice(start+3):after;
    const ranges=PS.rangesAfterEdit(input,value,i%2?[start,start+3]:null);
    if(i%23===0)samples.push(ranges);
    length+=ranges.length;
  }
  const editing=performance.now()-t,v=performance.now();
  let placed;
  const repeats=12;
  for(let i=0;i<repeats;i++)placed=replace(layer,hits,"Lettrage");
  const replacing=performance.now()-v;
  for(const sample of samples)add(sample);
  add(placed.params.layerText);
  if(placed.params.layerText.textKey.includes("Saku"))throw Error("Missing replacement");
  return {editing,replacing,length,steps,repeats,count:hits.length,hash:hash.toString(16)};
};
