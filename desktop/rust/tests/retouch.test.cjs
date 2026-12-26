"use strict";
const fs=require("node:fs"),path=require("node:path"),test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const paint=require("./retouch-fixture.cjs");

test("Local retouching in a moving window", async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const ref=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  const controls=ref.slice(ref.indexOf("  const RT_TILE ="),ref.indexOf("  const rtRead ="));
  const dabs=ref.slice(ref.indexOf("  const rtEnsure ="),ref.indexOf("  const rtEntry ="));
  await app.waitForFunction(()=>TypeRDesktop.bubbles.distance(Uint8Array.of(1),1,1));
  await app.evaluate(([controls,dabs,paint])=>{
    window.retouchPage=eval("("+paint+")");
    const reference=Function("rtRead",controls+dabs+"\nreturn {rtImage,rtEnsure,smudgeDab,focusDab,dabCoverage};");
    window.exercise=({tool,size,hard,strength,mask,all,gray,lock,range,finger,width:w,height:h})=>{
      const back=retouchPage(w,h,all),front=retouchPage(w,h,false);
      const read=(rt,x,y,w,h,orig)=>{
        const values=(orig?front:back).getContext("2d").getImageData(x,y,w,h).data;
        if(gray)for(let i=0;i<values.length;i+=4){
          values[i]=values[i+1]=values[i+2]=values[i+3];values[i+3]=255;
        }
        return values;
      };
      const ref=reference(read);
      const half=Math.ceil(size/2)+1,side=2*half;
      const template=ref.dabCoverage(size,hard,side);
      const exponent=tool==="smudge"?.2:.25;
      const rt={doc:{width:w,height:h},tool,gray,all,lock,side,range,
        finger:finger?[138,194,81,255]:null,
        lay:Float32Array.from(template,x=>1-Math.pow(1-x*strength,exponent)),
        keep:Math.pow(strength,exponent),radius:3,halo:["burn","dodge"].includes(tool)?0:7};
      if(mask===1)rt.sel={left:-.5,top:h*.2,right:w*.72,bottom:h*.87};
      if(mask===2)rt.sel={left:Math.floor(w*.12),top:-3,mask:{width:w,height:h,
        data:Uint8Array.from({length:w*h},(_,i)=>i%17>9?255:0)}};
      if(mask===3)rt.sel={left:w+2,top:4,right:w+20,bottom:9};
      const script={...rt,kw:new Float32Array(side*side),tiles:new Map()};
      rt.tiles=new Map();
      rt.native=TypeRDesktop.beginRetouch(rt,128,65536);
      if(!rt.native)throw Error("Missing Wasm");
      const dabs=[[0,0],[1,1],[.21,.17],[.36,.41],[.38,.47],[.42,.51],[.44,.55],[.5,.5],[.6,.6],[.66,.47],[.69,.55],[.99,.001],[1,1]];
      const diff=(a,b)=>a.findIndex((v,i)=>v!==b[i]);
      for(const [index,[cx,cy]] of dabs.entries()){
        const x=Math.round(w*cx)-half,y=Math.round(h*cy)-half;
        const l=Math.max(0,x),t=Math.max(0,y),rw=Math.min(w,side+x)-l,rh=Math.min(h,side+y)-t;
        const js=(tool==="smudge"?ref.smudgeDab:ref.focusDab)(script,x,y,l,t,rw,rh);
        const rust=rt.native.dab(x,y,l,t,rw,rh,ref.rtEnsure);
        if(js!==rust)return {index,js,rust};
        if(!js)continue;
        const next=ref.rtImage(script,l,t,rw,rh).data;
        const actual=rt.native.image(l,t,rw,rh).data;
        const i=diff(next,actual);
        if(i!==-1)return{index,i,js:next[i],rust:actual[i]};
      }
      const changed=obj=>[...obj.tiles].filter(([,v])=>v.dirty).map(([k])=>k).sort().join();
      if(changed(script)!==changed(rt))return{expected:changed(script),actual:changed(rt)};
      return true;
    };
  },[controls,dabs,String(paint)]);
  for(const tool of ["smudge","blur","sharpen","dodge","burn"])for(let i=0;i<12;i++){
    const spec={tool,width:i===5?1:347,height:i===9?1:268,size:[17,51,142,59,97.5,32][i%6],
      hard:[100,0,17,94][i%4],strength:[.01,.5,1,.923,.67][i%5],mask:i%5===4?3:i%3,
      gray:i===2||i===6,lock:(i%5)<2,all:i%2===1&&i!==5,range:["shadows","highlights","midtones"][i%3],finger:i===3||i===8};
    await t.test(JSON.stringify(spec),async()=>assert.equal(await app.evaluate(o=>exercise(o),spec),true));
  }
  await t.test("real layer previews, committed pixels, undo and redo",async()=>{
    const result=await app.evaluate(()=>{
      const PS=TypeRPhotoshop,ops=PS.ops,w=417,h=377;
      const run=enabled=>{
        const doc=ops.newDocument({name:"Retouch",width:w,height:h,resolution:72,background:"#fff"});
        const drawing=ops.newLayer("Paint",undefined,{bitmap:retouchPage(w,h)});
        const read=()=>{
          const layer=doc.state.layers.find(x=>x.id===drawing.id);
          const surface=PS.visualOf(layer,doc);
          const canvas=document.createElement("canvas");canvas.width=w;canvas.height=h;
          const c=canvas.getContext("2d",{willReadFrequently:true});
          c.drawImage(surface.canvas,surface.x,surface.y);
          return c.getImageData(0,0,w,h).data;
        };
        const steps=[read()];
        for(const [i,tool]of ["smudge","sharpen","burn","dodge","blur"].entries()){
          const before=doc.historyIndex;
          if(!ops.beginStroke(drawing.id,{size:59,hardness:58,retouch:{tool,strength:.74,range:"shadows",sampleAll:i%2===1}}))throw Error(tool);
          if(!!doc.liveStroke.retouch.native!==enabled)throw Error("Expected Rust: "+enabled);
          for(let k=0;k<15;k++)ops.extendStroke(33+k*25,130+Math.sin(k+i)*23);
          steps.push(read());ops.endStroke();
          if(doc.historyIndex!==before+1)throw Error("Expected one edit");
          const now=read();steps.push(now);ops.undo();steps.push(read());ops.redo();
          if(read().some((v,j)=>v!==now[j]))throw Error("Redo "+tool);
        }
        ops.closeDoc(doc);
        return steps;
      };
      const native=TypeRDesktop.beginRetouch;
      TypeRDesktop.beginRetouch=null;
      let expected;
      try{expected=run(false);}finally{TypeRDesktop.beginRetouch=native;}
      const actual=run(true);
      for(let k=0;k<actual.length;k++){
        const i=actual[k].findIndex((v,i)=>v!==expected[k][i]);
        if(i!==-1)return {k,i,js:expected[k][i],rust:actual[k][i]};
      }
      return true;
    });
    assert.equal(result,true);
  });
  assert.deepEqual(app.problems,[]);
});
