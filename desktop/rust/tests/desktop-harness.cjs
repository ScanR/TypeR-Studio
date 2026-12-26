// Load with node --require before the repository's desktop integration
// scripts. Replace only process launch, input and dialog automation. Editor
// code, disk fixtures, session restarts and assertions stay in each script.
"use strict";
const path=require("node:path"),fs=require("node:fs");
const {launch,workspace,wait}=require("./driver.cjs");
const modulePath=require.resolve("playwright-core");
const playwright=require(modulePath);
const work=workspace();
let last;
process.once("exit",()=>{
  if(last?.child.exitCode===null)last.child.kill();
  if(last&&process.platform==="darwin")last.discardStore();
  work.remove();
});
async function open({env}){
  let frameInit,page;
  if(env.TYPER_TEST_FONTS){
    const fonts=path.join(work.profile,"TestFonts");
    fs.mkdirSync(work.profile,{recursive:true});
    if(!fs.existsSync(fonts))fs.symlinkSync(env.TYPER_TEST_FONTS,fonts,"dir");
  }
  return {
    context:()=>({addInitScript:async fn=>{frameInit=String(fn);}}),
    process:()=>page?.child,
    async firstWindow(){
      page=last=await launch({...work,options:{frameInit,harness:true}});
      page.setDefaultTimeout=ms=>{page.timeout=ms;};
      page.waitForTimeout=wait;
      const waitFor=page.waitForFunction;
      page.waitForFunction=async(...args)=>{
        try{return await waitFor(...args);}
        catch(error){
          console.error("Timeout",args[1],await page.evaluate(()=>({
            toast:document.getElementById("toast")?.textContent,
            dialog:document.querySelector("dialog[open]")?.textContent?.slice(0,320),
            status:window.TypeRApp?.MENUS.find(([name])=>name==="TypeR")?.[1].find(item=>item?.label==="TypeR: Sync TXT")?.title?.()
          })),page.problems.slice(-2));
          throw error;
        }
      };
      page.$=selector=>page.evaluate(s=>Boolean(document.querySelector(s)),selector);
      page.on=(event,listener)=>{
        if(event!=="pageerror")throw Error("Unhandled listener "+event);
        page.inbox.on("test-log",row=>{if(typeof row?.[2]==="number")listener(new Error(row.join(" ")));});
      };
      page.route=async pattern=>{
        if(pattern!=="https://**/*")throw Error("Unexpected route "+pattern);
        await page.evaluate(()=>{
          const fetch=window.fetch;
          window.fetch=(url,options)=>String(url).startsWith("https://")
            ?Promise.reject(TypeError("Network disabled")):fetch(url,options);
        });
      };
      await page.waitForFunction(()=>window.TypeRApp?.booted,null,{timeout:60000});
      await require("./dom.cjs")(page);
      return page;
    },
    async evaluate(fn,files){
      if(String(fn).includes("typerTest.openPaths")){
        return page.ask({cmd:"drop",paths:Array.isArray(files)?files:[files]});
      }
      if(String(fn).includes("app.exit"))return page.close({keepStore:true});
      throw Error("Unhandled host request "+fn);
    },
    async close(){if(page)await page.close({keepStore:true});},
  };
}
require.cache[modulePath].exports={...playwright,_electron:{launch:open}};
