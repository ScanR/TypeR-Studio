"use strict";
module.exports=async function hit(){
  const {ops,newId}=TypeRPhotoshop;
  const doc=ops.newDocument({name:"spread.psd",width:2400,height:3500,resolution:72,background:"#ffffff"});
  const sample=ops.newText(200,100,"T");
  const count=400;
  const lines=Array.from({length:count},(_,i)=>{
    const layer=structuredClone(sample);
    const lt=layer.params.layerText;
    layer.id=newId();
    lt.textClickPoint={horizontal:5+(i%10)*10,vertical:2+Math.floor(i/10)*2.46};
    lt.textKey=layer.name="T"+(i+1);
    if(i%27===4)layer.visible=false;
    if(i%43===6)layer.locked=true;
    return layer;
  });
  ops.setLayers([doc.state.layers[0],...lines],"Build",{activeIds:[lines[0].id]});
  await document.fonts.ready;
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const index=new Map(lines.map((layer,i)=>[layer.id,i+1]));
  const queries=64000,coords=new Float64Array(queries*2),got=new Uint16Array(queries);
  for(let i=0;i<queries;i++){
    const layer=lines[(i*71)%lines.length];
    const r=TypeRPhotoshop.frameOf(layer,doc);
    const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
    coords[i*2]=i%4?x:0;
    coords[i*2+1]=y;
  }
  const start=performance.now();
  for(let i=0;i<queries;i++){
    const l=ops.hitLayer(coords[i*2],coords[i*2+1]);
    got[i]=l?index.get(l.id):0;
  }
  const ms=performance.now()-start;
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",got)),x=>x.toString(16).padStart(2,"0")).join("");
  const found=got.filter(i=>i>0).length;
  if(found<queries/2||found>queries*.76)throw Error("Invalid layer hit sample");
  return {queries,found,ms,hash};
};
