"use strict";
module.exports=async function(picture){
  const PS=TypeRPhotoshop,ops=PS.ops,w=1600,h=2100;
  const doc=ops.newDocument({name:"Retouch",width:w,height:h,resolution:72,background:"#fff"});
  const layer=ops.newLayer("Paint",undefined,{bitmap:picture(w,h,true)});
  const hash=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].map(x=>x.toString(16).padStart(2,"0")).join("");
  const out={};
  for(const tool of ["smudge","blur","sharpen","dodge","burn"]){
    await new Promise(requestAnimationFrame);
    const start=performance.now(),steps=[];
    if(!ops.beginStroke(layer.id,{size:278,hardness:58,retouch:{tool,strength:.74,range:"shadows"}}))throw Error(tool);
    for(let i=0;i<32;i++){
      const before=performance.now();
      ops.extendStroke(230+i*34,700+Math.sin(i*.25)*190);
      steps.push(performance.now()-before);
    }
    const done=performance.now();
    ops.endStroke();
    const end=performance.now();
    const surface=PS.visualOf(doc.state.layers.find(x=>x.id===layer.id),doc);
    const pixels=surface.canvas.getContext("2d").getImageData(0,0,w,h);
    out[tool]={ms:end-start,commitMs:end-done,p95:steps.sort((a,b)=>a-b)[30],hash:await hash(pixels.data)};
    ops.undo();
  }
  return out;
};
