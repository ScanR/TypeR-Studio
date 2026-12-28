"use strict";
// Automatic saving, guides pulled out of the rulers, Invert and Preflight, in the Rust app
const assert=require("node:assert/strict"),test=require("node:test");
const path=require("node:path"),fs=require("node:fs");
const {launch,workspace}=require("./driver.cjs");
const input=require("./input.cjs");
test("Automatic saving, guides, Invert and Preflight",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(()=>{localStorage.setItem("typer.web.settings",JSON.stringify({autoSave:0.02}));});
  await app.reload();
  input(app);

  await t.test("a page with its own PSD is saved by itself, unless the file changed on disk",async()=>{
    const file=path.join(work.dir,"auto.psd");
    fs.writeFileSync(file,"");
    await app.pick(file);
    await app.evaluate(async()=>{
      const {app,ops}=TypeRPhotoshop,handle=await showSaveFilePicker({suggestedName:"auto.psd"});
      ops.newDocument({name:"auto.psd",width:300,height:240,resolution:72,background:"#ffffff"});
      const doc=app.doc,writer=await handle.createWritable();
      await writer.write(await TypeRPSD.write(doc));
      await writer.close();
      doc.handle=handle;
      ops.fileWritten(doc,await handle.getFile());
      ops.newText(150,100,"Kept");
    });
    const before=fs.statSync(file).size;
    await app.waitForFunction(()=>!TypeRPhotoshop.isDirty(TypeRPhotoshop.app.doc));
    assert.notEqual(fs.statSync(file).size,before);
    fs.writeFileSync(file,"someone else's");
    await app.evaluate(async()=>{
      TypeRPhotoshop.ops.newText(150,160,"Mine");
      await new Promise(done=>setTimeout(done,3000));
    });
    assert.equal(fs.readFileSync(file,"utf8"),"someone else's");
    assert.deepEqual(await app.evaluate(()=>[TypeRPhotoshop.isDirty(TypeRPhotoshop.app.doc),!!document.querySelector("dialog[open]")]),[true,false]);
  });

  await t.test("a guide comes out of a ruler, moves with the Move tool and goes back",async()=>{
    const at=await app.evaluate(async()=>{
      TypeRPhotoshop.ops.newDocument({name:"guides",width:600,height:600,resolution:72,background:"#204060"});
      window.item=label=>TypeRApp.MENUS.flatMap(([,items])=>items).filter(Boolean).find(one=>one.label===label);
      window.guides=()=>(TypeRPhotoshop.app.doc.state.guides?.guides||[]).map(g=>[g.direction,g.location]);
      item("Rulers").action();
      await new Promise(done=>setTimeout(done,400));
      const r=document.getElementById("stage").getBoundingClientRect(),v=TypeRPhotoshop.app.doc.view;
      return {left:r.left,top:r.top,x:v.x,y:v.y,zoom:v.zoom};
    });
    const X=x=>at.left+at.x+x*at.zoom,Y=y=>at.top+at.y+y*at.zoom;
    const drag=async(from,to)=>{
      await app.mouse.move(...from);
      await app.mouse.down();
      await app.mouse.move((from[0]+to[0])/2,(from[1]+to[1])/2);
      await app.mouse.move(...to);
      await app.mouse.up();
      return app.evaluate(()=>guides());
    };
    const near=(list,wanted)=>{
      assert.equal(list.length,wanted.length,JSON.stringify(list));
      list.forEach(([direction,location],i)=>{
        assert.equal(direction,wanted[i][0]);
        assert.ok(Math.abs(location-wanted[i][1])<=2,JSON.stringify(list));
      });
    };
    await app.keyboard.press("v");
    near(await drag([at.left+8,Y(300)],[X(200),Y(300)]),[["vertical",200]]);
    near(await drag([X(300),at.top+8],[X(300),Y(150)]),[["vertical",200],["horizontal",150]]);
    near(await drag([X(200),Y(400)],[X(320),Y(400)]),[["horizontal",150],["vertical",320]]);
    near(await drag([X(320),Y(400)],[at.left+8,Y(400)]),[["horizontal",150]]);
  });

  await t.test("Invert works on pixels, and above a placed picture",async()=>{
    assert.deepEqual(await app.evaluate(()=>{
      const PS=TypeRPhotoshop,{app,ops}=PS;
      ops.newDocument({name:"invert",width:60,height:60,resolution:72,background:"#204060"});
      const pixel=(x,y)=>Array.from(PS.pagePixels(app.doc).slice((y*60+x)*4,(y*60+x)*4+3));
      item("Invert").action();
      const background=pixel(5,5);
      const canvas=PS.newCanvas(20,20),ctx=canvas.getContext("2d");
      ctx.fillStyle="#ff0000";
      ctx.fillRect(0,0,20,20);
      const layer=PS.newRaster("Title",{bitmap:canvas,left:20,top:20,embedded:new Uint8Array([1])});
      PS.commitEdit(app.doc,"Place",{layers:[...app.doc.state.layers,layer],activeIds:[layer.id]});
      item("Invert").action();
      const placed=pixel(30,30),around=pixel(5,5);
      item("Invert").action();
      return {background,placed,around,back:pixel(30,30),layers:app.doc.state.layers.length};
    }),{background:[223,191,159],placed:[0,255,255],around:[223,191,159],back:[255,0,0],layers:2});
  });

  await t.test("Preflight names the text with words left out, not the one that ends with empty lines",async()=>{
    await app.evaluate(()=>{
      const {app,ops}=TypeRPhotoshop,doc=(ops.newDocument({name:"texts.psd",width:800,height:800,resolution:72,background:"#ffffff"}),app.doc);
      const boxed=(name,textKey,height)=>{
        const {id}=ops.newText(100,100,textKey);
        ops.setLayers(doc.state.layers.map(l=>l.id!==id?l:{...l,name,raster:null,source:null,params:{...l.params,
          layerText:{...l.params.layerText,textShape:[{textType:"box",orientation:"horizontal",box:{width:600,height}}]}}}),"Box");
      };
      boxed("Whole","One\rtwo",400);
      boxed("Blank end","One\r\r\r\r",60);
      boxed("Cut","One\rtwo\rthree\rfour",60);
      item("Preflight…").action();
    });
    await app.waitForSelector("dialog.modal--form[open] .btn--main");
    await app.click("dialog.modal--form[open] .btn--main");
    await app.waitForSelector("dialog[open] .studio-list .btn");
    assert.deepEqual(await app.evaluate(()=>[...document.querySelectorAll("dialog[open] .studio-list .btn")].map(b=>b.textContent)),
      ["texts.psd · Cut · Text cut off: enlarge its box"]);
  });
  assert.deepEqual(app.problems,[]);
});
