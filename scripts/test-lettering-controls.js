const assert = require("node:assert/strict");
const {boot} = require("./whats-new-demos/harness");
async function main(){
  process.env.PORT = "0";
  const {page,browser,server} = await boot({temporary:true,dpr:1,storage:{
    "typer.web.storage":JSON.stringify({notFirstTime:false,whatsNewSeen:"3.0",checkUpdates:false}),
  }});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  try {
    await page.evaluate(()=>{
      const {ops,app} = TypeRPhotoshop;
      const doc = ops.newDocument({name:"Bubble",width:800,height:640,resolution:72,background:"#ffffff"});
      const canvas = TypeRPhotoshop.newCanvas(800,640), ctx = canvas.getContext("2d");
      ctx.fillStyle = "#aaa"; ctx.fillRect(0,0,800,640);
      ctx.beginPath();ctx.ellipse(400,320,220,154,0,0,2*Math.PI);
      ctx.fillStyle = "white";ctx.fill();ctx.lineWidth=5;ctx.stroke();
      TypeRPhotoshop.commitEdit(doc,"Bubble",{layers:[...doc.state.layers,TypeRPhotoshop.newRaster("Balloon",{bitmap:canvas,left:0,top:0})]});
      window.line = ops.newText(400,320,"Hello world how are you");
      ops.setTextStyle([line.id],{size:24});
      window.text = ()=>doc.state.layers.find(l=>l.id===line.id);
      TypeRApp.setTool("sfx");
      TypeRApp.setTool("move");
      window.runFx = label=>TypeRApp.MENUS.flatMap(([,items])=>items).filter(Boolean).flatMap(i=>i.submenu||[i]).find(i=>i?.label===label).action();
    });
    for (const effect of ["Drop Shadow…","Stroke…","Outer Glow…"]) {
      await page.evaluate(label=>{runFx(label);},effect);
      await page.locator(".letter-fx-hint").waitFor();
      const [x,y] = await page.evaluate(()=>{
        const stage = document.querySelector("#stage").getBoundingClientRect();
        const dialog = document.querySelector(".fxdlg").getBoundingClientRect();
        return [dialog.left-stage.left>stage.right-dialog.right ? stage.left+5 : stage.right-45,stage.top+10];
      });
      const value = ()=>page.evaluate(label=>{
        const l=text();
        return label==="Drop Shadow…" ? l.effects?.dropShadow?.distance : label==="Stroke…" ? l.stroke?.size : l.effects?.outerGlow?.size;
      },effect);
      const old = await value();
      await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+26,y+11,{steps:5});await page.mouse.up();
      assert.ok(await value()>old,effect+" failed "+JSON.stringify([old,await value()]));
      await page.locator(".fxdlg").getByText("Cancel",{exact:true}).click();
    }
    console.log("Direct drag of shadow, stroke and glow OK");
    const shape = await page.evaluate(async()=>{
      TypeRApp.setTool("reshape");
      const R=TypeRReshapeTool;
      if (!R.begin(430,260)) throw Error("No bubble");
      const s=R.session();
      if (!s.type) throw Error("No text "+JSON.stringify(TypeRPhotoshop.frameOf(text(),s.doc)));
      const before = text().params.layerText.textKey;
      const flow = [...document.querySelectorAll("button")].find(b=>b.textContent==="Reflow text");
      s.params.box.right -= 142;
      flow.click();
      await new Promise(requestAnimationFrame);
      const shown = s.doc.stylePreview?.layers.get(line.id)?.params.layerText.textKey;
      R.commit();
      const after = text().params.layerText.textKey;
      TypeRPhotoshop.ops.undo();
      return [before,shown,after,text().params.layerText.textKey];
    });
    assert.ok(shape[1]?.includes("\r"),JSON.stringify(shape));
    assert.equal(shape[1],shape[2]);
    assert.equal(shape[0],shape[3]);
    assert.deepEqual(errors,[]);
    console.log("Reflow preview, apply and single undo OK");
  } finally {await browser.close();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
