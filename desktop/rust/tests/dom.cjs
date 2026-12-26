"use strict";
const {wait}=require("./driver.cjs");
function operate({chain,op,arg}){
  const visible=el=>el && !!(el.getBoundingClientRect().width && el.getBoundingClientRect().height) && el.ownerDocument.defaultView.getComputedStyle(el).visibility!=="hidden" && (!el.parentElement?.closest("details:not([open])") || el.closest("summary"));
  const text=el=>(el.textContent||"").replace(/\s+/g," ").trim();
  const match=(s,pattern,exact)=>{
    if(pattern===undefined)return true;
    if(pattern.re!==undefined)return new RegExp(pattern.re,pattern.flags).test(s);
    return exact?s===pattern:s.toLowerCase().includes(pattern.toLowerCase());
  };
  const labels=el=>Array.from(el.labels||[],l=>text(l)).join(" ");
  const name=el=>el.getAttribute("aria-label")||labels(el)||text(el)||el.title||el.value||"";
  const role=(el,r)=>el.getAttribute("role")===r||({
    button:"button,input[type=button],input[type=submit]",textbox:"input[type=text],textarea",option:"option",checkbox:"input[type=checkbox]",radio:"input[type=radio]",combobox:"select"
  }[r]&&el.matches({button:"button,input[type=button],input[type=submit]",textbox:"input[type=text],textarea",option:"option",checkbox:"input[type=checkbox]",radio:"input[type=radio]",combobox:"select"}[r]));
  const resolve=(steps,root=document)=>{
    let list=[root];
    for(const step of steps){
      if(step.at!==undefined){list=list.at(step.at)?[list.at(step.at)]:[];continue;}
      if(step.and){const allowed=new Set(resolve(step.and,root));list=list.filter(el=>allowed.has(el));continue;}
      if(step.frame){list=list.map(el=>el.contentDocument).filter(Boolean);continue;}
      if(!step.filter){
        if(step.selector===".."){list=[...new Set(list.map(el=>el.parentElement).filter(Boolean))];continue;}
        const hasText=step.selector?.match(/:has-text\((["'])(.*?)\1\)$/);
        const selector=hasText?step.selector.slice(0,hasText.index):step.selector||"*";
        list=Array.from(new Set(list.flatMap(p=>Array.from(p.querySelectorAll(selector.replaceAll(":visible",""))))));
        if(selector.includes(":visible"))list=list.filter(visible);
        if(hasText)list=list.filter(el=>match(text(el),hasText[2],false));
      }
      list=list.filter(el=>{
        if(step.visible!==undefined && Boolean(visible(el))!==step.visible)return false;
        if(step.has && !resolve(step.has,el).length)return false;
        if(step.role && (!role(el,step.role)||!visible(el)||!match(name(el),step.name,step.exact)))return false;
        if(step.label && (!(el.labels || el.hasAttribute("aria-label"))||!match(el.getAttribute("aria-label")||labels(el),step.label,step.exact)))return false;
        if(step.title && !match(el.title||"",step.title,step.exact))return false;
        if(step.text!==undefined && (!match(text(el),step.text,step.exact) ||
          Array.from(el.children).some(c=>match(text(c),step.text,step.exact))))return false;
        return match(text(el),step.hasText,false);
      });
    }
    return list;
  };
  const list=resolve(chain),el=list[0];
  switch(op){
    case "count":return list.length;
    case "allTextContents":return list.map(e=>e.textContent);
    case "evaluateAll":return (rootEval=>rootEval("("+arg.code+")")(list,arg.value))((list[0]?.ownerDocument?.defaultView||window).eval);
    case "state":return {attached:!!el,visible:!!visible(el)};
    case "isVisible":return !!visible(el);
  }
  if(!el)throw Error("Element not found: "+JSON.stringify(chain));
  const win=(el.ownerDocument||el).defaultView;
  const fire=type=>el.dispatchEvent(new win.Event(type,{bubbles:true}));
  switch(op){
    case "boundingBox":{
      if(arg)el.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});
      const r=el.getBoundingClientRect(),offset=win.frameElement?.getBoundingClientRect();
      return {x:r.x+(offset?.left||0),y:r.y+(offset?.top||0),width:r.width,height:r.height};
    }
    case "fill":{
      el.focus();
      if(el.isContentEditable)el.textContent=arg;
      else {
        const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value")?.set;
        if(setter) setter.call(el,arg);else el.value=arg;
      }
      el.dispatchEvent(new win.InputEvent("input",{bubbles:true,data:arg,inputType:"insertText"}));
      return;
    }
    case "selectOption":{
      const values=Array.isArray(arg)?arg:[arg];
      const selected=Array.from(el.options).filter(o=>values.some(v=>typeof v==="string"?o.value===v:v.label===o.label||v.value===o.value));
      if(!selected.length)throw Error("No option for "+JSON.stringify(arg));
      for(const o of el.options)o.selected=selected.includes(o);
      fire("input");fire("change");
      return selected.map(o=>o.value);
    }
    case "setInputFiles":{
      const transfer=new win.DataTransfer();
      transfer.items.add(new win.File([Uint8Array.from(atob(arg.data),c=>c.charCodeAt(0))],arg.name,{type:arg.type}));
      el.files=transfer.files;
      fire("input");fire("change");return;
    }
    case "setChecked":if(el.checked!==arg)el.click();return;
    case "evaluate":return win.eval("("+arg.code+")")(el,arg.value);
    case "scrollIntoViewIfNeeded":el.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});return;
    case "getAttribute":return el.getAttribute(arg);
    case "focus":case "blur":el[op]();return;
    case "inputValue":return el.value;
    case "textContent":return el.textContent;
    case "innerText":return el.innerText;
    case "isChecked":return el.checked;
    case "isDisabled":return el.matches(":disabled");
    case "isEnabled":return !el.matches(":disabled");
    default:throw Error(op);
  }
}
const pattern=p=>p instanceof RegExp?{re:p.source,flags:p.flags}:p;
module.exports=async page=>{
  await require("./input.cjs")(page);
  const api=(chain=[])=>{
    const loc={
      chain,
      and:other=>api([...chain,{and:other.chain}]),
      scrollIntoViewIfNeeded:()=>run("scrollIntoViewIfNeeded"),
      first:()=>loc.nth(0),last:()=>loc.nth(-1),nth:at=>api([...chain,{at}]),
      locator:(selector,options)=>selector.startsWith("../")?loc.locator("..").locator(selector.slice(3),options):options?api([...chain,{selector}]).filter(options):api([...chain,{selector}]),
      filter:({hasText,has,visible})=>api([...chain,{filter:true,hasText:pattern(hasText),has:has?.chain,visible}]),
      getByText:(text,{exact}={})=>api([...chain,{text:pattern(text),exact}]),
      getByRole:(role,{name,exact}={})=>api([...chain,{role,name:pattern(name),exact}]),
      getByLabel:(label,{exact}={})=>api([...chain,{label:pattern(label),exact}]),
      getByTitle:(title,{exact}={})=>api([...chain,{title:pattern(title),exact}]),
      frameLocator:selector=>api([...chain,{selector},{frame:true}]),
      async waitFor({state="visible",timeout=page.timeout||5000}={}){
        const until=performance.now()+timeout;
        do{
          const info=await run("state");
          if(({visible:info.visible,hidden:!info.visible,attached:info.attached,detached:!info.attached})[state])return;
          await wait(35);
        }while(performance.now()<until);
        throw Error("Timeout waiting for "+state+" "+JSON.stringify(chain));
      },
      check:()=>loc.setChecked(true),uncheck:()=>loc.setChecked(false),
      setInputFiles:({name,mimeType,buffer})=>run("setInputFiles",{name,type:mimeType,data:buffer.toString("base64")}),
      evaluate:(fn,value)=>run("evaluate",{code:String(fn),value}),
      evaluateAll:(fn,value)=>run("evaluateAll",{code:String(fn),value}),
      async press(key,opts){await loc.focus();await page.keyboard.press(key,opts);},
      async type(text,opts){await loc.focus();await page.keyboard.type(text,opts);},
      // Inactive AppKit windows receive click/drag events but do not
      // raise hover. Dispatch enter events locally for that gesture.
      async hover(){
        const [x,y]=await point();
        await page.mouse.move(x,y);
        await loc.evaluate(el=>{
          if(el.matches(":hover"))return;
          const win=el.ownerDocument.defaultView,box=el.getBoundingClientRect();
          for(const node of new Set([el.closest(".menu__subwrap")||el.parentElement,el.parentElement,el])){
            for(const type of ["pointerover","mouseover","pointerenter","mouseenter","pointermove","mousemove"]){
              const E=type.startsWith("pointer")?win.PointerEvent:win.MouseEvent;
              node.dispatchEvent(new E(type,{view:win,clientX:box.left+2,clientY:box.top+2,bubbles:!type.endsWith("enter"),pointerType:"mouse"}));
            }
          }
        });
      },
      async click(opts={}){
        const [x,y]=await point(opts.position);
        if(process.env.TRACE_INPUT)console.error("click",x,y,await page.evaluate(([x,y])=>{const el=document.elementFromPoint(x,y);const chain=[];for(let p=el;p&&chain.length<5;p=p.parentElement)chain.push([p.tagName,p.className?.baseVal||p.className,p.title].join(" "));return chain.join(">");},[x,y]));
        await page.mouse.click(x,y,opts);
      },
      async dblclick(opts={}){await loc.click({...opts,clickCount:2});},
      async tap(){return loc.click();}
    };
    const run=(op,arg)=>page.evaluate(operate,{chain,op,arg});
    const point=async position=>{
      await loc.waitFor();
      let r=await run("boundingBox",true);
      for(let i=0;i<20;i++){
        await wait(22);
        const box=await run("boundingBox",false);
        if(["x","y","width","height"].every(k=>Math.abs(box[k]-r[k])<0.25))break;
        r=box;
      }
      return [r.x+(position?.x??r.width/2),r.y+(position?.y??r.height/2)];
    };
    for(const op of ["count","isVisible","allTextContents"])loc[op]=()=>run(op);
    for(const op of ["focus","blur","fill","isChecked","setChecked","selectOption","isDisabled","isEnabled","inputValue","innerText","textContent","getAttribute","boundingBox"])
      loc[op]=async arg=>{await loc.waitFor({state:"attached"});return run(op,arg);};
    return loc;
  };
  const main=api();
  for(const key of ["locator","frameLocator","getByRole","getByLabel","getByText","getByTitle"])page[key]=main[key];
  for(const key of ["click","fill","selectOption","focus","press","dblclick","hover","check","uncheck"])
    page[key]=(selector,...args)=>page.locator(selector)[key](...args);
  const base=page.locator;
  page.locator=(selector,options)=>{
    if(!selector.includes(" >> "))return base(selector,options);
    return selector.split(" >> ").reduce((parent,part)=>part.startsWith("nth=")?parent.nth(Number(part.slice(4))):parent.locator(part),main);
  };
  page.waitForSelector=async(selector,opts)=>{
    const target=page.locator(selector);
    await target.waitFor(opts);
    return opts?.state==="hidden"||opts?.state==="detached"?null:target;
  };
  page.$=async selector=>{const target=page.locator(selector);return await target.count()?target:null;};
  page.$$=async selector=>{const target=page.locator(selector);return Array.from({length:await target.count()},(_,i)=>target.nth(i));};
  page.$eval=(selector,fn,arg)=>page.locator(selector).evaluate(fn,arg);
  page.$$eval=(selector,fn,arg)=>page.locator(selector).evaluateAll(fn,arg);
  const [url,frameUrls]=await page.evaluate(()=>[location.href,Array.from(document.querySelectorAll("iframe"),f=>f.src)]);
  page.url=()=>url;
  page.frames=()=>[page,...frameUrls.map((url,i)=>{
    const frame=api([{selector:"iframe"},{at:i},{frame:true}]);
    frame.url=()=>url;
    frame.click=(selector,options)=>frame.locator(selector).click(options);
    frame.waitForTimeout=wait;
    frame.evaluate=(fn,value)=>page.evaluate(([i,source,arg])=>document.querySelectorAll("iframe")[i].contentWindow.eval("("+source+")")(arg),[i,String(fn),value]);
    frame.waitForFunction=(fn,value,opts)=>page.waitForFunction(([i,source,arg])=>document.querySelectorAll("iframe")[i].contentWindow.eval("("+source+")")(arg),[i,String(fn),value],opts);
    return frame;
  })];
  page.addScriptTag=({url})=>page.evaluate(url=>new Promise((resolve,reject)=>{
    const script=document.createElement("script");script.src=url;
    script.onload=()=>resolve(true);script.onerror=()=>reject(Error(url));document.body.appendChild(script);
  }),url);
};
