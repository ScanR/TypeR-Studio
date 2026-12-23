const assert = require("node:assert/strict");
const {boot} = require("./whats-new-demos/harness");
async function main(){
  process.env.PORT = "0";
  const {page,browser,server} = await boot({temporary:true,dpr:1,storage:{
    "typer.web.storage":JSON.stringify({inlineTextShapeR:true,notFirstTime:false,whatsNewSeen:"3.0",checkUpdates:false}),
  }});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(6000);
  try {
    const panel = page.frames().find(f=>f.url().includes("/panel/"));
    const field = panel.locator("textarea.text-area").first();
    const line = "I can see the lights in the sky";
    await field.fill(line+"\nGoodbye");
    await field.blur();
    const pasted = await page.evaluate(async(line)=>{
      const {ops,host,app}=TypeRPhotoshop;
      const doc = ops.newDocument({name:"01.psd",width:800,height:640,resolution:72,background:"#ffffff"});
      const example = ops.newText(200,350,line);
      ops.rectangle(25,30,450,280);
      const session = {plan:{autoClean:false},layerName:line,pointText:true,text:{params:example.params,target:{x:240,y:160}}};
      await host.smartPasteCommit({documentId:doc.id,sessions:[session]});
      window.text = ()=>TypeRApp.activeLayer();
      window.doc = doc;
      window.placed = text().id;
      return text().scriptLine;
    },line);
    assert.equal(pasted?.raw,line);
    await page.evaluate(()=>TypeRPhotoshop.ops.selectLayer(doc.state.layers.find(l=>l.kind==="text" && l.id!==placed).id));
    await field.click({position:{x:12,y:9}});
    assert.equal(await page.evaluate(()=>text().id===placed),true);
    console.log("Smart Paste link and script navigation OK");
    const choices = panel.locator(".preview-textshaper-choice");
    if (!await choices.count()) {
      const mode = panel.locator('[data-tour="mode-textShapeR"]');
      if (await mode.count() && (await mode.first().getAttribute("aria-pressed"))==="false") await mode.first().click();
    }
    await choices.nth(1).waitFor();
    const old = await page.evaluate(()=>doc.historyIndex);
    await choices.first().hover();
    await page.waitForFunction(()=>doc.stylePreview?.layers.has(placed));
    await choices.first().focus();
    await page.keyboard.press("ArrowRight");
    assert.ok(await choices.nth(1).evaluate(b=>b===document.activeElement));
    await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(()=>[!!doc.stylePreview,doc.historyIndex]),[false,old]);
    console.log("TextShapeR hover, arrows, Escape and unchanged history OK");
    const apply = panel.locator(".letter-apply");
    const proof = () => page.evaluate(()=>{
      const current = doc.state.layers.find(l=>l.id===placed);
      return [current.scriptLine.raw,doc.historyIndex,!!doc.stylePreview];
    });
    const edit = async (start,end,value) => {
      await field.focus();
      await field.evaluate((el,[a,b])=>el.setSelectionRange(a,b),[start,end]);
      await page.keyboard.insertText(value);
    };
    const fixed = line.replace("lights","stars");
    await edit(14,20,"stars");
    await apply.waitFor();
    assert.deepEqual(await proof(),[line,old,true]);
    assert.equal(await page.evaluate(()=>doc.stylePreview.layers.get(placed).scriptLine.raw),fixed);
    await page.keyboard.press("Alt+Enter");
    assert.deepEqual(await proof(),[fixed,old+1,false]);
    assert.equal(await page.locator("dialog[open]").count(),0);
    await page.evaluate(()=>TypeRPhotoshop.ops.undo());
    assert.deepEqual(await proof(),[line,old,false]);
    await page.evaluate(()=>TypeRPhotoshop.ops.redo());
    await edit(14,19,"moon");
    await apply.click();
    assert.deepEqual(await proof(),[fixed.replace("stars","moon"),old+2,false]);
    console.log("Single-line preview, Alt+Enter, click, undo and redo OK");
    await field.focus();
    await field.evaluate(el=>el.setSelectionRange(14,18));
    await page.keyboard.press("Backspace");
    await page.keyboard.type("clouds");
    await apply.waitFor();
    // The button may already be visible for the previous keystroke.
    await page.waitForFunction(()=>doc.stylePreview?.layers.get(placed)?.scriptLine.raw.includes("clouds"));
    assert.equal(await page.evaluate(()=>doc.stylePreview.layers.get(placed).scriptLine.raw),fixed.replace("stars","clouds"));
    await page.keyboard.press("Escape");
    assert.deepEqual(await proof(),[fixed.replace("stars","moon"),old+2,false]);
    assert.equal(await apply.count(),0);
    const noPreview = async () => {
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
      assert.equal(await apply.count(),0);
      assert.equal(await page.evaluate(()=>!!doc.stylePreview),false);
    };
    await field.fill("A new line\n"+fixed+"\nGoodbye");
    await noPreview();
    await field.fill("A new line\nHello\nGoodbye");
    await page.evaluate(()=>{window.free = TypeRPhotoshop.ops.newText(200,280,"Hello").id;});
    await edit(11,16,"Welcome");
    await apply.click();
    assert.equal(await page.evaluate(()=>doc.state.layers.find(l=>l.id===free).scriptLine.raw),"Welcome");
    await page.evaluate(()=>{
      const layers = doc.state.layers.map(l=>l.id===free ? {...l,params:{...l.params,layerText:{...l.params.layerText,textKey:"Local"}}} : l);
      TypeRPhotoshop.commitEdit(doc,"Local change",{layers});
    });
    await edit(11,18,"Test");
    await noPreview();
    await field.fill("Hello\nHello");
    await page.evaluate(()=>TypeRPhotoshop.ops.newText(100,300,"Hello"));
    await edit(0,5,"Another");
    await noPreview();
    await field.fill("Start\nClose");
    await page.evaluate(()=>TypeRPhotoshop.ops.newText(200,280,"Start"));
    await edit(0,5,"Ready");
    await apply.waitFor();
    await page.keyboard.press("ArrowDown");
    await noPreview();
    assert.equal(await page.evaluate(()=>text().params.layerText.textKey),"Start");
    console.log("Escape, inserted lines, automatic binding, local edits and repeated lines OK");
    assert.deepEqual(errors,[]);
  } finally {await browser.close();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
