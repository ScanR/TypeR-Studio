const assert = require("node:assert/strict");
const {boot} = require("./whats-new-demos/harness");
async function main(){
  process.env.PORT = "0";
  const style = {id:"dialog",name:"Dialogue",textProps:{layerText:{textStyleRange:[{from:0,to:10,textStyle:{
    fontPostScriptName:"ArialMT",fontName:"Arial",fontStyleName:"Regular",size:30,color:{red:0,green:0,blue:0}
  }}]}}};
  const {page,browser,server} = await boot({w:1550,h:910,temporary:true,dpr:1,storage:{
    "typer.web.linkedStyles":JSON.stringify([style.id]),
    "typer.web.sfx.guide":"seen","typer.web.storage":JSON.stringify({styles:[style],currentStyleId:style.id,inlineTextShapeR:true,
      textShapeRPerformanceTipShown:true,notFirstTime:false,whatsNewSeen:"3.0",checkUpdates:false}),
  }});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  const panel = page.frames().find(f=>f.url().includes("/panel/"));
  const invoke = key=>page.evaluate(k=>{TypeRApp.lettering.quick[k].action();},key);
  try {
    await page.evaluate(()=>{
      const {ops,app}=TypeRPhotoshop;
      window.doc = ops.newDocument({name:"01.psd",width:800,height:640,resolution:72,background:"#ffffff"});
      const canvas = TypeRPhotoshop.newCanvas(800,640), ctx = canvas.getContext("2d");
      ctx.fillStyle="#aaa"; ctx.fillRect(0,0,800,640);
      ctx.beginPath();ctx.ellipse(400,320,220,154,0,0,2*Math.PI);
      ctx.fillStyle="white";ctx.fill();ctx.lineWidth=5;ctx.stroke();
      TypeRPhotoshop.commitEdit(doc,"Bubble",{layers:[...doc.state.layers,TypeRPhotoshop.newRaster("Balloon",{bitmap:canvas,left:0,top:0})]});
      ops.selectLayer(doc.state.layers.at(-1).id);
      window.line = ops.newText(400,320,"Hello world how are you");
      ops.setTextStyle([line.id],{size:24});
      window.text = ()=>doc.state.layers.find(l=>l.id===line.id);
      TypeRApp.setTool("move");
      window.PS = TypeRPhotoshop;
      window.screenOf = (x,y)=>{
        const b = document.querySelector("#stage").getBoundingClientRect();
        const p = TypeRApp.toScreen(x,y); return [b.x+p[0],b.y+p[1]];
      };
    });
    const reshape = page.locator('.ctxbar [title*="Reshape this bubble"]');
    await reshape.click();
    assert.equal(await page.evaluate(()=>TypeRReshapeTool.session()?.reflow),true);
    await page.evaluate(()=>{window.first = TypeRReshapeTool.session();});
    await invoke("bubble");
    assert.ok(await page.evaluate(()=>first===TypeRReshapeTool.session()));
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(()=>PS.app.tool),"move");
    await invoke("bubble");
    const frame = await page.locator(".reshape-frame").boundingBox();
    await page.mouse.move(frame.x+frame.width,frame.y+frame.height/2);
    await page.mouse.down();
    await page.mouse.move(frame.x+frame.width-60,frame.y+frame.height/2,{steps:5});
    await page.mouse.up();
    await page.waitForFunction(()=>!!doc.stylePreview);
    assert.deepEqual(await page.evaluate(()=>{
      PS.ops.newDocument({name:"Empty",width:240,height:270,resolution:72,background:"#ffffff"});
      PS.ops.newText(120,145,"Isolated");
      TypeRApp.lettering.quick.bubble.action();
      const result = [!!doc.stylePreview,!!TypeRReshapeTool.session(),PS.app.tool];
      PS.setActiveDoc(doc);
      return result;
    }),[false,false,"move"]);
    await invoke("bubble");
    await page.evaluate(()=>{TypeRReshapeTool.session().params.box.right-=130;});
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(()=>text().params.layerText.textKey.includes("\r")),true);
    assert.equal(await page.evaluate(()=>TypeRApp.activeLayer().id),await page.evaluate(()=>line.id));
    await page.evaluate(()=>PS.ops.undo());
    console.log("Bubble from selection and Escape OK");
    await page.evaluate(()=>PS.ops.setTextStroke([line.id],{enabled:true,position:"outer",size:3,opacity:100,color:{r:20,g:20,b:20}}));
    const b = await page.locator(".ctxbar [data-effect=stroke]").boundingBox();
    const drag = async()=>{
      await page.mouse.move(b.x+7,b.y+7);await page.mouse.down();
      await page.mouse.move(b.x+32,b.y+7,{steps:4});
    };
    const h = await page.evaluate(()=>doc.historyIndex);
    await drag();await page.keyboard.press("Escape");await page.mouse.up();
    assert.deepEqual(await page.evaluate(()=>[text().stroke.size,doc.historyIndex]),[3,h]);
    await drag();await page.mouse.up();
    assert.ok(await page.evaluate(()=>text().stroke.size>3));
    assert.equal(await page.evaluate(()=>doc.historyIndex),h+1);
    console.log("Contextual stroke, Escape and one step OK");
    await panel.locator(".preview-textshaper-choice").nth(1).waitFor();
    await page.keyboard.press("Meta+Alt+Shift+x");
    await page.locator(".letter-quick").waitFor();
    await page.keyboard.press("ArrowRight");
    assert.match(await page.locator(".letter-quick").innerText(),/2 ?\//);
    const pageTurn = panel.locator(".preview-textshaper-pager > button:last-child:enabled");
    if (await pageTurn.count()) {
      const current = panel.locator(".preview-textshaper-pager > span:last-of-type");
      const first = await current.innerText();
      for (let i=1;i<3;i++) await page.keyboard.press("ArrowRight");
      assert.notEqual(await current.innerText(),first);
      await page.keyboard.press("ArrowLeft");
      assert.equal(await current.innerText(),first);
    }
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(()=>!!doc.stylePreview),false);
    await invoke("shaper");
    await page.keyboard.press("ArrowRight");
    const chosen = await page.evaluate(()=>doc.stylePreview.layers.get(line.id).params.layerText.textKey);
    await page.keyboard.press("Enter");
    await page.waitForFunction(t=>text().params.layerText.textKey===t,chosen);
    console.log("TextShapeR on canvas OK");
    await page.evaluate(()=>{window.read = TypeRApp.lettering.review.action();});
    const paper = page.locator(".letter-page canvas");
    await paper.waitFor();
    const point = await page.evaluate(()=>{
      const {xMid,yMid} = PS.boxOf(text(),doc);
      const rect = document.querySelector(".letter-page canvas").getBoundingClientRect();
      return {x:xMid*rect.width/doc.width,y:yMid*rect.height/doc.height};
    });
    await paper.click({position:point});
    await page.locator(".letter-note").waitFor();
    await paper.evaluate((image,point)=>{
      const r = image.getBoundingClientRect();
      image.dispatchEvent(new MouseEvent("dblclick",{clientX:r.left+point.x,clientY:r.top+point.y,bubbles:true}));
    },point);
    await page.locator(".letter-edit textarea").fill("Rewritten");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator(".letter-note").count(),0);
    assert.equal(await page.evaluate(()=>text().params.layerText.textKey),"Rewritten");
    await page.locator("dialog[open] .modal__foot .btn--main").click();
    await page.evaluate(()=>read);
    console.log("Reading View double-click edits text without a stray note OK");
    assert.equal(await panel.locator(".studio-link-style").count(),0);
    await panel.locator("textarea.text-area").first().fill("Hello");
    await page.evaluate(async()=>{
      PS.ops.rectangle(200,100,480,230);
      const example = PS.ops.newText(200,130,"Hello");
      const session = {plan:{autoClean:false},styleId:"dialog",layerName:"Hello",pointText:true,text:{params:example.params,target:{x:240,y:160}}};
      await PS.host.smartPasteCommit({documentId:doc.id,sessions:[session]});
      const pastedId = TypeRApp.activeLayer().id;
      window.pastedSize = ()=>doc.state.layers.find(l=>l.id===pastedId).params.layerText.textStyleRange[0].textStyle.size;
    });
    const originalSize = await page.evaluate(()=>pastedSize());
    const size = panel.locator(".style-quick-size-input").first();
    const step = await page.evaluate(()=>doc.historyIndex);
    const editSize = value=>size.evaluate((input,v)=>{
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;
      setter.call(input,v); input.dispatchEvent(new Event("input",{bubbles:true}));
    },value);
    await editSize("40");
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await size.inputValue(),"40");
    assert.deepEqual(await page.evaluate(()=>[pastedSize(),doc.historyIndex]),[originalSize,step]);
    console.log("Panel style changes leave pasted text intact OK");
    await page.evaluate(()=>{
      window.a = PS.ops.newText(350,550,"19");
      window.two = PS.ops.newDocument({name:"02.psd",width:800,height:640,resolution:72,background:"#ffffff"});
      window.b = PS.ops.newText(350,550,"20");
      window.positions = ()=>[[doc,a],[two,b]].map(([d,l])=>PS.boxOf(d.state.layers.find(v=>v.id===l.id),d).yMid);
    });
    await page.locator(".tab").first().click({modifiers:["Shift"]});
    const from = await page.evaluate(()=>positions());
    await page.keyboard.press("Meta+Alt+Shift+k");await page.locator(".letter-similar").waitFor();
    await page.keyboard.press("Shift+ArrowUp");
    assert.deepEqual(await page.evaluate(()=>positions()),from);
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(()=>positions()),from.map(y=>y-10));
    assert.deepEqual(await page.evaluate(()=>{PS.ops.undo();return positions();}),from);
    console.log("Similar layers, preview and grouped undo OK");
    const hit = await page.evaluate(async()=>{
      const S=TypeRSFX;
      TypeRApp.setTool("sfx");
      window.src = await S.newSfx({at:[235,375],text:"BAM",look:{size:52,color:{red:211,green:42,blue:55}}});
      window.dest = await S.newSfx({at:[540,370],text:"POP",look:{size:48,color:{red:5,green:5,blue:5}}});
      const box = PS.boxOf(two.state.layers.find(l=>l.group===src.id && l.sfxPart.role==="letter"),two);
      window.defaults = JSON.stringify(S.defaultsSnapshot());
      return screenOf(box.xMid,box.yMid);
    });
    await page.evaluate(()=>TypeRApp.lettering.sampleItem.action());
    await page.mouse.click(...hit);
    await page.waitForFunction(()=>TypeRSFX.activeSfx()?.sfx.color.red===211);
    assert.deepEqual(await page.evaluate(()=>[TypeRSFX.activeSfx().sfx.text,JSON.stringify(TypeRSFX.defaultsSnapshot())===defaults]),["POP",true]);
    console.log("SFX transfer preserves target and defaults OK");
    const [start,end] = await page.evaluate(()=>{
      const sample = PS.newCanvas(112,60),ctx=sample.getContext("2d");
      ctx.fillStyle="#119944";ctx.fillRect(0,0,45,60);
      ctx.fillStyle="#111111";ctx.fillRect(45,0,8,60);
      ctx.fillStyle="white";ctx.fillRect(53,0,59,60);
      const layer=PS.newRaster("Printed lettering",{bitmap:sample,left:255,top:195});
      PS.commitEdit(two,"Printed sample",{layers:[...two.state.layers,layer]});
      window.beforeSample=two.historyIndex;
      return [screenOf(282,220),screenOf(339,220)];
    });
    for (const key of ["Escape","Enter"]) {
      await page.evaluate(()=>TypeRApp.lettering.sampleItem.action());
      await page.mouse.move(...start);await page.mouse.down();await page.mouse.move(...end,{steps:4});await page.mouse.up();
      await page.locator(".letter-quick").waitFor();
      assert.equal(await page.evaluate(()=>two.historyIndex===beforeSample && !!two.orderPreview),true);
      await page.keyboard.press(key);
      assert.equal(await page.evaluate(()=>!!two.orderPreview),false);
    }
    assert.deepEqual(await page.evaluate(()=>[TypeRSFX.activeSfx().sfx.stroke.size,two.historyIndex-beforeSample]),[8,1]);
    console.log("Printed SFX preview, Escape and one-step apply OK");
    await page.evaluate(()=>TypeRApp.lettering.sampleItem.action());
    await page.evaluate(()=>TypeRApp.setTool("move"));
    assert.equal(await page.locator(".letter-sample").count(),0);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
