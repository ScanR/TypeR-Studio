"use strict";
// Replay the desktop editor tests from the maintained Electron suite.
// Only the transport (CDP input, dialogs, file drops) changes. Each group
// gets its own fresh window and real file so it can also run independently.
const fs=require("node:fs"),path=require("node:path");
const {launch,workspace,wait}=require("./driver.cjs");
const source=fs.readFileSync(path.resolve(__dirname,"../../scripts/test-e2e.js"),"utf8");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const split=(text,start,end)=>{
  const a=text.indexOf(start),b=text.indexOf(end,a+start.length);
  if(a<0||b<=a)throw Error("Update group boundaries: "+start+" – "+end);
  return text.slice(a,b);
};
const helpers=split(source,"const docCount =","const main =");
const groups={
  batch:"Batch Save's format folders",
  keys:"text keys, Search, the wheel",
  retouch:"the Smudge and the Blur tools",
  brush:"the Brush's Opacity and Smoothing",
  transform:"Free Transform: Cmd + a side skews",
  style:"Layer Style from the fx button",
  brightness:"Image > Brightness/Contrast",
  actions:"Actions: recorded through the menus",
  issues:"what users reported: groups, SFX",
  lasso:"the selection tools' modes"
};
function section(label){
  const at=source.indexOf(label);
  if(at<0)throw Error("Missing test block "+label);
  const part=split(source.slice(at),"\n","/* ---------");
  // A file drop on the WebView runs the same native handler as Finder.
  return part.replace("await run.app.evaluate((_, folder) => global.typerTest.openPaths([folder]), batchFolder);",
     'await page.ask({cmd:"drop",paths:[batchFolder]});')
    .replace(/const dropOn = \(names, at, modifiers = 0\) => run\.app\.evaluate[\s\S]*?(?=const onScreen =)/,
      'const dropOn=(names,at,modifiers=0)=>page.ask({cmd:"drop",position:[Math.round(at.x),Math.round(at.y)],altKey:!!(modifiers&1),paths:names.map(name=>path.join(drops,name))});\n');
}
async function inputs(page){
  await require("./dom.cjs")(page);
  // Programmatic assignment alone does not produce the browser's change
  // on blur, which a user gets after typing a name.
  const fill=page.fill;
  page.fill=async(selector,value)=>{
    const target=page.locator(selector);
    if(await target.evaluate(el=>el.matches("input[type=text],textarea"))){
      await target.evaluate((el,text)=>{
        el.focus();el.select();
        if(!document.execCommand(text?"insertText":"delete",false,text))throw Error("Text edit rejected");
      },value);
    }else await fill(selector,value);
  };
  // WKWebView has no CDP endpoint. Preserve the deterministic synthetic
  // pressure, pointer type and timestamps used by the brush tests.
  const input=(method,args)=>page.evaluate(([method,v])=>{
    if(method==="Emulation.setTouchEmulationEnabled")return;
    if(method!=="Input.dispatchMouseEvent")throw Error(method);
    const {x,y,pointerType,force,buttons,timestamp}=v;
    if(!window.__syntheticPointer){
      const proto=Element.prototype;
      window.__syntheticPointer={};
      const current=window.__syntheticPointer;
      for(const name of ["setPointerCapture","hasPointerCapture","releasePointerCapture"]){
        const original=proto[name];
        proto[name]=function(id){
          if(id!==22)return original.call(this,id);
          if(name==="hasPointerCapture")return current.target===this;
          current.target=name==="setPointerCapture"?this:null;
        };
      }
    }
    const type={mousePressed:"pointerdown",mouseMoved:"pointermove",mouseReleased:"pointerup"}[v.type];
    const event=new PointerEvent(type,{bubbles:true,cancelable:true,view:window,clientX:x,clientY:y,
      pointerId:22,pointerType,isPrimary:true,button:type==="pointermove"?-1:0,buttons,pressure:force??(buttons?.5:0)});
    Object.defineProperty(event,"timeStamp",{value:timestamp*1000-performance.timeOrigin});
    (window.__syntheticPointer.target||document.elementFromPoint(x,y)).dispatchEvent(event);
    if(!buttons)window.__syntheticPointer.target=null;
  },[method,args]);
  page.context=()=>({newCDPSession:async()=>{
    let points;
    return {detach:async()=>{},async send(method,args){
      if(method!=="Input.dispatchTouchEvent"){
        if(method==="Input.dispatchMouseEvent")await wait(8);
        return input(method,args);
      }
      // A Mac has no touch screen. Exercise the tablet UI's native slider
      // and the same undo path with an AppKit gesture instead.
      if(args.type==="touchStart"){
        const {x,y}=args.touchPoints[0];
        points=[x,y];return;
      }
      if(args.type==="touchMove"){
        const {x,y}=args.touchPoints[0];
        await page.mouse.move(...points);points=null;
        await page.mouse.down();await page.mouse.move(x,y,{steps:5});return;
      }
      if(points) {
        const hit=()=>page.evaluate(([x,y])=>document.elementFromPoint(x,y)?.closest("button")?.outerHTML.slice(0,160),points);
        if(process.env.VERBOSE)console.log("Touch target",points,await hit());
        await page.mouse.click(...points);
        await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations===1).map(a=>a.finished.catch(()=>{}))));
      }else await page.mouse.up();
    }};
  }});
}
async function run(name){
  if(!Object.hasOwn(groups,name))throw Error("Unknown group "+name);
  const body=section(groups[name]);
  const work=workspace();
  let page,count=0,fail=0;
  try{
    page=await launch({...work,options:{harness:true,w:1440,h:960,lang:"en"}});
    await inputs(page);
    const step=(title,ok,details)=>{
      count++;if(!ok)fail++;
      console.log(ok?"PASS":"FAIL",name,title,ok&&!process.env.VERBOSE?"":String(details||"").slice(0,480));
    };
    const fn=new AsyncFunction("page","step","wait","path","fs","WORK","REPO","require",
      '"use strict";\n'+helpers+
      'const input=path.join(WORK,"page.png");await makePng(page,input);\n'+
      'page.send({cmd:"open",paths:[input]});await waitDocs(page,1);await wait(300);\n'+body+
      '\n//# sourceURL=editor-'+name+'.js');
    await fn(page,step,wait,path,fs,work.dir,path.resolve(__dirname,"../../.."),require);
    if(!count||fail)throw Error(fail+" failed out of "+count+" checks");
    if(page.problems.length)throw Error("Page errors: "+JSON.stringify(page.problems).slice(0,540));
    return count;
  }catch(e){
    if(page)console.error(name,"editor",await page.evaluate(()=>({
      tool:TypeRPhotoshop.app.tool,dialog:document.querySelector("dialog[open]")?.textContent?.slice(0,145),
      toast:document.getElementById("toast")?.textContent,focus:document.activeElement?.outerHTML.slice(0,100)
    }),null,1500).catch(()=>null),page.problems.slice(-2));
    throw e;
  }finally{if(page)await page.close();work.remove();}
}
(async()=>{
  const tasks=process.argv.length>2?process.argv.slice(2):Object.keys(groups);
  const bad=[];let total=0;
  for(const name of tasks){
    try{total+=await run(name);}catch(e){bad.push(name);console.error("ERROR",name,e);}
  }
  console.log(total,"checks passed in",tasks.length-bad.length,"groups. Failed groups:",bad);
  if(bad.length)process.exitCode=1;
})().catch(err=>{console.error(err);process.exitCode=1;});
