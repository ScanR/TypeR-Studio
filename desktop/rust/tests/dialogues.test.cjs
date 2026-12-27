"use strict";
const path=require("node:path"),assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {jobs,write,inspect,edit}=require("./dialogues.cjs");
const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
const ag=require("../../../web/vendor/ag-psd.js");
ag.initializeCanvas(()=>{throw Error("Unexpected canvas");},(width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4)}));
test("Character styles remain editable in exported PSD and match the PNG composite",async t=>{
  const work=workspace(),fresh=workspace();
  let app=await launch(work);
  t.after(async()=>{try{if(app)await app.close();}finally{work.remove();fresh.remove();}});
  const pages=[];
  for(const outlined of [false,true]){
    const page=await app.evaluate(write,{jobs,outlined},90000);
    pages.push(page);
    const png=PNG.sync.read(Buffer.from(page.png,"base64"));
    const psd=ag.readPsd(Buffer.from(page.psd,"base64"),{useImageData:true,skipThumbnail:true});
    const type=psd.children.filter(l=>l.text);
    assert.ok(type.length>=7);
    assert.equal(type.length,page.info.length);
    assert.equal(png.width,page.w);
    assert.equal(png.height,page.h);
    assert.equal(Buffer.compare(png.data,Buffer.from(psd.imageData.data)),0);
    t.diagnostic(JSON.stringify({outlined,layers:type.length,native:page.drawn.length}));
    for(const [name,text,fonts] of page.info){
      const layer=type.find(l=>l.name===name);
      assert.equal(layer.text.text.replaceAll("\n","\r"),text);
      assert.ok(layer.imageData?.data.some(v=>v>0),name);
      const exported=[...new Set(layer.text.styleRuns?.map(s=>s.style.font?.name).filter(Boolean)||[])];
      if(fonts.length>1)assert.deepEqual(exported,fonts);
    }
  }
  assert.deepEqual(app.problems,[]);
  await app.close();app=null;
  app=await launch(fresh);
  for(const page of pages){
    const read=await app.evaluate(inspect,page.psd,90000);
    assert.equal(read.length,page.info.length);
    for(const [i,row]of read.entries()){
      assert.deepEqual(row.slice(0,3),page.info[i].slice(0,3));
      for(const field of [3,4]){
        const original=page.info[i][field];
        assert.equal(row[field].length,original.length);
        for(const [j,n]of row[field].entries())assert.ok(Math.abs(n-original[j])<.01,row[0]+" "+n+" "+original[j]);
      }
    }
    const changed=await app.evaluate(edit,page.psd,90000);
    assert.equal(changed.length,page.info.length);
  }
  assert.deepEqual(app.problems,[]);
});
