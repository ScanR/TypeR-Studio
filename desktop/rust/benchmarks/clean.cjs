"use strict";
module.exports=async function clean(make){
  const PS=TypeRPhotoshop,{ops}=PS;
  const results={};
  for(const [name,kind,mode]of [["flat","white","letter"],["shaded","shade","click"],["box","white","box"]]){
    const {doc,options}=make({w:1800,h:2400,kind});
    try{
      const t=performance.now();
      const plan=ops.cleanBubble({...options[mode],tolerance:48,margin:4},true);
      if(!plan.ok)throw Error(name+" "+JSON.stringify(plan));
      const layer=doc.state.layers.find(l=>l.clean);
      const {canvas,x,y}=PS.visualOf(layer,doc);
      const ms=performance.now()-t;
      const image=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height);
      const bytes=new Blob([new Int32Array([canvas.width,canvas.height,x,y,plan.painted]),image.data]);
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await bytes.arrayBuffer())),v=>v.toString(16).padStart(2,"0")).join("");
      results[name]={ms,hash,painted:plan.painted};
    }finally{ops.closeDoc(doc);}
  }
  return results;
};
