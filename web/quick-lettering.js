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

  return {cancel:()=>stop?.(),watch,fxDelta,fxControls,bubble};
};

