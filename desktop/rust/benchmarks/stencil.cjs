"use strict";
module.exports=async function stencil(make){
  const PS=TypeRPhotoshop,ops=PS.ops,w=1800,h=2400;
  const doc=ops.newDocument({name:"Mask",width:w,height:h,resolution:72,background:"#ffffff"});
  const main=make({w,h}),seed=ops.maskSelection(main,w,h,-37,111),other=ops.maskSelection(main,w,h,34,-93);
  const rows=[],times={};
  try{
    for(const mode of ["add","subtract","intersect","invert"]){
      ops.quietSelection(seed,"Mask");
      await new Promise(requestAnimationFrame);
      const t=performance.now();
      if(mode==="invert")ops.invert();else ops.userSelection(other,"Mask",mode);
      const s=doc.state.selection;
      const full=ops.selectionFullMask(s,doc);
      times[mode]=performance.now()-t;
      if(!full||!s.rings.length)throw Error("Lost selection");
      rows.push([...new Uint8Array(await crypto.subtle.digest("SHA-256",full))],s.bounds.left,s.bounds.top,s.rings);
    }
    const hash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(rows))))].map(v=>v.toString(16).padStart(2,"0")).join("");
    return {...times,ms:Object.values(times).reduce((a,b)=>a+b),hash};
  }finally{ops.closeDoc(doc);}
};
