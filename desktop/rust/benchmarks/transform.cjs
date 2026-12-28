"use strict";
module.exports=async function transform(drag=false){
  const PS=TypeRPhotoshop,ops=PS.ops,out={};
  const turn=.182;
  for(const [name,w,h,matrix,alpha]of [
    ["quarterTurn",1800,2400,[0,1,-1,0,2400,0]],
    ["inset",1800,2400,[.64,.15,-.15,.64,13,-1]],
    ["rotate",1300,1840,[Math.cos(turn),Math.sin(turn),-Math.sin(turn),Math.cos(turn),0,0],true],
    ["zoom",907,1329,[1.3,-.55,.55,1.3,15.2,33.9],true]]){
    const bitmap=drag&&PS.pixelCanvas?PS.pixelCanvas(w,h):PS.newCanvas(w,h),ctx=bitmap.getContext("2d"),pic=ctx.createImageData(w,h);
    const input=new Uint32Array(pic.data.buffer);
    let seed=97657;
    for(let i=0;i<input.length;i++){
      const v=seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      input[i]=alpha?v:(v&255)*65793|0xff000000;
    }
    input[0]=input[input.length-1]=0xff666666;
    ctx.putImageData(pic,0,0);
    const layer={id:71234,kind:"raster",name:"base",visible:true,opacity:1,blend:"normal",isBackground:false,
      bitmap,dx:0,dy:0,left:0,top:0};
    const doc=ops.addDoc({name:"angle.png",path:"new://transform-"+name,width:w,height:h,resolution:72,layers:[layer]});
    await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,650)));
    try{
      const stats={};
      if(drag){
        const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
        const surface=PS.newCanvas(w,h),view=surface.getContext("2d");
        PS.paintDoc(doc,view);
        await frame();
        const t=performance.now();
        const part=ops.pixelBox(layer,doc);
        stats.boxMs=performance.now()-t;
        if(!part||part.left!==0||part.top!==0||part.right!==w||part.bottom!==h)throw Error("Transform bounds "+name);
        const ticks=[],costs=[];
        let at=performance.now();
        for(let i=0;i<20;i++){
          const phase=i/19,copy=matrix.map((n,k)=>n*phase+((k===0||k===3)?1-phase:0));
          const rect=ops.setLiveTransform([layer.id],copy);
          PS.paintDoc(doc,view,{screen:true,rect});
          costs.push(performance.now()-at);
          await frame();
          const now=performance.now();
          ticks.push(now-at);
          at=now;
        }
        stats.dragMs=at-t;
        stats.paintMs=costs.reduce((sum,c)=>sum+c,0);
        const rows=ticks.slice().sort((a,b)=>a-b);
        stats.frameMs=rows[9];
        stats.p95Ms=rows[18];
        stats.slow=ticks.filter(d=>d>25).length;
        ops.setLiveTransform(null);
        surface.width=0;
      }
      const start=performance.now();
      ops.transformLayers([layer.id],matrix,"Free Transform");
      const submitted=performance.now();
      const placed=doc.state.layers[0],image=placed.bitmap;
      const data=image.getContext("2d").getImageData(0,0,image.width,image.height).data;
      const done=performance.now();
      let ink=0;
      for(let i=0;i<data.length;i+=4)ink+=(255-data[i])*data[i+3];
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),v=>v.toString(16).padStart(2,"0")).join("");
      out[name]={...stats,ms:done-start,submitMs:submitted-start,box:[placed.left,placed.top,image.width,image.height],ink,hash};
    }finally{ops.closeDoc(doc);}
  }
  return out;
};
