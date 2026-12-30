// Commands shared by desktop, web, the menu search and the shortcut editor.
window.TypeRStudioTools = function (host) {
  "use strict";
  const { T, fill, dialog, toast, working, activeLayer, activeLayers, hasDoc, hasSelection, chapter, pageKey, chapterFile, switchDoc, toHex } = host;
  const PS = window.TypeRPhotoshop, C = window.TypeRComposite;
  const { app, ops, newCanvas } = PS;
  const number = (id, label, value, min, max, step = 1) => ({ id, type: "number", label: T(label), value, min, max, step });
  const choice = (id, label, options, value = options[0][0]) => ({ id, label: T(label), options, value });
  const check = (id, label, checked) => ({ id, type: "checkbox", label: T(label), checked });
  const text = (id, label, value = "") => ({ id, label: T(label), value });
  const named = (label) => T(label).replace(/(…|\.\.\.)$/, "");
  const element = (tag, cls, value) => {
    const node = document.createElement(tag);
    node.className = cls;
    if (value !== undefined) node.textContent = value;
    return node;
  };
  const ask = (label, fields, extra = {}) => dialog({
    title: named(label), fields, ...extra,
    ready(inputs, form, done, head) {
      form.dataset.validate = "true";
      for (const f of fields) {
        const input = inputs[f.id];
        if (f.max != null) input.max = f.max;
        input.required = f.type === "number" || f.required === true;
      }
      extra.ready?.(inputs, form, done, head);
    },
  });
  const command = (label, run, enabled = hasDoc, keys) => ({
    label, keys, enabled,
    action: async () => {
      if (!enabled()) return;
      try {
        host.finish();
        await run();
      } catch (error) {
        console.error(error);
        toast(error.message, true);
      }
    },
  });
  const chapterPages = () => chapter()?.pages.map((page) => ({
    page, doc: app.docs.find((d) => d.path === pageKey(page)), name: page.file.name,
  })) || [];
  const scopeFields = (selected = false) => choice("scope", "Pages", [
    ["one", T("Page")], ...(selected ? [["selected", T("Selection")]] : []),
    ["open", T("Open Documents")], ...(chapter() ? [["chapter", T("Pages of the Chapter")]] : []),
  ]);
  const pagesFor = (scope) => scope === "chapter" ? chapterPages()
    : (scope === "open" ? app.docs : [app.doc]).map((doc) => ({ doc, name: doc.name }));
  const inputFile = item => item.page ? chapterFile(item.page) : item.file || item.handle.getFile();
  const open = async (item) => {
    if (item.doc && app.docs.includes(item.doc)) return item.doc;
    if (!item.page && (item.file || item.handle)) return ops.openBehind(await inputFile(item),item.name,item.handle);
    if (!item.page || !chapter()?.pages.includes(item.page)) throw new Error(fill(T("{name} can't be opened. Use a PSD, PNG, JPEG or WebP."),{name:item.name}));
    const found = app.docs.find((d) => d.path === pageKey(item.page));
    item.doc = found || await ops.openBehind(await chapterFile(item.page,true), item.name, item.page.handle);
    return item.doc;
  };
  const eachPage = async (items, visit) => {
    try {
      for (const item of items) {
        working(fill(T("Opening {name}…"), { name: item.name }));
        if (!item.doc && !/\.ps[db]$/i.test(item.name)) continue;
        if (!item.doc) await new Promise(resolve => setTimeout(resolve,0));
        const scan = !item.doc && !item.file && window.TypeRDesktop?.psdMetadata?.(item.page?.handle || item.handle);
        const doc = item.doc || await ops.readDetached(await (scan || inputFile(item)), item.name, true);
        try { await visit(doc, item); } finally { if (doc !== item.doc) ops.dropDetached(doc); }
      }
    } finally { working(null); }
  };
  const pick = async (title, items, describe) => {
    const list = element("div", "studio-list");
    if (items.some((entry) => (entry.item || entry).page && !(entry.item || entry).doc)) {
      list.append(element("p","",T("Selected pages open in tabs. Save them after review. For large chapters, work in small batches.")));
    }
    const checks = items.map((entry) => {
      const row = element("label", "studio-choice");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = entry.checked !== false;
      row.append(input, element("span", "", describe(entry)));
      list.append(row);
      return input;
    });
    if (!items.length) { toast(T("Nothing found.")); return []; }
    const allowCopies = window.showDirectoryPicker && items.some(e => (e.item || e).page || (e.item || e).doc !== app.doc);
    const ok = await ask(title, allowCopies ? [check("copies","Save separate PSD copies",false)] : [], { body:list, ok:T("Apply") });
    if (!ok) return [];
    const picked = items.filter((_,i) => checks[i].checked);
    if (ok.copies && picked.length) {
      let folder;
      try { folder = await window.showDirectoryPicker({id:"typer-studio-copies",mode:"readwrite"}); }
      catch (error) { if (error.name === "AbortError") return []; throw error; }
      for (const entry of picked) (entry.item || entry).folder = folder;
    }
    return picked;
  };
  // Copies are built from a separate state. The original, its tab and its
  // history do not change, even if a later page fails to open or save.
  async function editPages(items,title,changes) {
    let count = 0;
    const steps = [];
    try {
      for (const item of items) {
        if (!item.folder) {
          const doc = await open(item);
          const change = changes(doc,item);
          if (change) { PS.commitEdit(doc,title,change); steps.push([doc,doc.history[doc.historyIndex]]); }
          continue;
        }
        working(fill(T("Saving {name}…"),{name:item.name}));
        const shown = app.docs.includes(item.doc) ? item.doc : app.docs.find(d => item.page && d.path === pageKey(item.page));
        if (!shown && !item.page) continue;
        const doc = shown || await ops.readDetached(await chapterFile(item.page,true),item.name);
        try {
          const change = changes(doc,item);
          if (!change) continue;
          const state = {...doc.state,...change};
          if (change.layers && !change.resources && state.resources) state.resources = state.resources.map(r=>r.kind==="reading" && r.data.approved ? {...r,data:{...r.data,approved:false}} : r);
          const copy = {...doc,state,live:null,preview:null,orderPreview:null,stylePreview:null};
          const ext = /\.psb$/i.test(item.name) || Math.max(doc.width,doc.height)>30000 ? ".psb" : ".psd";
          const stem = item.name.split(/[\\/]/).at(-1).replace(/\.[^.]+$/,"")+" "+T("copy");
          const data = await window.TypeRPSD.write(copy,stem+ext);
          let name;
          for (let n=1;;n++) {
            name = stem+(n===1 ? "" : " "+n)+ext;
            try { await item.folder.getFileHandle(name); }
            catch (error) { if (error.name === "NotFoundError") break; throw error; }
          }
          const file = await item.folder.getFileHandle(name,{create:true});
          const stream = await file.createWritable();
          try { await stream.write(data); await stream.close(); }
          catch (error) { await stream.abort().catch(() => {}); throw error; }
          count++;
        } finally { if (!shown) ops.dropDetached(doc); }
      }
    } finally {
      working(null);
      lettering.group(steps);
      if (count) toast(fill(T("Saved {count} pages."),{count}));
    }
  }

  function adjustmentLayer(doc, type, data, original, useSelection) {
    const layers = doc.state.layers.slice();
    if (original) {
      const index = layers.indexOf(original);
      if (index < 0) return null;
      layers[index] = { ...original, raw: { ...original.raw, adjustment: data } };
      return { layers };
    }
    const selection = useSelection && doc.state.selection;
    const at = layers.findIndex((l) => l.id === doc.state.activeIds.at(-1));
    const anchor = layers[at];
    const slot = !anchor ? layers.length : anchor.kind === "group" ? at : at + 1;
    const group = anchor?.kind === "group" ? anchor.id : anchor?.group || null;
    const layer = PS.newRaster(named(C.types[type]), {
      adjustment: true, raw: { adjustment: data }, group,
      clipping: Boolean(layers[slot]?.clipping && layers[slot].group === group),
    });
    if (selection) {
      const { left, top } = selection.bounds;
      const canvas = PS.maskAsGray(PS.selectionCanvas(selection));
      layer.mask = { left:Math.round(left), top:Math.round(top), right:Math.round(left)+canvas.width, bottom:Math.round(top)+canvas.height, defaultColor:0, canvas, paint:[] };
    }
    if (group) {
      const parent = layers.findIndex((l) => l.id === group && l.blend === "normal");
      if (parent >= 0) layers[parent] = { ...layers[parent], isolated:true };
    }
    layers.splice(slot, 0, layer);
    return { layers, activeIds: [layer.id], ...(selection ? { selection: null } : {}) };
  }

  // Image > Invert on a placed picture: an Invert clipped to it, taken away the next time. The
  // picture stays the active layer.
  function invertAbove(layer) {
    const doc = app.doc, layers = doc.state.layers, above = layers[layers.indexOf(layer)+1];
    if (above?.clipping && above.raw?.adjustment?.type === "invert" && !above.mask && !doc.state.selection) {
      return PS.commitEdit(doc,named("Invert"),{layers:layers.filter((l) => l !== above)});
    }
    const change = adjustmentLayer(doc,"invert",{type:"invert"},null,true);
    const id = change.activeIds[0];
    PS.commitEdit(doc,named("Invert"),{...change,activeIds:[layer.id],
      layers:change.layers.map((l) => l.id === id ? {...l,clipping:true} : l)});
  }

  // Draw, drag or remove a point. The same interpolation is used on the page.
  function curveEditor(points, changed) {
    const canvas = newCanvas(256, 256);
    canvas.className = "studio-curve";
    const ctx = canvas.getContext("2d");
    let held = null;
    function draw() {
      ctx.clearRect(0,0,256,256);
      ctx.fillStyle = "#8886";
      for (let x = 64; x < 256; x += 64) { ctx.fillRect(x,0,1,256); ctx.fillRect(0,x,256,1); }
      ctx.strokeStyle = ctx.fillStyle = "#55adff";
      ctx.beginPath();
      C.curve(points).forEach((v, x) => ctx.lineTo(x, 255-v));
      ctx.stroke();
      points.forEach(({input, output}) => ctx.fillRect(input-3, 252-output, 7,7));
    }
    function pos(event) {
      const box = canvas.getBoundingClientRect();
      const clamp = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255);
      return { input: clamp((event.clientX-box.left)/box.width), output: clamp(1-(event.clientY-box.top)/box.height) };
    }
    canvas.oncontextmenu = (e) => e.preventDefault();
    canvas.onpointerdown = (e) => {
      const p = pos(e);
      const hit = points.find((pt) => Math.hypot(pt.input - p.input, pt.output - p.output) < 10);
      if (e.button === 2 || e.altKey) {
        if (hit && points.length > 2) points.splice(points.indexOf(hit), 1);
      } else {
        held = hit || points.find((pt) => pt.input === p.input);
        if (!held && points.length < 16) points.push(held = p);
        canvas.setPointerCapture(e.pointerId);
      }
      draw(); changed();
    };
    canvas.onpointermove = (e) => {
      if (!held || !canvas.hasPointerCapture(e.pointerId)) return;
      const p = pos(e);
      if (!points.some((pt) => pt !== held && pt.input === p.input)) Object.assign(held, p);
      draw(); changed();
    };
    canvas.onlostpointercapture = () => { held = null; };
    draw();
    return canvas;
  }

  async function adjustment(type, original) {
    const doc = app.doc, state = doc.state;
    const base = original?.raw.adjustment || { type };
    if (original?.locked) return toast(T("This layer is locked."));
    const fields = [];
    let points;
    let read = () => base;
    const add = (...args) => fields.push(number(...args));
    const simple = (spec) => {
      for (const [key,label,value,...range] of spec) add(key, label, base[key] ?? value, ...range);
      read = (v) => ({ ...base, ...Object.fromEntries(spec.map(([key]) => [key, +v[key]])) });
    };
    const channelNames = ["RGB", T("Red"), T("Green"), T("Blue")];
    const identity = () => [0,255].map((input) => ({ input, output: input }));
    const channels = structuredClone(base.channels || []);
    const levels = (i) => channels[i] || { shadowInput:0, highlightInput:255, midtoneInput:1, shadowOutput:0, highlightOutput:255 };
    const keys = ["shadowInput","midtoneInput","highlightInput","shadowOutput","highlightOutput"];
    const saveChannel = (v, i) => {
      for (let j=0;j<i;j++) channels[j] ||= type === "levels" ? levels(j) : identity();
      if (type === "levels") channels[i] = Object.fromEntries(keys.map((k) => [k,+v[k]]));
      else channels[i] = points.slice().sort((a,b) => a.input-b.input);
    };
    if (type === "curves" || type === "levels") {
      // A greyscale page has one channel: the settings are for all three
      if (PS.colorModeOf(doc) !== PS.GRAYSCALE) fields.push(choice("channel", "Colour", channelNames.map((name,i) => [i,name])));
      if (type === "curves") {
        points = channels[0]?.length ? channels[0] : identity();
        if (base.values) return toast(T("Pencil curves are read-only."));
      } else {
        keys.forEach((k,i) => add(k, [T("Input Levels")+" · "+T("Black"),"γ",T("Input Levels")+" · "+T("White"),
          T("Output Levels")+" · "+T("Black"),T("Output Levels")+" · "+T("White")][i], levels(0)[k],
          i === 1 ? 0.1 : 0, i === 1 ? 9.99 : 255, i === 1 ? 0.01 : 1));
      }
      read = (v) => {
        saveChannel(v, +(v.channel || 0));
        return { ...base, channels: structuredClone(channels) };
      };
    } else if (type === "brightness/contrast") {
      simple([["brightness","Brightness",0,base.useLegacy?-100:-150,base.useLegacy?100:150],["contrast","Contrast",0,base.useLegacy?-100:-50,100]]);
    } else if (type === "threshold") simple([["level","Threshold…",128,1,255]]);
    else if (type === "posterize") simple([["levels","Levels",4,2,255]]);
    else if (type === "exposure") simple([["exposure","Exposure…",0,-20,20,0.01],["offset","Offset",0,-0.5,0.5,0.001],["gamma","γ",1,0.01,9.99,0.01]]);
    else if (type === "hue/saturation") {
      const key = base.colorize ? "colorization" : "master";
      add("hue","Hue",base[key]?.hue ?? 0,base.colorize?0:-180,base.colorize?360:180);
      add("sat","Saturation",base[key]?.saturation ?? 0,base.colorize?0:-100,100);
      add("light","Brightness",base[key]?.lightness ?? 0,-100,100);
      read = (v) => ({ ...base, [key]: { hue:+v.hue, saturation:+v.sat, lightness:+v.light } });
    } else if (type === "gradient map") {
      const stops = base.colorStops || [app.fg,app.bg].map((color,location) => ({ location, midpoint:0.5, color }));
      for (const [i,stop] of stops.entries()) fields.push({ id:"stop"+i, type:"color", label:Math.round(100*stop.location)+"%", value:toHex(stop.color) });
      fields.push(check("reverse","Reverse",base.reverse));
      read = (v) => ({ gradientType:"solid", opacityStops:[0,1].map((location) => ({ location, midpoint:0.5, opacity:1 })), ...base,
        reverse:v.reverse, colorStops:stops.map((s,i) => { const n = parseInt(v["stop"+i].slice(1),16); return { ...s, color:{r:n>>16,g:n>>8&255,b:n&255} }; }) });
    }
    if (!original && (app.docs.length > 1 || chapter())) fields.push(scopeFields());
    fields.push(check("preview","Preview",true));
    let frame = 0;
    const template = adjustmentLayer(doc,type,base,original,true);
    if (!template) return;
    const index = template.layers.findIndex((l) => l.id === (original?.id ?? template.activeIds[0]));
    const changed = (data) => {
      const layers = template.layers.slice(), layer = layers[index];
      layers[index] = { ...layer, raw: { ...layer.raw, adjustment:data } };
      return { ...template,layers };
    };
    const rect = !original && !template.layers[index].group ? state.selection?.bounds : null;
    const name = C.types[type];
    const answer = await ask(name,fields,{ ready(inputs,form) {
      const values = () => Object.fromEntries(Object.entries(inputs).map(([k,f]) => [k,f.type === "checkbox" ? f.checked : f.value]));
      const preview = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (doc !== app.doc || doc.state !== state) return;
          const v = values();
          PS.previewLayers(doc, v.preview && form.checkValidity() ? changed(read(v)).layers : null,rect);
        });
      };
      if (points) form.prepend(curveEditor(points,preview));
      if (inputs.channel) {
        let channel = 0;
        inputs.channel.onchange = () => {
          saveChannel(values(),channel);
          channel = +inputs.channel.value;
          if (type === "levels") for (const k of keys) inputs[k].value = levels(channel)[k];
          else {
            points = channels[channel]?.length ? channels[channel] : identity();
            form.querySelector("canvas").replaceWith(curveEditor(points,preview));
          }
          preview();
        };
      }
      form.addEventListener("input",preview);
      preview();
    }});
    cancelAnimationFrame(frame);
    PS.previewLayers(doc,null,rect);
    if (!answer || doc !== app.doc || doc.state !== state) return;
    const data = read(answer);
    if (!answer.scope || answer.scope === "one") {
      const change = changed(data);
      if (change) PS.commitEdit(doc,named(name),change);
      return;
    }
    const items = await pick(name,pagesFor(answer.scope),(item) => item.name);
    await editPages(items,named(name),(page) => adjustmentLayer(page,type,structuredClone(data),null,false));
  }

  async function blendIf() {
    const layer = activeLayer();
    const raw = layer.raw?.blendingRanges;
    const source = raw?.compositeGrayBlendSource || C.full;
    const dest = raw?.compositeGraphBlendDestinationRange || C.full;
    const fields = [source,dest].flatMap((range,i) => range.map((value,k) => number(i+"-"+k,
      T(i ? "Background" : "Layer")+" · "+T(k < 2 ? "Black" : "White")+" "+(k%2+1),value,0,255)));
    const answer = await ask("Blend If…",fields);
    if (!answer) return;
    const read = (i) => C.full.map((_,k) => +answer[i+"-"+k]);
    if ([read(0),read(1)].some((r) => r.some((v,i) => i && v < r[i-1]))) return toast(T("Black")+" ≤ "+T("White"),true);
    const blendingRanges = { ranges:[], ...raw, compositeGrayBlendSource:read(0), compositeGraphBlendDestinationRange:read(1) };
    ops.setLayers(app.doc.state.layers.map((l) => l !== layer ? l : { ...l, raw:{ ...l.raw, blendingRanges } }),named("Blend If…"));
  }

  // Keep only text and indices during the scan. Closed pages are released one
  // at a time and reopened for editing only if a replacement was accepted.
  const textOf = (l) => l.params?.layerText?.textKey || "";
  const missing = (l) => l.params.layerText.textStyleRange.some((r) => window.TypeRFonts.isMissing(r.textStyle.fontPostScriptName));
  const moveTo = async (item, index) => {
    const doc = await open(item);
    switchDoc(doc);
    if (doc.state.layers[index]) ops.selectLayer(doc.state.layers[index].id);
  };
  async function report(issues,batch = false) {
    if (!issues.length) return batch || toast(T("Nothing found."));
    const body = element("div", "studio-list");
    const result = await ask("Preflight…", [], { body, cancel:batch ? T("Cancel") : false, ok:batch ? T("Continue") : "OK", ready(inputs,form,done) {
      issues.forEach(({item,index,label},i) => {
        const row = element("button","btn",item.name+" · "+label);
        row.type = "button";
        row.onclick = () => done({i});
        body.append(row);
      });
    }});
    const issue = issues[result?.i];
    if (issue) await moveTo(issue.item,issue.index);
    return Boolean(result && !issue);
  }
  async function preflight(items) {
    const batch = !!items;
    if (!batch) {
      const reply = await ask("Preflight…",[scopeFields()]);
      if (!reply) return;
      items = pagesFor(reply.scope);
    }
    const issues = [];
    await eachPage(items,(doc,item) => {
      const depth = doc.psd?.source?.bitsPerChannel;
      if (doc.psd?.source?.colorMode === 4 && !doc.savedConversion) issues.push({ item, label:"CMYK → "+T("RGB Color") });
      if (batch) item.needsCopy = host.needsCopy(doc);
      if (depth > 8 && !doc.savedConversion) issues.push({ item, label:fill(T("This file is {depth} bits per channel: it will be saved in 8 bits."),{depth}) });
      doc.state.layers.forEach((l,index) => {
        const flag = (reason) => issues.push({item,index,label:l.name+" · "+T(reason)});
        if (l.kind === "text") {
          if (missing(l)) flag("Missing fonts");
          if (PS.layoutLayer(l,doc).cutsText) flag("Text cut off: enlarge its box");
        }
        if (l.adjustment && !C.supported(l.raw?.adjustment)) flag("Adjustment layer: kept in the file, not shown here.");
        const fx = l.raw?.effects;
        if (fx && !fx.disabled) {
          if (fx.bevel && fx.bevel.enabled !== false && !l.effects?.bevel) flag("Bevel & Emboss");
          if (fx.stroke?.filter(f => f.enabled !== false).length > (l.stroke ? 1+PS.aroundOf(l.stroke).length : 0)) flag("Stroke");
        }
      });
    });
    return report(issues,batch);
  }
  function replaced(layer, hits, replacement) {
    const changed = window.TypeRDesktop?.replaceText?.(layer.params.layerText,hits,replacement);
    const lt = changed || { ...layer.params.layerText };
    if (!changed) for (let i=hits.length-1;i>=0;i--) {
      const {start,end} = hits[i];
      const word = Array.isArray(replacement) ? replacement[i] : replacement;
      const after = lt.textKey.slice(0,start)+word+lt.textKey.slice(end);
      lt.textStyleRange = PS.rangesAfterEdit(lt,after,[start,end]);
      const move = (at) => at <= start ? at : at < end ? start + word.length : at + word.length - (end-start);
      if (lt.paragraphStyleRange) lt.paragraphStyleRange = lt.paragraphStyleRange.map((r) => ({...r,from:move(r.from),to:move(r.to)}));
      lt.textKey = after;
    }
    return withText(layer,lt);
  }
  function withText(layer,lt) {
    const name = lt.textKey.replace(/[\r\n]+/g," ").slice(0,60) || layer.name;
    return { ...layer, params:{ ...layer.params, layerText:lt }, name, raster:null, source:null };
  }
  async function replace() {
    const v = await ask("Find and Replace…",[
      { ...text("find","Search…"),required:true },text("to","Replace"),scopeFields(true),
      check("match","Match Case",false),check("whole","Whole Words",false),
    ]);
    if (!v?.find) return;
    const literal = v.find.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    const word = "[\\p{L}\\p{M}\\p{N}_]";
    const pattern = new RegExp(v.whole ? "(?<!"+word+")"+literal+"(?!"+word+")" : literal,v.match ? "gu" : "giu");
    const hits = [], issues = [];
    await eachPage(pagesFor(v.scope),(doc,item) => {
      doc.state.layers.forEach((layer,index) => {
        if (layer.kind !== "text" || (v.scope === "selected" && !doc.state.activeIds.includes(layer.id))) return;
        const before = textOf(layer);
        for (const match of before.matchAll(pattern)) {
          const refusal = layer && ops.splitTextRefusal(layer,doc);
          if (refusal && refusal !== "warped") {
            issues.push({item,index,label:layer.name+" · "+(refusal === "locked" ? T("This layer is locked.") : refusal.toUpperCase())});
            break;
          }
          hits.push({ item,index,before,start:match.index,end:match.index+match[0].length });
        }
      });
    });
    if (!hits.length && issues.length) return report(issues);
    const chosen = await pick("Find and Replace…",hits,({item,before,start,end}) =>
      item.name+" · "+before.slice(Math.max(start-24,0),start)+"["+before.slice(start,end)+" → "+v.to+"]"+before.slice(end,end+24));
    if (!chosen.length) return;
    const edits = new Map();
    for (const hit of chosen) {
      if (!edits.has(hit.item)) edits.set(hit.item,new Map());
      const byIndex = edits.get(hit.item);
      if (!byIndex.has(hit.index)) byIndex.set(hit.index,[]);
      byIndex.get(hit.index).push(hit);
    }
    await editPages(edits.keys(),T("Replace"),(doc,item) => {
      const byIndex = edits.get(item);
      const layers = doc.state.layers.slice();
      const changed = [];
      for (const [index,list] of byIndex) {
        const layer = layers[index];
        const refusal = layer && ops.splitTextRefusal(layer,doc);
        if (!layer || textOf(layer) !== list[0].before || (refusal && refusal !== "warped")) {
          issues.push({item,index,label:list[0].before}); continue;
        }
        layers[index] = replaced(layer,list,v.to);
        changed.push(index);
      }
      if (!changed.length) return null;
      for (const index of changed) {
        const layer = layers[index];
        if (PS.layoutLayer(layer,doc).cutsText) issues.push({item,index,label:layer.name+" · "+T("Text cut off: enlarge its box")});
        if (missing(layer)) issues.push({item,index,label:layer.name+" · "+T("Missing fonts")});
      }
      return {layers};
    });
    if (issues.length) await report(issues);
  }

  const filterWorker = () => window.TypeRDesktop?.createFilterWorker?.() || new Worker("studio-worker.js");
  async function fromImage(subject) {
    const doc = app.doc, state = doc.state;
    const title = subject ? "Select Subject…" : "Load Channel…";
    const channel = choice("channel","Colour",[["rgb","RGB"],["0",T("Red")],["1",T("Green")],["2",T("Blue")],["3","Alpha"]]);
    const v = await ask(title,[...(subject ? [number("tolerance","Tolerance",25,0,255)] : [channel,check("inverse","Inverse",false)]),
      check("all","Sample all layers",true)]);
    if (!v || doc !== app.doc || doc.state !== state) return;
    const box = state.selection?.bounds || {left:0,top:0,width:doc.width,height:doc.height};
    const worker = filterWorker();
    working(named(title));
    try {
      const composed = PS.paintAlone(doc,v.all ? state.layers : [{...activeLayer(),visible:true,blend:"normal"}]);
      const {left,top,width,height} = box;
      const pixels = composed.getContext("2d").getImageData(left,top,width,height);
      PS.releaseCanvas(composed);
      const result = await runWorker(worker,subject ? "subject" : "channel",v,pixels);
      if (doc !== app.doc || doc.state !== state) return;
      const canvas = newCanvas(width,height);
      const ctx = canvas.getContext("2d");
      ctx.putImageData(result,0,0);
      if (state.selection) {
        ctx.globalCompositeOperation = "destination-in";
        ctx.drawImage(PS.selectionCanvas(state.selection),0,0);
      }
      const next = PS.softSelection({canvas,x:left,y:top});
      PS.releaseCanvas(canvas);
      if (next) ops.quietSelection(next,named(title));
      else toast(T("Nothing found."));
    } finally { worker.terminate(); working(null); }
  }
  function runWorker(worker,mode,v,pixels,mask) {
    return new Promise((resolve,reject) => {
      worker.onmessage = (e) => resolve(e.data);
      worker.onerror = (e) => reject(new Error(e.message));
      worker.postMessage({mode,v,pixels,mask},[pixels.data.buffer,...(mask ? [mask.data.buffer] : [])]);
    });
  }

  async function refine(transform) {
    const doc = app.doc, sel = doc.state.selection, b = sel.bounds;
    const name = transform ? "Transform Selection…" : "Select and Mask…";
    const fields = transform ? [
      number("x","X",Math.round(b.left),-doc.width,doc.width),number("y","Y",Math.round(b.top),-doc.height,doc.height),
      number("w","Width",Math.round(b.width),1,doc.width*4),number("h","Height",Math.round(b.height),1,doc.height*4),number("angle","Angle",0,-360,360,0.1),
    ] : [
      number("smooth","Smooth",0,0,100),number("blur","Feather",1,0,250,0.1),number("contrast","Contrast",0,0,100),
      number("grow","Offset",0,-100,100),check("mask","Layer Mask",false),
      choice("bg","Preview",[["black",T("Black")],["white",T("White")],["mask",T("Mask")]]),
    ];
    let frame, preview, source, extras;
    if (!transform) {
      const pad = Math.max(12,Math.round(Math.max(b.width,b.height)/8));
      const x = Math.max(0,Math.floor(b.left)-pad), y = Math.max(0,Math.floor(b.top)-pad);
      const width = Math.min(doc.width,b.right+pad)-x, height = Math.min(doc.height,b.bottom+pad)-y;
      const scale = Math.min(1,340/width,230/height);
      preview = newCanvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
      preview.className = "studio-mask-preview";
      const picture = PS.paintAlone(doc,doc.state.layers);
      source = newCanvas(preview.width,preview.height);
      source.getContext("2d").drawImage(picture,x,y,width,height,0,0,preview.width,preview.height);
      PS.releaseCanvas(picture);
      const cut = newCanvas(preview.width,preview.height);
      cut.getContext("2d").drawImage(PS.selectionCanvas(sel),(b.left-x)*scale,(b.top-y)*scale,b.width*scale,b.height*scale);
      const selection = PS.softSelection({canvas:cut,x:0,y:0});
      PS.releaseCanvas(cut);
      const ctx = preview.getContext("2d");
      const size = {width:preview.width,height:preview.height};
      const ready = (inputs,form) => {
        const redraw = () => {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => {
            if (!form.checkValidity() || !selection) return;
            const v = {grow:Math.round(inputs.grow.value*scale),blur:inputs.blur.value*scale,
              smooth:inputs.smooth.value*scale,contrast:inputs.contrast.value};
            const mask = refineSelection(size,selection,false,v);
            ctx.clearRect(0,0,size.width,size.height);
            ctx.save();
            if (mask) {
              ctx.drawImage(PS.selectionCanvas(mask),mask.bounds.left,mask.bounds.top);
              ctx.globalCompositeOperation = "source-in";
              if (inputs.bg.value === "mask") {
                ctx.fillStyle = "white";
                ctx.fillRect(0,0,size.width,size.height);
              } else ctx.drawImage(source,0,0);
            }
            ctx.restore();
            preview.style.backgroundColor = inputs.bg.value === "white" ? "white" : "black";
          });
        };
        form.addEventListener("input",redraw);
        redraw();
      };
      extras = {body:preview,ready};
    }
    const v = await ask(name,fields,extras);
    cancelAnimationFrame(frame);
    if (preview) { PS.releaseCanvas(preview); PS.releaseCanvas(source); }
    if (!v || app.doc !== doc || doc.state.selection !== sel) return;
    const next = refineSelection(doc,sel,transform,v);
    if (!next) return toast(T("Nothing found."));
    ops.quietSelection(next,named(name));
    if (v.mask) ops.addMask("revealSelection");
  }
  function refineSelection(doc,sel,transform,v) {
    const s = +v.grow ? PS.growSelection(doc,sel,+v.grow) : sel;
    if (!s) return null;
    const r = s.bounds;
    const w = +v.w || r.width, h = +v.h || r.height;
    const angle = (+v.angle || 0)*Math.PI/180;
    const cx = (transform ? +v.x : r.left)+w/2, cy = (transform ? +v.y : r.top)+h/2;
    const half = (a,b) => Math.abs(Math.cos(angle)*a/2)+Math.abs(Math.sin(angle)*b/2)+(transform ? 0 : 3*(+v.blur + +v.smooth));
    const x = Math.max(0,Math.floor(cx-half(w,h))), y = Math.max(0,Math.floor(cy-half(h,w)));
    const width = Math.min(doc.width,Math.ceil(cx+half(w,h)))-x, height = Math.min(doc.height,Math.ceil(cy+half(h,w)))-y;
    if (width < 1 || height < 1) return null;
    let canvas = newCanvas(width,height);
    const ctx = canvas.getContext("2d");
    ctx.translate(cx-x,cy-y);
    ctx.rotate(angle);
    ctx.drawImage(PS.selectionCanvas(s),-w/2,-h/2,w,h);
    const blur = (radius) => {
      const old = canvas;
      canvas = PS.blurAlpha(old,radius);
      PS.releaseCanvas(old);
    };
    const contrast = (factor) => {
      const context = canvas.getContext("2d");
      const image = context.getImageData(0,0,width,height);
      for (let i=3;i<image.data.length;i+=4) image.data[i] = 127.5+(image.data[i]-127.5)*factor;
      context.putImageData(image,0,0);
    };
    if (+v.smooth) { blur(+v.smooth/2); contrast(256); }
    if (+v.blur) blur(+v.blur);
    if (+v.contrast) contrast(100/Math.max(0.1,100-v.contrast));
    const next = PS.softSelection({canvas,x,y});
    PS.releaseCanvas(canvas);
    return next;
  }

  // Saved selections store a cropped alpha PNG. Comp entries refer to stable
  // layer identifiers and never keep snapshots of the layer's pixels or text.
  function capture(doc,kind) {
    if (kind === "paths") return doc.state.workPath;
    if (kind === "selections") {
      const s = doc.state.selection;
      return { x:s.bounds.left,y:s.bounds.top,png:PS.selectionCanvas(s).toDataURL() };
    }
    return doc.state.layers.map((l,i) => {
      const box = l.kind === "group" || l.adjustment ? null : PS.boxOf(l,doc);
      return { id:l.id, name:l.name, kind:l.kind, visible:l.visible, opacity:l.opacity, blend:l.blend, x:box?.left,y:box?.top,
        appearance:{stroke:l.stroke,effects:l.effects,fill:l.fill,knockout:l.knockout} };
    });
  }
  async function library(kind,save) {
    const doc = app.doc;
    const items = (doc.state.resources || []).filter((entry) => entry.kind === kind);
    const name = resources[kind][save ? 0 : 1];
    if (save) {
      const answer = await ask(name,[{...text("name","Name",named(name)+" "+(items.length+1)),required:true}]);
      if (!answer?.name.trim()) return;
      const entry = {kind,name:answer.name.trim(),data:capture(doc,kind)};
      PS.commitEdit(doc,named(name),{resources:[...(doc.state.resources || []),entry]});
      return;
    }
    const answer = await ask(name,[choice("index","Name",items.map((e,i) => [i,e.name])),check("remove","Delete",false),
      ...(kind === "comps" ? [check("visible","Show",true),check("position","Position",true),check("look","Appearance",true)] : [])]);
    if (!answer) return;
    const entry = items[+answer.index];
    if (answer.remove) return PS.commitEdit(doc,T("Delete"),{resources:doc.state.resources.filter((e) => e !== entry)});
    const d = entry.data;
    if (kind === "paths") return ops.setWorkPath(structuredClone(d),named(name));
    if (kind === "selections") {
      if (!/^data:image\/png;base64,[a-z0-9+/]+=*$/i.test(d.png)) return;
      const image = new Image();
      image.src = d.png;
      await image.decode();
      if (doc !== app.doc) return;
      const x = Math.round(d.x), y = Math.round(d.y);
      const width = Math.max(1,Math.round(image.width*(d.sx || 1))), height = Math.max(1,Math.round(image.height*(d.sy || 1)));
      const left = Math.max(x,0), top = Math.max(y,0);
      const w = Math.min(doc.width,x+width)-left, h = Math.min(doc.height,y+height)-top;
      if (w <= 0 || h <= 0) return toast(T("Nothing found."));
      const canvas = newCanvas(w,h);
      canvas.getContext("2d").drawImage(image,x-left,y-top,width,height);
      const next = PS.softSelection({canvas,x:left,y:top});
      PS.releaseCanvas(canvas);
      if (next) ops.quietSelection(next,named(name));
      return;
    }
    const map = new Map(d.map((item) => [item.id,item]));
    const layers = doc.state.layers.map((l) => {
      const item = map.get(l.id);
      if (!item || item.kind !== l.kind || l.locked) return l;
      const box = answer.position && Number.isFinite(item.x) && !PS.lockOf(l,"position") && !l.adjustment ? PS.boxOf(l,doc) : null;
      const moved = box && (item.x !== box.left || item.y !== box.top) ? PS.shifted(l,item.x-box.left,item.y-box.top,doc) : l;
      const props = {};
      if (answer.visible && l.visible !== item.visible) props.visible = item.visible;
      if (answer.look) {
        if (l.opacity !== item.opacity) props.opacity = item.opacity;
        if (l.blend !== item.blend) props.blend = item.blend;
        if (item.appearance) for (const key of ["stroke","effects","fill","knockout"]) {
          if (l[key] !== item.appearance[key]) props[key] = item.appearance[key];
        }
      }
      return Object.keys(props).length ? {...moved,...props} : moved;
    });
    PS.commitEdit(doc,entry.name,{layers});
  }
  const resources = {
    paths:["Save Path…","Load Path"],selections:["Save Selection…","Load Selection"],comps:["New Layer Comp…","Layer Comps…"],
  };
  const presets = (kind,enabled) => resources[kind].map((label,i) => command(label,() => library(kind,!i),
    i ? () => app.doc?.state.resources?.some((entry) => entry.kind === kind) : enabled));

  // Page guides are in document coordinates, independent of the screen and zoom.
  const layout = (doc) => doc.state.guides || doc.psd?.source?.imageResources?.gridAndGuidesInformation || {};
  const RULERS = "typer.web.rulers", RULER_LEFT = 22, RULER_TOP = 18;
  let rulers = false;
  try { rulers = localStorage.getItem(RULERS) === "1"; } catch {}
  const toggleRulers = () => {
    rulers = !rulers;
    try { localStorage.setItem(RULERS,rulers ? "1" : "0"); } catch {}
    host.redraw();
  };
  const rulerStep = (zoom) => Math.max(1,2**Math.ceil(Math.log2(60/zoom)));

  // A guide is pulled out of a ruler, and moved with the Move tool. Back on its ruler or off
  // the page, it goes. `held`: the one under the pointer, `from` the guide it was, if any.
  let held = null;
  const stagePoint = (event) => {
    const rect = host.stage.getBoundingClientRect();
    return [event.clientX-rect.left,event.clientY-rect.top];
  };
  const onRuler = ([x,y]) => !rulers ? null : x >= 0 && x < RULER_LEFT ? "vertical" : y >= 0 && y < RULER_TOP ? "horizontal" : null;
  function guideAt(event) {
    // Not over what floats on the page: a bar, a scroll bar, the text being typed
    if (!app.doc || event.target !== host.stage && event.target.id !== "canvas" || !host.guidePress(event)) return null;
    const p = stagePoint(event), direction = onRuler(p);
    if (direction) return {direction,from:null};
    const {guides = [],hidden} = layout(app.doc);
    if (hidden || !guides.length || !host.movesGuides(event)) return null;
    const {x,y,zoom} = host.view(), reach = event.pointerType === "touch" ? 10 : 4;
    const near = (g) => Math.abs(g.direction === "vertical" ? p[0]-x-g.location*zoom : p[1]-y-g.location*zoom);
    const from = guides.reduce((best,g) => near(g) <= reach && (!best || near(g) < near(best)) ? g : best,null);
    return from && {direction:from.direction,from};
  }
  function moveGuide(event) {
    const doc = held.doc, vertical = held.direction === "vertical", p = stagePoint(event);
    const {zoom} = host.view();
    // Shift: on the ruler's marks, as in Photoshop
    const unit = event.shiftKey ? Math.max(1,rulerStep(zoom)/4) : 1;
    held.location = Math.round(host.toDoc(event)[vertical ? 0 : 1]/unit)*unit;
    held.out = rulers && (vertical ? p[0] < RULER_LEFT : p[1] < RULER_TOP) || held.location < 0 || held.location > (vertical ? doc.width : doc.height);
    host.hud(held.out ? "" : (vertical ? "X: " : "Y: ")+held.location+" px",event);
    host.redraw();
  }
  function dropGuide(keep) {
    const {doc,direction,from,location,out,moved,state,id} = held;
    held = null;
    host.hud("");
    host.stage.removeAttribute("data-guide");
    if (host.stage.hasPointerCapture(id)) host.stage.releasePointerCapture(id);
    host.redraw();
    if (!keep || !moved || doc !== app.doc || doc.state !== state || (out ? !from : from?.location === location)) return;
    const old = layout(doc);
    const guides = (old.guides || []).filter((g) => g !== from && (out || g.direction !== direction || g.location !== location));
    if (!out) guides.push({...from,direction,location});
    PS.commitEdit(doc,named("Guides and Grid…"),{guides:{...old,guides,hidden:out ? old.hidden : false}});
  }
  const taken = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  host.stage.addEventListener("pointerdown",(event) => {
    if (held) return taken(event);
    const found = guideAt(event);
    if (!found) return;
    taken(event);
    host.stage.focus({preventScroll:true});
    held = {...found,doc:app.doc,state:app.doc.state,id:event.pointerId,start:[event.clientX,event.clientY],moved:false,location:found.from?.location,out:!found.from};
    host.stage.dataset.guide = held.direction;
    host.stage.setPointerCapture(event.pointerId);
  },true);
  host.stage.addEventListener("pointermove",(event) => {
    if (!held) {
      const over = event.buttons ? null : guideAt({target:event.target,clientX:event.clientX,clientY:event.clientY,pointerType:event.pointerType,metaKey:event.metaKey,ctrlKey:event.ctrlKey,button:0});
      if (over) host.stage.dataset.guide = over.direction;
      else host.stage.removeAttribute("data-guide");
      return;
    }
    taken(event);
    if (event.pointerId !== held.id) return;
    held.moved ||= Math.hypot(event.clientX-held.start[0],event.clientY-held.start[1]) >= 3;
    if (held.moved) moveGuide(event);
  },true);
  for (const type of ["pointerup","pointercancel","lostpointercapture"]) host.stage.addEventListener(type,(event) => {
    if (!held || event.pointerId !== held.id) return;
    taken(event);
    dropGuide(type === "pointerup");
  },true);
  // Escape leaves the guides as they were; no other key acts on the page meanwhile
  window.addEventListener("keydown",(event) => {
    if (!held) return;
    if (event.key !== "Shift") taken(event);
    if (event.key === "Escape") dropGuide(false);
  },true);

  function drawGuides(doc,root,view,svg) {
    if (!doc) return;
    const {guides = [],step = 0,hidden} = layout(doc);
    const moving = held?.doc === doc && held.moved ? held : null;
    if (!moving && ((!guides.length && !step && !rulers) || hidden && !rulers)) return;
    const {x,y,zoom} = view;
    const w = doc.width*zoom, h = doc.height*zoom;
    const group = svg("g",{"pointer-events":"none"},root);
    const line = (vertical,pos,stroke) => svg("line",{
      x1:vertical ? pos : x,y1:vertical ? y : pos,x2:vertical ? pos : x+w,y2:vertical ? y+h : pos,stroke,
    },group);
    if (!hidden) {
      if (step > 0 && step*zoom >= 5) {
        const d = step*zoom;
        let path = "";
        for (let i=Math.max(1,Math.ceil(-x/d));i*d<w && x+i*d<innerWidth;i++) path+="M"+(x+i*d)+" "+y+"v"+h;
        for (let i=Math.max(1,Math.ceil(-y/d));i*d<h && y+i*d<innerHeight;i++) path+="M"+x+" "+(y+i*d)+"h"+w;
        svg("path",{d:path,stroke:"#8888","stroke-width":0.6},group);
      }
      for (const guide of guides) {
        if (guide === moving?.from) continue;
        const vertical = guide.direction === "vertical";
        line(vertical,(vertical ? x : y)+guide.location*zoom,"#00ceef");
      }
    }
    if (moving && !moving.out) {
      const vertical = moving.direction === "vertical";
      line(vertical,(vertical ? x : y)+moving.location*zoom,"#00ceef");
    }
    if (!rulers) return;
    const interval = rulerStep(zoom);
    for (const down of [false,true]) {
      const length = down ? h : w, offset = down ? y : x;
      const limit = down ? innerHeight : innerWidth;
      const gap = interval*zoom/4;
      svg("rect",{x:0,y:0,width:down?RULER_LEFT:"100%",height:down?"100%":RULER_TOP,fill:"#282a2edf"},group);
      for (let i=Math.max(0,Math.ceil(-offset/gap));i*gap<length && offset+i*gap<limit;i++) {
        const pos = offset+i*gap;
        const major = i%4 === 0;
        svg("path",{d:down ? "M22 "+pos+"h-"+(major?7:3) : "M"+pos+" 18v-"+(major?7:3),stroke:"#aaa"},group);
        if (major) svg("text",{transform:down?"translate(12 "+pos+") rotate(-90)":"translate("+pos+" 10)",fill:"#fff","font-size":9},group).textContent = i*interval/4;
      }
    }
  }
  async function guides() {
    const doc = app.doc, old = layout(doc);
    let preset = {};
    try { preset = JSON.parse(localStorage.getItem("typer.web.margins")) || {}; } catch {}
    const list = (axis) => (old.guides || []).filter((g) => g.direction === axis).map((g) => g.location).join(", ");
    const v = await ask("Guides and Grid…",[
      text("vertical","X · "+T("Vertical"),list("vertical")),text("horizontal","Y · "+T("Horizontal"),list("horizontal")),
      number("margin","Margin",old.guides ? 0 : Math.min(preset.margin || 0,Math.floor(Math.min(doc.width,doc.height)/2)),0,Math.floor(Math.min(doc.width,doc.height)/2)),
      number("step","Grid",old.step ?? preset.step ?? 0,0,10000),
      check("show","Show",!old.hidden),check("keep","Save as Default",false),
    ]);
    if (!v) return;
    const guides = [];
    for (const direction of ["vertical","horizontal"]) {
      const limit = direction === "vertical" ? doc.width : doc.height;
      const coords = v[direction].split(/[,\s]+/).filter(Boolean).map(Number);
      if (+v.margin) coords.push(+v.margin,limit-v.margin);
      for (const location of new Set(coords)) {
        if (!Number.isFinite(location) || Math.abs(location) > 1e6) return toast(T("Position")+" · "+v[direction]);
        guides.push(old.guides?.find((g) => g.direction === direction && g.location === location) || {direction,location});
      }
    }
    if (v.keep) {
      try { localStorage.setItem("typer.web.margins",JSON.stringify({margin:+v.margin,step:+v.step})); } catch {}
    }
    PS.commitEdit(doc,named("Guides and Grid…"),{guides:{...old,guides,hidden:!v.show,step:+v.step}});
  }

  const rgb = (hex) => {
    const n = parseInt(hex.slice(1),16);
    return {r:n>>16,g:n>>8&255,b:n&255};
  };
  const editableShape = () => {
    const layer = activeLayer();
    return layer?.raw?.vectorFill?.type === "color" && layer.vectorMask && !layer.locked && !layer.locks?.pixels;
  };
  async function editShape() {
    const doc = app.doc, layer = activeLayer(), vm = layer.vectorMask;
    const tail = vm.paths.length === 1 && vm.paths[0].knots.length === 6 && !vm.paths[0].knots.at(-1).linked
      ? vm.paths[0].knots.at(-1).points : null;
    const dx = layer.dx || 0, dy = layer.dy || 0;
    const reply = await ask("Edit Shape…",[
      {id:"color",type:"color",label:T("Fill"),value:toHex(layer.raw.vectorFill.color)},
      number("stroke","Stroke",layer.stroke?.size || 0,0,5000,0.1),
      {id:"outline",type:"color",label:T("Stroke"),value:toHex(layer.stroke?.color || app.fg)},
      ...(tail ? [number("x","X",Math.round(tail[2]+dx),-doc.width,2*doc.width),
        number("y","Y",Math.round(tail[3]+dy),-doc.height,2*doc.height)] : []),
      ...(doc.state.workPath?.paths.length ? [check("path","Work Path",false)] : []),
    ]);
    if (!reply) return;
    let paths = structuredClone(vm.paths);
    if (reply.path) {
      paths = structuredClone(doc.state.workPath.paths);
      for (const p of paths) for (const knot of p.knots) knot.points = knot.points.map((n,i) => n-(i%2 ? dy : dx));
    } else if (tail) {
      const offset = [+reply.x-dx-tail[2],+reply.y-dy-tail[3]];
      paths[0].knots.at(-1).points = tail.map((n,i) => n+offset[i%2]);
    }
    const vectorMask = {...vm,paths};
    const b = PS.vectorBounds(vectorMask,0,0);
    if (!b || !PS.canvasFits(b.right-b.left,b.bottom-b.top)) return toast(T("Nothing found."));
    const bitmap = newCanvas(b.right-b.left,b.bottom-b.top), ctx = bitmap.getContext("2d");
    ctx.fillStyle = reply.color;
    ctx.fillRect(0,0,bitmap.width,bitmap.height);
    const raw = {...layer.raw,vectorFill:{type:"color",color:rgb(reply.color)},canvas:bitmap,left:b.left,top:b.top,right:b.right,bottom:b.bottom};
    const stroke = +reply.stroke ? {position:"outer",opacity:100,...layer.stroke,enabled:true,size:+reply.stroke,color:rgb(reply.outline)} : null;
    const changed = {...layer,vectorMask,stroke,bitmap,raw,left:b.left,top:b.top,paint:[]};
    PS.commitEdit(doc,named("Edit Shape…"),{layers:doc.state.layers.map(l => l === layer ? changed : l)});
  }
  async function shapes() {
    const doc = app.doc, b = doc.state.selection?.bounds;
    const paths = doc.state.workPath?.paths || [];
    const modes = [["new",T("New Layer")],["path",T("Work Path")]];
    if (paths.length) modes.push(["combine",T("Add")],["subtract",T("Subtract")],["intersect",T("Intersect Selection")],["exclude",T("Exclusion")]);
    const v = await ask("Shapes",[
      choice("type","Shapes",[["bubble",T("Bubble")],["oval",T("Elliptical Marquee")],["rect",T("Rectangular Marquee")],...(paths.length ? [["path",T("Work Path")]] : [])]),
      choice("mode","Mode",modes),
      number("x","X",b?.left ?? Math.floor(doc.width/4),0,doc.width),
      number("y","Y",b?.top ?? Math.floor(doc.height/4),0,doc.height),
      number("w","Width",b?.width ?? Math.max(1,Math.floor(doc.width/2)),1,doc.width),
      number("h","Height",b?.height ?? Math.max(1,Math.floor(doc.height/3)),1,doc.height),
      number("angle","Angle",60,-360,360),number("distance","Distance",Math.round((b?.height || doc.height/3)/3),0,Math.max(doc.width,doc.height)),
      {id:"color",type:"color",label:T("Fill"),value:toHex(app.bg)},number("stroke","Stroke",2,0,250),
    ]);
    if (!v) return;
    const cx = +v.x+v.w/2, cy = +v.y+v.h/2, rx = v.w/2, ry = v.h/2;
    const point = (x,y) => ({linked:false,points:[x,y,x,y,x,y]});
    const edge = (t) => [cx+rx*Math.cos(t),cy+ry*Math.sin(t)];
    const operation = ["path","new"].includes(v.mode) ? "combine" : v.mode;
    const knots = [];
    if (v.type === "rect") {
      for (const [dx,dy] of [[-1,-1],[1,-1],[1,1],[-1,1]]) knots.push(point(cx+rx*dx,cy+ry*dy));
    } else {
      const tail = v.type === "bubble" && +v.distance > 0;
      const theta = +v.angle*Math.PI/180;
      const opening = tail ? 0.18 : 0;
      const da = (2*Math.PI-2*opening)/4;
      const k = 4/3*Math.tan(da/4);
      for (let i=0;i<(tail?5:4);i++) {
        const a = theta+opening+i*da;
        const [x,y] = edge(a);
        const dx = -rx*k*Math.sin(a),dy = ry*k*Math.cos(a);
        const prev = tail && i === 0 ? 0 : 1, next = tail && i === 4 ? 0 : 1;
        knots.push({linked:Boolean(prev && next),points:[x-prev*dx,y-prev*dy,x,y,x+next*dx,y+next*dy]});
      }
      if (tail) {
        const [x,y] = edge(theta);
        knots.push(point(x+v.distance*Math.cos(theta),y+v.distance*Math.sin(theta)));
      }
    }
    const sub = {operation,open:false,fillRule:"even-odd",knots};
    const result = v.type === "path" ? paths : operation === v.mode ? [...paths,sub] : [sub];
    if (v.mode !== "new") return ops.setWorkPath({paths:result},T("Shapes"));
    let left = doc.width, top = doc.height, right = 0, bottom = 0;
    for (const p of result) for (const knot of p.knots) for (let i=0;i<6;i+=2) {
      left = Math.min(left,Math.floor(knot.points[i])); top = Math.min(top,Math.floor(knot.points[i+1]));
      right = Math.max(right,Math.ceil(knot.points[i])); bottom = Math.max(bottom,Math.ceil(knot.points[i+1]));
    }
    left = Math.max(0,left); top = Math.max(0,top); right = Math.min(doc.width,right); bottom = Math.min(doc.height,bottom);
    if (left >= right || top >= bottom) return toast(T("Nothing found."));
    const bitmap = newCanvas(right-left,bottom-top);
    const ctx = bitmap.getContext("2d");
    ctx.fillStyle = v.color;
    ctx.fillRect(0,0,bitmap.width,bitmap.height);
    ops.newLayer(T(v.type === "bubble" ? "Bubble" : "Shapes"),undefined,{
      bitmap,left,top,raw:{vectorFill:{type:"color",color:rgb(v.color)},canvas:bitmap,left,top,right,bottom},
      vectorMask:{paths:result,fillStartsWithAllPixels:false},stroke:+v.stroke ? {enabled:true,position:"outer",size:+v.stroke,opacity:100,color:{...app.fg}} : null,
    });
  }

  const movable = () => hasDoc() && activeLayers().length && activeLayers().every((l) => !l.adjustment && l.kind !== "group" && !l.isBackground && !PS.lockOf(l,"position"));
  async function align() {
    const doc = app.doc, list = activeLayers();
    const options = [["left",T("Align left")],["cx",T("Centre")+" · "+T("Horizontal")],["right",T("Align right")],
      ["top",T("Align top")],["cy",T("Centre")+" · "+T("Vertical")],["bottom",T("Align bottom")]];
    if (list.length >= 3) options.push(["dx",T("Distribute")+" · "+T("Horizontal")],["dy",T("Distribute")+" · "+T("Vertical")]);
    const answer = await ask("Align",[choice("mode","Align",options),choice("target","Position",[
      ...(hasSelection() ? [["selection",T("Selection")]] : []),...(list.length > 1 ? [["layers",T("Layers")]] : []),["page",T("Page")],
    ])]);
    if (!answer) return;
    const {mode,target} = answer;
    const horizontal = ["left","right","cx","dx"].includes(mode);
    const start = horizontal ? "left" : "top", end = horizontal ? "right" : "bottom";
    const entries = list.map((l) => {
      const box = PS.boxOf(l,doc);
      return {id:l.id,lo:box[start],hi:box[end],size:box[end]-box[start]};
    }).sort((a,b) => a.lo-b.lo);
    const bounds = target === "selection" ? doc.state.selection.bounds : {left:0,top:0,right:doc.width,bottom:doc.height};
    const min = target === "layers" ? entries[0].lo : bounds[start];
    const max = target === "layers" ? Math.max(...entries.map((e) => e.hi)) : bounds[end];
    const gap = (max-min-entries.reduce((s,e) => s+e.size,0))/Math.max(1,list.length-1);
    let at = min;
    const moves = new Map();
    for (const e of entries) {
      const amount = mode.startsWith("d") ? at-e.lo : mode === start ? min-e.lo : mode === end ? max-e.hi : (min+max-e.lo-e.hi)/2;
      moves.set(e.id,Math.round(amount));
      at += gap+e.size;
    }
    const layers = doc.state.layers.map((l) => !moves.get(l.id) ? l : PS.shifted(l,horizontal?moves.get(l.id):0,horizontal?0:moves.get(l.id),doc));
    PS.commitEdit(doc,T("Align"),{layers});
  }

  const texts = () => activeLayers().filter((layer) => layer.kind === "text" && !layer.locked && !layer.locks?.pixels);
  const boxes = () => texts().filter((layer) => layer.params.layerText.textShape?.[0]?.textType === "box");
  // Inside a closed work path, retain the widest continuous span on each
  // scanline. Coordinates relative to the frame also work after a resize.
  const canFlow = () => {
    const l = activeLayer();
    return l?.kind === "text" && !l.locked && !l.rotated && !l.warp && !l.mesh &&
      l.params.layerText.textShape?.[0]?.orientation !== "vertical" &&
      (l.params.layerText.textShape?.[0]?.box?.flow || app.doc.state.workPath?.paths.some(p => !p.open));
  };
  async function flowText() {
    const doc = app.doc, layer = activeLayer(), path = doc.state.workPath;
    const params = structuredClone(layer.params), lt = params.layerText;
    const prior = lt.textShape?.[0]?.box;
    const v = await ask("Text Inside Path…",[number("margin","Margin",4,0,500),
      ...(prior?.flow ? [check("remove","Remove",!path)] : [])]);
    if (!v) return;
    if (v.remove) delete prior.flow;
    else {
      const area = path && PS.pathAlpha(doc,{paths:path.paths.filter(p => !p.open)},true,0);
      if (!area) return toast(T("Nothing found."));
      const {canvas,x,y} = area;
      const scale = Math.min(1,512/Math.max(canvas.width,canvas.height));
      const w = Math.max(1,Math.round(canvas.width*scale)), h = Math.max(1,Math.round(canvas.height*scale));
      const sample = newCanvas(w,h), ctx = sample.getContext("2d");
      ctx.drawImage(canvas,0,0,w,h);
      const data = ctx.getImageData(0,0,w,h).data;
      const flow = [];
      const pad = +v.margin*w/canvas.width;
      const size = PS.sizePxOf(lt.textStyleRange[0].textStyle,doc.resolution);
      let first = -1, last = -1;
      for (let j=0;j<h;j++) {
        let start = 0, left = 0, right = 0;
        for (let i=0;i<=w;i++) {
          if (i<w && data[(j*w+i)*4+3]>127) continue;
          if (i-start > right-left) { left = start; right = i; }
          start = i+1;
        }
        if (right-left-2*pad >= size*scale) {
          if (first < 0) first = j;
          last = j;
        }
        flow.push([Math.min(1,(left+pad)/w),Math.max(0,(right-pad)/w)]);
      }
      const width = canvas.width, step = canvas.height/h;
      PS.releaseCanvas(sample);
      PS.releaseCanvas(canvas);
      if (first < 0 || last <= first) return toast(T("Nothing found."));
      const inset = Math.min(Math.floor((last-first)/4),Math.ceil((+v.margin+size*0.4)/step));
      first += inset; last -= inset;
      lt.textClickPoint = {horizontal:100*x/doc.width,vertical:100*(y+first*step)/doc.height};
      lt.textShape = [{textType:"box",orientation:"horizontal",box:{width,height:(last-first+1)*step,autoHeight:false,
        verticalAlign:"top",flow:flow.slice(first,last+1)}}];
    }
    const layers = doc.state.layers.map(l => l === layer ? {...l,params,raster:null} : l);
    PS.commitEdit(doc,named("Text Inside Path…"),{layers});
  }
  async function paragraph() {
    const layers = boxes(), p = layers[0].params.layerText.paragraphStyleRange[0].paragraphStyle;
    const indent = (key,label) => number(key,label,Math.round((p[key] || 0)*10)/10,-30000,30000,0.1);
    const v = await ask("Paragraph",[
      choice("justify","Justify",[["off",T("Off")],["on",T("Justify")],["all",T("All")]],p.justify === "all" ? "all" : p.justify ? "on" : "off"),
      indent("startIndent","Start Indent"),indent("endIndent","End Indent"),indent("firstLineIndent","First Line Indent"),
      indent("spaceBefore","Space Before"),indent("spaceAfter","Space After"),
    ]);
    if (!v) return;
    ops.setTextStyle(layers.map(l => l.id),null,{
      justify:v.justify === "all" ? "all" : v.justify === "on",
      startIndent:+v.startIndent,endIndent:+v.endIndent,firstLineIndent:+v.firstLineIndent,spaceBefore:+v.spaceBefore,spaceAfter:+v.spaceAfter,
    });
  }
  // An embedded PSB keeps the original layers even when the preview is filtered.
  // Restoring its layers is explicit, so the active document never loses the
  // original by painting through a filter.
  const canEmbed = () => hasDoc() && activeLayers().length === 1 && !activeLayer().locked && !activeLayer().adjustment &&
    !PS.isSmart(activeLayer()) && !activeLayer().isBackground && !activeLayer().warp && !activeLayer().mesh;
  async function embed() {
    const doc = app.doc, state = doc.state, layer = activeLayer();
    if (layer.kind === "text") return ops.convertToSmartObject([layer.id]);
    const family = PS.familyOf(state.layers,layer.id);
    const inner = state.layers.filter((l) => family.has(l.id)).map((l) => l !== layer ? l :
      { ...l, group:null, opacity:1, blend:l.kind === "group" ? "pass through" : "normal", visible:true, clipping:false });
    working(T("Convert to Smart Object"));
    try {
      const nested = { ...doc, state:{ layers:inner, activeIds:[layer.id] }, orderPreview:null, live:null, preview:null };
      const embedded = new Uint8Array(await window.TypeRPSD.write(nested,"contents.psb"));
      if (doc !== app.doc || state !== doc.state) return;
      const bitmap = PS.paintAlone(doc,inner);
      const object = PS.newRaster(layer.name,{
        id:layer.id, group:layer.group, opacity:layer.opacity, visible:layer.visible, clipping:layer.clipping,
        blend:layer.blend === "pass through" ? "normal" : layer.blend, color:layer.color, bitmap,embedded,filters:[],
      });
      const layers = state.layers.flatMap((l) => l === layer ? [object] : family.has(l.id) ? [] : [l]);
      PS.commitEdit(doc,T("Convert to Smart Object"),{layers,activeIds:[object.id]});
    } finally { working(null); }
  }
  // An ordinary duplicate shares its embedded file. An independent copy owns
  // a new buffer. Keep the link to an editing tab outside document history.
  const contents = new WeakMap();
  async function editContents() {
    const parent = app.doc, layer = activeLayer(), source = layer.embedded;
    const existing = app.docs.find(d => contents.get(d)?.parent === parent && contents.get(d).source === source);
    if (existing) return switchDoc(existing);
    const name = layer.name.replace(/[\\/]/g," ")+" "+layer.id+".psb";
    const doc = await ops.openBehind(new File([source],name),name);
    contents.set(doc,{parent,source});
    switchDoc(doc);
  }
  async function updateContents(doc) {
    const link = contents.get(doc), {parent,source} = link;
    if (!app.docs.includes(parent) || !parent.state.layers.some(l => l.embedded === source)) return null;
    const state = doc.state, id = doc.history[doc.historyIndex].id;
    const embedded = new Uint8Array(await window.TypeRPSD.write(doc,"contents.psb"));
    if (doc.state !== state || !app.docs.includes(parent) || !parent.state.layers.some(l => l.embedded === source)) return false;
    const bitmap = PS.paintAlone(doc,state.layers);
    const sizes = new Map();
    const layers = parent.state.layers.map(l => {
      if (l.embedded !== source) return l;
      const {width,height} = l.bitmap, key = width+"x"+height;
      if (!sizes.has(key)) {
        const image = newCanvas(width,height);
        image.getContext("2d").drawImage(bitmap,0,0,width,height);
        sizes.set(key,image);
      }
      return {...l,bitmap:sizes.get(key),embedded};
    });
    PS.releaseCanvas(bitmap);
    PS.commitEdit(parent,T("Edit Contents"),{layers});
    link.source = embedded;
    ops.markSaved(doc,id);
    toast(fill(T("Saved {name}."),{name:parent.name+" · "+doc.name}));
    return true;
  }
  function independentCopy() {
    const layer = activeLayer(), doc = app.doc;
    const copy = {...layer,id:PS.newId(),name:layer.name+" "+T("copy"),embedded:layer.embedded.slice()};
    const layers = doc.state.layers.flatMap(l => l === layer ? [l,copy] : [l]);
    PS.commitEdit(doc,T("New Smart Object via Copy"),{layers,activeIds:[copy.id]});
  }
  async function unpack() {
    const doc = app.doc, state = doc.state, layer = activeLayer();
    const read = await window.TypeRPSD.read(layer.embedded.slice().buffer,"contents.psb");
    if (app.doc !== doc || doc.state !== state || !read.layers.length) return;
    const dx = (layer.left || 0)+(layer.dx || 0), dy = (layer.top || 0)+(layer.dy || 0);
    const restored = PS.embeddedLayers(read,layer.bitmap,doc,dx,dy);
    const inner = restored.map((moved) => {
      return moved.group ? moved : { ...moved,group:layer.group,name:layer.name,visible:layer.visible,opacity:layer.opacity,clipping:layer.clipping,
        blend:layer.blend === "normal" && moved.kind === "group" ? moved.blend : layer.blend };
    });
    PS.commitEdit(doc,T("Convert to Layers"),{layers:state.layers.flatMap((l) => l === layer ? inner : [l]),activeIds:[inner.at(-1).id]});
  }
  async function smartBlur(type) {
    const layer = activeLayer(), filter = ops.smartFilterOf(layer,type);
    const gaussian = type === "gaussianBlur";
    const fields = gaussian ? [number("radius","Radius",filter?.radius ?? 2,0.2,1000,0.1)] :
      [number("angle","Angle",filter?.angle ?? 0,-360,360),number("distance","Distance",filter?.distance ?? 5,1,1000)];
    if (layer.filters.length > 1) fields.push(check("reverse","Reverse",false));
    if (filter) fields.push(check("remove","Remove",false));
    const v = await ask(gaussian?"Gaussian Blur":"Motion Blur",fields);
    if (!v || activeLayer() !== layer) return;
    if (v.remove) ops.removeSmartFilter([layer.id],type);
    else {
      ops.setSmartFilter([layer.id],gaussian ? {type,radius:+v.radius} : {type,angle:+v.angle,distance:+v.distance});
      if (v.reverse) ops.setLayers(app.doc.state.layers.map((l) => l.id === layer.id ? {...l,filters:l.filters.slice().reverse()} : l),T("Reverse"));
    }
  }

  const editable = (l) => l?.kind === "raster" && !l.adjustment && !l.raw?.placedLayer && !l.raw?.vectorFill && !PS.lockOf(l,"pixels");
  const canFilter = () => hasDoc() && editable(activeLayer()) && !host.maskPainting();
  const filters = { median:"Median…", dust:"Dust & Scratches…", noise:"Add Noise…", sharp:"Unsharp Mask…" };
  async function deform(liquid,mesh = false) {
    const doc = app.doc, state = doc.state, layer = activeLayer(), pic = PS.rasterVisual(layer,doc);
    if (!pic) return toast(T("Nothing found."));
    const {canvas,x,y} = pic, s = state.selection, box = s?.bounds;
    const left = box ? Math.max(0,Math.floor(box.left-x)) : 0;
    const top = box ? Math.max(0,Math.floor(box.top-y)) : 0;
    const w = (box ? Math.min(canvas.width,Math.ceil(box.right-x)) : canvas.width)-left;
    const h = (box ? Math.min(canvas.height,Math.ceil(box.bottom-y)) : canvas.height)-top;
    if (w < 1 || h < 1) return toast(T("Nothing found."));
    const title = liquid ? "Liquify…" : mesh ? "Warp…" : "Perspective";
    const scale = Math.min(484/w,352/h,6);
    const preview = newCanvas(Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale)));
    const ctx = preview.getContext("2d",{willReadFrequently:true});
    const W = preview.width, H = preview.height;
    const proxy = (source,l,t) => {
      ctx.clearRect(0,0,W,H);
      ctx.drawImage(source,l,t,w,h,0,0,W,H);
      return ctx.getImageData(0,0,W,H);
    };
    const mask = s && proxy(PS.selectionCanvas(s),left+x-box.left,top+y-box.top);
    const pixels = proxy(canvas,left,top);
    const body = element("div","studio-deform");
    const reset = element("button","btn",T("Reset"));
    reset.type = "button";
    body.append(preview,reset);
    const D = window.TypeRDeform;
    const corners = () => mesh ? Array.from({length:25},(_,i) => [(i%5)/4,Math.floor(i/5)/4]) : [[0,0],[1,0],[1,1],[0,1]];
    const fixed = i => mesh && (i < 5 || i >= 20 || i%5 === 0 || i%5 === 4);
    let points = corners(), map = liquid ? D.field(w,h) : null, last, handle, frame, edited = false;
    const config = () => mesh ? {map:map ||= D.mesh(points)} : liquid ? {map} : {matrix:window.TypeRPerspective.squareTo(points)};
    const draw = () => {
      frame = null;
      ctx.putImageData(edited ? D.render(pixels,config(),mask) : pixels,0,0);
      if (liquid) return;
      ctx.beginPath();
      if (mesh) {
        for (const axis of [0,1]) for (let i=1;i<4;i++) for (let j=0;j<=64;j++) {
          const [u,v] = axis ? D.meshPoint(points,i/4,j/64) : D.meshPoint(points,j/64,i/4);
          if (!j) ctx.moveTo(u*W,v*H);
          else ctx.lineTo(u*W,v*H);
        }
      } else {
        for (const [u,v] of points) ctx.lineTo(u*W,v*H);
        ctx.closePath();
      }
      ctx.strokeStyle = "#349bff";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = "white";
      for (const [i,[u,v]] of points.entries()) {
        if (fixed(i)) continue;
        ctx.fillRect(u*W-5,v*H-5,10,10);
        ctx.strokeRect(u*W-5,v*H-5,10,10);
      }
    };
    reset.onclick = () => {
      map = liquid ? D.field(w,h) : null;
      points = corners(); edited = false; draw();
    };
    const where = (event) => {
      const rect = preview.getBoundingClientRect();
      return [Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width)),Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height))];
    };
    preview.onpointerdown = (event) => {
      if (event.button !== 0) return;
      preview.setPointerCapture(event.pointerId);
      last = where(event);
      const distance = points.map(([u,v],i) => fixed(i) ? Infinity : Math.hypot((u-last[0])*W,(v-last[1])*H));
      handle = distance.indexOf(Math.min(...distance));
    };
    preview.onpointerup = preview.onlostpointercapture = () => { last = null; };
    draw();
    const fields = liquid ? [
      number("size","Brush Size",Math.max(4,Math.round(Math.min(w,h)/3)),1,10000),
      number("strength","Strength",75,1,100),check("restore","Original",false),
    ] : [];
    const reply = await ask(title,fields,{body,ready(inputs) {
      preview.onpointermove = (event) => {
        if (!last || !preview.hasPointerCapture(event.pointerId)) return;
        const [u,v] = where(event);
        if (liquid) {
          const radius = Math.max(0.5,+inputs.size.value/2);
          const du = u-last[0], dv = v-last[1];
          const steps = Math.min(128,Math.ceil(Math.hypot(du*w,dv*h)/(radius*0.25)));
          for (let i=0;i<steps;i++) D.dab(map,last[0]+du*i/steps,last[1]+dv*i/steps,du/steps,dv/steps,
            radius/w,radius/h,+inputs.strength.value/100,inputs.restore.checked || event.altKey);
        } else if (mesh) {
          const [x,y] = corners()[handle];
          // Limit the gradient so adjacent handles cannot fold a cell over.
          const scale = Math.max(1,Math.hypot(u-x,v-y)/0.07);
          points[handle] = [x+(u-x)/scale,y+(v-y)/scale];
          map = null;
        } else {
          const proposed = points.slice();
          proposed[handle] = [u,v];
          if (!proposed.every(([x,y],i) => {
            const [a,b] = proposed[(i+1)%4], [c,d] = proposed[(i+2)%4];
            return (a-x)*(d-y)-(c-x)*(b-y) > 0.001;
          })) return;
          points = proposed;
        }
        last = [u,v];
        edited = true;
        if (!frame) frame = requestAnimationFrame(draw);
      };
    }});
    cancelAnimationFrame(frame);
    PS.releaseCanvas(preview);
    if (!reply || !edited || doc !== app.doc || doc.state !== state) return;
    await applyFilter(doc,layer,pic,left,top,w,h,"deform",config(),title);
  }

  const canRetouch = () => canFilter() || (hasDoc() && ops.gaussianBlurTarget().kind === "mask");
  const haloOf = (mode,v) => mode === "sharp" ? 3*(Math.ceil(+v.radius)+1) : +v.radius || 0;
  // A draggable 1:1 crop, using the same filter and halo as the final pass.
  async function filterDialog(mode,fields,pic,selection,left,top,w,h) {
    const W = Math.min(300,w), H = Math.min(170,h);
    const preview = newCanvas(W,H), ctx = preview.getContext("2d");
    preview.className = "studio-filter-preview";
    let x = left+Math.floor((w-W)/2), y = top+Math.floor((h-H)/2);
    let worker, timer, start;
    try {
      return await ask(filters[mode],[...fields,check("preview","Preview",true)],{body:preview,ready(inputs,form) {
        const refresh = () => {
          clearTimeout(timer);
          worker?.terminate();
          const c = pic.canvas.getContext("2d");
          ctx.putImageData(c.getImageData(x,y,W,H),0,0);
          if (!inputs.preview.checked || !form.checkValidity()) return;
          const values = Object.fromEntries(fields.map(({id,type}) => [id,type === "checkbox" ? inputs[id].checked : +inputs[id].value]));
          const halo = haloOf(mode,values), l = Math.max(0,x-halo), t = Math.max(0,y-halo);
          const width = Math.min(pic.canvas.width,x+W+halo)-l, height = Math.min(pic.canvas.height,y+H+halo)-t;
          timer = setTimeout(async () => {
            const job = worker = filterWorker();
            try {
              const mask = selection && PS.selectionCanvas(selection).getContext("2d").getImageData(l+pic.x-selection.bounds.left,t+pic.y-selection.bounds.top,width,height);
              const result = await runWorker(job,mode,values,c.getImageData(l,t,width,height),mask);
              if (job === worker) ctx.putImageData(result,l-x,t-y);
            } catch (error) { if (job === worker) toast(error.message,true); }
            finally { job.terminate(); }
          },65);
        };
        preview.onpointerdown = e => {
          start = [x+e.clientX,y+e.clientY];
          preview.setPointerCapture(e.pointerId);
        };
        preview.onpointermove = e => {
          if (!preview.hasPointerCapture(e.pointerId)) return;
          x = Math.round(Math.max(left,Math.min(left+w-W,start[0]-e.clientX)));
          y = Math.round(Math.max(top,Math.min(top+h-H,start[1]-e.clientY)));
          refresh();
        };
        form.addEventListener("input",refresh);
        refresh();
      }});
    } finally { clearTimeout(timer); worker?.terminate(); PS.releaseCanvas(preview); }
  }
  async function filter(mode,preset,show = true) {
    if (!canRetouch()) throw new Error(T("Select a pixel layer first."));
    const doc = app.doc, state = doc.state;
    const target = host.maskPainting();
    const layer = target ? ops.maskTarget().layer : activeLayer();
    const fields = [];
    if (mode !== "noise") fields.push(number("radius","Radius",mode === "dust"?2:1,mode === "sharp"?0.1:1,mode === "sharp"?100:32,mode === "sharp"?0.1:1));
    if (mode === "dust" || mode === "sharp") fields.push(number("threshold","Threshold…",mode === "dust"?10:0,0,255));
    if (mode === "noise" || mode === "sharp") fields.push(number("strength","Strength",mode === "noise"?10:100,1,mode === "noise"?100:500));
    if (mode === "noise" && !target) fields.push(check("gray","Grayscale",true));
    if (preset) for (const f of fields) {
      if (f.type === "checkbox") f.checked = !!preset[f.id];
      else f.value = preset[f.id];
    }
    const mask = target && PS.pageMask(layer,doc);
    const pic = mask ? {canvas:mask.canvas,x:mask.left || 0,y:mask.top || 0,mask} : PS.rasterVisual(layer,doc);
    if (!pic?.canvas) throw new Error(T("This layer has no pixels."));
    const {canvas,x,y} = pic, s = state.selection, box = s?.bounds;
    const left = box ? Math.max(0,Math.floor(box.left-x)) : 0;
    const top = box ? Math.max(0,Math.floor(box.top-y)) : 0;
    const w = (box ? Math.min(canvas.width,Math.ceil(box.right-x)) : canvas.width)-left;
    const h = (box ? Math.min(canvas.height,Math.ceil(box.bottom-y)) : canvas.height)-top;
    if (w <= 0 || h <= 0) return toast(T("Nothing found."));
    const v = show ? await filterDialog(mode,fields,pic,s,left,top,w,h) : {...preset};
    if (!v || app.doc !== doc || doc.state !== state) return false;
    if (target && mode === "noise") v.gray = true;
    const done = await applyFilter(doc,layer,pic,left,top,w,h,mode,v,filters[mode]);
    if (done && !preset) host.recordStep("studioFilter",{mode,...v});
    return done;
  }
  async function applyFilter(doc,layer,{canvas,x,y,mask:targetMask},left,top,w,h,mode,v,title) {
    const state = doc.state, s = state.selection, box = s?.bounds;
    const worker = filterWorker();
    working(named(title));
    try {
      const out = newCanvas(canvas.width,canvas.height);
      const ctx = out.getContext("2d");
      ctx.drawImage(canvas,0,0);
      // A filter sees neighbouring pixels on each side of its strip, but
      // writes only its centre. No seam and bounded scratch space on long pages.
      const halo = haloOf(mode,v);
      const rows = mode === "deform" ? h : Math.max(256,Math.floor(1048576/w));
      const x0 = Math.max(0,left-halo), width = Math.min(canvas.width,left+w+halo)-x0;
      for (let row=top;row<top+h;row+=rows) {
        const y0 = Math.max(0,row-halo), height = Math.min(canvas.height,row+rows+halo,top+h+halo)-y0;
        const pixels = canvas.getContext("2d").getImageData(x0,y0,width,height);
        const mask = s && PS.selectionCanvas(s).getContext("2d").getImageData(x0+x-box.left,y0+y-box.top,width,height);
        const result = await runWorker(worker,mode,v,pixels,mask);
        if (doc !== app.doc || doc.state !== state) { PS.releaseCanvas(out); return; }
        ctx.putImageData(result,x0,y0,left-x0,row-y0,w,Math.min(rows,top+h-row));
      }
      const dx = layer.dx || 0, dy = layer.dy || 0;
      const next = targetMask ? {...layer,mask:{...targetMask,canvas:out,paint:[],left:x-dx,top:y-dy,
        right:x-dx+out.width,bottom:y-dy+out.height}} : PS.withPixels(layer,out,x,y,PS.pageMask(layer,doc));
      ops.setLayers(state.layers.map((l) => l === layer ? next : l),named(title));
      return true;
    } finally { worker.terminate(); working(null); }
  }

  const lettering = window.TypeRLettering({ ...host, command, ask, check, number, choice, text, element, named, texts,
    eachPage, pagesFor, pick, editPages, replaced, withText, textOf, open, chapterPages, scopeFields });
  return {
    lettering, preflight, runFilter:filter, adjustment, invertAbove, drawGuides, layout, smartBlur, editContents, updateContents,
    isContents: (doc) => contents.has(doc),
    detachContents: (doc) => contents.delete(doc),
    smart: () => !host.maskPainting() && activeLayers().length === 1 && PS.isSmart(activeLayer()),
    view:[command("Guides and Grid…",guides),{...command("Rulers",toggleRulers,hasDoc,"Cmd+R"),check:() => rulers}],
    file:[command("Preflight…",preflight), lettering.review],
    edit:[command("Find and Replace…",replace,hasDoc,"Shift+Cmd+F"),
      {...command("Perspective",() => deform(false),canFilter),id:"perspectivePixels"},command("Warp…",() => deform(false,true),canFilter)],
    layer:[
      ...lettering.commands,
      command("Text Inside Path…",flowText,canFlow),
      command("Paragraph",paragraph,() => boxes().length > 0),
      command("Convert to Smart Object",embed,canEmbed),
      command("Edit Contents",editContents,() => !!activeLayer()?.embedded),
      command("New Smart Object via Copy",independentCopy,() => !!activeLayer()?.embedded),
      command("Convert to Layers",unpack,() => Boolean(activeLayer()?.embedded && !activeLayer().locked && !activeLayer().mask && !activeLayer().vectorMask && !activeLayer().effects && !activeLayer().stroke && !activeLayer().filters.length)),
      {label:"New Adjustment Layer",submenu:Object.entries(C.types).map(([type,label]) => ({
        ...command(label,() => adjustment(type),hasDoc,({curves:"Shift+Cmd+M","hue/saturation":"Cmd+U"})[type]),id:"adjustment:"+type,
      }))},
      command("Blend If…",blendIf,() => Boolean(activeLayer() && !activeLayer().locked)),
      command("Shapes",shapes),command("Edit Shape…",editShape,editableShape),command("Align",align,movable),...presets("comps",hasDoc),
    ],
    select:[
      command("Select Subject…",() => fromImage(true)),command("Load Channel…",() => fromImage(false)),
      command("Select and Mask…",() => refine(false),hasSelection,"Alt+Cmd+R"),
      command("Transform Selection…",() => refine(true),hasSelection),
      ...presets("selections",hasSelection),...presets("paths",() => Boolean(app.doc?.state.workPath)),
    ],
    filter:[...Object.entries(filters).map(([mode,label]) => command(label,() => filter(mode),canRetouch)),
      command("Liquify…",() => deform(true),canFilter,"Shift+Cmd+X")],
  };
};
