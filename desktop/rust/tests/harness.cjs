// Run the repository's web scenarios against the embedded editor. This
// adapter dispatches DOM events, so OS shortcuts need their own checks.
"use strict";
const path=require("node:path");
const fs=require("node:fs");
const {launch,workspace,wait}=require("./driver.cjs");
const harness=require("../../../scripts/whats-new-demos/harness");
harness.boot=async function boot(o={}){
  const work=workspace(),storage={"typer.web.betaNotice":"1",...o.storage};
  let page;
  try {
    // Three site tests target the HTML menus used on Windows and Linux.
    // Their CSS is hidden behind the native menus in a macOS window.
    const htmlMenu=/test-(one-generation|define-pattern|pattern-overlay)\.js$/.test(process.argv[1]);
    // This scenario installs its own mock font catalogue and then adds
    // an italic face. Do not list that same face before the mock runs.
    const emptyFonts=/test-font-instances\.js$/.test(process.argv[1]);
    page=await launch({...work,options:{harness:true,htmlMenu,emptyFonts,observe:!!process.env.TRACE_RESIZE,w:o.w,h:o.h,lang:o.lang,query:o.query,dpr:o.dpr,touch:o.touch,storage}});
    // WebKitGTK exposes no origin-private storage in some configurations.
    // Give these original browser tests a real, private scratch directory
    // using the desktop picker and file API. Never grant the profile itself.
    if(!await page.evaluate(()=>typeof navigator.storage?.getDirectory==="function")){
      const testDir=path.join(work.dir,"files");
      fs.mkdirSync(testDir);
      const attachDirectory=async()=>{
        await page.pick(testDir);
        await page.evaluate(async()=>{
          const directory=await showDirectoryPicker({mode:"readwrite"});
          if(!navigator.storage)Object.defineProperty(navigator,"storage",{value:{}});
          Object.defineProperty(navigator.storage,"getDirectory",{value:async()=>directory});
        });
      };
      await attachDirectory();
      const reload=page.reload;
      page.reload=async()=>{
        // GTK waits on a modal confirmation if a test reloads during
        // recovery. These web scenarios expect a normal, clean restart.
        await page.evaluate(()=>window.TypeRSession?.flush());
        await reload();
        await attachDirectory();
      };
    }
    const browser={async unrouteAll(){
      fs.rmSync(path.join(page.profile,"fixtures"),{recursive:true,force:true});
    },async close(){try{await page.close();}finally{work.remove();}}};
    // Adapt the repository mouse test to the Rust host's own local
    // native button dispatcher. No Chromium protocol or global events.
    browser.newCDPSession=async()=>({async send(method,{type,x,y,button,modifiers=0}){
      if(method!=="Input.dispatchMouseEvent")throw Error(method);
      if(type==="mouseMoved")return page.mouse.move(x,y);
      const flags=(modifiers&1?1<<19:0)|(modifiers&2?1<<18:0)|(modifiers&4?1<<20:0)|(modifiers&8?1<<17:0);
      if(!await page.ask({cmd:"input",event:type==="mousePressed"?"side-down":"side-up",x,y,flags,button:button==="back"?3:4}))throw Error("Side button rejected");
    }});
    const server={close(){}};
    page.setDefaultTimeout=ms=>{page.timeout=ms;};
    page.waitForTimeout=wait;
    page.on=(event,listener)=>{
      if(event==="pageerror")page.inbox.on("test-log",row=>{
        if(row.length===3&&typeof row[2]==="number")listener(new Error(row.join(" ")));
      });
      return page;
    };
    page.addInitScript=(fn,arg)=>page.evaluate(([code,data])=>{
      const list=JSON.parse(sessionStorage.getItem("__typerInit")||"[]");
      list.push("("+code+")("+(JSON.stringify(data)??"undefined")+")");
      sessionStorage.setItem("__typerInit",JSON.stringify(list));
    },[String(fn),arg]);
    page.route=browser.route=async(pattern,fn)=>{
      if(!/^\*\*\/(?:web\/)?[\w-]+\.js$/.test(pattern))throw Error("Unsupported route "+pattern);
      const dir=path.join(page.profile,"fixtures");
      fs.mkdirSync(dir,{recursive:true});
      await fn({fulfill({body}){fs.writeFileSync(path.join(dir,path.basename(pattern)),body);}});
    };
    page.setViewportSize=async({width:w,height:h})=>{
      await page.ask({cmd:"viewport",w,h});
      await page.waitForFunction(([w,h])=>innerWidth===w&&innerHeight===h,[w,h]);
    };
    await require("./dom.cjs")(page);
    await page.waitForFunction(()=>window.TypeRApp?.booted,null,{timeout:60000});
    await wait(800);
    return {server,browser,context:browser,page,port:0};
  }catch(error){await page?.close();work.remove();throw error;}
};
