"use strict";
// Update from Script, including bold type, paragraph alignment and
// manual breaks. Use exactly the editor functions of each application.
module.exports=async function revisions(){
  const PS=TypeRPhotoshop;
  const source=async (name,first,last)=>{
    const src=await(await fetch("./"+name+".js")).text();
    const a=src.indexOf(first),b=src.indexOf(last,a);
    if(a<0||b<=a)throw Error("Correction helper missing in "+name);
    return src.slice(a,b);
  };
  const replaced=await source("studio-tools","  function replaced(","  async function replace()");
  const revised=await source("lettering","  function revised(","  function corrected(");
  const revise=Function("PS","textOf",replaced+"\nconst host={replaced,withText:typeof withText==='function'?withText:null};\n"+
    revised+"\nreturn revised;")(PS,l=>l.params.layerText.textKey);
  const docs=[];
  for(let i=0;i<960;i++){
    const textKey="Quand tu verras\rcette lettre,\rça fera déjà "+i+" jours.\rTu rentreras enfin.";
    const after=i%8?"Quand tu liras cette lettre, ça fera bientôt "+(i+1)+" mois. Tu rentreras enfin.":
      "Quand tu liras ces lignes,\rje serai déjà loin.";
    const ranges=[0,3,7,10,15,23,36,49,56,textKey.length];
    const lt={textKey,textStyleRange:ranges.slice(1).map((to,i)=>({
      from:ranges[i],to,textStyle:{fontPostScriptName:"ArialMT",size:21,syntheticBold:i%3===0,syntheticItalic:i%3===1}
    })),paragraphStyleRange:[{from:0,to:15,paragraphStyle:{alignment:"left"}},
        {from:15,to:textKey.length,paragraphStyle:{alignment:"center"}}]};
    docs.push([{params:{layerText:lt}},after]);
  }
  const doc={resolution:72},box={width:400,height:800};
  const start=performance.now();
  const results=docs.map(([l,after])=>revise(l,doc,after,box));
  const ms=performance.now()-start;
  const str=JSON.stringify(results);
  let hash=0;
  for(let i=0;i<str.length;i++)hash=(Math.imul(hash,113)+str.charCodeAt(i))>>>0;
  return {ms,count:docs.length,bytes:str.length,hash:hash.toString(16)};
};
