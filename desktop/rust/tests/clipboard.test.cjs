"use strict";
// Only the automation build's private named pasteboard, never the user's
// system clipboard. Windows uses the WebView2 host permission instead.
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Private platform clipboard, gestures and real editor actions",{skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const denied=await app.evaluate(async()=>{
    window.__typerMenu?.("-1:-1","invalid");
    window.dispatchEvent(new KeyboardEvent("keydown",{code:"KeyV",metaKey:true}));
    const answer=[];
    for(const action of [()=>navigator.clipboard.readText(),()=>navigator.clipboard.read(),()=>navigator.clipboard.writeText("forbidden")]){
      try{await action();answer.push("accepted");}catch(e){answer.push(e.name);}
    }
    return answer;
  });
  assert.deepEqual(denied,["NotAllowedError","NotAllowedError","NotAllowedError"]);
  await app.evaluate(()=>{
    window.runClipboard=false;
    TypeRDesktop.onMenuAction(id=>{if(id==="-1:-1")window.runClipboard=true;});
  });
  app.send({cmd:"menu",action:"-1:-1"});
  await app.waitForFunction(()=>window.runClipboard);
  const image=await app.evaluate(async()=>{
    const board=navigator.clipboard;
    await board.writeText("Ici 漫画 !\nÇa va ?");
    const text=await board.readText();
    const before=(await board.read()).length;
    const c=document.createElement("canvas");
    c.width=177;c.height=133;
    const ctx=c.getContext("2d");ctx.fillStyle="#a632ff";ctx.fillRect(1,2,170,125);
    const png=await new Promise(r=>c.toBlob(r));
    await board.write([new ClipboardItem({"image/png":png})]);
    const [item]=await board.read();
    const bitmap=await createImageBitmap(await item.getType("image/png"));
    ctx.clearRect(0,0,c.width,c.height);ctx.drawImage(bitmap,0,0);
    const result={text,before,size:[bitmap.width,bitmap.height],
      corner:[...ctx.getImageData(0,0,1,1).data],ink:[...ctx.getImageData(12,10,1,1).data]};
    bitmap.close();
    window.clipboardAction=label=>{
      const item=TypeRApp.MENUS.flatMap(([,rows])=>rows).find(row=>row?.label===label);
      if(!item)throw Error(label);
      return item.action();
    };
    await clipboardAction("New from Clipboard");
    return result;
  });
  assert.deepEqual(image,{text:"Ici 漫画 !\nÇa va ?",before:0,size:[177,133],corner:[0,0,0,0],ink:[166,50,255,255]});
  await app.waitForFunction(()=>TypeRPhotoshop.app.doc?.width===177);
  const size=await app.evaluate(async()=>{
    const doc=TypeRPhotoshop.app.doc;
    await navigator.clipboard.writeText("erase first");
    await clipboardAction("Copy");
    const [item]=await navigator.clipboard.read();
    const bmp=await createImageBitmap(await item.getType("image/png"));
    const out=[doc.width,doc.height,bmp.width,bmp.height];
    bmp.close();
    return out;
  });
  assert.deepEqual(size,[177,133,177,133]);
  assert.deepEqual(app.problems,[]);
});
test("Mac editing commands require keyboard input in the active field",{skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await require("./input.cjs")(app);
  await app.evaluate(()=>{
    const input=document.createElement("textarea");
    input.value="Sélection";
    document.body.append(input);input.select();input.focus();
    TypeRDesktop.textEdit("paste");
    input.dispatchEvent(new KeyboardEvent("keydown",{metaKey:true,code:"KeyV",key:"v",bubbles:true}));
  });
  const commands=()=>app.events.filter(e=>e.event==="text-edit").map(e=>e.data);
  assert.deepEqual(commands(),[]);
  for(const key of ["c","x","v"]){
    const event=require("node:events").once(app.inbox,"text-edit",{signal:AbortSignal.timeout(2500)});
    await Promise.all([event,app.keyboard.press("Meta+"+key)]);
  }
  assert.deepEqual(commands(),["copy","cut","paste"]);
});
