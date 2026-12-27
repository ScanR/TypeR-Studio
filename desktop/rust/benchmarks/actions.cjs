"use strict";
// A chapter action that splits lettering into named layers and creates
// reusable patches. Include command dispatch, history and paint waits.
module.exports=async function actions(){
  const PS=TypeRPhotoshop,{ops}=PS,A=TypeRActions,M=TypeRATN.make;
  const items=[];
  for(let i=0;i<12;i++){
    items.push(M.makeLayer({name:"Panel "+i}),M.setLayer({opacity:43+i}),
      M.renameLayer({name:"Dialogue "+i}),M.hideLayer(),M.showLayer(),
      M.selectRect({left:10+i*13,top:21+i*7,right:87+i*19,bottom:112+i*7}),
      M.fill({color:{red:20+8*i,green:201-6*i,blue:5*i}}),M.deselect());
  }
  const action={name:"Panels",items};
  const bad=A.unplayable(action);
  if(bad)throw Error(bad.message);
  const pages=Array.from({length:3},(_,i)=>ops.newDocument({name:"Page"+i+".psd",width:540,height:610,resolution:72,background:"#ffffff"}));
  let played=0,steps=0,hash=0;
  const start=performance.now(),times=[];
  for(const doc of pages){
    const t=performance.now();
    const result=await A.playForBatch(action,doc);
    if(result.error)throw Error(result.error);
    times.push(performance.now()-t);
    played+=result.summary.played;
  }
  const ms=performance.now()-start;
  for(const doc of pages){
    if(doc.state.layers.length!==13)throw Error("Missing layers");
    steps+=doc.history.length-1;
    const c=PS.newCanvas(doc.width,doc.height).getContext("2d",{willReadFrequently:true});
    PS.paintDoc(doc,c);
    const bytes=c.getImageData(0,0,doc.width,doc.height).data;
    if(!bytes.some(v=>v!==255))throw Error("Missing colour patches");
    for(const layer of doc.state.layers.slice(1)){
      for(const value of layer.name)hash=(Math.imul(hash,33)+value.charCodeAt(0))>>>0;
      hash=(Math.imul(hash,33)+Math.round(layer.opacity*100))>>>0;
      const image=PS.visualOf(layer,doc);
      const ink=image.canvas.getContext("2d").getImageData(0,0,doc.width,doc.height).data;
      for(let i=3;i<ink.length;i+=4)hash=(Math.imul(hash,31)+ink[i])>>>0;
    }
  }
  return {ms,times,pages:pages.length,played,steps,hash:hash.toString(16)};
};
