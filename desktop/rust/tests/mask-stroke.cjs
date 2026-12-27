"use strict";
module.exports=function maskStroke({target="mask",gray=0,opacity=1,size=19,hardness=100,step=0,clip=false,shade=0,restore=false,history=false,origin=0,repeat=1}){
  const PS=TypeRPhotoshop,{ops}=PS,w=437,h=337;
  const doc=ops.newDocument({name:"Mask",width:w,height:h,resolution:72});
  const base=PS.newRaster("Paint",{dx:origin,dy:-origin});
  PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(base),activeIds:[base.id]});
  const holder=()=>target==="quick"?{id:"quick:"+doc.id,kind:"quick",mask:doc.state.quickMask}:doc.state.layers.at(-1);
  const bytes=picture=>{
    const temp=PS.newCanvas(w,h),ctx=temp.getContext("2d");
    if(picture.defaultColor){ctx.fillStyle="#fff";ctx.fillRect(0,0,w,h);}
    if(picture.canvas)ctx.drawImage(picture.canvas,picture.left,picture.top);
    const d=ctx.getImageData(0,0,w,h).data;
    const out=new Uint8Array(w*h);
    for(let i=0;i<out.length;i++)out[i]=d[i*4];
    return out;
  };
  const mask=subject=>bytes(ops.masksForFile(subject,doc).mask);
  const first=(x,y)=>x.findIndex((v,i)=>y[i]!==v);
  const asString=u=>{
    let s="";
    for(let i=0;i<u.length;i+=16384)s+=String.fromCharCode(...u.subarray(i,i+16384));
    return btoa(s);
  };
  const path=[];
  if(target==="quick")ops.toggleQuickMask();else ops.addMask(gray&&opacity===1?"hideAll":"revealAll",[base.id]);
  if(clip){
    const arr=new Uint8Array(w*h);
    for(let j=0;j<h;j++)arr.fill(1,j*w+65+(j%15),j*w+w-41);
    const sel=ops.maskSelection(arr,w,h,0,0);
    if(shade){
      const m=sel.mask;
      m.alpha=Uint8Array.from(m.data,(b,i)=>b&&((Math.floor(i/m.width)*17+i*31)&255));
    }
    ops.quietSelection(sel,"Fence");
  }
  let handled=true;
  const initial=mask(holder());
  try{
    for(let k=0;k<repeat;k++){
      if(!ops.beginStroke(base.id,{gray:k%2?255-gray:gray,target,size,opacity,hardness}))throw Error("begin");
      handled&&=!!doc.liveStroke.round;
      if(restore&&doc.liveStroke.op.clip?.canvas){
        const {canvas}=doc.liveStroke.op.clip;
        const clone=PS.newCanvas(canvas.width,canvas.height);
        clone.getContext("2d").drawImage(canvas,0,0);
        doc.liveStroke.op.clip.canvas=clone;
      }
      for(let i=0;i<59;i++){
        const x=215+Math.sin(.21*i)*200+k*2.15,y=156+Math.cos(.17*i)*130;
        ops.extendStroke(x,y,{time:i*3});
        if(step&&i%step===0){
           const v=ops.maskPixels(holder(),"mask");
           path.push(v.reduce((a,b)=>a+b,0));
        }
      }
      ops.endStroke();
    }
    const last=holder(),out=mask(last);
    let redo=true,replay=true,exit=true;
    if(history){
      const copy=PS.newRaster("Rebuilt",{...last,id:PS.newId()});
      if(restore)copy.mask={...copy.mask,paint:copy.mask.paint.map(op=>{
        if(!op.clip?.canvas)return op;
        const {canvas}=op.clip;
        const clone=PS.newCanvas(canvas.width,canvas.height);
        clone.getContext("2d").drawImage(canvas,0,0);
        return {...op,clip:{...op.clip,canvas:clone}};
      })};
      const next=mask(copy);
      replay=first(out,next)===-1;
      for(let i=0;i<repeat;i++)ops.undo();
      if(first(initial,mask(holder()))>=0)throw Error("undo changed");
      for(let i=0;i<repeat;i++)ops.redo();
      const again=mask(holder());
      redo=first(out,again)===-1;
      if(target==="quick"){
        ops.toggleQuickMask();
        const sel=doc.state.selection;
        if(!sel)exit=out.every(v=>v>127);
        else if(sel.mask){
          const m=sel.mask,l=sel.bounds.left,t=sel.bounds.top;
          for(let i=0;i<w*h;i++){
            const x=i%w-l,y=Math.floor(i/w)-t;
            const on=x>=0&&y>=0&&x<m.width&&y<m.height&&!!m.data[y*m.width+x];
            if(on!==(out[i]>127)){exit=false;break;}
          }
        }
      }
    }
    return {image:asString(out),path,handled,replay,redo,exit};
  }finally{ops.closeDoc(doc);}
};
module.exports.cases=["mask","quick"].flatMap(target=>[0,64,200,255].flatMap(gray=>
  [1,.51].flatMap(opacity=>[0,1,2].flatMap(mode=>[100,49].map(hardness=>
  ({target,gray,opacity,hardness,clip:mode!==0,shade:mode===2,size:hardness===100?21.5:38,origin:mode===2?-24:8}))))));
