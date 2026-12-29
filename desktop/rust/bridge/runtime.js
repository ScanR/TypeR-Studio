// This script is injected only into the local editor. Its per-launch credential
// is captured in this closure and is never placed in a URL or persisted.
const events = new Map();
const listen = (event,fn) => {
  if (!events.has(event)) events.set(event,new Set());
  events.get(event).add(fn);
  return () => events.get(event).delete(fn);
};
const dispatch = (event,value) => {
  for (const fn of events.get(event) || []) {
    try { Promise.resolve(fn(value)).catch(console.error); } catch (e) {console.error(e);}
  }
};
Object.defineProperty(window,"__typerEvent",{value:dispatch});
const post = window.ipc.postMessage.bind(window.ipc);
const send = (method,value) => post(JSON.stringify({credential,method,value}));
const nativeFetch = window.fetch.bind(window);
const call = async (method,args={},binary,signal,output) => {
  const headers = {"X-TypeR-Session": credential};
  if(platform==="linux"&&(method==="fs/open"||method==="fs/read"||method==="zip/read"))headers["X-TypeR-Spans"]="1";
  if (binary !== undefined) headers["X-TypeR-Meta"]=encodeURIComponent(JSON.stringify(args));
  const result=await nativeFetch("/__studio/"+method,{method:"POST",headers,signal,cache:"no-store",
    body:binary===undefined ? JSON.stringify(args) : binary});
  if (!result.ok) {
    const {name,message} = await result.json().catch(()=>({name:"UnknownError",message:method}));
    throw new DOMException(message,name);
  }
  const type=result.headers.get("content-type");
  if (type==="application/octet-stream"||(platform==="linux"&&type==="application/x-typer-spans")) {
    const about = result.headers.get("x-typer-about");
    const input=new Uint8Array(await result.arrayBuffer());
    let bytes=input;
    if(type==="application/x-typer-spans"){
      try{bytes=expandFile(input,output);}finally{retirePixels(input);}
    }
    return about ? {about:JSON.parse(decodeURIComponent(about)),bytes} : bytes;
  }
  return result.json();
};
// On macOS reading a large accelerated surface can cost more than the
// whole resize. A scan is still a regular image layer in the document,
// including the original compositor's alpha quantization. Only brushes
// and other explicitly software layers should use the software rounding.
const cachedScans=new WeakSet();
const softwareBlend=ctx=>!!ctx.getContextAttributes?.().willReadFrequently&&!cachedScans.has(ctx.canvas);
const cacheScan=canvas=>{
  if(platform!=="mac"||canvas.width*canvas.height<1024*1024)return false;
  canvas.getContext("2d",{willReadFrequently:true});
  cachedScans.add(canvas);
  return true;
};
const desktop = {
  platform,
  nativePickers:true,
  preloadWorkspace:true,
  stageDirtyPixels:platform!=="windows",
  bilinearPreview:platform!=="windows",
  cacheScan,
  tiledStrokeReplay:true,
  coalesceDabs:platform==="mac",
  softwarePaint:platform==="linux",
  softwareDisplay:typeof softwareDisplay!=="undefined"&&softwareDisplay,
  pixelUndo:platform!=="windows",
  alive:()=>send("alive"),
  ready:()=>{
    // AppKit selects the first enabled form control when the window opens.
    // Leaving focus in Language makes single-letter shortcuts change locale.
    if(document.activeElement?.id==="language" && !document.querySelector("dialog[open]"))
      document.getElementById("stage")?.focus({preventScroll:true});
    // Opening a document can trigger a preset, preflight or a detection
    // request as soon as the host sees ready. Include Wasm compilation.
    Promise.all([desktop.rasterReady,desktop.layoutReady]).then(()=>{
      send("ready");
      setTimeout(()=>desktop.rehearse?.().catch(console.warn));
    });
    // The first command on a page should be as fast as the next ones. Get
    // ready once the editor has been quiet for a moment, never during the
    // opening of a page.
    let quiet;
    const stop=window.TypeRPhotoshop?.on?.(()=>{
      clearTimeout(quiet);
      if(!window.TypeRPhotoshop.app.docs.length)return;
      quiet=setTimeout(()=>{
        // A quick open and close should not start workers in an empty
        // editor or consume the warm-up meant for the next document.
        if(!window.TypeRPhotoshop.app.docs.length)return;
        stop?.();
        desktop.preparePage?.();
      },400);
    });
  },
  setMenu:model=>send("menu",model),
  menuSubmenus:true,
  setStrings:strings=>send("strings",strings),
  setTitleBar:(color,symbolColor)=>send("titleBar",{color,symbolColor}),
  onMenuAction:fn=>listen("menu",fn),
  onMenuKey:fn=>listen("menuKey",fn),
  wheelSource:null,
  textEdit:(command,event)=>{
    if(platform==="mac" && ["paste","copy","cut"].includes(command)){
      if(event?.isTrusted && event.target?.ownerDocument?.defaultView?.event===event)send("text-edit",command);
      return;
    }
    let doc=document;
    while(doc.activeElement?.contentDocument) doc=doc.activeElement.contentDocument;
    if(!doc.defaultView.__typerScriptEdit?.(doc.activeElement,command))doc.execCommand(command);
  },
  onUpdateReady:fn=>listen("update-ready",fn),
  onUpdateProgress:fn=>listen("update-progress",fn),
  onImportScript:fn=>listen("import",fn),
  reloadForUpdate:()=>send("restart"),
  nativeInstaller,
  releaseCheck:!!nativeInstaller,
  checkForUpdates:async downloading=>{
    const off=listen("update-downloading",()=>downloading?.());
    try {return await call("updates/check");} finally {off();}
  },
  autoUpdates:{get:()=>call("updates/get"),set:on=>call("updates/set",{on})},
  findPhotoshopSettings:()=>call("photoshop/settings"),
  setFarewell:on=>send("farewell",on),
  onFarewell:fn=>listen("farewell",fn),
  farewellShown:()=>send("farewell-shown"),
  closeNow:()=>send("farewell-done"),
  showLog:()=>send("show-log"),
  takeCrashes:()=>call("crashes"),
  readImage:file=>call("read-image",{file}),
};
// Work which only decorates the interface, such as the thumbnail of a full
// page. Run it after the page itself is on screen, a few milliseconds at a
// time, and also in a window that is not displayed.
if(platform!=="windows"){
  const later=[];
  let waiting=false;
  const run=()=>{
    const end=performance.now()+4;
    do{
      try{later.shift()?.();}catch(error){console.warn(error);}
    }while(later.length&&performance.now()<end);
    waiting=later.length>0;
    if(waiting)setTimeout(run,8);
  };
  desktop.afterPaint=fn=>{
    later.push(fn);
    if(waiting)return;
    waiting=true;
    let begun=false;
    const start=()=>{if(!begun){begun=true;run();}};
    requestAnimationFrame(()=>setTimeout(start));
    setTimeout(start,120);
  };
}
Object.defineProperty(window,"TypeRDesktop",{value:desktop});
listen("close",async()=>{
  // The panel has its own pending storage writes. Flush it before the editor.
  const panel=document.getElementById("panel-frame")?.contentWindow;
  try {panel?.dispatchEvent(new panel.Event("beforeunload"));}catch{}
  const ev=new Event("beforeunload",{cancelable:true});
  const safe=window.dispatchEvent(ev);
  if(!safe||ev.defaultPrevented)return send("close-result",false);
  try{
    // A just-closed tab or an unmodified new page can still have an
    // outstanding transaction. Recheck for edits made while waiting.
    await window.TypeRSession?.flush?.();
    const PS=window.TypeRPhotoshop;
    const changed=PS?.app.docs.some(doc=>PS.isDirty(doc)&&!window.TypeRSession?.isKept(doc));
    send("close-result",!changed);
  }catch{send("close-result",false);}
});
addEventListener("mousedown",e=>{
  if (e.button===0 && e.target.closest?.(".mbar") && !e.target.closest("button,select,a,input,.mbar__menus,.menu__list"))
    send(e.detail===2 ? "maximize" : "drag-window");
});
desktop.discord={available:()=>call("discord/available"),set:activity=>send("discord",activity)};
if (platform==="mac") {
  let wheel, last=-Infinity, scale=1;
  listen("wheel",value=>{wheel=value;last=performance.now();});
  desktop.wheelSource=()=>performance.now()-last<250 ? wheel : null;
  // WebKit exposes pinch as a gesture rather than ctrl+wheel.
  addEventListener("gesturestart",e=>{scale=1;e.preventDefault();},{passive:false});
  addEventListener("gesturechange",e=>{
    e.preventDefault();
    if (!(e.scale>0)) return;
    const dy=-100*Math.log(e.scale/scale);
    scale=e.scale;
    e.target.dispatchEvent(new WheelEvent("wheel",{ctrlKey:true,bubbles:true,cancelable:true,
      clientX:e.clientX,clientY:e.clientY,deltaY:dy}));
  },{passive:false});
  addEventListener("gestureend",e=>{scale=1;e.preventDefault();},{passive:false});
}
if(platform==="mac")listen("side-button",({button,down,x,y,flags})=>{
  let doc=document,el=doc.elementFromPoint(x,y);
  while(el?.contentDocument && el.contentDocument.location.origin===origin){
    const rect=el.getBoundingClientRect();
    x-=rect.left+el.clientLeft;y-=rect.top+el.clientTop;
    doc=el.contentDocument;el=doc.elementFromPoint(x,y);
  }
  if(!el)return;
  const props={view:doc.defaultView,bubbles:true,cancelable:true,button,buttons:down?1<<button:0,clientX:x,clientY:y,
    shiftKey:!!(flags&(1<<17)),ctrlKey:!!(flags&(1<<18)),altKey:!!(flags&(1<<19)),metaKey:!!(flags&(1<<20))};
  el.dispatchEvent(new doc.defaultView.MouseEvent(down?"mousedown":"mouseup",props));
  if(!down)el.dispatchEvent(new doc.defaultView.MouseEvent("auxclick",props));
});
