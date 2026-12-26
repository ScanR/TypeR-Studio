"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Editable Photoshop text envelopes, grids and curved surfaces",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),source.replace("    meshShift,","    meshShift, meshMapOf,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  assert.equal(await app.evaluate(()=>TypeRDesktop.rasterReady),true);
  const styles=await app.evaluate(()=>{
    const PS=TypeRPhotoshop,TW=TypeRTextWarp;
    const run=fn=>{
      const system=TypeRDesktop.textWarp;
      try{
        TypeRDesktop.textWarp=null;
        const js=fn();
        TypeRDesktop.textWarp=system;
        return [js,fn()];
      }finally{TypeRDesktop.textWarp=system;}
    };
    const grid=(pair,box,distorted=false)=>{
      const [old,now]=pair;
      const cols=27,rows=16,w=box.width+26,h=box.height+26,x0=box.left-13,y0=box.top-13;
      const {mesh,left,top,right,bottom,stretch}=now.grid(x0,y0,w,h,cols,rows);
      let at=0,delta=0,peak=1;
      const xs=[],ys=[];
      const diff=(a,b)=>{delta=Math.max(delta,Math.abs(a-b));};
      for(let j=0;j<=rows;j++)for(let i=0;i<=cols;i++){
        const x=x0+w*i/cols,y=y0+h*j/rows;
        const u=(x-box.left)/box.width,v=(y-box.top)/box.height;
        const [p,q]=distorted?old(u,v):old(x,y);
        const [r,s]=distorted?now(u,v):now(x,y);
        xs.push(p);ys.push(q);
        diff(r,p);diff(s,q);diff(mesh[at++],p);diff(mesh[at++],q);
        if(!distorted){
          const k=ys.length-1;
          if(i)peak=Math.max(peak,Math.hypot(p-xs[k-1],q-ys[k-1])/(w/cols));
          if(j)peak=Math.max(peak,Math.hypot(p-xs[k-cols-1],q-ys[k-cols-1])/(h/rows));
        }
      }
      diff(stretch,peak);
      diff(left,Math.min(...xs));diff(right,Math.max(...xs));diff(top,Math.min(...ys));diff(bottom,Math.max(...ys));
      return delta;
    };
    const spin=[0.89,-0.13,0.27,0.82];
    const rect={left:-233.9,top:48.2,width:289.1,height:70.07};
    window.warpPair=(style,vertical)=>{
      let delta=0;
      const cases=[[-100,100,100],[-78.55,53,24],[-20.9,-80,10],[-1e-8,20,19],[0,0,0],[.01,.5,-.4],[32,-23,-61],[92,47,51],[100,-100,-100],[320,-340,100]];
      for(let j=0;j<cases.length;j++){
        const [bend,horizontal,verticalDist]=cases[j];
        const warp={style,bend,horizontal,vertical:verticalDist,rotate:vertical?"vertical":"horizontal"};
        const box=j===7?{...rect,width:51.23,height:901.5}:rect;
        const nets=run(()=>TW.controlPoints(warp,box.width,box.height));
        for(let i=0;i<16;i++)for(let k=0;k<2;k++)delta=Math.max(delta,Math.abs(nets[0][i][k]-nets[1][i][k]));
        const pair=run(()=>TW.mapOf(warp,box,j%2?spin:null));
        if(!pair[1].grid)throw Error("Missing Wasm envelope");
        delta=Math.max(delta,grid(pair,box));
      }
      return delta;
    };
    window.gridPair=n=>{
      const p=Array.from({length:n*n},(_,i)=>[Math.cos(i*.418)*.45,Math.sin(i*.18)*.59]);
      const layer={mesh:{n,p},rotated:true,spin};
      const pair=run(()=>PS.meshMapOf(layer,rect));
      const other=run(()=>TW.mapOf({style:"arc",bend:-52},rect));
      const first=grid(pair,rect);
      const envelope=grid(other,rect);
      // A cubic evaluation between two calls must not change the mesh.
      return Math.max(first,envelope,grid(pair,rect));
    };
    window.surfacePair=wrap=>{
      const corners=wrap===-1?[[5,5],[5,5],[5,5],[5,5]]:[[125,110],[499,108],[390,512],[36,307]];
      const warp={source:rect,corners,wrap,bendTop:[-13.6,20],bendBottom:[29.5,50]};
      const pair=run(()=>PS.surfaceOf(warp));
      const delta=grid(pair.map(m=>m.at),rect,true);
      const a=pair[0].flat(.411,.126),b=pair[1].flat(.411,.126);
      return Math.max(delta,Math.abs(a[0]-b[0]),Math.abs(a[1]-b[1]));
    };
    return TW.STYLES;
  });
  assert.equal(styles.length,15);
  for(const name of styles)for(const vertical of [false,true]){
    await t.test(name+(vertical?" vertically":" horizontally"),async()=>{
      const error=await app.evaluate(([style,vertical])=>warpPair(style,vertical),[name,vertical]);
      assert.ok(error<1e-8,"max delta "+error);
    });
  }
  for(const side of [2,3,4,5,6,7,8]){
    await t.test(side+" × "+side+" moved handles and independent maps",async()=>{
      const error=await app.evaluate(n=>gridPair(n),side);
      assert.ok(error<1e-9,"max delta "+error);
    });
  }
  for(const wrap of [-1,0,.001,11,45,77.45,90]){
    await t.test("Perspective and cylinder "+wrap,async()=>{
      const error=await app.evaluate(x=>surfacePair(x),wrap);
      assert.ok(error<1e-9,"max delta "+error);
    });
  }
  for(const style of [...styles,"mesh","surface"]){
    await t.test("Rendered, editable "+style,async()=>{
      const result=await app.evaluate(async style=>{
        const native=TypeRDesktop.textWarp;
        const PS=TypeRPhotoshop,{ops}=PS,w=700,h=510;
        const one=async enabled=>{
          TypeRDesktop.textWarp=enabled?native:null;
          const doc=ops.newDocument({name:"Lettering",width:w,height:h,resolution:72});
          const l=ops.newText(349,276,"BIFF?");
          try{
            const get=()=>doc.state.layers.find(t=>t.id===l.id);
            ops.setTextStyle([l.id],{size:61,fontName:"Bangers",fontStyleName:"Regular",fontPostScriptName:"Bangers-Regular"});
            if(style==="surface"){
              ops.startTextWarp(l.id);
              const layer=get();
              ops.setTextWarp(layer,{...layer.warp,bendTop:[15,-32],bendBottom:[41,8],wrap:50});
            }else if(style==="mesh"){
              const mesh={n:5,p:Array.from({length:25},(_,i)=>[Math.sin(i*.5)*.11,Math.cos(i*.87)*.37])};
              PS.commitEdit(doc,"Mesh",{layers:doc.state.layers.map(v=>v.id===l.id?{...v,mesh}:v)});
            }else{
              ops.setEnvelope([l.id],{style,bend:-47.82,horizontal:-23.5,vertical:20,rotate:"horizontal"});
            }
            const layer=get(),box=PS.boxOf(layer,doc);
            const view=PS.visualOf(layer,doc);
            const data=view.canvas.getContext("2d").getImageData(0,0,view.canvas.width,view.canvas.height).data;
            const key=[box.left,box.top,box.right,box.bottom,view.x,view.y,view.canvas.width,view.canvas.height];
            if(enabled&&layer.envelope){
              const exported=await TypeRPSD.write(doc,"editable.psd");
              const saved=await TypeRPSD.read(exported instanceof Blob?await exported.arrayBuffer():exported,"editable.psd");
              const text=saved.layers.find(l=>l.kind==="text");
              if(text?.envelope?.style!==style||text.params.layerText.textKey!=="BIFF?")throw Error("No editable text");
              ops.undo();
              if(get().envelope)throw Error("Undo failed");
              ops.redo();
              if(get().envelope?.style!==style)throw Error("Redo failed");
            }
            return {key,data};
          }finally{ops.closeDoc(doc);}
        };
        try{
          const a=await one(false),b=await one(true);
          return [Math.max(...a.key.map((v,i)=>Math.abs(v-b.key[i]))),a.data.length,b.data.length,a.data.findIndex((v,i)=>v!==b.data[i])];
        }finally{TypeRDesktop.textWarp=native;}
      },style);
      assert.ok(result[0]<1e-9,JSON.stringify(result));
      assert.ok(result[1]>100&&result[1]===result[2]);
      assert.equal(result[3],-1);
    });
  }
  assert.deepEqual(app.problems,[]);
});
