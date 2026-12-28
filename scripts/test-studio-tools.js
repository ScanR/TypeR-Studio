const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");
async function main() {
  process.env.PORT = "0";
  const { page, server, browser } = await boot({ temporary:true, storage:{
    "typer.web.storage":JSON.stringify({notFirstTime:false,whatsNewSeen:"3.0",checkUpdates:false}),
  }});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", e => { if (e.type() === "error" && !e.text().includes("Permissions policy")) errors.push(e.text()); });
  try {
    await page.evaluate(() => {
      const {ops,app} = TypeRPhotoshop;
      ops.newDocument({ name:"sheet",width:64,height:64,resolution:72,background:"#808080" });
      window.runItem = (label,values = [],cancel = false) => {
        const item = TypeRApp.MENUS.flatMap(([,items]) => items).filter(Boolean).flatMap((i) => i.submenu || [i]).find((i) => i && (i.id === label || i.label === label));
        if (!item || !item.enabled()) throw Error("Disabled "+label);
        const pending = item.action();
        window.answer(values,cancel);
        return pending;
      };
      window.answer = (values,cancel = false) => {
        const modal = document.querySelector("dialog.modal--form[open]");
        if (!modal) throw Error("Missing dialog");
        const inputs = modal.querySelectorAll("form input:not([aria-hidden]), form select");
        values.forEach((v,i) => {
          if (v == null) return;
          const el = inputs[i];
          if (el.type === "checkbox") el.checked = v;
          else el.value = v;
          el.dispatchEvent(new Event("input",{bubbles:true}));
          el.dispatchEvent(new Event("change",{bubbles:true}));
        });
        modal.querySelector(cancel ? ".modal__foot .btn" : ".btn--main").click();
        if (modal.open) throw Error("Dialog "+modal.textContent+" invalid");
      };
    });
    const adjustments = await page.evaluate(async () => {
      const ps = TypeRPhotoshop, doc = ps.app.doc;
      const ag = await TypeRPSD.library(), types = [];
      for (const key of Object.keys(TypeRComposite.types)) {
        await runItem("adjustment:"+key,key === "levels" ? ["3",20,1.3,207,8,238] : key === "curves" ? ["3"] : []);
        if (!doc.state.layers.at(-1).adjustment) throw Error(key+" not added");
        const data = await TypeRPSD.write(doc);
        const saved = ag.readPsd(data,{throwForMissingFeatures:true,throwForMissingFeaturesInLayer:false,logMissingFeatures:false});
        const value = saved.children.at(-1).adjustment;
        if (key === "levels" && (value.channels[3].shadowInput !== 20 || value.channels[3].highlightOutput !== 238 ||
            value.channels[3].midtoneInput !== 1.3 || value.channels[1].shadowInput !== 0)) throw Error(JSON.stringify(value));
        if (key === "curves" && value.channels[3]?.at(-1)?.output !== 255) throw Error(JSON.stringify(value));
        types.push(value?.type);
        ps.ops.undo();
      }
      return types;
    });
    assert.equal(adjustments.length,9);
    assert.ok(adjustments.every(Boolean),JSON.stringify(adjustments));
    console.log("PSD adjustments",adjustments.join(", "));
    const selection = await page.evaluate(async () => {
      const {ops,app} = TypeRPhotoshop;
      const doc = app.doc;
      ops.selectAll();
      await runItem("Transform Selection…",[12,12,30,30]);
      await runItem("Select and Mask…",[0,2]);
      await runItem("Save Selection…",["alpha"]);
      await runItem("New Layer Comp…",["before"]);
      await runItem("adjustment:threshold",[150]);
      const buf = await TypeRPSD.write(doc);
      const read = await TypeRPSD.read(buf,"read.psd");
      const layer = doc.state.layers.at(-1);
      const old = layer.mask.canvas;
      ops.setMaskTarget(layer.id,"mask");
      await runItem("Add Noise…");
      if (doc.state.layers.at(-1).mask.canvas === old || !doc.state.layers.at(-1).adjustment) throw Error("Mask not filtered");
      ops.undo();
      ops.setMaskTarget(null);
      return [doc.state.layers.at(-1).mask?.defaultColor,read.layers.at(-1).mask?.defaultColor,read.resources.map(e=>e.name),read.layers.at(-1).raw.adjustment.level];
    });
    assert.deepEqual(selection,[0,0,["alpha","before"],150]);
    console.log("Selection, mask, comp and PSD resources OK");
    const filters = await page.evaluate(async () => {
      const {app,ops} = TypeRPhotoshop;
      const doc = app.doc;
      ops.undo(); ops.deselect();
      const action = TypeRATN.action("Clean up",[]);
      TypeRActions.startRecording(action);
      const names = [];
      for (const key of ["Median…","Dust & Scratches…","Unsharp Mask…","Add Noise…"]) {
        await runItem(key);
        names.push(doc.history[doc.historyIndex].name);
      }
      TypeRActions.stopRecording();
      const events = action.items.map(i => i.event).join(",");
      if (events !== "median,dustAndScratches,unsharpMask,addNoise") throw Error("Recorded "+events);
      const before = doc.historyIndex;
      const result = await TypeRActions.playForBatch(action,doc);
      if (result.error || doc.historyIndex === before) throw Error(result.error || "Playback failed");
      return names;
    });
    assert.deepEqual(filters,["Median","Dust & Scratches","Unsharp Mask","Add Noise"]);
    console.log("Four filter commands OK");
    for (const [command, label] of [["perspectivePixels","Perspective"],["Warp…","Warp"],["Liquify…","Liquify"]]) {
      await page.evaluate((command) => {
        const item = TypeRApp.MENUS.flatMap(([,items]) => items).find(i => i && (i.id === command || i.label === command));
        window.deformDone = item.action();
      },command);
      const canvas = page.locator(".studio-deform canvas");
      const b = await canvas.boundingBox();
      await page.mouse.move(b.x+3,b.y+3);
      await page.mouse.down();
      await page.mouse.move(b.x+b.width*0.2,b.y+b.height*0.2,{steps:5});
      await page.mouse.up();
      const name = await page.evaluate(async () => {
        answer([]);
        await window.deformDone;
        const {ops,app} = TypeRPhotoshop, doc = app.doc;
        const name = doc.history[doc.historyIndex].name;
        ops.undo();
        return name;
      });
      assert.equal(name,label);
    }
    console.log("Perspective, mesh warp and liquify gestures and undo OK");
    const layout = await page.evaluate(async () => {
      const ps = TypeRPhotoshop, doc = ps.app.doc;
      await runItem("Shapes");
      await runItem("Edit Shape…",["#11ccaa",3,"#000044",45,61]);
      const layer = doc.state.layers.at(-1);
      const effects = {};
      for (const name of ["dropShadow","innerShadow","gradientOverlay","colorOverlay","bevel","satin"]) {
        effects[name] = ps.fxDefault(name);
        if (!["bevel","satin"].includes(name)) effects[name].additional = [{...ps.fxDefault(name),opacity:33}];
      }
      const stroke = {...layer.stroke,outer:{size:2,color:{r:255,g:0,b:0}},more:[{size:1,color:{r:0,g:0,b:200},opacity:90},{size:4,color:{r:0,g:200,b:0}}]};
      ps.ops.setLayers(doc.state.layers.map(l => l === layer ? {...layer,stroke,effects} : l),"Style");
      const nested = {id:"test",name:"Nested",stroke,effects,blending:{blend:"linear burn",opacity:90,fill:80}};
      TypeRStyles.styles.push(nested);
      const asl = TypeRStyles.aslOf([nested]);
      TypeRStyles.styles.pop();
      const imported = TypeRStyles.fromAsl(asl);
      const style = imported.styles[0];
      if (style?.stroke?.more?.[1]?.size !== 4 || style.effects.dropShadow.additional[0].opacity !== 33 ||
          style.effects.bevel.size !== 5 || style.effects.satin.angle !== 19 || style.blending.blend !== "linear burn" ||
          Object.keys(imported.leftOut).length) throw Error(JSON.stringify(imported));
      await runItem("New Layer Comp…",["styled"]);
      await runItem("Edit Shape…",["#22cccc",0]);
      await runItem("Layer Comps…",["1",false,true,true,true]);
      if (doc.state.layers.at(-1).stroke?.more?.[1]?.size !== 4) throw Error("Layer appearance not restored");
      await runItem("Guides and Grid…",["30","22",5,8]);
      const buf = await TypeRPSD.write(doc);
      const read = await TypeRPSD.read(buf,"shapes.psd");
      const restored = read.layers.at(-1);
      return [restored.raw.vectorFill.type,restored.vectorMask.paths[0].knots.length,restored.stroke.more[1].size,
        restored.effects.dropShadow.additional[0].opacity,restored.effects.satin.angle,restored.effects.bevel.size,
        read.psd.source.imageResources.gridAndGuidesInformation.guides.length,
        read.psd.source.imageResources.gridAndGuidesInformation.step,restored.vectorMask.paths[0].knots.at(-1).points[3],
        read.resources.find(e => e.name === "styled").data.at(-1).appearance.stroke.more[1].size];
    });
    assert.deepEqual(layout,["color",6,4,33,19,5,6,8,61,4]);
    console.log("Bubble, additional effects, four strokes and guides OK");
    const crop = await page.evaluate(async () => {
      const {ops,app} = TypeRPhotoshop, doc = app.doc;
      await runItem("Load Selection");
      const before = doc.state.selection.bounds.left;
      ops.crop(4,3,60,60);
      await runItem("Load Selection");
      return [doc.state.selection.bounds.left-before,doc.state.guides.guides[0].location];
    });
    assert.deepEqual(crop,[-4,26]);
    console.log("Cropped selection and guides OK");
    const text = await page.evaluate(async () => {
      const {ops,app} = TypeRPhotoshop;
      const doc = app.doc;
      const l = ops.newText(8,12,"Élise élise Élises T. T!");
      const pending = runItem("Find and Replace…",["Élise","Zoé","one",false,true]);
      await new Promise(resolve => setTimeout(resolve,30));
      answer([true,false]);
      await new Promise(resolve => setTimeout(resolve,30));
      if (document.querySelector("dialog.modal--form[open]")) answer([]);
      await pending;
      const value = () => doc.state.layers.find(layer => layer.id === l.id).params.layerText.textKey;
      const after = value();
      const buf = await TypeRPSD.write(doc);
      const detached = await ops.readDetached(new File([buf],"sheet.psd"),"sheet.psd",true);
      const metadata = [detached.state.layers.at(-1).params.layerText.textKey,!!detached.state.layers[0].bitmap];
      ops.dropDetached(detached);
      ops.undo();
      return [after,value(),...metadata];
    });
    assert.deepEqual(text,["Zoé élise Élises T. T!","Élise élise Élises T. T!","Zoé élise Élises T. T!",false]);
    console.log("Find and Replace, word boundaries, undo and metadata-only read OK");
    const smart = await page.evaluate(async () => {
      const ps = TypeRPhotoshop, doc = ps.app.doc;
      const item = (name) => TypeRApp.MENUS.find(([key]) => key === "Layer")[1].flatMap(i => i?.submenu || [i]).find(i => i?.label === name);
      ps.ops.groupLayers("Embedded");
      await item("Convert to Smart Object").action();
      const l = doc.state.layers.at(-1);
      if (!l.embedded) throw Error("not embedded "+l.kind);
      await runItem("Gaussian Blur…",[2.5]);
      await runItem("Motion Blur…",[15,4]);
      const buf = await TypeRPSD.write(doc);
      const read = await TypeRPSD.read(buf,"smart.psd");
      const back = read.layers.at(-1);
      if (!back.embedded) throw Error("lost embedded source "+JSON.stringify([back.raw?.placedLayer?.filter?.list,read.psd.source.linkedFiles?.map(f=>f.name)]));
      ps.ops.removeSmartFilter([l.id],"gaussianBlur");
      ps.ops.removeSmartFilter([l.id],"motionBlur");
      await item("Convert to Layers").action();
      return [back.filters.map(f=>f.type),doc.state.layers.at(-1).kind,doc.state.layers.at(-2).params?.layerText.textKey];
    });
    assert.deepEqual(smart,[["gaussianBlur","motionBlur"],"group","Élise élise Élises T. T!"]);
    console.log("Smart group, stacked blurs, PSD read and conversion to layers OK");
    const type = await page.evaluate(async () => {
      const ps = TypeRPhotoshop, {ops} = ps;
      const doc = ops.newDocument({ name:"type",width:400,height:300,resolution:72,background:"#ffffff" });
      ops.newText(10,10,"aa bb cc",{width:300,height:120});
      await runItem("Paragraph",["all",15,10,20]);
      const line = ps.caretLines(doc.state.layers.at(-1),doc)[0];
      const saved = await TypeRPSD.read(await TypeRPSD.write(doc),"type.psd");
      const p = saved.layers.find(l=>l.kind==="text").params.layerText.paragraphStyleRange[0].paragraphStyle;
      return [line.xs[0],line.xs.at(-1),p.justify,p.startIndent,p.endIndent,p.firstLineIndent];
    });
    assert.deepEqual(type,[45,300,"all",15,10,20]);
    console.log("Justified box text, indents, caret and PSD round trip OK");
    const batch = await page.evaluate(async () => {
      const {app} = TypeRPhotoshop;
      const items = app.docs.slice();
      const original = items.map(d => d.state);
      const writes = new Map(), picker = window.showDirectoryPicker;
      window.showDirectoryPicker = async () => ({
        async getFileHandle(name,options) {
          if (!options?.create) {
            if (writes.has(name) || name === "type copy.psd") return {};
            throw new DOMException("Missing","NotFoundError");
          }
          return {createWritable:async () => ({write:async data => writes.set(name,data),close:async () => {}})};
        }
      });
      const task = runItem("adjustment:threshold",[114,"open"]);
      await new Promise(resolve => setTimeout(resolve,30));
      const inputs = document.querySelectorAll("dialog.modal--form[open] input[type=checkbox]");
      inputs.forEach(i => { i.checked = true; });
      answer([]);
      await task;
      window.showDirectoryPicker = picker;
      const copy = await TypeRPSD.read(writes.get("type copy 2.psd"),"copy.psd");
      return [items.every((d,i)=> d.state === original[i]),items.length === writes.size,copy.layers.some(l=>l.raw?.adjustment?.level === 114)];
    });
    assert.deepEqual(batch,[true,true,true]);
    console.log("Batch copies, existing filename and unchanged open documents OK");
    const selectionTools = await page.evaluate(async () => {
      const ps = TypeRPhotoshop, {ops} = ps;
      const doc = ops.newDocument({ name:"art",width:64,height:64,resolution:72,background:"#ffffff" });
      const image = ps.newCanvas(64,64), ctx = image.getContext("2d");
      ctx.fillStyle = "#00f";
      ctx.fillRect(10,8,40,44);
      const art = ps.newRaster("art",{bitmap:image});
      ops.setLayers([...doc.state.layers,art],"art");
      ops.selectLayer(art.id);
      await runItem("Select Subject…");
      const b = doc.state.selection.bounds;
      ops.deselect();
      await runItem("Load Channel…",["0",true]);
      const c = doc.state.selection.bounds;
      const item = name => TypeRApp.MENUS.find(([key]) => key === "Layer")[1].flatMap(i => i?.submenu || [i]).find(i => i?.label === name);
      ops.deselect();
      await item("Convert to Smart Object").action();
      ops.duplicateLayers();
      await item("New Smart Object via Copy").action();
      const independent = doc.state.layers.at(-1);
      ops.selectLayer(art.id);
      await item("Edit Contents").action();
      const inside = ps.app.doc;
      ops.newText(8,10,"Editable");
      if (!await TypeRApp.save(inside)) throw Error("Contents update failed");
      ps.setActiveDoc(doc);
      const edited = doc.state.layers.filter(l => l.embedded && l.embedded !== independent.embedded);
      const shared = edited.length === 2 && edited[0].embedded === edited[1].embedded;
      ops.resizeImage(128,128,72);
      const buf = await TypeRPSD.write(doc);
      const read = await TypeRPSD.read(buf,"edit.psd");
      const restored = read.layers.filter(l => l.embedded);
      const source = await TypeRPSD.read(restored[0].embedded.slice().buffer,"inside.psb");
      return [b.left,b.top,b.width,b.height,c.width,c.height,shared,restored.length,restored[0].bitmap.width,read.psd.source.linkedFiles.length,source.layers.at(-1).params.layerText.textKey];
    });
    assert.deepEqual(selectionTools,[10,8,40,44,40,44,true,3,128,2,"Editable"]);
    console.log("Subject, channel, smart content edits, linked and independent copies, resize OK");
    const flow = await page.evaluate(async () => {
      const ps = TypeRPhotoshop, {ops} = ps;
      const doc = ops.newDocument({ name:"flow",width:400,height:300,resolution:72,background:"#ffffff" });
      await runItem("Shapes",["oval","path",30,10,340,270]);
      const text = ops.newText(10,10,"Hello world ".repeat(11));
      ops.setTextStyle([text.id],{size:18});
      await runItem("Text Inside Path…",[6]);
      await runItem("Paragraph",["off",0,0,0,4,8]);
      const layer = doc.state.layers.at(-1);
      const lines = ps.layoutLayer(layer,doc).lines;
      const read = await TypeRPSD.read(await TypeRPSD.write(doc),"flow.psd");
      const lt = read.layers.at(-1).params.layerText;
      return [lines.length > 2,lines[0].insets || lines[0].runs.insets.left > lines[2].runs.insets.left,
        lt.textShape[0].box.flow.length > 12,lt.paragraphStyleRange[0].paragraphStyle.spaceAfter];
    });
    assert.deepEqual(flow,[true,true,true,8]);
    console.log("Closed path, varying line widths, paragraph spacing and PSD read OK");
    assert.deepEqual(errors,[]);
  } finally { if (errors.length) console.log(errors); await browser.close(); server.close(); }
}
main().catch(e=>{ console.error(e);process.exit(1); });
