"use strict";
// Start each stroke synchronously to isolate the history cost from display
// cadence. A jump past the 24 recent undo tiles forces checkpoint replay.
module.exports=async function sparseInk(){
  const PS=TypeRPhotoshop,{ops}=PS,w=2400,h=3500;
  const doc=ops.newDocument({name:"Notes",width:w,height:h,resolution:72,background:"#ffffff"});
  const layer=PS.newRaster("Ink");
  PS.commitEdit(doc,"Draw",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
  TypeRApp.setTool("brush");
  const frame=()=>new Promise(requestAnimationFrame);
  await frame();await frame();
  const locate=()=>PS.visualOf(doc.state.layers.at(-1),doc).canvas.getContext("2d");
  const capture=ctx=>ctx.getImageData(0,0,w,h).data;
  try{
    const points=[[24,15],[w-36,h-25],[27,h-65],[w-86,29],[1020,2040]];
    const count=232;
    const start=performance.now();
    const marks=[];
    for(let i=0;i<count;i++){
      const [x,y]=points[i%points.length];
      const begin=performance.now();
      if(!ops.beginStroke(layer.id,{color:{red:185-i%115,green:i*7%256,blue:83},size:29,opacity:i%2?.42:1,hardness:100,erase:i%9===3}))throw Error("Stroke failed");
      ops.extendStroke(x+i%21,y+i%9);
      ops.extendStroke(x+38-i%7,y+49-i%41);
      ops.endStroke();
      marks.push(performance.now()-begin);
    }
    const after=performance.now();
    const final=doc.historyIndex;
    const latest=capture(locate());
    const rewind=performance.now();
    ops.stepDoc(doc,final-40);
    // Include a read of the same patch on both paths to wait for paint.
    const sample=()=>locate().getImageData(0,0,120,112).data;
    const test=sample();
    const undo=performance.now();
    if(!test.some(Boolean)||doc.state.layers.at(-1).paint.length!==count-40)throw Error("Undo did not restore the page");
    const redo=performance.now();
    ops.stepDoc(doc,final);
    const again=sample();
    const end=performance.now();
    if(!again.some(Boolean))throw Error("Missing redone strokes");
    const check=capture(locate());
    const diff=latest.findIndex((v,i)=>v!==check[i]);
    let changed=0,peak=0,mass=0;
    for(let i=0;i<check.length;i+=4){
      const alpha=latest[i+3];
      if(check[i+3]!==alpha)throw Error("Redo changed stroke opacity");
      mass+=alpha;
      for(let j=i;j<i+3;j++){
        const delta=Math.abs(Math.round(latest[j]*alpha/255)-Math.round(check[j]*alpha/255));
        if(delta){changed++;peak=Math.max(peak,delta);}
      }
    }
    if(!mass||peak>1||doc.state.layers.at(-1).paint.length!==count)throw Error("Redo changed the drawing");
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",check)),v=>v.toString(16).padStart(2,"0")).join("");
    return {ms:after-start,maxMs:Math.max(...marks),undoMs:undo-rewind,redoMs:end-redo,
      changed,firstDifference:diff,peak,mass,hash};
  }finally{ops.closeDoc(doc);}
}
