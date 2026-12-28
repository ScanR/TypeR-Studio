"use strict";
// One uninterrupted brush stroke with a preview after six samples.
// Reading four small patches catches missing intermediate frames. Hash
// the full page only after timing the final, readable pixels.
module.exports=async function liveInk(){
  const PS=TypeRPhotoshop,{ops}=PS,w=1800,h=2400;
  const digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),n=>n.toString(16).padStart(2,"0")).join("");
  const out={};
  for(const [name,size,hardness,curve]of [["hard",78,100,false],["cross",78,100,true],["soft",78,31,true],["natural",43,40,false],["scribble",14,90,true]]){
    const doc=ops.newDocument({name:"Round",width:w,height:h,resolution:72});
    try{
      const layer=PS.newRaster("Ink");
      PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
      const color={red:185,green:74,blue:83},opacity=.54;
      const start=performance.now(),checks=[],slices=[],n=2400;
      if(!ops.beginStroke(layer.id,{color,size,opacity,hardness}))throw Error("begin");
      for(let i=0;i<n;i++){
        const x=curve?800+177*Math.sin(i*.05):200+i*.52;
        const y=curve?1070+157*Math.sin(i*.039):190+i*.72+93*Math.cos(i*.04);
        ops.extendStroke(x,y,{pressure:.72,tilt:.1,time:8+2*i,more:i%6!==5});
        if(i%6===5){
          const art=PS.visualOf(doc.state.layers.at(-1),doc);
          if(i%600===599){checks.push(art.canvas.getContext("2d").getImageData(x-8-art.x,y-8-art.y,16,16));slices.push(performance.now()-start);}
        }
      }
      ops.endStroke();
      const last=doc.state.layers.at(-1),data=PS.visualOf(last,doc).canvas.getContext("2d").getImageData(0,0,w,h).data;
      const ms=performance.now()-start;let mass=0;
      for(let i=3;i<data.length;i+=4)mass+=data[i];
      if(!mass||last.paint.length!==1||last.paint[0].points.length!==n)throw Error("Lost stroke");
      if(checks.some(check=>!check.data.some((v,i)=>i%4===3&&v)))throw Error("Missing stroke preview");
      out[name]={ms,firstMs:slices[0],lastMs:slices[3]-slices[2],mass,hash:await digest(data),
        previews:await digest(Uint8Array.from(checks.flatMap(c=>Array.from(c.data))))};
    }finally{ops.closeDoc(doc);}
  }
  return out;
}
