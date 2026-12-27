"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict"),test=require("node:test");
test("Feathered selections fade into transparency outside the canvas",{skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(()=>{
    const PS=TypeRPhotoshop;
    window.checkFeather=(w,h,sigma)=>{
      const ctx=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
      const data=ctx.createImageData(w,h);
      const n=w*h;
      for(let i=0;i<n;i++)data.data[4*i+3]=i<n/3?255:(i*137+(i*29%31)*67)&255;
      ctx.putImageData(data,0,0);
      const out=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
      if(!TypeRDesktop.featherAlpha(ctx.canvas,out,w,h,sigma))throw Error("Native feather unavailable");
      const rgba=out.getImageData(0,0,w,h).data;
      const a=Uint8Array.from({length:n},(_,i)=>data.data[i*4+3]);
      const radius=Math.ceil(3*sigma);
      const weights=Array.from({length:2*radius+1},(_,i)=>Math.exp(-((i-radius)**2)/(2*sigma**2)));
      const total=weights.reduce((x,y)=>x+y);
      const pass=(input,width,height,horizontal)=>{
        const output=new Uint8Array(input.length);
        for(let y=0;y<height;y++)for(let x=0;x<width;x++){
          let sum=0;
          for(let offset=-radius;offset<=radius;offset++){
            const i=x+(horizontal?offset:0),j=y+(horizontal?0:offset);
            if(i>=0&&i<width&&j>=0&&j<height)sum+=input[j*width+i]*weights[radius+offset];
          }
          output[y*width+x]=Math.round(sum/total);
        }
        return output;
      };
      const expected=pass(pass(a,w,h,true),w,h,false);
      let max=0;
      for(let i=0;i<n;i++)max=Math.max(max,Math.abs(expected[i]-rgba[4*i+3]));
      if(max>1)throw Error("Feather differs by "+max);
      return max;
    };
  });
  for(const [w,h]of [[1,94],[113,1],[147,174],[513,63]])for(const sigma of [.12,.45,.6,1,1.9,3.8,4]){
    await t.test(w+"×"+h+" at "+sigma+" px",()=>app.evaluate(args=>checkFeather(...args),[w,h,sigma]));
  }
  await t.test("the Pen softens a path across a page edge, undo and redo keep the same mask",async()=>{
    const result=await app.evaluate(()=>{
      const PS=TypeRPhotoshop,{ops}=PS,w=615,h=230;
      const doc=ops.newDocument({name:"Selection.psd",width:w,height:h,resolution:72,background:"#fff"});
      const knots=[[0,0],[437,0],[437,208],[0,208]].map(p=>({points:[...p,...p,...p]}));
      ops.setWorkPath({paths:[{knots,operation:"combine",open:false}]});
      let called=0;
      const native=TypeRDesktop.featherAlpha;
      TypeRDesktop.featherAlpha=(...args)=>{
        const r=native(...args);if(r)called++;
        return r;
      };
      if(!ops.selectPath("replace",{antiAlias:false,feather:1}))throw Error("Selection failed");
      const selection=doc.state.selection,alpha=selection.mask.alpha;
      ops.undo();
      const undone=!doc.state.selection;
      ops.redo();
      const soft=doc.state.selection.mask.alpha;
      TypeRDesktop.featherAlpha=native;
      return {called,undone,same:soft.length===alpha.length&&soft.every((v,i)=>v===alpha[i]),
        edge:alpha[14],inside:alpha[13*selection.mask.width+7]};
    });
    assert.ok(result.called>0&&result.undone&&result.same,JSON.stringify(result));
    assert.ok(Math.abs(result.edge-179)<=1,JSON.stringify(result));
    assert.equal(result.inside,255);
  });
  assert.deepEqual(app.problems,[]);
});
