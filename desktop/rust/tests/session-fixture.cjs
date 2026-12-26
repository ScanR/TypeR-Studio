"use strict";
// This workload is self-contained and runs on the original Electron
// build too. Keep rendering and verification outside of the flush timer.
function createSession({w=1800,h=2400,layers=4,steps=64}={}){
  const PS=TypeRPhotoshop,{ops}=PS;
  const pages=[];
  let seed=8466;
  function layer(k){
    const c=PS.newCanvas(w,h);
    const ctx=c.getContext("2d",{willReadFrequently:true}),img=ctx.createImageData(w,h);
    for(let y=0,d=0;y<h;y++)for(let x=0;x<w;x++,d+=4){
      let v,r,g,b;
      switch(k%4){
        case 0:
          v=(x+y)%11===0&&x%517>=17&&y%709>13?65:(y%47<6&&(x^y)%37>13?1:240);
          r=g=b=v;break;
        case 1:
          if(y%164>28||x%118>61)continue;
          r=(y>>>3)&255;g=50;b=(x>>>3)&255;break;
        case 2:
          r=(x>>>3)&255;g=(y>>>3)&255;b=(x^y)&255;break;
        default:
          seed=Math.imul(seed,1664525)+1013904223>>>0;
          r=g=b=(seed>>>26)+126;
      }
      img.data[d]=r;img.data[d+1]=g;img.data[d+2]=b;img.data[d+3]=255;
    }
    ctx.putImageData(img,0,0);
    return PS.newRaster("Ink "+k,{bitmap:c,left:0,top:0,visible:k<2});
  }
  for(let i=0;i<layers;i++)pages.push(layer(i));
  const doc=ops.addDoc({name:"Séquence 復元.psd",path:"new://folio",width:w,height:h,resolution:300,layers:pages});
  ops.newLayer("Retouche");
  const id=doc.state.layers.at(-1).id;
  for(let i=0;i<steps;i++){
    const color={red:66,green:61,blue:174};
    ops.beginStroke(id,{color,size:7,hardness:77,smoothing:0,opacity:.6});
    for(let j=0;j<20;j++)ops.extendStroke(7+j*3,11+(i*3+j%3)%200,{time:j*4});
    ops.endStroke();
  }
  const m=new Uint8Array(w*h);
  for(let y=2;y<h-5;y++)if(y%3)m.fill(1,y*w+8,(y+1)*w-7);
  const clipped=ops.maskSelection(m,w,h,0,0);
  ops.quietSelection(clipped,"Selection");
  return doc;
}

async function flushSession(){
  const PS=TypeRPhotoshop,{ops}=PS,session=TypeRSession,doc=PS.app.doc;
  async function commit(){
    const t=performance.now();
    if(session.isKept(doc))throw Error("Expected an unsaved change");
    session.flush();
    while(!session.isKept(doc)){
      if(performance.now()-t>60000)throw Error("Session not kept");
      await new Promise(resolve=>setTimeout(resolve,2));
    }
    return performance.now()-t;
  }
  const firstMs=await commit(),updates=[];
  for(let i=0;i<6;i++){
    ops.newLayer("Ink revision "+(i+1));
    updates.push(await commit());
  }
  return {firstMs,updates};
}

async function inspectSession(){
  const PS=TypeRPhotoshop,doc=PS.app.doc;
  if(!doc||!doc.name.startsWith("Séquence"))throw Error("Session missing");
  const hash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),v=>v.toString(16).padStart(2,"0")).join("");
  const names=[],hashes=[];
  let ink;
  for(const l of doc.state.layers){
    names.push(l.name);
    if(l.bitmap){
      const ctx=l.bitmap.getContext("2d");
      hashes.push(await hash(ctx.getImageData(0,0,l.bitmap.width,l.bitmap.height).data));
    }
    if(l.name==="Retouche")ink=l;
  }
  const strokes=ink.paint;
  const same=doc.history[doc.historyIndex-2].state.layers.find(l=>l.id===ink.id);
  return {names,hashes,steps:doc.historyIndex,length:doc.history.length,
    paint:strokes.length,first:strokes[0].points[0],last:strokes.at(-1).points.at(-1),
    shared:strokes[0]===same.paint[0],mask:await hash(doc.state.selection.mask.data),dirty:PS.isDirty(doc)};
}
module.exports={createSession,flushSession,inspectSession};
