"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const fs=require("node:fs");
const path=require("node:path");
const http=require("node:http");
const {once}=require("node:events");
const {REPO,describe}=require("../../scripts/site-files");
const {workspace,launch}=require("./driver.cjs");
const hash=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
const check=page=>page.evaluate(()=>TypeRDesktop.checkForUpdates());
test("signed, incremental offline releases",async t=>{
  const work=workspace();
  const {publicKey,privateKey}=crypto.generateKeyPairSync("ed25519");
  const {files}=describe();
  const css="web/app.css", html="web/index.html";
  const changed=new Map([[css,Buffer.concat([fs.readFileSync(path.join(REPO,css)),Buffer.from("\n/* test update */")])]]);
  let stamp=Date.now()+60000;
  function publish(extra={},wrongHash=false) {
    const out=structuredClone(files);
    for(const [name,data] of changed) out[name]={size:data.length,sha256:wrongHash?"0".repeat(64):hash(data)};
    const id=hash(JSON.stringify(out)).slice(0,16);
    const payload=JSON.stringify({id,builtAt:++stamp,minShell:"0.1.0",files:out,...extra});
    return {payload,signature:crypto.sign(null,Buffer.from(payload),privateKey).toString("base64")};
  }
  let manifest=publish();
  const requests=[];
  const server=http.createServer((req,res)=>{
    const name=decodeURIComponent(new URL(req.url,"http://localhost").pathname.slice(1));
    requests.push(name);
    if(name==="web/desktop-update.json") return res.end(JSON.stringify(manifest));
    if(!changed.has(name)){res.writeHead(404);res.end();return;}
    res.end(changed.get(name));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  let page;
  t.after(async()=>{try{await page?.close();}finally{server.closeAllConnections();server.close();work.remove();}});
  const env={TYPER_UPDATE_SITE:"http://127.0.0.1:"+server.address().port,TYPER_TEST_PUBLIC_KEY:publicKey.export({type:"spki",format:"pem"})};
  const boot=until=>launch({...work,env,until});
  const hasMark=()=>page.evaluate(async()=>(await (await fetch("app.css")).text()).includes("/* test update */"));
  page=await boot();
  await t.test("original bytes, range and update preferences",async()=>{
    assert.equal(await hasMark(),false);
    const range=await page.evaluate(async()=>{
      const reply=await fetch("app.js",{headers:{Range:"bytes=17000-17499"}});
      return [reply.status,Array.from(new Uint8Array(await reply.arrayBuffer()))];
    });
    assert.equal(range[0],206);
    assert.deepEqual(Buffer.from(range[1]),fs.readFileSync(path.join(REPO,"web/app.js")).subarray(17000,17500));
    assert.deepEqual(await page.evaluate(async()=>[await TypeRDesktop.autoUpdates.get(),await TypeRDesktop.autoUpdates.set(false),await TypeRDesktop.autoUpdates.get()]),[true,false,false]);
  });
  await t.test("unsigned, corrupt, incompatible, invalid path, offline",async()=>{
    manifest.signature=Buffer.alloc(64,1).toString("base64");
    assert.equal(await check(page),"failed");
    changed.set("web/measure.js",Buffer.alloc(1000,1));
    manifest=publish({},true);
    assert.equal(await check(page),"failed");
    changed.delete("web/measure.js");
    manifest=publish({minShell:"99.1.1"});
    assert.equal(await check(page),"none");
    manifest=publish({id:"../../escape"});
    assert.equal(await check(page),"failed");
    manifest=publish({files:{...files,"web/../unsafe":files[css]}});
    assert.equal(await check(page),"failed");
    manifest=publish();
    const cache=changed.get(css);
    changed.delete(css);
    assert.equal(await check(page),"failed");
    changed.set(css,cache);
    assert.equal(await hasMark(),false);
  });
  await t.test("Check the session reader before fetching the rest of a newer site",async()=>{
    const session="web/session.js",index="web/desktop-update.json";
    const seen=async()=>{
      requests.length=0;
      const status=await check(page);
      return [status,requests.slice()];
    };
    const { [session]:omitted,...missing }=files;
    assert.ok(omitted);
    manifest=publish({files:missing});
    assert.deepEqual(await seen(),["none",[index]]);
    changed.set(session,Buffer.from("window.TypeRSession={};"));
    manifest=publish({},true);
    assert.deepEqual(await seen(),["failed",[index,session]]);
    manifest=publish();
    assert.deepEqual(await seen(),["none",[index,session]]);
    // The next check still validates the signature. A different manifest
    // carrying the same rejected reader need not download it a second time.
    changed.set(html,Buffer.from("<!doctype html><title>unusable</title>"));
    manifest=publish();
    assert.deepEqual(await seen(),["none",[index]]);
    manifest.signature=Buffer.alloc(64,2).toString("base64");
    assert.deepEqual(await seen(),["failed",[index]]);
    changed.delete(html);
    changed.delete(session);
    assert.equal(await hasMark(),false);
    assert.deepEqual(fs.readdirSync(path.join(work.profile,"content")).filter(n=>n.startsWith(".download-")),[]);
  });
  await t.test("valid retry, changed files only, no duplicate update",async()=>{
    manifest=publish();
    requests.length=0;
    assert.equal(await check(page),"ready");
    assert.deepEqual(requests,["web/desktop-update.json",css]);
    assert.equal(await hasMark(),false);
    assert.equal(await check(page),"none");
    const dir=path.join(work.profile,"content",JSON.parse(manifest.payload).id);
    assert.deepEqual(fs.readdirSync(dir).sort(),["manifest.json","web"]);
    assert.deepEqual(fs.readdirSync(path.join(dir,"web")),["app.css"]);
  });
  await t.test("activate only at launch, preserve settings",async()=>{
    await page.close();
    page=await boot();
    assert.equal(await hasMark(),true);
    assert.equal(await page.evaluate(()=>TypeRDesktop.autoUpdates.get()),false);
    assert.equal(await check(page),"none");
  });
  await t.test("A compatible replacement reader is validated and staged once",async()=>{
    const session="web/session.js",index="web/desktop-update.json";
    changed.set(session,Buffer.concat([fs.readFileSync(path.join(REPO,session)),Buffer.from("\n/* compatible */")]));
    manifest=publish();
    requests.length=0;
    assert.equal(await check(page),"ready");
    assert.deepEqual(requests,[index,session]);
    await page.close();
    page=await boot();
    assert.equal(await hasMark(),true);
    assert.ok(await page.evaluate(async()=>(await (await fetch("session.js")).text()).includes("/* compatible */")));
  });
  const language="web/strings/fr.js";
  const localized=()=>page.evaluate(async()=>Promise.all(["fr","ja"].map(async code=>{
    const bytes=await(await fetch("strings/"+code+".js",{cache:"no-store"})).arrayBuffer();
    const digest=await crypto.subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
  })));
  await t.test("A signed update replaces one locale and keeps the neighbouring translation",async()=>{
    const original=[files[language].sha256,files["web/strings/ja.js"].sha256];
    assert.deepEqual(await localized(),original);
    changed.set(language,Buffer.concat([fs.readFileSync(path.join(REPO,language)),Buffer.from("\n/* édition locale */\n")]));
    manifest=publish();
    requests.length=0;
    assert.equal(await check(page),"ready");
    assert.deepEqual(requests,["web/desktop-update.json",language]);
    assert.deepEqual(await localized(),original);
    await page.close();
    page=await boot();
    assert.deepEqual(await localized(),[hash(changed.get(language)),original[1]]);
  });
  await t.test("failed boot rolls back to confirmed revision and refuses repeat",async()=>{
    changed.set(html,Buffer.from("<!doctype html><title>broken boot</title>"));
    manifest=publish();
    requests.length=0;
    assert.equal(await check(page),"ready");
    assert.deepEqual(requests,["web/desktop-update.json",html]);
    await page.close();
    page=await boot("test-dom");
    assert.equal(await page.evaluate(()=>document.title),"broken boot");
    assert.ok(!page.events.find(row=>row.event==="alive"));
    await page.close();
    page=await boot();
    assert.equal(await hasMark(),true);
    assert.equal(await check(page),"none");
    assert.deepEqual(await localized(),[hash(changed.get(language)),files["web/strings/ja.js"].sha256]);
    assert.deepEqual(page.problems,[]);
  });
  const content=path.join(work.profile,"content");
  const state=()=>JSON.parse(fs.readFileSync(path.join(content,"state.json")));
  await t.test("Repair a confirmed update with a damaged boot script or missing reader, even offline at startup",async()=>{
    changed.delete(html);
    const script="web/desktop.js";
    const good=Buffer.concat([fs.readFileSync(path.join(REPO,script)),Buffer.from("\n/* revalidated */\n")]);
    changed.set(script,good);
    manifest=publish();
    const id=JSON.parse(manifest.payload).id,previous=state().id;
    const overlay=path.join(content,id);
    const ready=async()=>{
      await page.close();
      page=await boot();
      assert.equal(state().id,id);
      assert.equal(state().confirmed,true);
      assert.equal(await page.evaluate(async()=>(await(await fetch("desktop.js")).text()).includes("/* revalidated */")),true);
      assert.deepEqual(page.problems,[]);
      await page.close();
    };
    assert.equal(await check(page),"ready");
    await ready();
    for(const name of [script,"web/session.js"]){
      if(name===script){
        const bad=Buffer.from(good);
        bad[bad.length-3]^=1;
        fs.writeFileSync(path.join(overlay,name),bad);
      }else{
        fs.unlinkSync(path.join(overlay,name));
      }
      requests.length=0;
      page=await boot("test-dom");
      assert.equal(state().id,previous);
      assert.ok(!state().refused.includes(id));
      if(!page.events.some(e=>e.event==="ready"))await page.waitEvent("ready");
      assert.deepEqual(requests,[]);
      assert.equal(await hasMark(),true);
      assert.equal(await page.evaluate(async()=>(await(await fetch("desktop.js")).text()).includes("/* revalidated */")),false);
      assert.equal(await check(page),"ready");
      assert.deepEqual(requests,["web/desktop-update.json",script]);
      await ready();
    }
  });
  await t.test("The watchdog cannot loop on a previously confirmed page that stops booting",{
    skip:process.env.TYPER_LARGE_TESTS!=="1",timeout:60000
  },async()=>{
    page=await boot();
    const previous=state().id;
    changed.set(html,Buffer.from('<!doctype html><title>stalled launch</title><script>'+
      'if(!localStorage.getItem("stalled")){'+
      'TypeRDesktop.alive();TypeRDesktop.ready();}</script>'));
    manifest=publish();
    const id=JSON.parse(manifest.payload).id;
    assert.equal(await check(page),"ready");
    await page.close();
    page=await boot();
    assert.equal(state().id,id);
    assert.equal(state().confirmed,true);
    await page.close();
    page=await launch({...work,env,until:"test-dom",options:{storage:{stalled:"1"}}});
    assert.equal(await page.evaluate(()=>document.title),"stalled launch");
    assert.deepEqual(await page.stopped,[0,null]);
    assert.ok(!page.events.some(e=>e.event==="alive"));
    page.discardStore();
    assert.equal(state().id,previous);
    page=await boot();
    assert.ok(state().refused.includes(id));
    assert.equal(await hasMark(),true);
    assert.equal(await check(page),"none");
    assert.deepEqual(page.problems,[]);
  });
});
