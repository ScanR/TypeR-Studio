"use strict";
// A protocol cross-check for the Windows test adaptor on hosts that
// also have Electron installed. This is separate from tests/input.test.cjs
// which sends gestures through the editor's actual WebView.
const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {app,BrowserWindow}=require("electron");
const edge=require("./edge-input.cjs");
const home=fs.mkdtempSync(path.join(os.tmpdir(),"typer-rust-edge-command-"));
app.setPath("userData",home);
app.setPath("sessionData",home);
app.on("quit",()=>fs.rmSync(home,{force:true,recursive:true,maxRetries:4}));
async function run(){
  await app.whenReady();
  const window=new BrowserWindow({show:false,width:960,height:680,
    webPreferences:{nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  const content=window.webContents;
  await content.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(
    '<!doctype html><meta charset="utf-8"><textarea style="width:640px;height:370px;font:18px/30px monospace"></textarea>'));
  content.debugger.attach("1.3");
  const browser={mouse:"Input.dispatchMouseEvent",key:"Input.dispatchKeyEvent",insert:"Input.insertText"};
  const page={
    async ask(msg){
      const {channel,params}=edge(msg);
      await content.debugger.sendCommand(browser[channel],params);
      return true;
    },
    evaluate(fn,arg){return content.executeJavaScript("("+fn+")("+(JSON.stringify(arg)??"undefined")+")");}
  };
  await require("./input.cjs")(page);
  await page.evaluate(()=>{
    window.log=[];
    window.field=document.querySelector("textarea");
    field.value="one\ntwo\nthree\nfour";
    for(const name of ["click","keydown","keyup","input","wheel","auxclick"]){
      field.addEventListener(name,e=>{log.push([e.type,e.isTrusted,e.code||e.inputType||e.button,e.ctrlKey,e.shiftKey]);});
    }
  });
  const val=()=>page.evaluate(()=>field.value);
  const position=()=>page.evaluate(()=>field.value.slice(0,field.selectionStart).split("\n").length-1);
  for(const n of [1,3,0,2]){
    await page.mouse.click(43,24+n*30);
    assert.equal(await position(),n);
  }
  await page.evaluate(()=>field.setSelectionRange(0,3));
  await page.keyboard.press("a");
  assert.equal(await val(),"a\ntwo\nthree\nfour");
  await page.keyboard.press("Control+z");
  assert.equal(await val(),"one\ntwo\nthree\nfour");
  await page.keyboard.press("Control+Shift+z");
  assert.equal(await val(),"a\ntwo\nthree\nfour");
  await page.keyboard.press("Control+a");
  await page.ask({event:"text",text:"é😀 漫画"});
  assert.equal(await val(),"é😀 漫画");
  await page.keyboard.press("Shift+ArrowLeft");
  assert.deepEqual(await page.evaluate(()=>[field.selectionStart,field.selectionEnd]),[5,6]);
  await page.ask({event:"wheel",x:43,y:24,deltaX:0,deltaY:10});
  await new Promise(resolve=>setTimeout(resolve,150));
  const log=await page.evaluate(()=>window.log);
  assert.ok(log.every(e=>e[1]));
  assert.equal(log.filter(e=>e[0]==="click").length,4);
  assert.ok(log.some(e=>e[0]==="keydown"&&e[2]==="KeyZ"&&e[3]&&e[4]));
  assert.ok(log.some(e=>e[0]==="wheel"));
  console.log("PASS",log.length,"trusted Chromium events");
  content.debugger.detach();
  window.destroy();
}
run().then(()=>app.quit()).catch(e=>{console.error(e);app.exit(1);});
