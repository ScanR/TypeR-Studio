"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Synchronous Rust brush against the web editor",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  // Expose the private compositor only in this test's throwaway profile.
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),source.replace("const ptShow =","window.paintFixture = ptImage; const ptShow ="));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.waitForFunction(()=>typeof TypeRBrushEngine==="object"&&TypeRBrushEngine.begin({settings:{size:2,angleBy:{},hardness:1}}).composite!=null);
  await app.evaluate(()=>{
    window.paintPair=({kind="round",angle=19,hard=false,edge=false,ribbon=false,mode,perDab,spray,taper,darken,span=56,order})=>{
      const dyn={size:{pressure:{min:.22},tilt:{min:.55}},flow:{random:{min:.63},velocity:{min:.71}}};
      const settings={size:span,hardness:kind==="round"?.67:1,opacity:.73,thickness:.87,gap:.17,flow:.51,angle,angleBy:{line:!ribbon,random:.41},
        dyn,antialias:hard?0:1,tipOrder:order??1,darken,ribbon,flipX:2,flipY:2};
      if(spray)settings.spray={size:11,bias:.27,density:5,angle:0,angleBy:{center:true,random:.34}};
      if(edge)settings.edge={width:edge===true?3.3:edge,darkness:.43,opacity:.84};
      if(taper)settings.taper={type:1,inRatio:.19,outRatio:.44,targets:{size:.29,flow:.21}};
      let seed=1057;
      const data=n=>Uint8Array.from({length:n},()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24));
      const picture=(width,height,style)=>({width,height,alpha:data(width*height),gray:style==="gray"?data(width*height):null,
        rgb:style==="rgb"?data(width*height*3):null});
      const brush={settings,tips:kind==="round"?[]:[picture(69,83,kind),picture(51,26,kind)]};
      if(mode)brush.texture={...picture(17,21,"gray"),rotate:-53,scale:.72,perDab,mode,density:.9,brightness:.135,contrast:.25};
      const options={seed:317,color:[34,26,187],sub:[245,135,58],smoothing:7};
      const native=TypeRBrushEngine.begin(brush,options);
      let js,run=TypeRDesktop.beginBrush;
      try{TypeRDesktop.beginBrush=null;js=TypeRBrushEngine.begin(brush,options);}
      finally{TypeRDesktop.beginBrush=run;}
      if(!native.composite || js.composite)throw Error("Brush fallback");
      return {native,js};
    };
  });
  for(const [name,opts] of Object.entries({
    "soft, negative coordinates":{},
    "hard pressure":{hard:true,span:104},
    "subpixel":{span:.73,hard:true},
    "edge with two passes":{edge:true,taper:true},
    "large wet edge":{edge:41.5,kind:"rgb",span:159,darken:true},
    "mask":{kind:"alpha"},
    "gray secondary":{kind:"gray",edge:true,order:3},
    "colored hard tip":{kind:"rgb",hard:true},
    "random spray":{kind:"rgb",spray:true,darken:true,mode:"compare"},
    "mirrored paper":{kind:"gray",mode:"multiply",perDab:true},
    "paper on stroke":{kind:"alpha",mode:"subtract"},
    "wash":{edge:true,mode:"outline",perDab:true,darken:true},
    "ribbon":{ribbon:true,angle:0},
    "ribbon through color":{kind:"rgb",ribbon:true,angle:90},
    "ribbon 180":{kind:"alpha",ribbon:true,angle:180,hard:true},
    "ribbon 270":{kind:"gray",ribbon:true,angle:270,mode:"multiply",perDab:true}
  })){
    await t.test(name,async()=>{
      const diff=await app.evaluate(opts=>{
        const {native,js}=paintPair(opts);
        for(let stage=0;stage<=14;stage++){
          const add=b=>stage===14?b.end():b.add(stage*9.33-21,75-30*Math.cos(.58*stage),((stage*17+2)%19)/19,1000+5*stage,stage/14);
          const a=add(native),b=add(js);
          if(JSON.stringify(a)!==JSON.stringify(b))return {stage,a,b};
          for(const plain of [false,true]){
            const read=s=>s.read(-54,5,217,129,new Float32Array(217*129*4),plain);
            const left=read(native),right=read(js);
            const k=left.findIndex((v,i)=>!Object.is(v,right[i]));
            if(k>=0)return {stage,plain,k,l:left[k],r:right[k]};
          }
        }
        return null;
      },opts);
      assert.deepEqual(diff,null);
    });
  }
  for(const mode of ["normal","erase","replace","compare","multiply","screen","overlay","darken","lighten",
    "color dodge","color burn","linear dodge","linear burn","subtract","hard light","difference","exclusion"]){
    await t.test("Composite "+mode,async()=>{
      const diff=await app.evaluate(mode=>{
        const {native,js}=paintPair({kind:"rgb",mode:"multiply",order:3,span:106});
        const tiles=new Map();
        for(let y=0;y<2;y++)for(let x=0;x<2;x++){
          const width=x?79:128,height=y?74:128;
          const data=Uint8ClampedArray.from({length:width*height*4},(_,i)=>(i+i*i+77*(i>>3))%256);
          tiles.set(y*65536+x,{data,width});
        }
        const sel={mask:{width:91,height:164,data:Uint8Array.from({length:91*164},(_,i)=>i%5)},left:70,top:17};
        for(const brush of [native,js]){
          for(let i=0;i<22;i++)brush.add(41+6.8*i,97+66*Math.cos(i/6),.5+i%5*.1,1000+i*4,.32);
          brush.end();
        }
        for(const flags of [{},{masked:true},{lock:true},{sel},{sel:{left:55.5,top:76.5,right:136.25,bottom:175.5}}]){
          const draw=stroke=>paintFixture({tiles,stroke,blend:mode,opacity:.73,gray:84,...flags},42,37,165,165).data;
          const a=draw(native),b=draw(js);
          const k=a.findIndex((v,i)=>v!==b[i]);
          if(k>=0)return {k,l:a[k],r:b[k],flags:Object.keys(flags)};
        }
        return null;
      },mode);
      assert.deepEqual(diff,null);
    });
  }
});
