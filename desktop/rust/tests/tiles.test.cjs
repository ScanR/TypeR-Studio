"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict");
const test=require("node:test");
test("WebKit presents only dirty tiles without changing brush pixels",{skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.waitForFunction(()=>TypeRDesktop.presetUndo&&TypeRDesktop.drawPatch&&TypeRBrushEngine.begin({settings:{size:2,angleBy:{},hardness:1}}).composite);

  await t.test("Reducing the next patch cannot sample the previous border",async()=>{
    const checked=await app.evaluate(()=>{
      const draw=TypeRDesktop.drawPatch;
      const canvas=(w,h,read=true)=>{
        const c=document.createElement("canvas");
        c.width=w;c.height=h;
        return c.getContext("2d",{willReadFrequently:read});
      };
      const src=canvas(1500,1500),dst=canvas(96,96),ref=canvas(96,96);
      let compared=0,cases=0;
      const pixels=src.createImageData(512,512);
      for(let i=0;i<512*512;i++)pixels.data.set([i*11&255,i*3&255,i>>7&255,(i>>8^i>>3)&255],i*4);
      src.putImageData(pixels,315,283);
      for(const scale of [.021,.075,.25,.47,.77,1]){
        for(let i=0;i<38;i++){
          const w=(i*7)%46+30,h=(i*31)%35+30,sx=319+(17*i)%237,sy=287+(29*i)%220;
          const x=i%2?7.25:7,y=i%3?11:8.875,dw=w*scale,dh=h*scale;
          for(const ctx of [ref,dst]){
            ctx.globalCompositeOperation="copy";
            ctx.fillStyle="rgba(210,101,123,.85)";
            ctx.fillRect(0,0,96,96);
            ctx.globalCompositeOperation="source-over";
            ctx.imageSmoothingQuality=scale<.1?"high":"low";
          }
          if(!draw(dst,src.canvas,sx,sy,w,h,x,y,dw,dh))throw Error("Patch skipped");
          const fresh=canvas(Math.ceil(w/64)*64,Math.ceil(h/64)*64);
          fresh.putImageData(src.getImageData(sx,sy,w,h),0,0);
          ref.drawImage(fresh.canvas,0,0,w,h,x,y,dw,dh);
          fresh.canvas.width=0;
          const a=dst.getImageData(0,0,96,96).data,b=ref.getImageData(0,0,96,96).data;
          const changed=a.findIndex((v,j)=>v!==b[j]);
          if(changed>=0)throw Error("Stale tile "+[scale,i,w,h,changed,a[changed],b[changed]]);
          compared+=a.length;cases++;
        }
      }
      return {compared,cases};
    });
    assert.equal(checked.cases,228);
    assert.equal(checked.compared,228*96*96*4);
  });
  await t.test("all 65,536 pairs of alpha and component survive CPU to screen transfers",async()=>{
    const result=await app.evaluate(()=>{
      const draw=TypeRDesktop.drawPatch;
      const canvas=(w,h,read=false)=>{
        const c=document.createElement("canvas");
        c.width=w;c.height=h;return c.getContext("2d",{willReadFrequently:read});
      };
      const src=canvas(1500,1500,true),patch=src.createImageData(256,256);
      for(let v=0;v<65536;v++)patch.data.set([v&255,255-(v&255),(v*173)&255,v>>8],v*4);
      src.putImageData(patch,125,71);
      for(const alpha of [1,1,1,1,1,.23,.49,.93])for(const op of ["source-over","multiply","destination-out"]){
        const a=canvas(311,271),b=canvas(311,271);
        for(const target of [a,b]){
          target.fillStyle="rgba(31, 92, 175, 0.62)";
          target.fillRect(0,0,311,271);
          target.globalAlpha=alpha;target.globalCompositeOperation=op;
        }
        const args=[src.canvas,125,71,256,256,23,11,256,256];
        a.drawImage(...args);
        const used=draw(b,...args);
        if(used!==(alpha===1&&op==="source-over"))throw Error("Wrong path for "+op+" "+alpha);
        if(!used)continue;
        const x=a.getImageData(0,0,311,271).data,y=b.getImageData(0,0,311,271).data;
        const i=x.findIndex((v,i)=>y[i]!==v);
        if(i!==-1)return{op,alpha,i,x:x[i],y:y[i]};
      }
      return null;
    });
    assert.equal(result,null);
  });
  for(const shift of [false,true])await t.test(shift?"moved layer, seeded ink and transparency":"blank layer, edges and adjacent strokes",async()=>{
    const result=await app.evaluate(async shifted=>{
      const PS=TypeRPhotoshop,{ops}=PS,w=1645,h=1333;
      const doc=ops.newDocument({name:"Paint",width:w,height:h,resolution:72,background:"#ffffff"});
      const base=PS.newCanvas(w,h),g=base.getContext("2d",{willReadFrequently:true});
      const views=[[0,0],[w-192,h-192],[701,477]];
      if(shifted)for(const [x,y]of views){
        const image=g.createImageData(192,192);
        for(let i=0;i<image.data.length;i+=4)image.data.set([i>>5&255,255-(i>>2&255),(i*173)&255,i>>3&255],i);
        g.putImageData(image,x,y);
      }
      const brush=PS.newRaster("Ink",shifted?{bitmap:base,dx:-19,dy:14}:{});
      PS.commitEdit(doc,"Add",{layers:doc.state.layers.concat(brush),activeIds:[brush.id]});
      let saved=0,undos=0;
      const backup=TypeRDesktop.presetUndo;
      TypeRDesktop.presetUndo=(...args)=>{
        const patch=backup(...args);
        if(patch)++saved;
        return patch;
      };
      const read=async()=>{
        const visible=PS.visualOf(doc.state.layers.at(-1),doc);
        const box=PS.newCanvas(192,192*views.length);
        const ctx=box.getContext("2d",{willReadFrequently:true});
        if(visible)views.forEach(([x,y],j)=>{
          ctx.save();ctx.beginPath();ctx.rect(0,j*192,192,192);ctx.clip();
          ctx.drawImage(visible.canvas,visible.x-x,visible.y-y+j*192);ctx.restore();
        });
        const bytes=ctx.getImageData(0,0,192,192*views.length).data;
        box.width=box.height=0;
        return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).join("-");
      };
      try{
        const states=[await read()];
        const settings={size:72,hardness:.23,opacity:.6,flow:.65,thickness:1,gap:.15,angle:0,angleBy:{},antialias:1};
        for(let i=0;i<37;i++){
          const [sx,sy]=views[i%views.length];
          const fields={preset:{brush:{settings:{...settings,blend:i%5?"normal":"erase"}},size:72,color:[100+i,117,185],opacity:.78},smoothing:0};
          if(!ops.beginStroke(brush.id,fields))throw Error("Stroke failed");
          for(let j=0;j<20;j++)ops.extendStroke(sx+j*10,sy+96+Math.sin(j*.72+i)*77,{pressure:(i%4+6)*.1,more:j%5!==4,time:1000+5*j});
          ops.endStroke();
          states.push(await read());
        }
        const final=PS.visualOf(doc.state.layers.at(-1),doc).canvas;
        for(let n=36;n>=0;n--){
          ops.undo();
          if(PS.visualOf(doc.state.layers.at(-1),doc)?.canvas===final)undos++;
          if(await read()!==states[n])return {failure:"undo "+n,saved,undos};
        }
        for(let n=1;n<states.length;n++){
          ops.redo();
          if(await read()!==states[n])return {failure:"redo "+n,saved,undos};
        }
        return {failure:null,saved,undos};
      }finally{TypeRDesktop.presetUndo=backup;ops.closeDoc(doc);}
    },shift,60000);
    assert.deepEqual(result,{failure:null,saved:37,undos:24});
  });
});
