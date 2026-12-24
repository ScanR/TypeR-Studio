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
    // Straight to the files: no dialog to answer first
    await page.evaluate(() => TypeRApp.batchSave());
    assert.equal(await page.locator("dialog[open]").count(),0);
    const writes = await page.evaluate(() => window.writes);
    assert.equal(writes.length,1);
    assert.equal(writes[0][0],"source copy (2).psd");
    assert.ok(writes[0][1] > 100);

    // A closed PSD an action rewrites: only its header says what it would lose
    const closed = await page.evaluate(async () => {
      const { ops } = TypeRPhotoshop;
      const read = ops.readDetached, names = [];
      ops.readDetached = async (file,name) => ops.newDocument({ name,width:32,height:32,resolution:72,background:"#ffffff" });
      const header = (depth,mode) => {
        const view = new DataView(new ArrayBuffer(26));
        view.setUint32(0,0x38425053);
        view.setUint16(22,depth);
        view.setUint16(24,mode);
        return view.buffer;
      };
      const item = (name,depth,mode) => ({ name,path:[],file:new File([header(depth,mode)],name) });
      window.batchInputs = {
        items:[item("deep.psd",16,3),item("cmyk.psd",8,4),item("plain.psd",8,3)],
        action:{ name:"Nothing",items:[] },
        settings:{formats:{psd:true},formatFolders:false},
        root:{getFileHandle: async (name,options) => {
          if (!options?.create) throw new DOMException(name,"NotFoundError");
          return { name,kind:"file",createWritable:async () => ({write:async () => names.push(name),close:async () => {}}),getFile:async () => new File(["data"],name) };
        }},
      };
      try { await TypeRApp.batchSave(); } finally { ops.readDetached = read; }
      return names;
    });
    assert.deepEqual(closed,["deep copy.psd","cmyk copy.psd","plain.psd"]);
    console.log("Batch Save without a dialog, 16-bit and CMYK source protection and copy collision OK");
  } finally { await browser.close(); server.close(); }
}
main().catch(e=>{ console.error(e);process.exit(1); });
