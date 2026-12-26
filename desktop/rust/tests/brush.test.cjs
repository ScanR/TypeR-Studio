"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict");
const test=require("node:test");
test("Painting, composition and cropped undo checkpoints on large pages",async t=>{
  const work=workspace(),page=await launch(work);
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  await page.evaluate(async()=>{
    const PS=TypeRPhotoshop;
    const doc=PS.ops.newDocument({name:"brush",width:2400,height:3500,resolution:72,background:"#ffffff"});
    const brush=PS.newRaster("Ink");
    PS.commitEdit(doc,"Add",{layers:doc.state.layers.concat(brush),activeIds:[brush.id]});
    const frame=()=>new Promise(requestAnimationFrame);
    const screen=document.getElementById("canvas");
    window.fixture={PS,doc,brush,frame,screen};
    await frame();await frame();
  });
  await t.test("the displayed patch matches the direct page crop at several zoom factors",async()=>{
    const result=await page.evaluate(async()=>{
      const {PS,doc,brush,frame,screen}=fixture;
      const read=()=>new Uint32Array(screen.getContext("2d").getImageData(0,0,screen.width,screen.height).data.buffer);
      const draw=(data)=>PS.previewLayers(doc,doc.state.layers.slice(),data);
      const output=[];
      for(const zoom of [.21,.5,.625,1,1.35,2,2.25,2.5]){
        TypeRApp.zoomTo(zoom);
        await frame();await frame();
        let dirty;
        const listener=(type,detail)=>{if(type==="render"&&detail)dirty=detail;};
        PS.on(listener);
        if(!PS.ops.beginStroke(brush.id,{color:{red:36,green:99,blue:128},size:47,opacity:.61,hardness:62}))throw Error("Brush");
        for(let i=0;i<18;i++)PS.ops.extendStroke(1180+i*4,1740+Math.sin(i)*17);
        PS.ops.endStroke();await frame();await frame();
        if(!dirty)throw Error("Expected a bounded repaint");
        const rect={...dirty};
        const screenCopies=[];
        const proto=CanvasRenderingContext2D.prototype,orig=proto.drawImage;
        try{
          proto.drawImage=function(src,...args){
            if(this.canvas===screen)screenCopies.push(src.width*src.height);
            return orig.call(this,src,...args);
          };
          const normal=TypeRDesktop.stageDirtyPixels;
          TypeRDesktop.stageDirtyPixels=true;
          draw(rect);await frame();await frame();
          const staged=read();
          const crop=screenCopies.splice(0);
          TypeRDesktop.stageDirtyPixels=false;
          draw(rect);await frame();await frame();
          const direct=read();
          TypeRDesktop.stageDirtyPixels=normal;
          // Changing the origin of a smoothed image can shift the final
          // displayed channel by a single interpolation rounding step.
          const tolerance=zoom<2&&!Number.isInteger(zoom)?1:0;
          const diff=direct.findIndex((v,i)=>{
            if(v===staged[i])return false;
            for(let s=0;s<32;s+=8)if(Math.abs((v>>s&255)-(staged[i]>>s&255))>tolerance)return true;
            return false;
          });
          output.push([zoom,crop,screenCopies.splice(0),diff]);
        }finally{proto.drawImage=orig;PS.previewLayers(doc,null);}
      }
      return output;
    });
    for(const [zoom,crop,direct,diff] of result){
      assert.ok(crop.length&&direct.length,"No draw at "+zoom);
      assert.equal(Math.max(...crop)<Math.max(...direct),zoom<2,"Source at "+zoom);
      assert.equal(diff,-1,"Pixel mismatch at "+zoom);
    }
  });
  await t.test("undo and redo restore every sample on tile boundaries, partial edge tiles and alpha",async()=>{
    const result=await page.evaluate(()=>{
      const {PS,doc}=fixture;
      const paint=PS.newRaster("Test");
      PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(paint),activeIds:[paint.id]});
      const tile=()=>{
        const {canvas}=PS.visualOf(doc.state.layers.at(-1),doc)||{};
        if(!canvas)return [new Uint32Array(128*144),new Uint32Array(128*144)];
        const ctx=canvas.getContext("2d");
        return [[197,201],[2260,3351]].map(([x,y])=>new Uint32Array(ctx.getImageData(x,y,128,144).data.buffer));
      };
      const same=(a,b)=>a.every((t,k)=>t.every((v,i)=>v===b[k][i]));
      const states=[tile()];
      for(let i=0;i<34;i++){
        PS.ops.beginStroke(paint.id,{color:{red:185-i,green:i*7,blue:83},size:29,opacity:i%2?.42:1,hardness:100,erase:i%5===3});
        const [x,y]=i%4<2?[235,233]:[2336,3434];
        PS.ops.extendStroke(x+i,y+4);PS.ops.extendStroke(x+62,y+76);
        PS.ops.endStroke();states.push(tile());
      }
      if(same(states[0],states.at(-1)))throw Error("Empty stroke sequence");
      for(let n=33;n>=0;n--){PS.ops.undo();if(!same(states[n],tile()))return "undo "+n;}
      for(let n=1;n<states.length;n++){PS.ops.redo();if(!same(states[n],tile()))return "redo "+n;}
      return "match";
    });
    assert.equal(result,"match");
  });
  await t.test("restoring 750 strokes avoids full-page copies and preserves sparse tile bounds",async()=>{
    const info=await page.evaluate(async()=>{
      const {PS,doc}=fixture;
      const source=PS.newRaster("Restored");
      const color={red:57,green:77,blue:128};
      const paint=Array.from({length:750},(_,i)=>({t:"stroke",size:5,hardness:100,color,points:[[1124+i%100,1210+i%20],[1150+i%100,1220+i%30]]}));
      const restored={...source,paint};
      const orig=CanvasRenderingContext2D.prototype.drawImage;
      let copies=0;
      try{
        CanvasRenderingContext2D.prototype.drawImage=function(src,...args){
          if(src.width===2400&&src.height===3500&&this.canvas.width*this.canvas.height>2e6)copies++;
          return orig.call(this,src,...args);
        };
        PS.commitEdit(doc,"Restore",{layers:doc.state.layers.concat(restored),activeIds:[restored.id]});
        const visual=PS.visualOf(restored,doc);
        const saved=PS.ops.paintForFile(restored,doc);
        const expected=visual.canvas.getContext("2d").getImageData(0,0,doc.width,doc.height).data;
        const roundtrip=PS.newCanvas(doc.width,doc.height).getContext("2d",{willReadFrequently:true});
        const fullCopies=copies;
        roundtrip.drawImage(saved.canvas,saved.x,saved.y);
        const other=roundtrip.getImageData(0,0,doc.width,doc.height).data;
        return {fullCopies,rect:[saved.x,saved.y,saved.canvas.width,saved.canvas.height],
          same:expected.every((v,i)=>other[i]===v),nonempty:expected.some(Boolean)};
      }finally{CanvasRenderingContext2D.prototype.drawImage=orig;}
    });
    assert.ok(info.nonempty&&info.same);
    assert.deepEqual(info.rect,[1024,1024,256,256]);
    assert.ok(info.fullCopies<=2,"Replayed "+info.fullCopies+" full-page copies");
  });
});
