"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./bubble-fixture.cjs");
const mask=require("./rings-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Bubble alignment, merged lobes and live distance guides",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),source.replace("    bubbleBodyAt,",
    "    bubbleBodyAt, bubbleAt, openedSelectionBounds, regionSelection, tightLobe, roomAround, inRegion,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("window.bubbleFixture="+make+";window.ringFixture="+mask);
  await app.evaluate(()=>{
    const PS=TypeRPhotoshop,ops=PS.ops,api=TypeRDesktop,native=api.rooms;
    const rect=(l,t,r,b)=>({left:l,top:t,right:r,bottom:b,width:r-l,height:b-t,xMid:(l+r)/2,yMid:(t+b)/2});
    const same=(name,a,b)=>{
      if(JSON.stringify(a)!==JSON.stringify(b))throw Error(name+" "+JSON.stringify([a,b]).slice(0,240));
    };
    const exact=(name,a,b)=>{
      if(a.length!==b.length)throw Error(name+" length");
      const at=a.findIndex((v,i)=>v!==b[i]);
      if(at>=0)throw Error(name+" "+at+" "+JSON.stringify([a[at],b[at]]));
    };
    window.probeRoom=opts=>{
      const {width:w,height:h,data,x,y}=window.bubbleFixture(opts);
      const canvas=PS.newCanvas(w,h);
      canvas.getContext("2d").putImageData(new ImageData(data,w,h),0,0);
      const layer={id:21487,kind:"raster",name:"base",visible:true,opacity:1,blend:"normal",isBackground:false,
        bitmap:canvas,dx:0,dy:0};
      const doc=ops.addDoc({name:"room",path:"new://room",resolution:72,width:w,height:h,layers:[layer]});
      let probes=0,body=0,open=0;
      const wrapped={
        probe(...args){const result=native.probe(...args);if(!result)throw Error("Native probe declined");probes++;return result;},
        body(...args){const result=native.body(...args);if(result===undefined)throw Error("No native body");body++;return result;},
        open(...args){const result=native.open(...args);if(!result)throw Error("No native bounds");open++;return result;}
      };
      const run=enabled=>{
        api.rooms=enabled?wrapped:null;
        doc.sampleCache=PS.pagePixels(doc).slice();
        const coords=[[x,y],[x+w*.15,y+h*.03],[w-1,0],[0,h-1],[x-11.3,y-10.4],[x,y]];
        const items=coords.map(([px,py])=>{
          const region=PS.bubbleAt(doc,px,py),b=region.bounds;
          const sel=PS.regionSelection(region);
          const holes=[rect(b.xMid-23.4,b.yMid-12.5,b.xMid+17.9,b.yMid+32.8)];
          const lobe=PS.tightLobe(region,rect(b.left,b.top,b.xMid,b.bottom),rect(b.left+9,b.yMid,b.left+13,b.yMid+4),doc);
          const opened=PS.openedSelectionBounds(sel,holes);
          const raw=PS.bubbleBodyAt(doc,px,py);
          const guide=PS.roomAround(doc,rect(px-15.5,py-26,px+15.5,py+26),[]);
          const blocked=PS.roomAround(doc,rect(px-15.5,py-26,px+15.5,py+26),holes);
          const hit=coords.map(([u,v])=>PS.inRegion(region,Math.floor(u),Math.floor(v)));
          return {meta:{b,guide,blocked,open:opened,hit,rings:sel.rings,lobe,radius:raw?.radius},raw,mask:sel.mask.data};
        });
        return items;
      };
      try{
        const before=run(false),after=run(true);
        for(let i=0;i<before.length;i++){
          const a=before[i],b=after[i];
          same("bounds/guides",a.meta,b.meta);
          exact("mask",a.mask,b.mask);
          if(a.raw)for(const key of ["filled","body","depth","peaks"])exact(key,a.raw[key],b.raw[key]);
        }
        return {probes,body,open};
      }finally{api.rooms=native;ops.closeDoc(doc);}
    };
    window.probeOpening=opts=>{
      const {w,h}=opts;
      const mask=window.ringFixture(opts);
      const sel={bounds:rect(55,49,w+55,h+49),mask:{width:w,height:h,left:55,top:49,data:mask}};
      const expected=holes=>{
        api.rooms=null;
        const before=PS.openedSelectionBounds(sel,holes);
        api.rooms=native;
        same("opening",before,PS.openedSelectionBounds(sel,holes));
      };
      try{
        expected([]);
        expected([rect(34,40,83.5,80.5),rect(58.5,104,144.5,159.5)]);
      }finally{api.rooms=native;}
      return true;
    };
  });
  let bodies=0,openings=0;
  for(const kind of ["round","ellipse","cloud","tail","letters","shade","grain","color","point","white","shout","black","spike","double","blank"]){
    await t.test(kind,async()=>{
      const got=await app.evaluate(opts=>window.probeRoom(opts),{kind,w:329,h:351});
      assert.ok(got.probes>=6);
      bodies+=got.body;openings+=got.open;
    });
  }
  assert.ok(bodies>20&&openings>50);
  for(const kind of ["comic","star","saddle","cross","ladder","noise","dots","full","empty"]){
    for(const [w,h]of [[4,7],[39,22],[187,239]]){
      await t.test("opened "+kind+" "+w+"×"+h,async()=>{
        assert.ok(await app.evaluate(opts=>window.probeOpening(opts),{kind,w,h}));
      });
    }
  }
  assert.deepEqual(app.problems,[]);
});
