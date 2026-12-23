// Studio's lettering commands share the script store, document model and menu registry.
window.TypeRLettering = function (host) {
  "use strict";
  const PS = window.TypeRPhotoshop, { app, ops } = PS;
  const { T, command, ask, check, number, choice, element, named, texts, toast, textOf, activeLayer, switchDoc } = host;
  const writable = l => l && !l.locked && !l.locks?.pixels;
  const entry = d => d.history[d.historyIndex];

  // Keep only history IDs, never a document or a canvas. A branch, a closed tab
  // or a newer step must not rewind the rest of the chapter by accident.
  const groups = new WeakMap();
  function group(steps) {
    if (steps.length < 2) return;
    const ids = new Map();
    for (const [doc,e] of steps) {
      for (const [id,pair] of groups.get(e) || []) ids.set(id,pair);
      const prev = doc.history[doc.history.indexOf(e)-1];
      if (prev) ids.set(doc.id,[prev.id,e.id]);
    }
    for (const doc of app.docs) {
      const pair = ids.get(doc.id);
      if (!pair) continue;
      const e = entry(doc)?.id === pair[1] ? entry(doc) : doc.history.find(x => x.id === pair[1]);
      if (e) groups.set(e,ids);
    }
  }
  function step(doc,dir) {
    const ids = groups.get(doc.history[doc.historyIndex+(dir>0 ? 1 : 0)]);
    if (!ids) return;
    const moves = [];
    for (const d of app.docs) {
      const pair = ids.get(d.id);
      if (!pair) continue;
      const i = d.historyIndex + dir;
      if (entry(d)?.id !== pair[dir<0 ? 1 : 0] || d.history[i]?.id !== pair[dir<0 ? 0 : 1]) break;
      moves.push([d,i]);
    }
    if (moves.length !== ids.size) {
      const at = doc.historyIndex, target = doc.history[at+dir];
      if (!target) return false;
      const label = dir < 0 ? "Undo" : "Redo";
      ask(label,[],{body:T("Other pages changed or closed. Apply only to this page?")+" "+doc.name,ok:T(label)}).then(ok => {
        if (ok && app.doc===doc && doc.historyIndex===at && doc.history[at+dir]===target) ops.jump(at+dir);
      });
      return false;
    }
    for (const [d,i] of moves) if (d !== doc) {
      d.historyIndex = i;
      d.state = entry(d).state;
      d.stylePreview = null;
    }
    return true;
  }

  let store;
  const script = () => store?.getState();
  const tabOf = state => String(state.currentTabId ?? "");
  const lineOf = (state,at) => state?.lines?.[at];
  const usable = line => line && !line.ignore && !line.isPage && line.text?.trim();
  const clean = s => String(s || "").replace(/-\r?\n|-\r/g,"").replace(/\s+/gu,"");
  const link = (state,at,l) => ({tab:tabOf(state),at,raw:lineOf(state,at).rawText,placed:textOf(l)});
  const quick = window.TypeRQuickLettering(host,{group,script,writable,clean});
  const indexes = new WeakMap();
  function indexOf(state,ref) {
    if (!state?.lines || !ref || ref.tab !== tabOf(state)) return -1;
    const line = lineOf(state,ref.at);
    if (line?.rawText === ref.raw) return ref.at;
    let lookup = indexes.get(state.lines);
    if (!lookup) {
      lookup = new Map();
      state.lines.forEach((v,i) => { if (usable(v)) lookup.set(v.rawText,lookup.has(v.rawText) ? -1 : i); });
      indexes.set(state.lines,lookup);
    }
    return lookup.get(ref.raw) ?? -1;
  }
  function bindPaste(layers,indexes) {
    const state = script();
    if (!state) return;
    let at = state.currentLineIndex, lookup;
    layers.forEach((l,i)=>{
      const stored = indexes?.[i];
      if (Number.isInteger(stored)) at = stored;
      while (at < state.lines?.length && !usable(lineOf(state,at))) at++;
      const words = clean(l.source || textOf(l)), line = lineOf(state,at);
      let match = words && usable(line) && clean(line.text)===words ? at : -1;
      if (match<0 && words && !Number.isInteger(stored)) {
        if (!lookup) {
          lookup = new Map();
          state.lines?.forEach((v,j)=>{
            if (!usable(v)) return;
            const key = clean(v.text);
            lookup.set(key,lookup.has(key) ? -1 : j);
          });
        }
        match = lookup.get(words) ?? -1;
      }
      if (match>=0) l.scriptLine = link(state,match,l);
      at++;
    });
  }
  let scriptPanel;
  function selectLine(at) {
    const state = script();
    if (at < 0 || !usable(lineOf(state,at))) return;
    // Visiting an old bubble must not move the insertion point for the next paste.
    const row = scriptPanel?.querySelector('.text-line[data-line-index="'+at+'"]');
    if (!row) return;
    row.scrollIntoView({block:"nearest"});
    row.animate([{backgroundColor:"rgba(81,150,255,.5)"},{backgroundColor:"transparent"}],{duration:1200});
  }
  PS.on(type => {
    if (type !== "active" || app.doc?.state.activeIds.length !== 1) return;
    const ref = activeLayer()?.scriptLine;
    if (ref) selectLine(indexOf(script(),ref));
  });
  async function linkLine() {
    const doc = app.doc, layer = texts()[0], state = script();
    const lines = [];
    state?.lines?.forEach((line,i) => { if (usable(line)) lines.push([String(i),(i+1)+" · "+line.text.slice(0,100)]); });
    if (!lines.length && !layer.scriptLine) return toast(T("Script")+" · "+T("Nothing found."));
    let selected = indexOf(state,layer.scriptLine);
    if (selected < 0 && lines.length) {
      const match = lines.filter(([i])=>clean(lineOf(state,+i).text) === clean(textOf(layer)));
      if (match.length===1) selected = +match[0][0];
    }
    const fields = lines.length ? [choice("line","Script",lines,selected >= 0 ? String(selected) : usable(lineOf(state,state.currentLineIndex)) ? String(state.currentLineIndex) : lines[0][0])] : [];
    if (layer.scriptLine) fields.push(check("unlink","Unlink",!lines.length));
    const v = await ask("Link Script Line…",fields,{body:textOf(layer).slice(0,200)});
    if (!v || doc !== app.doc || !doc.state.layers.includes(layer) || (!v.unlink && (!v.line || !usable(lineOf(state,+v.line))))) return;
    const scriptLine = v.unlink ? undefined : link(state,+v.line,layer);
    PS.commitEdit(doc,named("Link Script Line…"),{layers:doc.state.layers.map(l=>l===layer ? {...l,scriptLine} : l)});
    if (scriptLine) selectLine(scriptLine.at);
  }
  function candidate(l,state,doc) {
    if (!l.scriptLine || !writable(l) || ops.splitTextRefusal(l,doc)) return;
    const ref = l.scriptLine;
    if (ref.tab !== tabOf(state) || indexOf(state,ref) >= 0 || indexes.get(state.lines)?.has(ref.raw)) return;
    const at = ref.at, line = lineOf(state,at);
    if (!usable(line) || line.rawText === l.scriptLine.raw) return;
    const after = line.text.replace(/\r?\n/g,"\r");
    return {at,after,before:textOf(l),manual:clean(textOf(l))!==clean(l.scriptLine.placed)};
  }
  // Keep the existing line breaks for small corrections. Patch just the changed
  // words so an unchanged italic or bold run keeps its range.
  function revised(layer,doc,value,box) {
    const before = textOf(layer), lt = layer.params.layerText;
    const old = [...before.matchAll(/\S+/gu)], words = value.match(/\S+/gu) || [];
    if (!value.includes("\r") && old.length <= 256 && old.length === words.length && !/-\r/.test(before)) {
      let next = layer;
      for (let i=words.length-1;i>=0;i--) {
        if (words[i] === old[i][0]) continue;
        const start = old[i].index;
        next = host.replaced(next,[{start,end:start+old[i][0].length}],words[i]);
      }
      return {...next};
    }
    if (before.includes("\r") && !value.includes("\r") && !lt.textShape?.[0]?.box) {
      const vertical = lt.orientation === "vertical";
      value = PS.wrapWords(value,lt.textStyleRange[0].textStyle,Math.max(1,vertical ? box.height : box.width),doc.resolution,null,vertical).join("\r");
    }
    let start=0, tail=0;
    const n = Math.min(before.length,value.length);
    while (start<n && before[start]===value[start]) start++;
    while (tail<n-start && before[before.length-1-tail]===value[value.length-1-tail]) tail++;
    return host.replaced(layer,[{start,end:before.length-tail}],value.slice(start,value.length-tail));
  }
  function corrected(layer,doc,state,at,after) {
    const old = PS.boxOf(layer,doc);
    const next = revised(layer,doc,after,old);
    next.source = after;
    next.scriptLine = link(state,at,next);
    return PS.centredOn(next,doc,old.xMid,old.yMid);
  }
  async function updateLines() {
    const v = await ask("Update from Script…",[host.scopeFields()]);
    const state = script(), hits = [], claimed = new Set();
    if (!v || !state) return;
    await host.eachPage(host.pagesFor(v.scope),(doc,item) => doc.state.layers.forEach((l,i) => {
      if (!l.scriptLine) return;
      const exact = indexOf(state,l.scriptLine);
      if (exact >= 0) { claimed.add(exact); return; }
      const c = candidate(l,state,doc);
      // A changed line is only a positional match. The user must confirm it.
      if (c) hits.push({...c,item,i,checked:false});
    }));
    const chosen = await host.pick("Update from Script…",hits.filter(h=>!claimed.has(h.at)),h => h.item.name+" · "+(h.manual ? T("Edited locally")+" · " : "")+h.before+" → "+h.after);
    if (!chosen.length || state.text !== script()?.text || tabOf(state)!==tabOf(script())) return;
    const plans = new Map();
    for (const hit of chosen) {
      if (!plans.has(hit.item)) plans.set(hit.item,new Map());
      plans.get(hit.item).set(hit.i,hit);
    }
    await host.editPages([...plans.keys()],named("Update from Script…"),(doc,item) => {
      let changed = false;
      const layers = doc.state.layers.map((l,i) => {
        const h = plans.get(item).get(i);
        if (!h || h.before !== textOf(l) || candidate(l,state,doc)?.at !== h.at) return l;
        changed = true;
        return corrected(l,doc,state,h.at,h.after);
      });
      return changed ? {layers} : null;
    });
  }

  // Identify the target before React replaces the script. Never infer a
  // correction from the position of a line in an imported or reordered TXT.
  function correctionTarget(doc,state,field) {
    if (!doc || !state?.text || !state.lines?.length) return;
    const value = field.value, caret = field.selectionStart;
    const start = caret ? value.lastIndexOf("\n",caret-1)+1 : 0;
    const nl = value.indexOf("\n",caret), end = nl === -1 ? value.length : nl;
    const oldEnd = state.text.length-(value.length-end);
    if (oldEnd<start || state.text.slice(0,start)!==value.slice(0,start) ||
        state.text.slice(oldEnd)!==value.slice(end)) return;
    let offset = 0, at = 0;
    while (offset<start && at<state.lines.length) offset += state.lines[at++].rawText.length+1;
    const line = lineOf(state,at);
    if (offset!==start || !usable(line) || line.rawText.length!==oldEnd-start || line.rawText.includes("\n")) return;
    const linked = doc.state.layers.filter(l=>l.scriptLine?.raw===line.rawText && indexOf(state,l.scriptLine)===at);
    if (linked.length>1) return;
    const layer = linked[0] || activeLayer();
    if (!writable(layer) || layer.kind!=="text" || ops.splitTextRefusal(layer,doc)) return;
    const wording = text=>text.replace(/-\r/g,"").replace(/\s+/gu," ").trim();
    if (linked.length) {
      if (wording(textOf(layer))!==wording(layer.scriptLine.placed || "")) return;
    } else {
      // An existing PSD may have no links yet. Only offer the selected
      // text, and only if its wording identifies a single script line.
      const original = wording(line.text);
      if (doc.state.activeIds.length!==1 || layer.scriptLine || wording(textOf(layer))!==original ||
          state.lines.some((l,i)=>i!==at && usable(l) && wording(l.text)===original)) return;
    }
    return {doc,layer,field,at,start,suffix:value.slice(end),tab:tabOf(state),original:line.text};
  }

  function watchCorrections(panel,options,clearChoices) {
    const apply = panel.createElement("button");
    apply.type = "button";
    apply.className = "letter-apply";
    const keys = window.TypeRApp.setup.IS_MAC ? "⌥ ↵" : "Alt + ↵";
    apply.textContent = T("Apply to bubble")+"   "+keys;
    apply.title = T("Apply to bubble")+" ("+keys+")";
    apply.setAttribute("aria-keyshortcuts","Alt+Enter");
    apply.style.cssText = `position:fixed;z-index:1000;background:#1265b8;color:white;border:1px solid #ffffff50;
      border-radius:6px;box-shadow:0 2px 8px #0004;padding:6px 10px;font:600 12px/16px system-ui;
      cursor:pointer;white-space:pre;overflow:hidden;text-overflow:ellipsis`;
    let edit, frame, placement;
    function hide() {
      cancelAnimationFrame(placement);
      cancelAnimationFrame(frame);
      apply.remove();
      if (edit?.layers && edit.doc.stylePreview?.layers===edit.layers) ops.previewLayers(null,edit.doc);
      if (edit) edit.layers = null;
    }
    function cancel() { hide(); edit = null; }
    function place() {
      const sheet = edit.field.closest(".text-block");
      const row = sheet?.querySelector('.text-line[data-line-index="'+edit.at+'"]');
      if (!row) return apply.remove();
      const area = sheet.getBoundingClientRect(), r = row.getBoundingClientRect();
      if (r.bottom<=area.top || r.top>=area.bottom) return apply.remove();
      if (!apply.isConnected) panel.body.append(apply);
      const width = Math.max(0,area.width-12)+"px";
      if (apply.style.maxWidth!==width) apply.style.maxWidth = width;
      apply.style.left = Math.max(area.left+6,area.right-apply.offsetWidth-12)+"px";
      const h = apply.offsetHeight;
      const y = r.bottom+h+10<=area.bottom ? r.bottom+5 : r.top-h-5;
      apply.style.top = Math.max(0,Math.min(y,panel.defaultView.innerHeight-h))+"px";
    }
    function onLine() {
      return edit.field.selectionStart>=edit.start && edit.field.selectionEnd<=edit.start+edit.raw.length;
    }
    function showEdit() {
      if (!edit) return;
      const {doc,layer,at,field,tab,original} = edit, state = script();
      if (doc!==app.doc || !state || tabOf(state)!==tab || state.text!==edit.value ||
          panel.activeElement!==field || !onLine() || !doc.state.layers.includes(layer) ||
          (doc.stylePreview && doc.stylePreview.layers!==edit.layers)) return cancel();
      const line = lineOf(state,at);
      if (!usable(line) || line.rawText!==edit.raw || line.text===original) return hide();
      if (edit.layers && edit.shown===line.text) return;
      const next = corrected(layer,doc,state,at,line.text.replace(/\r?\n/g,"\r"));
      edit.layers = new Map([[layer.id,next]]);
      edit.shown = line.text;
      ops.previewLayers(edit.layers,doc);
      place();
    }
    function accept() {
      showEdit();
      if (!edit?.layers) return;
      const {doc,layer,field,layers} = edit;
      cancel();
      PS.commitEdit(doc,named("Update from Script…"),{layers:doc.state.layers.map(l=>l===layer ? layers.get(l.id) : l)});
      field.blur();
    }
    // Capture runs before the panel's onChange. Only an edit confined to
    // this same line can extend the preview, including delete then retype.
    panel.addEventListener("input",e=>{
      const field = e.target;
      if (!field.matches("textarea.text-area")) return;
      clearChoices();
      const state = script(), value = field.value;
      if (edit && (edit.field!==field || edit.value!==state?.text ||
          value.slice(0,edit.start)!==edit.value.slice(0,edit.start) ||
          !value.endsWith(edit.suffix) || value.length<edit.start+edit.suffix.length ||
          value.slice(edit.start,value.length-edit.suffix.length).includes("\n"))) cancel();
      if (!edit) {
        edit = correctionTarget(app.doc,state,field);
        if (!edit) return;
      }
      edit.value = value;
      edit.raw = value.slice(edit.start,value.length-edit.suffix.length);
      cancelAnimationFrame(frame);
      if (!e.isComposing) frame = requestAnimationFrame(showEdit);
    },options);
    panel.addEventListener("compositionend",()=>{ if (edit) frame = requestAnimationFrame(showEdit); },options);
    panel.addEventListener("keydown",e=>{
      if (!edit || edit.field!==e.target || e.isComposing) return;
      if (e.key==="Escape") cancel();
      else if (e.key==="Enter" && e.altKey && !e.shiftKey && !e.metaKey && !e.ctrlKey) accept();
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },options);
    apply.onmousedown = e=>e.preventDefault();
    apply.onclick = accept;
    panel.addEventListener("selectionchange",()=>{ if (edit && !onLine()) cancel(); },options);
    panel.addEventListener("blur",e=>{ if (e.target===edit?.field) cancel(); },options);
    const position = ()=>{
      cancelAnimationFrame(placement);
      if (edit?.layers) placement=requestAnimationFrame(()=>{if (edit?.layers) place();});
    };
    panel.addEventListener("scroll",position,options);
    panel.defaultView.addEventListener("resize",position,options);
    const off = PS.on(type=>{ if (edit && ["document","history","active"].includes(type)) cancel(); });
    const unsubscribe = store?.subscribe(()=>{
      if (edit && (script()?.text!==edit.value || tabOf(script())!==edit.tab)) cancel();
    });
    return ()=>{ cancel(); unsubscribe?.(); off(); };
  }

  // React owns the choices and applies them. Studio only renders a temporary
  // layer, and passes Enter through the same click path as the panel.
  function connect(api,panel) {
    store = api;
    scriptPanel = panel;
    const unwatch = watchPanel(panel);
    return () => { unwatch(); if (store === api) { store = null; scriptPanel = null; } };
  }
  function watchPanel(panel) {
    const stop = new AbortController(), options = {capture:true,signal:stop.signal};
    let preview, frame;
    const observer = new MutationObserver(() => { if (!preview?.button.isConnected) clear(); });
    function clear() {
      observer.disconnect();
      cancelAnimationFrame(frame);
      if (preview && preview.doc.stylePreview?.layers === preview.layers) ops.previewLayers(null,preview.doc);
      preview = null;
    }
    const unwatchPanel = quick.watch(panel);
    const unwatchCorrections = watchCorrections(panel,options,clear);
    const selector = ".preview-textshaper-choice";
    const show = button => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const doc = app.doc, l = doc && activeLayer();
        if (!button.isConnected || l?.kind !== "text" || !writable(l) || l.warp || l.mesh || l.envelope) return clear();
        const lines = [...button.querySelectorAll(".preview-textshaper-line")].map(el => el.textContent);
        const value = lines.join("\r");
        if (!value || clean(value) !== clean(textOf(l))) return clear();
        const next = PS.textShapeRLayer(l,doc,{text:value,direction:script()?.direction});
        const layers = new Map([[l.id,next]]);
        preview = {doc,layers,button};
        observer.observe(panel.body,{childList:true,subtree:true});
        ops.previewLayers(layers,doc);
      });
    };
    for (const type of ["pointerover","focusin"]) panel.addEventListener(type,e => {
      const button = e.target.closest(selector);
      if (button && !button.contains(e.relatedTarget)) show(button);
    },options);
    for (const type of ["pointerout","focusout"]) panel.addEventListener(type,e => {
      const button = e.target.closest(selector);
      if (button && !button.contains(e.relatedTarget)) clear();
    },options);
    const keys = e => {
      const here = e.target.closest?.(selector);
      if (!here && !(e.altKey && ["ArrowRight","ArrowLeft"].includes(e.key) && !e.target.closest?.("input,textarea,[contenteditable=true]"))) return;
      if (here && e.key === "Escape") { clear(); here.blur(); e.stopImmediatePropagation(); return; }
      const dir = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-1,ArrowDown:1}[e.key];
      if (!dir || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const buttons = [...panel.querySelectorAll(selector)].filter(b=>!b.disabled && b.getClientRects().length);
      if (!buttons.length) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      buttons[here ? (buttons.indexOf(here)+dir+buttons.length)%buttons.length : dir>0 ? 0 : buttons.length-1].focus();
    };
    panel.addEventListener("keydown",keys,options);
    panel.addEventListener("click",e => {
      if (e.target.closest(selector)) clear();
      const row = e.target.closest(".text-line[data-line-index]");
      const field = e.target.closest("textarea.text-area");
      if (field && field.selectionStart !== field.selectionEnd) return;
      if (!field && (!row || !e.target.closest(".text-line-text,.text-line-num,.text-line-select"))) return;
      const state = script();
      let at = field ? field.value.slice(0,field.selectionStart).split("\n").length-1 : Number(row.dataset.lineIndex);
      while (at > 0 && lineOf(state,at)?.rawText?.startsWith("↳ ")) at--;
      if (!usable(lineOf(state,at))) return;
      for (const doc of [app.doc,...app.docs.filter(d=>d!==app.doc)]) {
        const target = doc?.state.layers.find(l => l.scriptLine && indexOf(state,l.scriptLine) === at);
        if (!target) continue;
        if (doc !== app.doc) switchDoc(doc);
        if (doc === app.doc) {
          ops.selectLayer(target.id);
          const box = PS.boxOf(target,doc), v = host.view();
          const [x,y] = host.toScreen(box.xMid,box.yMid);
          if (x<0 || y<0 || x>host.stage.clientWidth || y>host.stage.clientHeight) {
            v.x += host.stage.clientWidth/2-x;
            v.y += host.stage.clientHeight/2-y;
            host.redraw();
          }
        }
        break;
      }
    },options);
    panel.defaultView.addEventListener("blur",clear,{signal:stop.signal});
    const off = PS.on(type => { if (type === 'document' || type === 'active') clear(); });
    return () => { unwatchPanel(); unwatchCorrections(); off(); clear(); stop.abort(); };
  }

  const btn = (label,fn,cls="btn") => {
    const b = element("button",cls,label);
    b.type = "button";
    b.onclick = fn;
    return b;
  };
  const pageSet = () => { const picked = host.pickedDocs(); return picked.length ? picked : app.docs; };
  async function multi() {
    const body = element("div","studio-list letter-layers");
    const rows = [];
    for (const doc of pageSet()) {
      const layers = doc.state.layers.filter(l => ["text","raster"].includes(l.kind) && !l.isBackground && !l.adjustment &&
        writable(l) && !PS.lockOf(l,"position") && !l.across && !l.warp && !l.mesh && !l.envelope && !l.group);
      if (!layers.length) continue;
      const title = element("strong","",doc.name);
      const count = element("span","");
      title.append(count);
      const inputs = [];
      const update = () => { count.textContent = inputs.filter(c=>c.checked).length+" / "+inputs.length; };
      body.append(title);
      for (const l of layers.slice().reverse()) {
        const row = element("label","studio-choice"), input = element("input","");
        input.type = "checkbox";
        input.checked = doc === app.doc && doc.state.activeIds.includes(l.id);
        row.append(input,element("span","",l.name));
        rows.push({doc,l,input});
        inputs.push(input);
        input.onchange = update;
        body.append(row);
      }
      update();
    }
    if (!rows.length) return toast(T("Nothing found."));
    const v = await ask("Edit Layers Across Pages…",[
      number("x","Δ X (px)",0,-30000,30000),number("y","Δ Y (px)",0,-30000,30000),
      choice("visibility","Visibility",[["","—"],["on",T("Show")],["off",T("Hide")]]),
    ],{body,ok:T("Apply")});
    if (!v || (!+v.x && !+v.y && !v.visibility)) return;
    const plan = new Map();
    for (const {doc,l,input} of rows) if (input.checked && app.docs.includes(doc) && doc.state.layers.includes(l)) {
      if (!plan.has(doc)) plan.set(doc,new Set());
      plan.get(doc).add(l);
    }
    await host.editPages([...plan.keys()].map(doc=>({doc})),named("Edit Layers Across Pages…"),doc => ({
      layers:doc.state.layers.map(l => {
        if (!plan.get(doc).has(l)) return l;
        const moved = +v.x || +v.y ? PS.shifted(l,+v.x,+v.y,doc) : l;
        return v.visibility ? {...moved,visible:v.visibility==="on"} : moved;
      }),
    }));
  }

  // Flow can read the merged image and XMP without decoding each PSD layer.
  // Files without a composite fall back to a single, short-lived document.
  const reading = doc => doc.state.resources?.find(r=>r.kind==="reading")?.data || {notes:[],approved:false};
  async function readPage(item) {
    let doc = item.doc && app.docs.includes(item.doc) ? item.doc : null;
    const detached = !doc;
    let made, image, full;
    try {
      if (!doc) {
        host.working(item.name);
        const file = await host.chapterFile(item.page);
        if (/\.ps[db]$/i.test(item.name)) {
          try { made = await host.readPage(file); } catch { /* decode without Flow */ }
        }
        if (!made?.bitmap) doc = await ops.readDetached(file,item.name);
      }
      const {width,height} = doc || made;
      const scale = Math.min(1,1500/width,12000/height);
      image = PS.newCanvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
      const ctx = image.getContext("2d");
      let source = made?.bitmap;
      if (!source && doc===app.doc && host.composed(doc)) source = host.canvas();
      if (!source) {
        full = scale === 1 ? image : PS.newCanvas(width,height);
        PS.paintDoc(doc,full.getContext("2d"));
        source = full;
      }
      if (source !== image) ctx.drawImage(source,0,0,image.width,image.height);
      const data = doc ? reading(doc) : window.TypeRPSD.readingOfXmp(made.xmp) || {notes:[],approved:false};
      return {image,data};
    } catch (error) {
      if (image) PS.releaseCanvas(image);
      throw error;
    } finally {
      made?.bitmap?.close();
      if (full && full!==image) PS.releaseCanvas(full);
      if (detached) {
        if (doc) ops.dropDetached(doc);
        host.working(null);
      }
    }
  }
  const readPositions = new WeakMap();
  let phone = false;
  async function reviewPages() {
    const chapter = host.chapterPages();
    const pages = chapter.some(p=>p.doc===app.doc) ? chapter : host.pagesFor("open");
    let at = pages.findIndex(p=>p.doc===app.doc), focus = null;
    while (at >= 0 && at < pages.length) {
      const item = pages[at];
      const {image,data} = await readPage(item);
      const notes = data.notes.map(n=>({...n}));
      let approved = data.approved;
      const body = element("div","letter-read");
      const pane = element("div","letter-scroll"), paper = element("div","letter-page");
      paper.append(image);
      pane.append(paper);
      const side = element("div","letter-side"), list = element("div","letter-notes");
      body.append(pane,side);
      const nav = element("div","letter-nav");
      const key = item.page || item.doc;
      const changeWidth = () => {
        paper.style.maxWidth = phone ? "390px" : "";
        size.classList.toggle("btn--main",phone);
        size.setAttribute("aria-pressed",String(phone));
      };
      const size = btn("390 px",()=>{
        const fraction = (pane.scrollTop+pane.clientHeight/2)/pane.scrollHeight;
        phone=!phone;changeWidth();
        pane.scrollTop = fraction*pane.scrollHeight-pane.clientHeight/2;
      });
      size.title = T("Width");
      changeWidth();
      const approve = btn("✓  "+T("Approved"),()=>{approved=!approved;showApproval();});
      const showApproval = () => {
        approve.classList.toggle("btn--main",approved);
        approve.setAttribute("aria-pressed",String(approved));
      };
      const draw = () => {
        list.replaceChildren();
        paper.querySelectorAll(".letter-pin").forEach(n=>n.remove());
        showApproval();
        notes.forEach((note,i) => {
          const pin = btn(String(i+1),()=>field.focus(),"letter-pin");
          pin.style.left = note.x*100+"%";
          pin.style.top = note.y*100+"%";
          const row = element("div","letter-note");
          const field = element("textarea","");
          field.rows = 2;
          field.maxLength = 2048;
          field.value = note.text;
          field.placeholder = T("Note");
          field.setAttribute("aria-label",T("Note")+" "+(i+1));
          field.onfocus = () => {
            focus = note;
            pin.scrollIntoView({block:"nearest"});
            pin.classList.add("is-on");
          };
          field.onblur = () => pin.classList.remove("is-on");
          field.oninput = () => { note.text = field.value; approved=false; showApproval(); };
          const remove = btn("×",()=>{if (focus===note) focus=null;notes.splice(i,1);draw();},"letter-remove");
          remove.title = T("Remove");
          row.append(element("b","",String(i+1)),field,remove);
          list.append(row);
          paper.append(pin);
        });
      };
      let editor, timer, pendingNote, loading = false;
      const noteAt = (x,y) => {
        if (notes.length >= 1000 || editor || loading) return;
        pendingNote = {x,y,text:""};
        notes.push(pendingNote);
        draw();
        list.lastElementChild.querySelector("textarea").focus();
      };
      image.onclick = e => {
        if (editor || loading) return;
        const b = image.getBoundingClientRect();
        const x = (e.clientX-b.left)/b.width, y = (e.clientY-b.top)/b.height;
        clearTimeout(timer);
        if (e.detail<2) {
          pendingNote = null;
          timer = setTimeout(()=>noteAt(x,y),275);
        }
      };
      image.ondblclick = async e=>{
        clearTimeout(timer);
        if (editor || loading) return;
        const b = image.getBoundingClientRect();
        const x = (e.clientX-b.left)/b.width, y = (e.clientY-b.top)/b.height;
        if (pendingNote && !pendingNote.text && notes.at(-1)===pendingNote) {
          if (focus===pendingNote) focus=null;
          notes.pop(); draw();
        }
        loading = true;
        let temp, file;
        try {
          let doc = item.doc && app.docs.includes(item.doc) ? item.doc : app.docs.find(d=>item.page && d.path===host.pageKey(item.page));
          if (!doc) {
            if (!item.page || !/\.ps[db]$/i.test(item.name)) {
              loading=false; noteAt(x,y); return;
            }
            file = await host.chapterFile(item.page);
            doc = temp = await ops.readDetached(file,item.name);
          }
          if (!paper.isConnected) return;
          const layer = ops.hitLayer(x*doc.width,y*doc.height,true,doc);
          if (!writable(layer) || ops.splitTextRefusal(layer,doc)) {
            loading = false;
            noteAt(x,y);
            return;
          }
          if (temp) {
            item.doc = ops.attachBehind(doc,file,item.page.handle);
            temp = null;
          }
          editor = element("div","letter-edit");
          const field = element("textarea","");
          field.setAttribute("aria-label",T("Text"));
          field.value = textOf(layer).replace(/\r/g,"\n");
          const controls = element("div","");
          const close = ()=>{
            editor.remove(); editor = null;
            body.closest("dialog").querySelectorAll("[data-reading-disabled]").forEach(b=>{b.disabled=false;delete b.dataset.readingDisabled;});
          };
          const save = ()=>{
            const value = field.value.replace(/\n/g,"\r");
            if (!value.trim()) return field.focus();
            if (value!==textOf(layer)) {
              if (!app.docs.includes(doc) || !doc.state.layers.includes(layer)) return close();
              const old = PS.boxOf(layer,doc);
              const next = PS.centredOn(revised(layer,doc,value,old),doc,old.xMid,old.yMid);
              const before = doc.state;
              PS.commitEdit(doc,T("Text"),{layers:before.layers.map(l=>l===layer?next:l)});
              side.querySelector("strong").textContent = item.name+" *";
              approved = false;
              showApproval();
              const rect = PS.changedRect(doc,before,doc.state);
              const ctx = image.getContext("2d");
              if (image.width===doc.width && image.height===doc.height) PS.paintDoc(doc,ctx,{rect});
              else {
                // Render just the edited part at native resolution. Round the
                // destination outwards to keep antialiased edge pixels intact.
                const sx=image.width/doc.width, sy=image.height/doc.height;
                const left=Math.max(0,Math.floor((rect?.left||0)*sx)-1);
                const top=Math.max(0,Math.floor((rect?.top||0)*sy)-1);
                const right=Math.min(image.width,Math.ceil((rect?.right??doc.width)*sx)+1);
                const bottom=Math.min(image.height,Math.ceil((rect?.bottom??doc.height)*sy)+1);
                const x=Math.floor(left/sx), y=Math.floor(top/sy), w=right-left, h=bottom-top;
                const part=PS.newCanvas(Math.ceil(right/sx)-x,Math.ceil(bottom/sy)-y);
                try {
                  PS.paintDoc(doc,part.getContext("2d"),{x:-x,y:-y,rect:{left:x,top:y,right:x+part.width,bottom:y+part.height}});
                  ctx.clearRect(left,top,w,h);
                  ctx.drawImage(part,left/sx-x,top/sy-y,w/sx,h/sy,left,top,w,h);
                } finally { PS.releaseCanvas(part); }
              }
            }
            close();
          };
          body.closest("dialog").querySelectorAll("button:enabled,.letter-note textarea:enabled").forEach(b=>{b.disabled=true;b.dataset.readingDisabled="";});
          controls.append(btn(T("Cancel"),close),btn(T("Apply"),save,"btn btn--main"));
          editor.append(field,controls);
          paper.append(editor);
          editor.style.left = Math.max(0,Math.min(x*b.width-editor.offsetWidth/2,b.width-editor.offsetWidth))+"px";
          editor.style.top = Math.max(0,Math.min(y*b.height+14,b.height-editor.offsetHeight))+"px";
          field.onkeydown = ev=>{
            if (ev.isComposing || ev.shiftKey || !["Enter","Escape"].includes(ev.key)) return;
            ev.stopPropagation(); ev.preventDefault();
            if (ev.key==="Escape") close(); else save();
          };
          field.focus({preventScroll:true}); field.select();
        } catch (error) { toast(error.message,true); }
        finally { if (temp) ops.dropDetached(temp); loading = false; }
      };
      let done;
      const prev = btn("←",()=>done({dir:-1})), next = btn("→",()=>done({dir:1}));
      prev.disabled = at===0;
      next.disabled = at===pages.length-1;
      nav.append(prev,element("span","",(at+1)+" / "+pages.length),next,size);
      side.append(nav,element("strong","",item.name),element("p","",T("Click the page to add a note.")+" "+T("Double-click text to edit it.")),list,approve);
      if (at+1<pages.length) side.append(btn(T("Approve and continue"),()=>{approved=true;done({dir:1});},"btn letter-next"));
      draw();
      let result, saved, changed;
      const options = {body,ok:T("Apply"),also:T("Modify"),keepOpen:()=>!!editor || loading,ready(_,form,close) {
        requestAnimationFrame(()=>{ if (pane.isConnected) pane.scrollTop = readPositions.get(key) || 0; });
        done = close;
        const modal = form.closest("dialog") || document.querySelector("dialog.modal");
        modal.onkeydown = e => {
          if (editor || loading || e.target.tagName === "TEXTAREA") return;
          const dir = e.key==="ArrowLeft" ? -1 : e.key==="ArrowRight" ? 1 : 0;
          if (!dir || at+dir<0 || at+dir>=pages.length) return;
          e.preventDefault(); e.stopPropagation(); done({dir});
        };
      }};
      try {
        for (;;) {
          const position = ()=>readPositions.set(key,pane.scrollTop);
          pane.onscroll = position;
          result = await ask("Reading View…",[],options);
          clearTimeout(timer); pane.onscroll = null;
          saved = {notes:notes.filter(n=>n.text.trim()),approved};
          changed = JSON.stringify(saved)!==JSON.stringify(data);
          if (result) break;
          if (!changed) return;
          const keep = await ask("Reading View…",[],{body:T("Save your changes before closing?"),ok:T("Apply"),also:T("Don't save")});
          if (keep?.also) return;
          if (keep) { result = {}; break; }
        }
      } finally { PS.releaseCanvas(image); body.remove(); }
      if (changed || result.also) {
        const target = await host.open(item);
        if (changed) {
          const resources = (target.state.resources||[]).filter(r=>r.kind!=="reading");
          if (approved || saved.notes.length) resources.push({name:"Reading",kind:"reading",data:saved});
          PS.commitEdit(target,named("Reading View…"),{resources});
        }
        if (result.also) {
          switchDoc(target);
          if (focus && target===app.doc) {
            const x = focus.x*target.width, y = focus.y*target.height;
            const hit = ops.hitLayer(x,y);
            if (hit) ops.selectLayer(hit.id);
            const view = host.view();
            view.x = host.stage.clientWidth/2-x*view.zoom;
            view.y = host.stage.clientHeight/2-y*view.zoom;
            host.redraw();
          }
        }
      }
      if (!result.dir) return;
      at += result.dir;
      focus = null;
    }
  }
  // A stroke from inside a printed letter through its outline. Use the first
  // contrasting colour run and its width in image pixels, skipping antialiasing.
  function sample(ctx,start,end) {
    const [x,y] = start, dx=end[0]-x, dy=end[1]-y;
    const length = Math.hypot(dx,dy);
    if (!length || length < 3 || start.some((v,i)=>v<0 || v>=[ctx.canvas.width,ctx.canvas.height][i])) return;
    const n = Math.min(256,Math.floor(length));
    const points = Array.from({length:n+1},(_,i)=>[Math.floor(x+i*dx/length),Math.floor(y+i*dy/length)]);
    const left = Math.min(points[0][0],points[n][0]), top = Math.min(points[0][1],points[n][1]);
    const w = Math.abs(points[0][0]-points[n][0])+1, h = Math.abs(points[0][1]-points[n][1])+1;
    const sample = PS.newCanvas(w,h);
    const read = sample.getContext("2d",{willReadFrequently:true});
    let data;
    try {
      read.drawImage(ctx.canvas,left,top,w,h,0,0,w,h);
      data = read.getImageData(0,0,w,h).data;
    } finally { PS.releaseCanvas(sample); }
    const colors = points.map(([u,v])=>{
      const i = ((v-top)*w+u-left)*4;
      return {r:data[i],g:data[i+1],b:data[i+2],a:data[i+3]};
    });
    const ink = colors[0];
    if (ink.a<128) return;
    const diff = (a,b) => Math.hypot(a.r-b.r,a.g-b.g,a.b-b.b);
    const startAt = colors.findIndex(c=>c.a>=128 && diff(c,ink)>70);
    if (startAt<1) return;
    const edge = colors.slice(startAt,startAt+3).reduce((a,b)=>b.a>=128 && diff(b,ink)>diff(a,ink) ? b : a);
    let count = 0;
    for (let i=startAt;i<colors.length;i++) {
      if (colors[i].a<128 || (count && diff(colors[i],edge)>70)) break;
      if (diff(colors[i],edge)<=70) count++;
    }
    if (!count || startAt+count >= colors.length) return;
    return {color:{red:ink.r,green:ink.g,blue:ink.b},stroke:{enabled:true,size:Math.min(count,100),color:{r:edge.r,g:edge.g,b:edge.b}}};
  }
  let cancelSample;
  function sampleSfx() {
    cancelSample?.();
    const sfx = window.TypeRSFX, doc = app.doc, group = sfx.activeSfx();
    if (!group) return;
    const stage = host.stage, stop = new AbortController();
    const options = {capture:true,signal:stop.signal};
    const cursor = stage.style.cursor;
    const hint = element("div","letter-sample",T("Click an SFX or drag across its outline.")+" · Esc");
    stage.append(hint);
    stage.style.cursor="crosshair";
    let origin, pointer, down, preview, bar, area;
    const unbind = PS.on(type=>{ if (["history","active","document"].includes(type)) cancelSample?.(); });
    cancelSample = () => {
      unbind();
      stop.abort();
      bar?.remove();
      if (preview && doc.orderPreview===preview) PS.previewLayers(doc,null,area);
      hint.remove(); stage.style.cursor=cursor;
      if (pointer!=null && stage.hasPointerCapture(pointer)) stage.releasePointerCapture(pointer);
      cancelSample=null;
    };
    const accept = () => {
      if (!preview || doc.orderPreview!==preview || doc!==app.doc || group!==sfx.activeSfx()) return;
      cancelSample();
      ops.setLayers(preview,"Sample SFX Style");
    };
    window.addEventListener("keydown",e=>{
      if (e.key!=="Escape" && !(preview && e.key==="Enter")) return;
      e.stopImmediatePropagation(); e.preventDefault();
      if (e.key==="Escape") cancelSample(); else accept();
    },options);
    window.addEventListener("blur",()=>cancelSample?.(),{signal:stop.signal});
    window.addEventListener("pointerdown",e=>{
      if (bar?.contains(e.target)) return;
      if (preview || !stage.contains(e.target) || e.button !== 0 || doc!==app.doc) return cancelSample();
      down = e;
      e.preventDefault(); e.stopImmediatePropagation();
      pointer = e.pointerId;
      origin = host.toDoc(e);
      stage.setPointerCapture(pointer);
    },options);
    window.addEventListener("pointercancel",()=>cancelSample(),options);
    window.addEventListener("pointerup",async e=>{
      if (e.pointerId!==pointer) return;
      e.stopImmediatePropagation();
      pointer = null;
      const click = Math.hypot(e.clientX-down.clientX,e.clientY-down.clientY)<4;
      try {
        const result = !click && host.composed(doc) && sample(host.canvas().getContext("2d"),origin,host.toDoc(e));
        const layers = (click || result) && await sfx.sampledLayers(group,click?origin:null,result);
        if (stop.signal.aborted) return;
        if (!layers) {
          cancelSample();
          return toast(T("Drag from the ink across its outline."),true);
        }
        preview = layers;
        if (click) { cancelSample(); ops.setLayers(layers,"Sample SFX Style"); return; }
        hint.remove(); stage.style.cursor = cursor;
        area = PS.groupChangeRect(doc,group.id,preview);
        PS.previewLayers(doc,preview,area);
        bar = element("div","letter-quick");
        bar.append(element("span","",T("Stroke")+" · "+result.stroke.size+" px"),btn(T("Cancel"),cancelSample),btn(T("Apply"),accept,"btn btn--main"));
        bar.onpointerdown = ev=>ev.stopPropagation();
        bar.tabIndex = -1;
        stage.append(bar);
        bar.focus({preventScroll:true});
      } catch (error) {
        if (!stop.signal.aborted) { cancelSample(); toast(error.message,true); }
      }
    },options);
  }
  const linkItem = command("Link Script Line…",linkLine,()=>texts().length===1,"Alt+Shift+Cmd+L");
  const multiItem = command("Edit Layers Across Pages…",multi,()=>app.docs.length>1,"Alt+Shift+Cmd+U");
  const sampleItem = command("Sample SFX Style",sampleSfx,()=>!!app.doc && !!window.TypeRSFX && !!window.TypeRSFX.activeSfx(),"Alt+Cmd+J");
  return { cancelSample:()=>cancelSample?.(), quick, connect, watchPanel, group, step, bindPaste, sample, linkItem, multiItem, sampleItem,
    review:command("Reading View…",reviewPages,host.hasDoc,"Alt+Shift+Cmd+R"),
    scriptItems:[linkItem,command("Update from Script…",updateLines,()=>!!app.doc && !!script()?.lines?.length,"Alt+Shift+Cmd+Y")],
    commands:[multiItem,quick.similar,sampleItem] };
};
