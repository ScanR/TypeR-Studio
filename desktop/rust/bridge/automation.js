Object.defineProperty(navigator,"webdriver",{value:true});
const errors=[];
const describeError=e=>String(e?.stack || e?.message || e).slice(0,2000);
addEventListener("error",event=>{
  errors.push([event.message || event.target?.src || "load error",event.filename,event.lineno]);
  send("test-log",errors.at(-1));
},true);
addEventListener("unhandledrejection",event=>{
  errors.push(describeError(event.reason));
  send("test-log",errors.at(-1));
});
for(const level of ["error","warn"]) {
  const original=console[level].bind(console);
  console[level]=(...args)=>{send("test-log",args.map(describeError).slice(0,4));original(...args);};
}
Object.defineProperty(window,"__typerTestErrors",{value:errors});
Object.defineProperty(window,"__typerTestCall",{value:call});
const seed=!testOptions.harness || !sessionStorage.getItem("__typerSeeded");
if (seed && testOptions.skip) {
  localStorage.setItem("typer.web.onboarding","done");
  localStorage.setItem("typer.web.whatsNew.off","1");
  localStorage.setItem("typer.web.flowOffered","1");
  localStorage.setItem("typer.studio.photoshopOffered","declined");
}
if (seed) {
  for (const [k,v] of Object.entries(testOptions.storage || {})) localStorage.setItem(k,v);
  sessionStorage.setItem("__typerSeeded","1");
}
if (testOptions.harness) {
  if(testOptions.emptyFonts)window.queryLocalFonts=async()=>[];
  if(testOptions.htmlMenu)addEventListener("DOMContentLoaded",()=>{
    const style=document.createElement("style");
    style.textContent=".desktop--mac .mbar__menus{display:flex!important}";
    document.head.appendChild(style);
  });
  if(testOptions.dpr) Object.defineProperty(window,"devicePixelRatio",{value:testOptions.dpr});
  if(testOptions.touch) Object.defineProperty(navigator,"maxTouchPoints",{value:5});
  if(testOptions.ua) Object.defineProperty(navigator,"userAgent",{value:testOptions.ua});
  for(const init of JSON.parse(sessionStorage.getItem("__typerInit")||"[]")) (0,eval)(init);
}
listen("test-eval",async ({id,code})=>{
  try {
    const result=await (0,eval)(code);
    const value=result===window || result===document ? undefined : result;
    if(testOptions.harness && typeof value==="object" && value){
      const encoded=JSON.stringify(value,(_,v)=>typeof v==="number"&&(!Number.isFinite(v)||Object.is(v,-0))?
        {__typerTestNumber:Object.is(v,-0)?"-0":String(v)}:v);
      send("test-result",{id,encoded});
    }else send("test-result",{id,value});
  } catch(e) {send("test-result",{id,error:String(e),stack:describeError(e)});}
});
addEventListener("DOMContentLoaded",()=>send("test-dom",{title:document.title,errors}));
listen("test-quit",()=>send("test-exit"));
if(testOptions.observe){
  const events=[];
  window.ResizeObserver=class extends ResizeObserver{
    constructor(cb){
      super((items,observer)=>{
        events.push([performance.now(),items.map(i=>[i.target.id||i.target.className,i.contentRect.width,i.contentRect.height])]);
        if(events.length>10)events.shift();
        cb(items,observer);
      });
    }
  };
  addEventListener("error",event=>{if(/ResizeObserver/.test(event.message))send("test-log",["resize",performance.now(),events]);});
}
