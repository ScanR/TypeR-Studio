"use strict";
function renderBrush(cfg) {
  const {size=19,opacity=1,hardness=100,gray=25,clip,erase,kind="wave",fixed=false,layerOrigin=false,lock=false,ground=false,history=false,coalesce}=cfg;
  const PS=TypeRPhotoshop,{ops}=PS,w=376,h=283,doc=ops.newDocument({name:"Brush",width:w,height:h,resolution:72});
  const engine=window.TypeRDesktop;
  const result={};
  if(coalesce!==undefined&&engine)engine.coalesceDabs=coalesce;
  function paint(){
    const base=ground||erase||lock;
    const c=PS.newCanvas(w,h),ctx=c.getContext("2d");
    if(base){
      const image=ctx.createImageData(w,h);
      const px=new Uint32Array(image.data.buffer);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const a=ground==="mixed"?((x+y*5)*13)&255:255;
        const v=ground==="mixed"?(x+y*17)&255:255;
        px[y*w+x]=v|(v<<8)|(v<<16)|(a<<24);
      }
      ctx.putImageData(image,0,0);
    }
    const layer=PS.newRaster("Ink",{...(base?{bitmap:c}:{}),dx:layerOrigin?-79:0,dy:layerOrigin?42:0});
    PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
    if(lock)ops.lockLayers?.([layer.id],"transparency",true);
    if(clip==="rect")ops.rectangle(70,87,291,186);
    if(clip==="fence"){
      const a=new Uint8Array(w*h);
      for(let y=0;y<h;y++)a.fill(1,y*w+48+y%67,y*w+w-51-y%42);
      ops.quietSelection(ops.maskSelection(a,w,h,0,0),"Fence");
    }
    const path=[];
    if(kind==="wave"){
      for(let i=0;i<36;i++)path.push([13.5+9.9*i,143.5+59.37*Math.sin(i*.27)]);
    }else if(kind==="loop"){
      for(let i=0;i<117;i++)path.push([186.4+119*Math.cos(i*.19),134+94*Math.sin(i*.13)]);
    }else if(kind==="line")path.push([17.1,69.3],[356.8,218.9]);
    else if(kind==="step")path.push([67.93,19],[69.93,143],[62.19,261],[173.7,51],[269.31,50],[272.57,233]);
    else if(kind==="edge")path.push([-64.1,55.6],[7.2,60.7],[95.7,237.8],[242,-13.93],[398.9,222.36]);
    else if(kind==="dot")path.push([177.68,125.19]);
    else if(kind==="straight")path.push([31,127],[358,127]);
    else if(kind==="flat")path.push([31.5,127.5],[358.5,127.5]);
    else if(kind==="vertical")path.push([185.5,23.5],[185.5,253.5]);
    else throw Error(kind);
    const color=cfg.color?{red:185,green:225,blue:83}:{red:gray,green:gray,blue:gray};
    const shot=l=>{
      const v=PS.visualOf(l,doc);
      if(!v?.canvas)throw Error("missing canvas");
      return v.canvas.getContext("2d").getImageData(-v.x,-v.y,w,h).data;
    };
    if(!ops.beginStroke(layer.id,{color,size,opacity,hardness,erase:!!erase}))throw Error("cannot start");
    const start=performance.now();
    let i=0;
    for(const [x,y]of path)ops.extendStroke(fixed?Math.round(x):x,fixed?Math.round(y):y,{time:i++*3});
    ops.endStroke();
    result.time=performance.now()-start;
    const changed=doc.state.layers.at(-1),pixels=shot(changed);
    if(history){
      const other=PS.newRaster("Replayed",{...changed,id:PS.newId()});
      const replay=shot(other);
      result.replayed=pixels.every((v,i)=>v===replay[i]);
      ops.undo();ops.redo();
      const last=shot(doc.state.layers.at(-1));
      result.redone=pixels.every((v,i)=>v===last[i]);
    }
    return pixels;
  }
  try{
    const pixels=paint();
    let out="";
    for(let i=0;i<pixels.length;i+=32768)out+=String.fromCharCode(...pixels.subarray(i,i+32768));
    result.image=btoa(out);
    return result;
  }finally{ops.closeDoc(doc);}
}
module.exports=renderBrush;
