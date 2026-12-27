"use strict";
// Native, trusted input targeted at the test WebView, independent of the
// frontmost app. Mac virtual key codes and Cocoa function-key characters.
const os=require("node:os");
const {wait}=require("./driver.cjs");
const keys={Enter:[36,"\r"],Tab:[48,"\t"],Space:[49," "],Backspace:[51,"\x7f"],Escape:[53,"\x1b"],
  Delete:[117,"\uf728"],PageDown:[121,"\uf72d"],PageUp:[116,"\uf72c"],Home:[115,"\uf729"],End:[119,"\uf72b"],
  ArrowLeft:[123,"\uf702"],ArrowRight:[124,"\uf703"],ArrowDown:[125,"\uf701"],ArrowUp:[126,"\uf700"],
  Shift:[56,""],Alt:[58,""],Control:[59,""],Meta:[55,""]};
for(const [code,c] of Object.entries([..."asdfhgzxcv§bqwer" + "yt123465=97-80]o" + "u[ip\nlj'k;\\,/nm."])){
  keys[c]=[Number(code),c];
}
const masks={Shift:1<<17,Control:1<<18,Alt:1<<19,Meta:1<<20,ControlOrMeta:process.platform==="darwin"?1<<20:1<<18};
module.exports=async page=>{
  const offset=os.uptime()-performance.now()/1000;
  let x=0,y=0,button="",flags=0;
  const event=async(event,opts={})=>{
    if(!await page.ask({cmd:"input",event,x,y,flags,time:offset+performance.now()/1000,...opts}))throw Error("Input rejected: "+event);
  };
  const settle=async()=>{await wait(5);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r(true))));};
  const mods=list=>list.reduce((v,s)=>v|(masks[s]||0),0);
  const withMods=async(list,fn)=>{const saved=flags;flags|=mods(list);try{await fn();}finally{flags=saved;}};
  const keyEvent=async(name,value)=>{
    const key=value.replace(/^Key([A-Z])$/,(_,c)=>c.toLowerCase()).replace(/^Digit(\d)$/,"$1");
    if(masks[key]){if(name==="down")flags|=masks[key];else flags&=~masks[key];}
    const pair=keys[key]||keys[key.toLowerCase()];
    if(!pair)throw Error("Unknown key "+value);
    const [code,plain]=pair;
    const char=flags&masks.Shift ? plain.toUpperCase():plain;
    await event(name,{key,code,plain,char});
  };
  page.keyboard={
    async down(key){await keyEvent("down",key);await settle();},
    async up(key){await keyEvent("up",key);await settle();},
    async press(key,{delay}={}){
      const parts=key.split("+"),main=parts.pop();
      await withMods(parts,async()=>{
        await keyEvent("down",main);
        if(delay)await wait(delay);
        await keyEvent("up",main);
        await settle();
      });
    },
    async insertText(text){
      if(process.platform==="win32")return event("text",{text});
      await page.evaluate(text=>{
        let doc=document;
        while(doc.activeElement?.contentDocument)doc=doc.activeElement.contentDocument;
        if(!doc.execCommand("insertText",false,text))throw Error("Not editable: "+doc.activeElement?.outerHTML.slice(0,160));
      },text);
    },
    async type(text,{delay=0}={}){for(const c of text){await this.insertText(c);if(delay)await wait(delay);}}
  };
  page.mouse={
    async move(toX,toY,{steps=1}={}){
      const startX=x,startY=y;
      for(let i=1;i<=steps;i++){
        x=startX+(toX-startX)*i/steps;y=startY+(toY-startY)*i/steps;
        await event(button?button==="right"?"right-drag":"drag":"move");
        // An inactive WKWebView suppresses hover at the system cursor.
        // Clicks, drags and key strokes still go through AppKit.
        if(!button&&process.platform==="darwin")await page.evaluate(([x,y,flags])=>{
          const el=document.elementFromPoint(x,y);
          const props={bubbles:true,clientX:x,clientY:y,pointerType:"mouse",pointerId:1,isPrimary:true,view:window,
            shiftKey:!!(flags&(1<<17)),ctrlKey:!!(flags&(1<<18)),altKey:!!(flags&(1<<19)),metaKey:!!(flags&(1<<20))};
          const previous=window.__testPointerOver;
          if(previous?.isConnected && previous!==el){
            const away={...props,relatedTarget:el};
            previous.dispatchEvent(new PointerEvent("pointerout",away));
            previous.dispatchEvent(new MouseEvent("mouseout",away));
            away.bubbles=false;
            for(let item=previous;item&&!item.contains(el);item=item.parentElement){
              item.dispatchEvent(new PointerEvent("pointerleave",away));
              item.dispatchEvent(new MouseEvent("mouseleave",away));
            }
          }
          window.__testPointerOver=el;
          el?.dispatchEvent(new PointerEvent("pointermove",props));
          el?.dispatchEvent(new MouseEvent("mousemove",props));
        },[x,y,flags]);
        if(steps>1)await wait(8);
      }
      await settle();
    },
    async wheel(deltaX,deltaY){
      if(process.platform==="win32")return event("wheel",{deltaX,deltaY});
      await page.evaluate(([x,y,deltaX,deltaY])=>{
        const target=document.elementFromPoint(x,y);
        target?.dispatchEvent(new WheelEvent("wheel",{bubbles:true,cancelable:true,clientX:x,clientY:y,deltaX,deltaY}));
      },[x,y,deltaX,deltaY]);
    },
    async down({button:b="left",clickCount:clicks=1}={},paired=false){
      button=b;await event(button==="right"?"right-press":"press",{clicks});
      // WebKitGTK can consume transient activation on an intervening
      // evaluation. Deliver a click without executing JS between halves.
      if(!paired||process.platform!=="linux")await settle();
    },
    async up({button:b=button,clickCount:clicks=1}={}){button="";await event(b==="right"?"right-release":"release",{clicks});await settle();},
    async click(x,y,opts={}){
      await withMods(opts.modifiers||[],async()=>{
        await this.move(x,y);
        for(let i=1;i<=(opts.clickCount||1);i++){
          await this.down({...opts,clickCount:i},true);if(opts.delay)await wait(opts.delay);
          await this.up({...opts,clickCount:i});
        }
      });
    },
    dblclick(x,y,opts){return this.click(x,y,{...opts,clickCount:2});}
  };
};
