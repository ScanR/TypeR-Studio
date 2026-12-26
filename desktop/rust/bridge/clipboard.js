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
