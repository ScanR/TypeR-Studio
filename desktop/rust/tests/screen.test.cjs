"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const screen=require("./screen-fixture.cjs");
test("Reusing a copied screentone on paper or as ink alone",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  for(const [file,before,after]of [
    ["photoshop.js","const ptShow =","window.paintFixture=ptImage; const ptShow ="],
    ["library.js","const place = async","window.toneFixture={toneBrush,drawTone}; const place = async"],
  ]){
    const src=fs.readFileSync(path.resolve(__dirname,"../../../web",file),"utf8");
    fs.writeFileSync(path.join(dir,file),src.replace(before,after));
  }
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  for(const pitch of [1.73,2,4.35,8.2,15,51.25])for(const angle of [0,.574,Math.PI/4]){
    const tone=screen(pitch,angle,pitch<2?-130:1.75);
    await t.test("Native screen at "+pitch+" px, angle "+angle,async()=>{
      const diff=await app.evaluate(tone=>{
        const {drawTone,toneBrush}=toneFixture;
        const D=TypeRDesktop,E=TypeRBrushEngine;
        const {beginBrush,drawTone:fill}=D;
        const compare=(a,b,where)=>{
          if(a.length!==b.length)throw Error("Length "+where);
          for(let i=0;i<a.length;i++)if(a[i]!==b[i])throw Error(where+" "+i+" values "+[a[i],b[i]]);
        };
        let calls=0;
        const color={r:21,g:36,b:97};
        const draw=gradient=>{
          const canvas=document.createElement("canvas");
          canvas.width=481;canvas.height=391;
          const ctx=canvas.getContext("2d",{willReadFrequently:true});
          drawTone(tone,canvas,-113,61,color,gradient);
          return ctx.getImageData(0,0,canvas.width,canvas.height).data;
        };
        for(const gradient of [null,{start:[-42,55],end:[231.2,447.4]},{start:[42,171],end:[43,170]}]){
          let expected,actual;
          try{
            D.drawTone=null;expected=draw(gradient);
            D.drawTone=(...args)=>{const used=fill(...args);if(used)calls++;return used;};
            actual=draw(gradient);
          }finally{D.drawTone=fill;}
          compare(actual,expected,"fill");
        }
        if(calls!==3)throw Error("Row drawing fell back to JavaScript");
        const opts={color:[21,36,97],sub:[219,187,86],seed:912,opacity:.77,size:83};
        const palette=new Map();
        for(let y=0;y<2;y++)for(let x=0;x<2;x++){
          const data=new Uint8ClampedArray(128*128*4);
          for(let i=0;i<data.length;i+=4){
            data.set(i%12?[21,36,97,(i/4)%256]:[124,56,178,42],i);
          }
          palette.set(y*65536+x,{data,width:128});
        }
        for(const background of [false,true,false]){
          const brush=toneBrush({tone,toneBackground:background});
          const native=E.begin(brush,opts);
          if(!native.composite)throw Error("No native ink");
          let js;
          try{D.beginBrush=null;js=E.begin(brush,opts);}finally{D.beginBrush=beginBrush;}
          const render=stroke=>{
            for(let i=0;i<36;i++)stroke.add(5*i+2,130+74*Math.sin(i/7),.12+i/45,121+i*3,.23);
            stroke.end();
            return stroke.read(-31,-22,275,239,new Float32Array(275*239*4),false);
          };
          compare(render(native),render(js),"paint");
          const sel={mask:{width:91,height:164,data:Uint8Array.from({length:91*164},(_,i)=>i%5)},left:70,top:17};
          for(const flags of [{},{masked:true},{lock:true},{sel}]){
            const draw=stroke=>paintFixture({tiles:palette,stroke,blend:brush.settings.blend,opacity:.77,
              gray:59,toneBackground:background,inkOnly:!background,...flags},42,37,165,165).data;
            compare(draw(native),draw(js),"composite "+background+" "+Object.keys(flags));
          }
          native.dispose();
        }
        const regular=E.begin({settings:{size:27,hardness:1,gap:.11,angleBy:{}}},opts);
        regular.add(35,47);regular.end();
        const point=regular.read(35,47,1,1,new Float32Array(4),false);
        if(point[3]<.76||point[0]!==21)throw Error("Screentone leaked into the next stroke "+Array.from(point));
        regular.dispose();
        return null;
      },tone);
      assert.equal(diff,null);
    });
  }
});
