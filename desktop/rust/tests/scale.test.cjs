"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict"),test=require("node:test");
test("Image Size and screentone display",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  assert.ok(await app.evaluate(()=>TypeRDesktop.rasterReady));
  await t.test("Resampling artwork and its linked mask uses identical geometry, undo restores the originals",async()=>{
    const result=await app.evaluate(()=>{
      const PS=TypeRPhotoshop,ops=PS.ops,w=141,h=107;
      const make=()=>{
        const canvas=PS.newCanvas(w,h),c=canvas.getContext("2d");
        const p=c.createImageData(w,h);
        for(let i=0;i<w*h;i++){
          const v=(i>>2)*11%256;
          p.data.set([v,v,v,255],i*4);
        }
        c.putImageData(p,0,0);
        return canvas;
      };
      const layer={id:9412,kind:"raster",name:"base",visible:true,opacity:1,blend:"normal",isBackground:false,
        bitmap:make(),dx:0,dy:0,mask:{canvas:make(),left:0,top:0,right:w,bottom:h,defaultColor:0}};
      const doc=ops.addDoc({name:"mask.png",path:"new://mask",width:w,height:h,resolution:72,layers:[layer]});
      const original=TypeRDesktop.scalePicture;let count=0;
      TypeRDesktop.scalePicture=(...args)=>{const painted=original(...args);if(painted)count++;return painted;};
      const snapshot=c=>c.getContext("2d").getImageData(0,0,c.width,c.height).data;
      const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
      const first=snapshot(layer.bitmap);
      try{
        ops.resizeImage(78,61,300);
        const resized=doc.state.layers[0],bitmap=snapshot(resized.bitmap);
        const match=same(bitmap,snapshot(resized.mask.canvas));
        const dims=[doc.width,doc.height,doc.resolution,resized.mask.right,resized.mask.bottom];
        ops.undo();
        const restored=doc.width===w&&doc.height===h&&same(first,snapshot(doc.state.layers[0].bitmap));
        ops.redo();
        return {match,restored,redo:same(bitmap,snapshot(doc.state.layers[0].bitmap)),dims,count};
      }finally{TypeRDesktop.scalePicture=original;ops.closeDoc(doc);}
    });
    assert.deepEqual(result,{match:true,restored:true,redo:true,dims:[78,61,300,78,61],count:2});
  });
  await t.test("The original sampling of alternating pixels is retained on strong reductions",async()=>{
    assert.deepEqual(await app.evaluate(()=>{
      const s=TypeRPhotoshop.newCanvas(16,1),t=TypeRPhotoshop.newCanvas(4,1);
      const c=s.getContext("2d");
      c.fillStyle="black";c.fillRect(0,0,16,1);
      c.fillStyle="white";c.fillRect(8,0,1,1);
      if(!TypeRDesktop.scalePicture(s,t,0,0,4,1))return [];
      return [...t.getContext("2d").getImageData(0,0,4,1).data.filter((_,i)=>!(i%4))];
    }),[0,0,0,0]);
  });
  await t.test("Half-size sampling, all 1,021 four-pixel sums and one-pixel tails",async()=>{
    assert.deepEqual(await app.evaluate(()=>{
      const sample=(n,i)=>Math.max(0,Math.min(255,n-255*i));
      const sums=(x,k)=>k===0?x:k===1?1020-x:(x*3+12)%1021;
      const s=TypeRPhotoshop.newCanvas(2042,2),t=TypeRPhotoshop.newCanvas(1021,1);
      const c=s.getContext("2d");
      const data=c.createImageData(2042,2);
      for(let x=0;x<1021;++x)for(let i=0;i<4;i++){
        const at=((i>>1)*2042+x*2+i%2)*4;
        for(let k=0;k<3;k++)data.data[at+k]=sample(sums(x,k),i);
        data.data[at+3]=255;
      }
      c.putImageData(data,0,0);
      if(!TypeRDesktop.scalePicture(s,t,0,0,1021,1))throw Error("No sample");
      const out=t.getContext("2d").getImageData(0,0,1021,1).data;
      const errors=[];
      for(let x=0;x<1021;++x)for(let k=0;k<3;k++){
        const sum=sums(x,k);
        const expected=Math.floor((sum+(sum<511?2:1))/4);
        if(out[x*4+k]!==expected)errors.push([x,k,expected,out[x*4+k]]);
      }
      return errors.slice(0,10);
    }),[]);
  });
  await t.test("One non-grey or translucent pixel keeps its colour and alpha at every position",async()=>{
    const result=await app.evaluate(()=>{
      for(const [w,h]of [[4,7],[9,9],[8,6],[11,7]]){
        const s=TypeRPhotoshop.newCanvas(w,h),c=s.getContext("2d");
        for(const [ww,hh]of [[w+2,h+3],[w-1,h],[w,h-1]]){
          const t=TypeRPhotoshop.newCanvas(ww,hh),d=t.getContext("2d");
          for(const alpha of [false,true])for(let i=0;i<w*h;++i){
            const x=i%w,y=i/w|0;
            c.fillStyle="black";c.fillRect(0,0,w,h);
            if(alpha)c.clearRect(x,y,1,1);
            else{c.fillStyle="#00ff00";c.fillRect(x,y,1,1);}
            if(!TypeRDesktop.scalePicture(s,t,0,0,ww,hh))throw Error("No pixels");
            const v=d.getImageData(0,0,ww,hh).data;
            if(!v.some((a,n)=>alpha?n%4===3&&a<250:n%4===1&&a>5))return [w,h,ww,hh,i,alpha];
          }
        }
      }
      return [];
    });
    assert.deepEqual(result,[]);
  });
  for(const [w,h]of [[28,12],[13,256],[28,19],[72,79],[113,291],[533,487],[1369,1057]]){
    await t.test("Manual screen, dots, gradients and borders at "+w+" × "+h,async()=>{
      const result=await app.evaluate(({w,h})=>{
        const make=()=>TypeRPhotoshop.newCanvas(w,h);
        const a=make(),b=make();
        const ca=a.getContext("2d"),cb=b.getContext("2d");
        const pa=ca.createImageData(w,h),pb=cb.createImageData(w,h);
        const native=TypeRDesktop.screenDetector;
        let calls=0;
        const detected=[];
        try{
          for(const kind of ["plain","limit","offset","checker","noise","stripe","letters","gradient","edge","color","faint"]){
            let state=315734;
            const rand=()=>((state=Math.imul(state,1664525)+1013904223>>>0)>>>24)&255;
            for(let i=0;i<w*h;i++){
              const x=i%w,y=i/w|0;
              const a=kind==="noise"?rand():kind==="gradient"?Math.floor(230*x/w):kind==="letters"&&(x%12<2||y%21>18)?0:111;
              const k=kind==="plain"?0:kind==="limit"?12:kind==="faint"?((x+y)%2?16:-16):
                kind==="offset"?13:kind==="stripe"?(x%7===0?36:0):kind==="edge"?(x<2||y<2||x>=w-2||y>=h-2?90:0):
                kind==="gradient"?rand()%27-13:kind==="color"?rand()%121-60:((x+y)%2?18:-18);
              const o=i*4;
              pa.data[o]=pa.data[o+1]=pa.data[o+2]=a;pa.data[o+3]=255;
              pb.data[o]=a+k;pb.data[o+1]=a+(kind==="color"?-k:k);pb.data[o+2]=a+k;pb.data[o+3]=255;
            }
            ca.putImageData(pa,0,0);cb.putImageData(pb,0,0);
            TypeRDesktop.screenDetector=null;
            const expected=TypeRScreentones(a,b);
            TypeRDesktop.screenDetector=(a,b)=>{
              const detected=native(a,b);
              if(typeof detected==="boolean")calls++;
              return detected;
            };
            const actual=TypeRScreentones(a,b);
            if(expected!==actual)throw Error(kind+" differs");
            detected.push(actual);
          }
          return {calls,detected};
        }finally{TypeRDesktop.screenDetector=native;}
      },{w,h},60000);
      assert.equal(result.calls,11);
      assert.equal(result.detected[0],false);
      assert.equal(result.detected[1],false);
      assert.equal(result.detected[2],true);
      assert.equal(result.detected[3],true);
    });
  }
  assert.deepEqual(app.problems,[]);
});
