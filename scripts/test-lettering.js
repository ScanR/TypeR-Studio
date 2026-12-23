const assert = require("node:assert/strict");
const {boot} = require("./whats-new-demos/harness");
async function main() {
  process.env.PORT = "0";
  const {page,browser,server} = await boot({temporary:true,storage:{
    "typer.web.storage":JSON.stringify({notFirstTime:false,whatsNewSeen:"3.0",checkUpdates:false}),
  }});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  try {
    await page.evaluate(()=>{
      const {app,ops} = TypeRPhotoshop;
      window.cmd = label=>TypeRApp.MENUS.flatMap(([,items])=>items).find(i=>i?.label===label);
      window.run = label=>{
        const item = cmd(label);
        if (!item?.enabled()) throw Error("Disabled "+label);
        window.pending = item.action();
      };
      window.makePage = name => ops.newDocument({name,width:600,height:800,background:"#ffffff",resolution:72});
      window.a = makePage("01.psd");
      window.idA = ops.newText(250,220,"First line").id;
      window.l = d => d.state.layers.find(l=>l.kind==="text");
      window.style = d => l(d).params.layerText.textStyleRange[0].textStyle;
      window.words = d => l(d).params.layerText.textKey;
      if (cmd("Link Text Style…") || cmd("Sync Text Style…")) throw Error("Unexpected text style command");
    });
    const details = await page.evaluate(async()=>{
      const {ops} = TypeRPhotoshop;
      const n = a.historyIndex;
      ops.setTextStyle([idA],{tracking:21},null,"scrub");
      ops.setTextStyle([idA],{tracking:22},null,"scrub");
      if (a.historyIndex !== n+1) throw Error("Multiple steps for a single slider");
      const before = style(a).size;
      window.b = makePage("02.psd");
      window.idB = ops.newText(250,220,"Second\rline").id;
      ops.setTextStyle([idB],{fauxItalic:true},null,null,[7,11]);
      ops.setTextStyle([idB],{size:40,tracking:45},null,"scrub");
      ops.setTextStyle([idB],{size:42,tracking:50},null,"scrub");
      const snap = [style(a).size===before,style(a).tracking,style(b).size];
      ops.undo();
      snap.push(style(a).tracking!==50,style(b).size!==42);
      ops.redo();
      snap.push(style(a).tracking,style(b).size);
      const read = await TypeRPSD.read(await TypeRPSD.write(b),"02.psd");
      snap.push(read.layers.find(l=>l.kind==="text").params.layerText.textStyleRange[0].textStyle.size);
      return snap;
    });
    assert.deepEqual(details,[true,22,42,true,true,22,42,42]);
    console.log("Independent text styles, slider undo/redo and PSD OK");
    const panel = page.frames().find(f=>f.url().includes("/panel/"));
    const field = panel.locator("textarea.text-area").first();
    await field.fill("First line\nSecond line");
    await field.blur();
    await page.evaluate(()=>run("Link Script Line…"));
    await page.locator("dialog[open] select").selectOption("1");
    const submit = async()=>page.locator("dialog[open] .modal__foot .btn--main").click();
    await submit();
    await page.evaluate(()=>pending);
    assert.equal(await page.evaluate(()=>l(b).scriptLine.at),1);
    await field.fill("First line\nAnother line");
    await field.blur();
    await page.evaluate(()=>run("Update from Script…"));
    await submit();
    await page.waitForSelector(".studio-choice");
    assert.equal(await page.locator(".studio-choice input").first().isChecked(),false);
    await page.locator(".studio-choice input").first().check();
    await submit();
    await page.evaluate(()=>pending);
    assert.equal(await page.evaluate(()=>words(b)),"Another\rline");
    assert.ok(await page.evaluate(()=>l(b).params.layerText.textStyleRange.some(r=>r.from===8 && r.textStyle.fauxItalic)));
    console.log("Panel line binding and update OK");
    await page.evaluate(()=>run("Reading View…"));
    await page.locator(".letter-page canvas").click({position:{x:120,y:150}});
    await page.locator(".letter-note textarea").fill("Spacing");
    await page.locator(".letter-side > button").click();
    await submit();
    const meta = await page.evaluate(async()=>{
      await pending;
      const bytes = await TypeRPSD.write(b);
      const worker = new Worker("flow-worker.js");
      const preview = await new Promise((resolve,reject)=>{
        worker.onmessage = ({data})=>{ if (data.id===1) resolve(data); };
        worker.onerror = reject;
        worker.postMessage({id:1,ask:"reading",file:new File([bytes],"02.psd"),longest:1500});
      });
      worker.terminate();
      if (!preview.bitmap || TypeRPSD.readingOfXmp(preview.xmp)?.notes[0].text !== "Spacing") throw Error("Missing Flow preview or notes "+JSON.stringify([Object.keys(preview),preview.whole,preview.xmp?.length,TypeRPSD.readingOfXmp(preview.xmp),preview.error]));
      preview.bitmap.close();
      const read = await TypeRPSD.read(bytes,"02.psd");
      const info = read.resources.find(r=>r.kind==="reading").data;
      return [info.approved,info.notes[0].text,read.layers.find(l=>l.scriptLine)?.scriptLine?.raw];
    });
    assert.deepEqual(meta,[true,"Spacing","Another line"]);
    await page.evaluate(()=>run("Reading View…"));
    await page.locator(".letter-note textarea").fill("Discard");
    await page.keyboard.press("Escape");
    await page.getByRole("button",{name:"Don't save",exact:true}).click();
    assert.equal(await page.evaluate(()=>b.state.resources.find(r=>r.kind==="reading").data.notes[0].text),"Spacing");
    console.log("Annotations, approval, cancellation, script link and PSD OK");
    await page.evaluate(()=>run("Edit Layers Across Pages…"));
    await page.locator(".letter-layers input").first().check();
    await page.locator(".letter-layers input").last().check();
    await page.locator("dialog[open] input[type=number]").first().fill("17");
    const moved = await page.evaluate(()=>[a,b].map(d=>TypeRPhotoshop.boxOf(l(d),d).xMid));
    await submit();
    assert.deepEqual(await page.evaluate(async()=>{
      await pending;
      const {ops,boxOf} = TypeRPhotoshop;
      const x = () => [a,b].map(d=>Math.round(boxOf(l(d),d).xMid));
      const after = x();
      ops.undo();
      const undone = x();
      ops.redo();
      const approved = b.state.resources.find(r=>r.kind==="reading").data.approved;
      return [after,undone,approved];
    }),[moved.map(v=>Math.round(v)+17),moved.map(Math.round),false]);
    console.log("Multi-page layers and approval reset OK");
    const index = await page.evaluate(()=>{
      const {ops,commitEdit}=TypeRPhotoshop;
      commitEdit(a,"Local edit",{layers:[...a.state.layers]});
      ops.undo();
      return [a.historyIndex,b.historyIndex];
    });
    await submit();
    assert.deepEqual(await page.evaluate(()=>[a.historyIndex,b.historyIndex]),[index[0],index[1]-1]);
    console.log("Undo with conflicting history stays local OK");
    const sample = await page.evaluate(()=>{
      const c=TypeRPhotoshop.newCanvas(100,50),ctx=c.getContext("2d");
      ctx.fillStyle="#111";ctx.fillRect(0,0,100,50);
      ctx.fillStyle="#fa5";ctx.fillRect(20,0,6,50);
      return TypeRApp.lettering.sample(ctx,[5,10],[35,10]);
    });
    assert.deepEqual(sample.stroke,{size:6,color:{r:255,g:170,b:85},enabled:true});
    assert.deepEqual(errors,[]);
    console.log("SFX sample OK");
  } finally {await browser.close();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
