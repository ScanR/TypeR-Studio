// Exercise the real save paths in a temporary profile. Supply the batch
// inputs in memory so the test cannot write to a user's folder.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { page, server, browser } = await boot({ temporary: true, storage: {
    "typer.web.storage":JSON.stringify({ notFirstTime:false,whatsNewSeen:"3.0",checkUpdates:false }),
  }});
  try {
    page.setDefaultTimeout(5000);
    const source = fs.readFileSync(path.join(__dirname,"../web/app.js"),"utf8")
      .replace("const choice = await askBatchSave();","const choice = window.batchInputs;");
    await page.route("**/web/app.js",r => r.fulfill({ contentType:"application/javascript",body:source }));
    await page.reload();
    const guard = await page.evaluate(async () => {
      const doc = TypeRPhotoshop.ops.newDocument({ name:"source.psd",width:32,height:32,resolution:72,background:"#ffffff" });
      // Simulate the depth retained from the header, not 16-bit pixel editing.
      doc.psd = {source:{colorMode:3,bitsPerChannel:16}};
      let requested, picked = 0;
      const writes = window.writes = [];
      const file = name => ({
        name,kind:"file",isSameEntry:async other => other.name === name,
        createWritable:async () => ({write:async data => writes.push([name,data.size]),close:async () => {}}),
        getFile:async () => new File(["data"],name),
      });
      doc.handle = file(doc.name);
      window.showSaveFilePicker = async options => {
        picked++;
        requested = options.suggestedName;
        return file(doc.name);
      };
      const auto = await TypeRApp.save(doc,{automatic:true});
      const manual = await TypeRApp.save(doc);
      window.batchInputs = {
        items:[{doc,name:doc.name,path:[]}],
        settings:{formats:{psd:true},formatFolders:false},
        root:{getFileHandle: async (name,options) => {
          if (!options?.create && !["source.psd","source copy.psd"].includes(name)) throw new DOMException(name,"NotFoundError");
          return file(name);
        }},
      };
      return {auto,manual,picked,requested,total:writes.length};
    });
    assert.deepEqual(guard,{auto:false,manual:false,picked:1,requested:"source copy.psd",total:0});
    for (const proceed of [false,true]) {
      await page.evaluate(() => { window.done = TypeRApp.batchSave(); });
      const modal = page.locator("dialog.modal--form[open]");
      await modal.waitFor();
      assert.match(await modal.textContent(),/source.psd.*16 bits/);
      assert.equal(await page.evaluate(() => writes.length),0);
      await modal.locator(proceed ? ".btn--main" : ".modal__foot .btn:not(.btn--main)").click();
      await page.evaluate(() => window.done);
    }
    const writes = await page.evaluate(() => window.writes);
    assert.equal(writes.length,1);
    assert.equal(writes[0][0],"source copy (2).psd");
    assert.ok(writes[0][1] > 100);
    // A text with words left out of its box is reported; one that only ends with empty lines isn't
    await page.evaluate(() => {
      const { app, ops } = TypeRPhotoshop;
      const doc = ops.newDocument({ name:"texts.psd",width:800,height:800,resolution:72,background:"#ffffff" });
      const boxed = (name,textKey,height) => {
        const { id } = ops.newText(100,100,textKey);
        ops.setLayers(doc.state.layers.map((l) => l.id !== id ? l : { ...l,name,raster:null,source:null,params:{ ...l.params,
          layerText:{ ...l.params.layerText,textShape:[{ textType:"box",orientation:"horizontal",box:{ width:600,height } }] } } }),"Box");
      };
      boxed("Whole","One\rtwo",400);
      boxed("Blank end","One\r\r\r\r",60);
      boxed("Cut","One\rtwo\rthree\rfour",60);
      if (app.doc !== doc) throw Error("Not in front");
      window.batchInputs.items = [{doc,name:doc.name,path:[]}];
      window.done = TypeRApp.batchSave();
    });
    const modal = page.locator("dialog.modal--form[open]");
    await modal.waitFor();
    assert.deepEqual(await modal.locator(".studio-list .btn").allTextContents(),["texts.psd · Cut · Text cut off: enlarge its box"]);
    await modal.locator(".modal__foot .btn:not(.btn--main)").click();
    await page.evaluate(() => window.done);
    assert.equal(await page.evaluate(() => window.writes.length),1);
    console.log("Preflight, cut texts, cancel, 16-bit source protection and batch copy collision OK");
  } finally { await browser.close(); server.close(); }
}
main().catch(e=>{ console.error(e);process.exit(1); });
