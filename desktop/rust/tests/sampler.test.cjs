"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
// Testing builds consume only this page's simulated picker replies. The
// native input driver never reads a pixel from the user's screen.
test("Pick from the screen requires a gesture and previews an sRGB colour in the editor",
    {skip:process.platform==="win32"},async t=>{
  const work=workspace(),page=await launch({...work,options:{harness:true}});
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  await require("./dom.cjs")(page);
  await page.waitForFunction(()=>window.TypeRPhotoshop&&document.body&&!document.querySelector("dialog[open]"));
  const at=async selector=>{
    const point=await page.evaluate(selector=>{
      const element=document.querySelector(selector);
      if(!element)throw Error("Missing "+selector);
      const rect=element.getBoundingClientRect();
      return [rect.left+rect.width/2,rect.top+rect.height/2];
    },selector);
    await page.mouse.click(...point);
  };
  const button="#sample-colour";
  const first=await page.evaluate(async()=>{
    const sample=document.createElement("button");
    sample.id="sample-colour";sample.textContent="Sample";
    sample.style="position:fixed;top:97px;left:226px;width:154px;height:53px;z-index:2147483647";
    const field=document.createElement("input");
    field.type="color";field.id="editor-colour";field.value="#1200aa";
    document.body.append(sample,field);
    window.responses=[];
    const pick=async opts=>{
      try{return (await new EyeDropper().open(opts)).sRGBHex;}
      catch(e){return e.name;}
    };
    sample.onclick=async()=>{
      const aborted=new AbortController();aborted.abort();
      const p=pick({signal:aborted.signal});
      const q=pick(),r=pick();
      window.responses.push(await Promise.all([p,q,r]));
    };
    sample.click();
    return pick();
  });
  assert.equal(first,"NotAllowedError");
  const next=async(n,expected)=>{
    await page.waitForFunction(n=>window.responses.length>=n,n);
    assert.deepEqual(await page.evaluate(n=>window.responses[n-1],n),expected);
  };
  await next(1,Array(3).fill("NotAllowedError"));
  await page.ask({cmd:"sample",rgb:[0.2,0.6,1]});
  await at(button);
  await next(2,["AbortError","#3399ff","InvalidStateError"]);
  await at(button);
  await next(3,["AbortError","AbortError","InvalidStateError"]);
  const value=()=>page.evaluate(()=>document.querySelector("#editor-colour").value);
  const drop=".picker__right .btn:last-of-type";
  for(const [which,final]of [[2,"#1200aa"],[1,"#e63380"]]){
    await page.evaluate(()=>document.querySelector("#editor-colour").click());
    await page.waitForFunction(()=>document.querySelector("dialog.modal--picker[open] .picker__right"));
    await page.ask({cmd:"sample",rgb:[230/255,51/255,128/255]});
    await at(drop);
    await page.waitForFunction(()=>document.querySelector("#editor-colour").value==="#e63380",null,3000);
    await at(".picker__right .btn:nth-of-type("+which+")");
    await page.waitForFunction(()=>!document.querySelector("dialog.modal--picker[open]"));
    assert.equal(await value(),final);
  }
  assert.deepEqual(page.problems,[]);
});
