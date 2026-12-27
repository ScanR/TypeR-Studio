"use strict";
module.exports=async function spreads(payload){
  const source=Uint8Array.from(atob(payload),b=>b.charCodeAt(0));
  const file=new File([source],"Lettres.idml"),api=TypeRInDesign;
  await TypeRFonts.ready(["WildjessNormal","WildjessItalic","WildjessBold"]);
  await new Promise(requestAnimationFrame);
  const t=performance.now();
  const read=await api.read(file),model=performance.now();
  const {pages,missing}=await api.pages(read,null),end=performance.now();
  if(pages.length!==24||missing.length)throw Error("Incomplete chapter");
  const values=[];
  let spans=0;
  for(const p of pages){
    for(const l of p.layers){
      if(!l.params)continue;
      const text=l.params.layerText;
      const box=text.textShape[0].box;
      const ranges=text.textStyleRange.map(({from,to,textStyle:s})=>[
        from,to,s.fontPostScriptName,s.baselineDirection||"",s.fontCaps,s.color.red,s.color.green,s.color.blue,+s.size.toFixed(5)]);
      values.push([l.name,l.visible,l.idml.frame,text.textKey,text.textShape[0].orientation,
        +text.textClickPoint.horizontal.toFixed(5),+text.textClickPoint.vertical.toFixed(5),
        +box.width.toFixed(5),+box.height.toFixed(5),ranges]);
      spans+=ranges.length;
    }
  }
  if(values.length!==480||spans<2000)throw Error("Missing styled content");
  const input=new TextEncoder().encode(JSON.stringify(values));
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",input)),v=>v.toString(16).padStart(2,"0")).join("");
  return {ms:end-t,read:model-t,pages:end-model,layers:values.length,spans,hash};
};
