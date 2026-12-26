"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs");
const {spawnSync}=require("node:child_process");
const {workspace,launch,wait}=require("./driver.cjs");
test("Photoshop exchange and second launch",async t=>{
  const work=workspace(), folder=path.join(work.profile,"Exchange");
  const save=(file,data)=>fs.writeFileSync(file,JSON.stringify(data));
  fs.mkdirSync(folder,{recursive:true});
  const targets=["2025","2026"].map(year=>({path:path.join(work.dir,"Adobe Photoshop "+year+".app"),name:"Adobe Photoshop "+year,version:year}));
  const env={TYPER_TEST_PHOTOSHOP:JSON.stringify(targets)};
  const page=await launch({...work,env});
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  const file=path.join(work.dir,"chapitre.psd"), psd=fs.realpathSync(work.dir)+path.sep+"chapitre.psd";
  const send=(...args)=>{
    const result=spawnSync(page.child.spawnfile,args,{env:{...process.env,TYPER_USER_DATA:work.profile,TYPER_RUST_AUTOMATION:"{}"},timeout:6000});
    assert.equal(result.status,0,result.stderr?.toString());
  };
  await t.test("UXP settings, backup recovery, path and format filtering",async()=>{
    const root=path.join(work.profile,"UXP");fs.mkdirSync(root);
    fs.writeFileSync(path.join(root,"storage"),"{");
    save(path.join(root,"storage.bak"),{foo:"test"});
    save(path.join(root,"storage_profiles"),{id:"A"});
    for(const name of ["storage_profile_A","unrelated","storage_profile_.a","storage_profile_Ab.xml"])save(path.join(root,name),{test:true});
    const result=await page.evaluate(()=>TypeRDesktop.findPhotoshopSettings());
    assert.equal(result.kind,"uxp");
    assert.deepEqual(Object.keys(result.files).sort(),["storage","storage_profile_A","storage_profiles"]);
    assert.equal(JSON.parse(result.files.storage).foo,"test");
    assert.equal(fs.readFileSync(path.join(root,"storage"),"utf8"),"{");
  });
  await t.test("multiple versions, file path restricted to known PSDs and PSBs",async()=>{
    const list=await page.evaluate(()=>TypeRDesktop.photoshop.list());
    assert.deepEqual(list.map(t=>t.name),targets.map(t=>t.name).reverse());
    const bad=await page.evaluate(id=>TypeRDesktop.photoshop.open(id,["/etc/hosts","/tmp/not-open.psd"]),list[0].id);
    assert.equal(bad.ok,false);
    await page.pick(file);
    await page.evaluate(async()=>{
      const doc=TypeRPhotoshop.ops.newDocument({name:"chapitre.psd",width:240,height:384,resolution:72,background:"#ffffff"});
      const handle=await showSaveFilePicker();
      const writer=await handle.createWritable();
      await writer.write(await TypeRPSD.write(doc,handle.name));await writer.close();
    });
    const stillBad=await page.evaluate(([id,p])=>TypeRDesktop.photoshop.open(id,[p]),[list[0].id,psd]);
    assert.equal(stillBad.ok,false);
  });
  await t.test("second process hands the real file to the first",async()=>{
    send(file);
    await page.waitForFunction(()=>TypeRPhotoshop.app.doc?.handle?.name==="chapitre.psd");
    assert.equal(await page.evaluate(()=>TypeRPhotoshop.app.docs.length),2);
  });
  await t.test("open document in chosen target, normalize script, avoid stale reload",async()=>{
    const result=await page.evaluate(async()=>{
      const api=TypeRDesktop.photoshop,handle=TypeRPhotoshop.app.doc.handle;
      const token=await api.whereStart(handle.name,false);
      await handle.queryPermission({mode:"read"});
      const path=await api.whereEnd(token);
      const target=(await api.list())[0].id;
      const one=await api.open(target,[path,path],{name:"Text",text:"A\r\nB"});
      const two=await api.open(target,[path]);
      return [path,one,two];
    });
    assert.equal(result[0],psd);assert.equal(result[1].ok,true);assert.equal(result[2].ok,true);
    const script=JSON.parse(fs.readFileSync(path.join(folder,"script.json")));
    assert.equal(script.text,"A\nB");assert.deepEqual(script.files,[psd]);
    assert.equal(page.events.filter(e=>e.event==="photoshop-reload").length,1);
    assert.equal(page.events.filter(e=>e.event==="photoshop-open").length,2);
  });
  await t.test("unsaved changes in Photoshop need explicit replacement",async()=>{
    save(path.join(folder,"unsaved.json"),["chapitre.psd"]);
    const times=new Date(Date.now()+5000);
    fs.utimesSync(file,times,times);
    const [refused,replaced]=await page.evaluate(async path=>{
      const api=TypeRDesktop.photoshop;
      const target=(await api.list())[0].id;
      return [await api.open(target,[path]),await api.open(target,[path],null,true)];
    },psd);
    assert.deepEqual(refused.unsaved,["chapitre.psd"]);assert.equal(refused.ok,false);
    assert.equal(replaced.ok,true);
    assert.deepEqual(page.events.filter(e=>e.event==="photoshop-reload").map(e=>e.data.replace),[false,false,true]);
  });
  await t.test("single-use link imports only a recent request, with no paths in URL",async()=>{
    const request=path.join(folder,"open.json");
    const other=path.join(work.dir,"next.psd");
    fs.copyFileSync(file,other);
    const write=sent=>save(request,{from:"TypeR",version:1,sent,files:[other,"/etc/hosts"],script:{name:"From Photoshop",text:"One\r\nTwo"}});
    write(Date.now()-600000);send("typer-studio://open");
    for(let i=0;i<100 && fs.existsSync(request);i++)await wait(30);
    assert.ok(!fs.existsSync(request));assert.equal(await page.evaluate(()=>TypeRPhotoshop.app.docs.length),2);
    write(Date.now());send("typer-studio://open");
    await page.waitForFunction(()=>TypeRPhotoshop.app.doc?.name==="next.psd");
    await page.waitForFunction(()=>{
      const data=JSON.parse(TypeRKit.read(TypeRKit.activeStoragePath())||"{}");
      return data.tabs?.some(tab=>tab.text==="One\nTwo"&&tab.id===data.currentTabId);
    });
    assert.ok(!fs.existsSync(request));assert.equal(await page.evaluate(()=>TypeRPhotoshop.app.docs.length),3);
    assert.deepEqual(page.problems,[]);
  });
});
