"use strict";
// Replay a series of short strokes without a refresh-rate cap. Separate
// time spent dispatching strokes from time until all pixels can be read.
module.exports=function round(){
  const PS=TypeRPhotoshop,{ops}=PS;
  const w=1700,h=2400;
  const paint=(size,hardness,opacity,readEvery=false)=>{
    const doc=ops.newDocument({name:"Round",width:w,height:h,resolution:72});
    try{
      const layer=PS.newRaster("Ink");
      PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
      let time=0;
      const t=performance.now();
      for(let j=0;j<300;j++){
        const x=75+j*193%1427,y=82+j*371%2131;
        const color={red:185-j%100,green:j%105,blue:83};
        if(!ops.beginStroke(layer.id,{color,size,opacity,hardness}))throw Error("begin");
        for(let i=0;i<28;i++){
          ops.extendStroke(x+i*4,y+2*i+Math.cos(i*.136)*35,{time:time+=2});
        }
        ops.endStroke();
        if(readEvery)PS.visualOf(doc.state.layers.at(-1),doc).canvas.getContext("2d").getImageData(x-40,y-40,180,120);
      }
      const draw=performance.now();
      const last=doc.state.layers.at(-1);
      const data=PS.visualOf(last,doc).canvas.getContext("2d").getImageData(0,0,w,h).data;
      const done=performance.now();
      let mass=0;
      for(let i=3;i<data.length;i+=4)mass+=data[i];
      if(!mass||last.paint.length!==300)throw Error("incomplete strokes");
      return {ms:done-t,draw:draw-t,read:done-draw,mass};
    }finally{ops.closeDoc(doc);}
  };
  return {
    hard:paint(26,100,1),transparent:paint(47,100,.61),
    soft:paint(26,56,1),airbrush:paint(47,0,.61),samples:paint(32,100,1,true)
  };
};
