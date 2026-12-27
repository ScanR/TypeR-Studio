// The standard editing commands (Cmd+V, Ctrl+V) remain platform actions.
// The editor also reads an image for New Document and copies rendered layers
// after an asynchronous PNG conversion. Only real input or a native menu
// command can start one of those operations.
if(platform!=="windows"){
  let gesture=-Infinity;
  const now=performance.now.bind(performance);
  const allow=()=>{gesture=now();};
  for(const name of ["pointerdown","click","keydown","paste","copy","cut"])
    addEventListener(name,e=>{if(e.isTrusted)allow();},true);
  Object.defineProperty(window,"__typerMenu",{value:(action,key)=>{
    if(key!==menuKey)return;
    allow();
    dispatch("menu",action);
  }});
  function requireInput(){
    if(now()-gesture>5000)throw new DOMException("Use a menu or keyboard command.","NotAllowedError");
  }
  // This permission is one trusted pointer/key event, and expires
  // immediately after dispatch. A clipboard operation or a native
  // menu command never authorizes a screen colour.
  if(!window.EyeDropper){
    let active=false,press=null;
    for(const name of ["click","keydown"])addEventListener(name,event=>{
      if(event.isTrusted)press=new WeakRef(event);
    },true);
    window.EyeDropper=class EyeDropper{
      async open({signal}={}){
        if(active)throw new DOMException("A picker is already open.","InvalidStateError");
        if(!press?.deref()?.eventPhase)throw new DOMException("Choose a colour from a click.","NotAllowedError");
        signal?.throwIfAborted();
        press=null;
        active=true;
        const result=call("sample").then(sRGBHex=>({sRGBHex})).finally(()=>{active=false;});
        if(!signal)return result;
        let cancel;
        const aborted=new Promise((_,reject)=>{
          cancel=()=>reject(signal.reason);
          signal.addEventListener("abort",cancel,{once:true});
        });
        try{return await Promise.race([result,aborted]);}
        finally{signal.removeEventListener("abort",cancel);}
      }
    };
  }
  if(!window.ClipboardItem)window.ClipboardItem=class ClipboardItem{
    constructor(items){this.items=items;this.types=Object.keys(items);}
    async getType(type){return this.items[type];}
  };
  const board={
    async read(){
      requireInput();
      const png=await call("clipboard/image");
      return png?[new ClipboardItem({"image/png":new Blob([png],{type:"image/png"})})]:[];
    },
    async readText(){
      requireInput();
      return call("clipboard/text");
    },
    async writeText(text){
      requireInput();
      await call("clipboard/write",{text:String(text)});
    },
    async write(items){
      requireInput();
      const item=items[0];
      if(item?.types?.includes("image/png")){
        const blob=await item.getType("image/png");
        await call("clipboard/copy",{},await blob.arrayBuffer());
      }else if(item?.types?.includes("text/plain")){
        const text=await (await item.getType("text/plain")).text();
        await call("clipboard/write",{text});
      }else throw new DOMException("Expected a text or PNG item.","NotSupportedError");
    }
  };
  Object.defineProperty(navigator,"clipboard",{value:board,configurable:true});
}
