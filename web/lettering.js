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
  const linkItem = command("Link Script Line…",linkLine,()=>texts().length===1,"Alt+Shift+Cmd+L");
  const multiItem = command("Edit Layers Across Pages…",multi,()=>app.docs.length>1,"Alt+Shift+Cmd+U");
  return { cancelSample:()=>{}, quick, connect, watchPanel, group, step, bindPaste, linkItem, multiItem,
    scriptItems:[linkItem,command("Update from Script…",updateLines,()=>!!app.doc && !!script()?.lines?.length,"Alt+Shift+Cmd+Y")],
    commands:[multiItem,quick.similar] };
};
