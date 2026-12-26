"use strict";
module.exports=async function range(make){
  const cases=[
    ["lab",{omit:2}],["local",{local:303,points:41,fuzz:128}],
    ["skin",{mode:"skin",fuzz:70}],["cyan",{mode:"cyans"}],["tones",{mode:"midtones",fuzz:55}]
  ];
  const out={};
  for(const [name,opts]of cases){
    const {settings,source}=make({w:1600,h:2100,kind:"comic",...opts});
    const t=performance.now();
    const cover=TypeRPhotoshop.ops.colorRangePreview(source,settings);
    const ms=performance.now()-t;
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",cover)),v=>v.toString(16).padStart(2,"0")).join("");
    out[name]={ms,hash};
  }
  return out;
};
