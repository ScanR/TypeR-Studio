"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {launch,workspace}=require("./driver.cjs");
const {jobs,write}=require("./dialogues.cjs");
const {fixture}=require("./psd-layer.cjs");

async function inspect({gradient}){
  const [handle]=await showOpenFilePicker(),file=await handle.getFile();
  const actual=await TypeRDesktop.psdMetadata(handle,true);
  if(gradient){
    const degraded=actual instanceof File;
    const out=degraded?await TypeRPSD.readText(await actual.arrayBuffer(),actual):actual;
    return {degraded,stroke:out.layers[1].stroke,count:out.layers.length};
  }
  if(!actual?.layers){
    await __typerTestCall("decode/psd-text",{key:handle.key,typed:true,strict:true});
    throw Error("No native text tree");
  }
  const decode=TypeRDesktop.readPsdType;
  let expected;
  try{
    TypeRDesktop.readPsdType=null;
    expected=await TypeRPSD.readText(await file.arrayBuffer(),file);
  }finally{TypeRDesktop.readPsdType=decode;}
  const diff=[];
  const equal=(x,y,k)=>{
    if(diff.length>=5||x===y)return;
    if(typeof x==="number"&&typeof y==="number"&&Math.abs(x-y)<1e-8)return;
    if(x&&y&&typeof x==="object"&&typeof y==="object"){
      for(const field of new Set([...Object.keys(x),...Object.keys(y)]))equal(x[field],y[field],k+"/"+field);
    }else diff.push([k,x,y]);
  };
  equal(actual,expected,"");
  return {diff,native:actual.layers.length,web:expected.layers.length,
    visible:actual.layers.filter(l=>l.visible).length,paths:actual.layers.filter(l=>l.path.includes("/")).length,
    vertical:actual.layers.filter(l=>l.params.layerText.textShape[0].orientation==="vertical").length,
    strokes:actual.layers.filter(l=>l.stroke).length};
}
test("Native layer text matches the full PSD and PSB reader on grouped pages",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=async(name,bytes,gradient=false)=>{
    const target=path.join(work.dir,name);
    fs.writeFileSync(target,bytes);await app.pick(target);
    return app.evaluate(inspect,{gradient});
  };
  for(const big of [false,true])await t.test(big?"Large document":"Ordinary document",async t=>{
    const n=process.env.TYPER_LARGE_TESTS?480:72;
    const result=await file(big?"chapter.psb":"chapter.psd",fixture({big,n}));
    assert.deepEqual(result.diff,[]);
    assert.equal(result.native,n);assert.equal(result.web,n);assert.equal(result.paths,n);
    assert.ok(result.visible>0&&result.visible<n/2&&result.vertical>0&&result.strokes>0);
    t.diagnostic(JSON.stringify(result));
  });
  for(const outlined of [false,true])await t.test("Editor export, outline "+outlined,async t=>{
    const page=await app.evaluate(write,{jobs,outlined},90000);
    const result=await file("dialogues.psd",Buffer.from(page.psd,"base64"));
    assert.deepEqual(result.diff,[]);
    assert.equal(result.native,page.info.length);
    assert.equal(result.strokes,outlined?page.info.length:0);
    t.diagnostic(JSON.stringify(result));
  });
  await t.test("Gradient, angle, scale and individual color stops",async t=>{
    const result=await file("gradient.psd",fixture({gradient:true,n:8}));
    assert.deepEqual(result.diff,[]);
    assert.equal(result.native,8);
    assert.ok(result.strokes>0);
    t.diagnostic(JSON.stringify(result));
  });
  await t.test("Legacy effects keep the compact worker route",async()=>{
    const source=fixture({n:8});
    const marker=source.indexOf(Buffer.from("8BIMlfx2"));
    assert.ok(marker>0);
    source.write("TYPO",marker+4,"ascii");
    const r=await file("older.psd",source,true);
    assert.equal(r.degraded,true);
    assert.equal(r.count,8);
  });
  if(process.env.TYPER_TEST_PSD)await t.test("Local external PSD fixture",async t=>{
    const r=await file("sample.psd",fs.readFileSync(process.env.TYPER_TEST_PSD));
    assert.deepEqual(r.diff,[]);
    assert.equal(r.native,r.web);
    t.diagnostic(JSON.stringify(r));
  });
  assert.deepEqual(app.problems,[]);
});
