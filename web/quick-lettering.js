// Shortcuts that operate on a selection without changing the panel's own key bindings.
window.TypeRQuickLettering = function(host, shared) {
  "use strict";
  const {group,script,writable,clean} = shared;
  const PS = window.TypeRPhotoshop, {app,ops} = PS;
  const {T,toast,element,activeLayer,texts,command,named,textOf,stage} = host;
  const panels = new Set();
  function watch(panel) {
    panels.add(panel);
    return () => panels.delete(panel);
  }

  // At most one page gesture owns Enter and Escape. A document change
  // invalidates its snapshot, including when the page is undone or closed.
  let stop;
  function gesture(doc,keys,clear) {
    stop?.();
    const ctrl = new AbortController(), options = {signal:ctrl.signal,capture:true};
    const off = PS.on(type=>{if (type==="document" || type==="active" || type==="history") finish();});
    function finish() {
      if (ctrl.signal.aborted) return;
      ctrl.abort(); off(); clear(); stop = null;
    }
    stop = finish;
    window.addEventListener("keydown",e=>{
      if (e.key==="Escape") finish();
      else if (e.isComposing || e.target.closest?.("input,textarea,select,[contenteditable]") || !keys(e,finish)) return;
      e.stopImmediatePropagation(); e.preventDefault();
    },options);
    window.addEventListener("blur",finish,{signal:ctrl.signal});
    return {options,finish};
  }
  const eligible = ()=>texts().length===1 && app.doc.state.activeIds.length===1 && !ops.splitTextRefusal(activeLayer(),app.doc);
  const bubble = command("Reshape this bubble",()=>window.TypeRReshapeTool.fromText(activeLayer()),eligible,"Alt+Shift+Cmd+B");
  function cycle() {
    stop?.();
    const doc = app.doc, layer = activeLayer();
    const read = button=>[...button.querySelectorAll(".preview-textshaper-line")].map(el=>el.textContent).join("\r");
    const variants = panel=>[...panel.querySelectorAll(".preview-textshaper-choice")]
      .filter(b=>!b.disabled).map(button=>({button,value:read(button)}))
      .filter(c=>c.value && clean(c.value)===clean(textOf(layer)));
    let choices = [];
    for (const panel of panels) {
      choices = variants(panel);
      if (choices.length) break;
    }
    if (!choices.length) return toast("TextShapeR · "+T("Nothing found."));
    const bar = element("div","letter-quick");
    const count = element("span","");
    const before = element("button","btn","←"), after = element("button","btn","→");
    const ok = element("button","btn btn--main",T("Apply")), no = element("button","btn",T("Cancel"));
    bar.append(before,count,after,no,ok);
    bar.tabIndex = -1;
    stage.append(bar);
    bar.focus({preventScroll:true});
    let at = -1, layers;
    const cache = new Map();
    const panel = choices[0].button.ownerDocument;
    function show(i) {
      if (i<0 || i>=choices.length) {
        // Use the panel's own pager so its current selection and generated layouts agree.
        const page = panel.querySelector(".preview-textshaper-pager > span:last-of-type");
        const arrow = i<0 ? page?.previousElementSibling : page?.nextElementSibling;
        if (arrow?.tagName==="BUTTON" && !arrow.disabled) {
          arrow.click();
          const next = variants(panel);
          if (!next.length) return finish();
          choices = next;
        }
        i = i<0 ? choices.length-1 : 0;
      }
      at = i;
      const choice = choices[at];
      const page = panel.querySelector(".preview-textshaper-pager > span:last-of-type")?.textContent;
      count.textContent = "TextShapeR   "+(at+1)+" / "+choices.length+(page && page!=="1/1"?"   ·   "+page:"");
      if (!cache.has(choice.value)) cache.set(choice.value,PS.textShapeRLayer(layer,doc,{text:choice.value,direction:script()?.direction}));
      layers = new Map([[layer.id,cache.get(choice.value)]]);
      ops.previewLayers(layers,doc);
    }
    function accept() {
      const choice = choices[at];
      const valid = doc===app.doc && activeLayer()===layer && choice.button.isConnected && !choice.button.disabled &&
        read(choice.button)===choice.value;
      finish();
      if (valid) choice.button.click();
    }
    const {finish,options} = gesture(doc,e=>{
      if (e.key==="Enter") accept();
      else if (["ArrowRight","ArrowDown"].includes(e.key)) show(at+1);
      else if (["ArrowLeft","ArrowUp"].includes(e.key)) show(at-1);
      else return false;
      return true;
    },()=>{
      if (doc.stylePreview?.layers===layers) ops.previewLayers(null,doc);
      bar.remove();
    });
    bar.onpointerdown = e=>{e.stopPropagation();e.preventDefault();};
    window.addEventListener("pointerdown",e=>{ if (!bar.contains(e.target)) finish(); },options);
    before.onclick = ()=>show(at-1); after.onclick = ()=>show(at+1);
    ok.onclick = accept; no.onclick = finish;
    show(0);
  }
  const shaper = command("Cycle TextShapeR layouts",cycle,eligible,"Alt+Shift+Cmd+X");


  // A click opens the full editor. Only a deliberate drag edits the effect.
  function fxDelta(name,base,dx,dy) {
    if (name.endsWith("Shadow")) {
      const a = base.angle*Math.PI/180;
      const tx = dx-base.distance*Math.cos(a), ty = dy+base.distance*Math.sin(a);
      return {distance:Math.min(300,Math.round(Math.hypot(tx,ty))),angle:Math.round(Math.atan2(ty,-tx)*180/Math.PI)};
    }
    const size = Math.round(base.size+(Math.abs(dx)>=Math.abs(dy)?dx:-dy));
    return {size:name==="stroke"?Math.max(1,Math.min(100,size)):Math.max(0,Math.min(250,size))};
  }
  function fxControls(bar,layer,actions) {
    for (const [name,label,svg,open] of actions) {
      const button = element("button","icon-btn letter-fx");
      button.type = "button";
      button.dataset.effect = name;
      button.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">'+svg+'</svg>';
      button.title = label+" · "+T("Drag to adjust");
      button.setAttribute("aria-label",button.title);
      button.onkeydown = e=>{if (e.key==="Enter" || e.key===" ") {e.preventDefault();open();}};
      button.onpointerdown = e=>{
        if (e.button!==0) return;
        e.preventDefault(); e.stopPropagation();
        stop?.();
        const doc = app.doc, current = activeLayer();
        if (current?.id!==layer.id || !eligible()) return;
        const base = name==="stroke"?current.stroke:current.effects[name];
        const from = host.toDoc(e);
        let last, layers, moved = false, frame;
        const hint = element("div","letter-sample");
        const {options,finish} = gesture(doc,()=>false,()=>{
          cancelAnimationFrame(frame); hint.remove();
          if (layers && doc.stylePreview?.layers===layers) ops.previewLayers(null,doc);
          if (button.hasPointerCapture(e.pointerId)) button.releasePointerCapture(e.pointerId);
        });
        button.setPointerCapture(e.pointerId);
        function update(ev) {
          if (!moved && Math.hypot(ev.clientX-e.clientX,ev.clientY-e.clientY)<3) return;
          moved = true;
          const p = host.toDoc(ev);
          const delta = fxDelta(name,base,p[0]-from[0],p[1]-from[1]);
          if (last && Object.keys(delta).every(k=>last[k]===delta[k])) return;
          last = delta;
          const effect = {...base,...delta};
          const next = name==="stroke"?{...current,stroke:effect,raster:null}:{...current,effects:{...current.effects,[name]:effect}};
          layers = new Map([[current.id,next]]);
          ops.previewLayers(layers,doc);
          hint.textContent = label+"   "+(delta.distance??delta.size)+" px"+(delta.angle==null?"":"   "+delta.angle+"°");
          if (!hint.isConnected) stage.append(hint);
        }
        button.addEventListener("pointermove",ev=>{
          cancelAnimationFrame(frame); frame = requestAnimationFrame(()=>update(ev));
        },options);
        button.addEventListener("pointercancel",finish,options);
        button.addEventListener("lostpointercapture",finish,options);
        button.addEventListener("pointerup",ev=>{
          if (ev.pointerId!==e.pointerId) return;
          update(ev); finish();
          if (!moved) return open();
          if (Object.keys(last).every(k=>base[k]===last[k])) return;
          const next = layers.get(current.id);
          if (name==="stroke") ops.setTextStroke([current.id],next.stroke);
          else ops.setLayerEffects([current.id],next.effects);
        },options);
      };
      bar.append(button);
    }
  }

  const similar = command("Select similar layers",()=>{
    stop?.();
    const source = activeLayer(), doc = app.doc;
    const pages = host.pickedDocs();
    if (!source || pages.length<2) return;
    const numbered = l=>l.kind==="text" && /^\s*\d+\s*$/u.test(textOf(l));
    const number = numbered(source), name = source.name?.trim();
    if (!number && (!name || !/[\p{L}\p{N}]/u.test(name) || /^(layer|calque)\s*\d*$/i.test(name) ||
        (app.names?.layer && name.replace(/\s*\d+$/,"")===app.names.layer))) return toast(T("Nothing found."));
    const at = PS.boxOf(source,doc);
    function valid(l,index) {
      if (!writable(l) || l.isBackground || l.adjustment || l.warp || l.mesh || l.envelope || l.across) return false;
      for (let item=l;item;item=index.get(item.group)) {
        if (item.visible===false || PS.lockOf(item,"position") || item.sfx) return false;
      }
      return true;
    }
    const items = [], skipped = [];
    for (const d of pages) {
      const index = new Map(d.state.layers.map(l=>[l.id,l]));
      const hits = d.state.layers.filter(l=>{
        if (l.kind!==source.kind || (d===doc ? l!==source : number ? !numbered(l) : l.name?.trim()!==name)) return false;
        if (!valid(l,index)) return false;
        if (d===doc) return true;
        const b = PS.boxOf(l,d), tolerance = number ? .05 : .10;
        return Math.abs(b.xMid/d.width-at.xMid/doc.width)<tolerance && Math.abs(b.yMid/d.height-at.yMid/doc.height)<tolerance;
      });
      if (hits.length===1) items.push({doc:d,layer:hits[0]});
      else skipped.push(d.name);
    }
    if (items.length<2 || !items.some(i=>i.doc===doc)) return toast(T("Nothing found."));
    const bar = element("div","letter-quick letter-similar");
    const count = element("span","",items.length+" "+T("Layers")+" · "+items.length+(skipped.length ? " / "+pages.length : "")+" "+T("Pages"));
    const list = element("details",""), head = element("summary","",source.name);
    list.append(head,...items.map(i=>element("div","",i.doc.name+" · "+i.layer.name)),
      ...skipped.map(name=>element("div","",name+" · "+T("Nothing found."))));
    const ok = element("button","btn btn--main",T("Apply")), no = element("button","btn",T("Cancel")), amount = element("span","");
    bar.append(list,count,amount,no,ok);
    bar.tabIndex = -1;
    stage.append(bar);
    bar.focus({preventScroll:true});
    let dx = 0, dy = 0, shown;
    const show = ()=>{
      ok.disabled = !dx && !dy;
      amount.textContent = "↔ "+dx+" px   ↕ "+dy+" px";
      shown = new Map([[source.id,PS.shifted(source,dx,dy,doc)]]);
      ops.previewLayers(shown,doc);
    };
    const accept = ()=>{
      if (ok.disabled) return;
      finish();
      if (items.some(i=>!app.docs.includes(i.doc) || !i.doc.state.layers.includes(i.layer))) return;
      const steps = [];
      for (const {doc:d,layer} of items) {
        PS.commitEdit(d,named("Edit Layers Across Pages…"),{layers:d.state.layers.map(l=>l===layer ? PS.shifted(l,Math.round(dx*d.width/doc.width),Math.round(dy*d.height/doc.height),d):l)});
        steps.push([d,d.history[d.historyIndex]]);
      }
      group(steps);
    };
    const {finish,options} = gesture(doc,e=>{
      if (e.key==="Enter") { accept(); return true; }
      const delta = {ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[e.key];
      if (!delta || e.altKey || e.ctrlKey || e.metaKey) return false;
      dx+=delta[0]*(e.shiftKey?10:1); dy+=delta[1]*(e.shiftKey?10:1);
      show(); return true;
    },()=>{
      if (doc.stylePreview?.layers===shown) ops.previewLayers(null,doc);
      bar.remove();
    });
    bar.onpointerdown = e=>{e.stopPropagation();e.preventDefault();};
    window.addEventListener("pointerdown",e=>{ if (!bar.contains(e.target)) finish(); },options);
    ok.onclick = accept; no.onclick = finish;
    show();
  },()=>!!app.doc && host.pickedDocs().length>1 && app.doc.state.activeIds.length===1 && ["text","raster"].includes(activeLayer()?.kind),"Alt+Shift+Cmd+K");
  return {cancel:()=>stop?.(),watch,fxDelta,fxControls,bubble,shaper,similar};
};

