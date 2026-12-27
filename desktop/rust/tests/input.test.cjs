"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
test("Native clicks place the caret on the visible line after a script is replaced",{
  skip:!["linux","darwin","win32"].includes(process.platform)
},async t=>{
  const work=workspace(),page=await launch({...work,options:{harness:true}});
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  await page.waitForFunction(()=>document.querySelector("#panel-frame")?.contentDocument?.querySelector("textarea.text-area"));
  await require("./dom.cjs")(page);
  const panel=page.frames().find(frame=>frame.url().includes("/panel/"));
  const field=panel.locator("textarea.text-area").first();
  const lines=Array.from({length:10},(_,i)=>"Line "+i+" · 日 à");
  const script=lines.join("\n");
  const read=()=>field.evaluate(e=>[e.value,e.selectionStart,e.selectionEnd,e===e.ownerDocument.activeElement]);
  await field.fill("Start here");
  await field.fill(script);
  assert.deepEqual(await read(),[script,script.length,script.length,true]);
  await field.blur();
  await panel.waitForFunction(()=>document.querySelector('[data-line-index="9"]'));
  const box=await field.evaluate(e=>{
    const f=e.ownerDocument.defaultView.frameElement.getBoundingClientRect();
    const r=e.getBoundingClientRect();
    const css=e.ownerDocument.defaultView.getComputedStyle(e);
    e.clicks=[];
    e.addEventListener("click",event=>e.clicks.push([event.isTrusted,e.ownerDocument.defaultView.navigator.userActivation?.isActive]));
    return [r.left+f.left+12,r.top+f.top+parseFloat(css.paddingTop),parseFloat(css.lineHeight)];
  });
  const [x,y,step]=box;
  assert.ok(step>0);
  for(const n of [0,5,1,6,2,7,3,8,4,9]){
    await page.mouse.click(x,y+step*(n+0.4));
    const [value,start,end,focused]=await read();
    assert.equal(value,script);
    assert.equal(start,end);
    assert.equal(focused,true);
    assert.equal(script.slice(0,start).split("\n").length-1,n,"clicked row "+n);
  }
  assert.deepEqual(await field.evaluate(e=>e.clicks),Array.from({length:10},()=>[true,true]));
  await field.evaluate(e=>e.setSelectionRange(0,4));
  await page.keyboard.press("a");
  const edited="a"+script.slice(4);
  await panel.waitForFunction(v=>document.querySelector("textarea.text-area").value===v,edited);
  assert.deepEqual(await read(),[edited,1,1,true]);
  await page.keyboard.press("ControlOrMeta+z");
  await panel.waitForFunction(v=>document.querySelector("textarea.text-area").value===v,script);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await panel.waitForFunction(v=>document.querySelector("textarea.text-area").value===v,edited);
  assert.equal((await read())[3],true);
  await page.mouse.click(x,y+step*0.4);
  const [value,pos]=await read();
  assert.equal(value,edited);
  assert.ok(pos<edited.indexOf("\n"));
  assert.deepEqual(page.problems,[]);
});
