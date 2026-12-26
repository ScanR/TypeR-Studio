"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Path feathering, layer alpha, mask storage and Smart Paste sampling",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  for(const [w,h]of [[1,1],[287,43],[150,204],[788,432]])for(const kind of ["empty","full","threshold","noise","low","ink"]){
    await t.test(w+"×"+h+" "+kind,async()=>{
      await app.evaluate(({w,h,kind})=>{
        const src=new Uint8ClampedArray(w*h*4);
        const api=TypeRDesktop;
        let seed=4887;
        for(let i=0;i<w*h;i++){
          const x=i%w,y=i/w|0;
          const sel=x>3&&y>5&&x<w-7&&y<h-2;
          const a=kind==="empty"?0:kind==="full"?255:kind==="threshold"?(i%2?127:128):
            kind==="low"?(i&127):kind==="ink"?(sel?(i%4?255:74):0):
            ((seed=Math.imul(seed,48271)>>>0)>>>24)&255;
          src.set([71,67,13,a],4*i);
        }
        for(const mode of [0,1,2]){
          let l=w,r=-1,t=h,b=-1,soft=false,any=false;
          for(let i=0;i<w*h;i++){
            const x=i%w,y=i/w|0,a=src[4*i+3];
            if(a>127)any=true;
            if(a!==0&&a!==255)soft=true;
            if(a===(mode===2?255:0))continue;
            l=Math.min(x,l);r=Math.max(x,r);t=Math.min(y,t);b=Math.max(y,b);
          }
          const out=api.selectionAlpha(src,w,h,-11,18,mode);
          if(r<0||!mode&&!any){if(out!==null)throw Error("Nonempty");continue;}
          if(!out||out.left!==l-11||out.top!==t+18)throw Error("Offset");
          const bw=r-l+1,bh=b-t+1;
          if((out.boxW??out.canvas?.width)!==bw||(out.boxH??out.canvas?.height)!==bh)throw Error("Dimensions");
          if(!mode&&!!out.alpha!==soft)throw Error("Soft edge");
          const pixels=mode&&out.canvas.getContext("2d").getImageData(0,0,bw,bh).data;
          for(let i=0;i<bw*bh;i++){
            const a=src[4*((t+(i/bw|0))*w+l+i%bw)+3];
            if(mode){
              const j=i*4;
              if(pixels[j]!==a||pixels[j+1]!==a||pixels[j+2]!==a||pixels[j+3]!==255)throw Error("RGB "+i);
            }else if(out.mask[i]!==+(a>=128)||soft&&out.alpha[i]!==a)throw Error("Coverage "+i);
          }
        }
      },{w,h,kind});
    });
  }
  for(const antiAlias of [false,true])for(const feather of [0,.5,4.35])for(const combine of ["new","add","subtract","intersect"]){
    await t.test([antiAlias,feather,combine].join(" "),async()=>{
      const values=await app.evaluate(({antiAlias,feather,combine})=>{
        const PS=TypeRPhotoshop,{ops}=PS,w=331,h=209;
        const canvas=PS.newCanvas(w,h),ctx=canvas.getContext("2d",{willReadFrequently:true});
        const data=ctx.createImageData(w,h);
        for(let i=0;i<w*h;i++)data.data.set([i%37,i%201,i%254,(i>>5)&255],i*4);
        ctx.putImageData(data,0,0);
        const shape=(path,operation)=>({operation,knots:path.map(p=>({points:p.length===2?[...p,...p,...p]:p}))});
        const vector={paths:[
          shape([[23.75,33.2],[165,5,178,38,198,54],[295,87.1],[236,185],[43,114]],"combine"),
          shape([[106,89],[172,68],[143.2,112]],"subtract"),
        ]};
        const layer=PS.newRaster("Ink",{bitmap:canvas,dx:-5,dy:3,vectorMask:vector});
        const doc=ops.addDoc({name:"Paths",path:"new://paths",width:w,height:h,resolution:72,layers:[layer]});
        const methods=["selectionMask","selectionRings","selectionAlpha","selectionHistograms"];
        const ref=Object.fromEntries(methods.map(key=>[key,TypeRDesktop[key]]));
        const hits=new Set();
        const run=enabled=>{
          for(const key of methods)TypeRDesktop[key]=enabled?(...params)=>{
            const result=ref[key](...params);if(result!==undefined)hits.add(key);
            return result;
          }:null;
          const saved=[];
          const snap=()=>{
            const s=doc.state.selection;
            if(!s){saved.push(null);return;}
            const capture=JSON.parse(PS.host.smartPasteCapture({trigger:{source:"manual"}}));
            saved.push({header:JSON.stringify([s.bounds,s.rings,s.source,capture.histograms]),
              data:s.mask?.data,alpha:s.mask?.alpha});
          };
          ops.rectangle(12,21,195,169);
          snap();ops.setWorkPath(vector);
          if(!ops.selectPath(combine,{antiAlias,feather}))throw Error("Select path");
          snap();ops.selectLayerPixels(layer.id);snap();
          ops.maskToSelection(layer.id,undefined,"vector");snap();
          ops.toggleQuickMask();ops.toggleQuickMask();snap();
          const f=ops.masksForFile(layer,doc).mask;
          const c=f.canvas;
          saved.push({header:JSON.stringify([f.left,f.right,f.top,f.bottom]),data:c.getContext("2d").getImageData(0,0,c.width,c.height).data});
          return saved;
        };
        try{
          const a=run(false),b=run(true);
          for(let i=0;i<a.length;i++){
            if(a[i]===b[i])continue;
            if(a[i]?.header!==b[i]?.header)throw Error("Bounds, rings or histogram changed at "+i);
            for(const key of ["data","alpha"]){
              const p=a[i][key],q=b[i][key];
              if(p===q)continue;
              if(!p||!q||p.length!==q.length||p.some((v,j)=>q[j]!==v))throw Error(key+" changed at "+i);
            }
          }
          return [...hits];
        }finally{Object.assign(TypeRDesktop,ref);ops.closeDoc(doc);}
      },{antiAlias,feather,combine});
      for(const key of ["selectionMask","selectionAlpha","selectionHistograms"])assert.ok(values.includes(key));
    });
  }
  assert.deepEqual(app.problems,[]);
});
