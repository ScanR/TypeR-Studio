"use strict";
// Drag the real opacity control over small raster edits. Read each
// preview immediately, then compare the final crop to a full repaint.
module.exports=async function localLayers(){
  const PS=TypeRPhotoshop,{ops}=PS;
  const w=1187,h=1691;
  let seed=127;
  const paint=(x,y,n,m)=>{
    const ctx=PS.newCanvas(n,m).getContext("2d",{willReadFrequently:true});
    const p=ctx.createImageData(n,m),v=new Uint32Array(p.data.buffer);
    for(let i=0;i<v.length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      v[i]=seed;
    }
    ctx.putImageData(p,0,0);
    return {t:"image",canvas:ctx.canvas,x,y};
  };
  const doc=ops.newDocument({name:"Proof.psd",width:w,height:h,resolution:72,background:"#ffffff"});
  const white=doc.state.layers[0],ctx=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
  const result={};
  const frame=()=>new Promise(r=>requestAnimationFrame(r));
  const read=(x,y,width,height)=>ctx.getImageData(x,y,width,height).data;
  try{
    for(const [name,n,m,modes,total]of [
     ["caption",54,98,["color dodge","overlay","multiply","soft light"],85],
     ["speech",227,169,["normal","multiply","hue","soft light"],42],
     ["sfx",453,377,["hard light","color burn","saturation","screen"],28],
     ["panel",739,441,["luminosity","soft light","difference"],23],
     ["overlays",662,431,["normal","multiply","multiply"],32]
    ]) {
      const layers=[white,...modes.map((blend,i)=>({kind:"raster",id:PS.newId(),name:blend,opacity:.61-i*.07,blend,dx:0,dy:0,visible:true,bitmap:null,paint:[
        paint(133+i*7,256+i*11,n,m)
      ]}))];
      const id=layers.at(-1).id;
      ops.setLayers(layers,"Proof",{activeIds:[id]});
      PS.paintDoc(doc,ctx);
      await frame();await frame();
      const left=128,top=240,width=n+32,height=m+56;
      const rect={left,top,right:left+width,bottom:top+height};
      const start=performance.now();
      let ink=0;
      for(let j=0;j<total;j++){
        ops.setLayerProps(id,{opacity:((j*37%86)+1)/100},"Opacity Change","patch-"+name);
        PS.paintDoc(doc,ctx,{screen:true,rect});
        const data=read(left,top,width,height);
        for(let i=0;i<data.length;i+=512)ink+=data[i]+data[i+1]+data[i+2];
      }
      const elapsed=performance.now()-start;
      const data=read(0,0,w,h),proof=await crypto.subtle.digest("SHA-256",data);
      const digest=[...new Uint8Array(proof)].map(n=>n.toString(16).padStart(2,"0")).join("");
      PS.paintDoc(doc,ctx);
      const after=read(0,0,w,h);
      const where=after.findIndex((v,i)=>v!==data[i]);
      if(where>=0)throw Error([name,where,data[where],after[where]]);
      let energy=0;
      for(let j=0;j<data.length;j+=4){
        if(data[j+3]!==255)throw Error("Transparent background: "+name);
        energy+=data[j]+data[j+1]+data[j+2];
      }
      result[name]={ms:elapsed,ink,digest,energy,count:total};
    }
    return result;
  }finally{ops.closeDoc(doc);}
};
