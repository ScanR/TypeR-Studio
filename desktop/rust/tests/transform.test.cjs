"use strict";
const {launch,workspace}=require("./driver.cjs");
const {matrixCases,edgeCases,transform}=require("./transform.cjs");
const test=require("node:test"),assert=require("node:assert/strict");
test("Free Transform of a raster layer and linked mask",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  assert.equal(await app.evaluate(()=>TypeRDesktop.rasterReady),true);
  for(const {spec,alpha} of edgeCases){
    await t.test("Boundary coverage, "+spec.name,async()=>{
      const {image,box:[,,w,h],handled}=await app.evaluate(transform,spec);
      assert.equal(handled,1);
      const bytes=Buffer.from(image,"base64"),mid=(h>>1)*w;
      const at=[0,w-1,w*(h-1),w*h-1,mid,mid+w-1,w>>1,(h-1)*w+(w>>1)];
      const actual=at.map(i=>bytes[i*4+3]);
      for(let i=0;i<alpha.length;i++){
        assert.ok(Math.abs(actual[i]-alpha[i])<=(alpha[i]===0?0:1),
          spec.name+" alpha "+actual+" expected "+alpha);
      }
    });
  }
  for(const [name,matrix] of matrixCases){
    await t.test(name,async()=>{
      const spec={w:73,h:49,crop:4,offset:[-11,6],matrix,kind:"flat"};
      const layer=await app.evaluate(transform,spec);
      assert.deepEqual(layer.part,[-7,10,58,51]);
      const [a,b,c,d,e,f]=matrix;
      const coords=[[0,0],[1,0],[1,1],[0,1]];
      const x=coords.map(([i,j])=>a*(65*i-7)+c*(41*j+10)+e),y=coords.map(([i,j])=>b*(65*i-7)+d*(41*j+10)+f);
      const left=Math.floor(Math.min(...x)+1e-6),top=Math.floor(Math.min(...y)+1e-6);
      const w=Math.ceil(Math.max(...x)-1e-6)-left,h=Math.ceil(Math.max(...y)-1e-6)-top;
      assert.deepEqual(layer.box,[left,top,w,h]);
      assert.equal(layer.handled,1);
      const raw=Buffer.from(layer.image,"base64"),mid=(Math.floor(h/2)*w+Math.floor(w/2))*4;
      assert.deepEqual([...raw.subarray(mid,mid+4)],[113,213,48,255]);
      // The layer uses its trimmed box. The mask keeps its original
      // margins and fills any uncovered destination with its default.
      const black=await app.evaluate(transform,{...spec,mask:true});
      const white=await app.evaluate(transform,{...spec,mask:true,white:true});
      assert.equal(black.handled,2);
      assert.equal(white.handled,2);
      assert.deepEqual(white.box,black.box);
      const dark=Buffer.from(black.image,"base64"),light=Buffer.from(white.image,"base64");
      assert.equal(dark.length,4*black.box[2]*black.box[3]);
      assert.equal(light.length,dark.length);
      assert.deepEqual([...dark.subarray(0,4)],[0,0,0,255]);
      assert.deepEqual([...light.subarray(0,4)],[255,255,255,255]);
      for(let i=0;i<dark.length;i+=4){
        if(light[i+3]!==255||dark[i+3]!==255||light[i]<dark[i]||light[i+1]<dark[i+1]||light[i+2]<dark[i+2])
          assert.fail("Wrong mask coverage at pixel "+i/4);
      }
    });
  }
  await t.test("Undo, redo, and a saved PSD retain the changed raster anchors and pixel bytes",async()=>{
    const r=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,ops=PS.ops,c=PS.newCanvas(111,157),ctx=c.getContext("2d");
      ctx.fillStyle="#112344";ctx.fillRect(4,2,91,117);
      const layer={id:71234,kind:"raster",name:"Ink",visible:true,opacity:1,blend:"normal",isBackground:false,
        left:0,top:0,dx:0,dy:0,bitmap:c};
      const doc=ops.addDoc({name:"angle.psd",path:"new://angle",width:255,height:233,resolution:72,layers:[layer]});
      try{
        const read=v=>v.getContext("2d").getImageData(0,0,v.width,v.height).data;
        const state=()=>doc.state.layers[0];
        const same=(ref,v)=>{
          const a=read(ref.bitmap),b=read(v.bitmap);
          return ref.left===v.left&&ref.top===v.top&&a.length===b.length&&a.every((e,i)=>e===b[i]);
        };
        ops.transformLayers([layer.id],[.8,.4,-.4,.8,53,18],"Free Transform");
        const placed=state();
        ops.undo();
        const restored=state().bitmap===c;
        ops.redo();
        const redo=same(placed,state());
        const bytes=await TypeRPSD.write(doc,"angle.psd");
        const saved=await TypeRPSD.read(bytes instanceof Blob?await bytes.arrayBuffer():bytes,"angle.psd");
        return {restored,redo,psd:same(placed,saved.layers.find(l=>l.name==="Ink"))};
      }finally{ops.closeDoc(doc);}
    });
    assert.deepEqual(r,{restored:true,redo:true,psd:true});
  });
  await t.test("Large transforms retain source alpha, colours and mask edges on the GPU",{skip:process.platform!=="darwin"},async t=>{
    const report=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,stage=PS.newCanvas(1024,883),ctx=stage.getContext("2d");
      const image=ctx.createImageData(1024,883);
      const data=new Uint32Array(image.data.buffer);
      let seed=91;
      for(let i=0;i<data.length;i++)data[i]=seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      ctx.putImageData(image,0,0);
      let calls=0;
      const gl=WebGL2RenderingContext.prototype,draw=gl.drawArrays;
      gl.drawArrays=function(...args){calls++;return draw.apply(this,args);};
      const scalar=await WebAssembly.compile(await __typerTestCall("raster",{scalar:true}));
      const api=new WebAssembly.Instance(scalar,{math:Math}).exports;
      const matrix=[1.29,-.38,.38,1.29,-18.4,401.3];
      const w=1682,h=1541;
      const count=w*h;
      const rows=[];
      try{
        TypeRDesktop.prepareTransform();
        const render=fill=>{
          const target=PS.newCanvas(w,h);
          if(!TypeRDesktop.transformPicture(stage,target,4,0,0,0,1016,879,matrix,fill))throw Error("Transform rejected");
          return target.getContext("2d").getImageData(0,0,w,h).data;
        };
        for(let i=0;i<8&&!calls;i++){
          await new Promise(requestAnimationFrame);
          render();
        }
        const src=api.plane(0,data.length),dst=api.plane(1,count),inputs=ctx.getImageData(0,0,1024,883).data;
        const before=calls;
        for(const [fill,background] of [[undefined,0],["#fff",2],["#000",1]]){
          new Uint8Array(api.memory.buffer,src,inputs.length).set(inputs);
          if(!api.transform_pixels(1024,883,w,h,4,0,1016,879,1.29,-.38,.38,1.29,-18.4+1.29*4,401.3-.38*4,background))throw Error("Scalar transform rejected");
          const scalar=new Uint8Array(api.memory.buffer,dst,count*4);
          const gpu=render(fill);
          const component=(p,i)=>i%4===3?p[i]:Math.round(p[i]*p[(i&~3)+3]/255);
          let total=0,max=0;
          for(let i=0;i<gpu.length;i++){
            const diff=Math.abs(component(gpu,i)-component(scalar,i));
            if(diff>max)max=diff;
            total+=diff;
          }
          rows.push({background,max,mean:total/gpu.length});
        }
        return {calls:calls-before,rows};
      }finally{gl.drawArrays=draw;}
    },null,60000);
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.calls,3);
    for(const row of report.rows)assert.ok(row.max<=2&&row.mean<.3);
  });
  assert.deepEqual(app.problems,[]);
});
