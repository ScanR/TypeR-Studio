"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Coalescing translucent brush segments never changes the preview",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const run=async opts=>{
    const PS=TypeRPhotoshop,{ops}=PS,w=554,h=343;
    const delayed=TypeRDesktop.coalesceDabs;
    function draw(defer){
      TypeRDesktop.coalesceDabs=defer&&delayed;
      const doc=ops.newDocument({name:"Fade",width:w,height:h,resolution:72});
      const c=PS.newCanvas(w,h),ctx=c.getContext("2d");
      const image=ctx.createImageData(w,h);
      if(!opts.blank){
        for(let i=0;i<image.data.length;i+=4){
          const j=i>>2;
          image.data[i]=j%233;image.data[i+1]=47;image.data[i+2]=73;image.data[i+3]=j%256;
        }
        ctx.putImageData(image,0,0);
      }
      const layer=PS.newRaster("Test",opts.blank?{}:{bitmap:c,dx:-5,dy:3});
      PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
      if(opts.clip==="rect")ops.rectangle(134,100,480,315);
      if(opts.clip==="mask"){
        const m=new Uint8Array(w*h);
        for(let y=0;y<h;y++)m.fill(1,y*w+9+y%49,y*w+w-31);
        ops.quietSelection(ops.maskSelection(m,w,h,0,0),"Mask");
      }
      const frames=[];
      const shot=()=>{
        const view=PS.visualOf(doc.state.layers.at(-1),doc);
        const {canvas}=view;
        const out=canvas.getContext("2d");
        frames.push(new Uint32Array(out.getImageData(-view.x,-view.y,w,h).data.buffer));
      };
      for(let j=0;j<3;j++){
        if(!ops.beginStroke(layer.id,{color:{red:185-j,green:225,blue:83},size:29,opacity:opts.alpha,
          hardness:opts.hardness,erase:j===1}))throw Error("Stroke failed");
        for(let i=0;i<71;i++){
          const x=246.47+Math.sin(i*.115)*276+i*.55;
          const y=246+Math.cos(i*.083)*86+.5*j;
          ops.extendStroke(x,y,{time:i*3});
          if(opts.step&&i%opts.step===0)shot();
        }
        ops.endStroke();shot();
      }
      if(defer){
        const layer=doc.state.layers.at(-1);
        const copy=PS.newRaster("Replayed",{...layer,id:PS.newId()});
        const other=PS.visualOf(copy,doc);
        const rebuilt=new Uint32Array(other.canvas.getContext("2d").getImageData(-other.x,-other.y,w,h).data.buffer);
        const at=frames.at(-1).findIndex((v,i)=>v!==rebuilt[i]);
        if(at>=0)throw Error("Replayed pixel "+at+" "+JSON.stringify([frames.at(-1)[at],rebuilt[at]]));
      }
      ops.closeDoc(doc);
      return frames;
    }
    try{
      const a=draw(false),b=draw(true);
      for(let j=0;j<a.length;j++){
        const i=a[j].findIndex((v,k)=>v!==b[j][k]);
        if(i!==-1)throw Error("Frame "+j+", pixel "+i+": "+JSON.stringify([a[j][i],b[j][i]]));
      }
      return a.length;
    }finally{TypeRDesktop.coalesceDabs=delayed;}
  };
  for(const [alpha,hardness,step]of [[.17,100,0],[.61,64,13],[.93,100,10],[.52,17,0]]){
    for(const blank of [true,false])for(const clip of [null,"rect","mask"]){
      const params={alpha,hardness,step,blank,clip};
      await t.test(JSON.stringify(params),async()=>assert.ok(await app.evaluate(run,params)>=3));
    }
  }
  assert.deepEqual(app.problems,[]);
});
