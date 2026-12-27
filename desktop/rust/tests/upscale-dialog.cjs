"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict");
const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
module.exports=async function testDialog(page,work,t){
  const input=path.join(work.dir,"book"),dest=path.join(work.dir,"upscaled");
  fs.mkdirSync(input);fs.mkdirSync(dest);
  const names=["001.png","002.png"];
  for(let i=0;i<names.length;i++){
    const png=new PNG({width:29,height:401});
    for(let k=0;k<png.data.length;k+=4){
      const v=i?213:158;
      png.data.set([v,i?51:v,i?42:v,i&&k<29*420?0:255],k);
    }
    fs.writeFileSync(path.join(input,names[i]),PNG.sync.write(png));
  }
  await page.evaluate(()=>{
    const runtime=TypeRDesktop,api=runtime.upscale;
    const queued=[],jobs=[];
    window.__upscaleTest={queued,jobs};
    const original=runtime.openSource;
    runtime.openSource=async arg=>{
      const file=await original(arg);queued.push({name:file.name,deferred:!!file.metadataOnly});return file;
    };
    const create=runtime.createUpscaleWorker;
    runtime.createUpscaleWorker=()=>{
      const worker=create(),post=worker.postMessage.bind(worker);
      worker.postMessage=(data,transfer)=>{
        if(data.frame||data.file)jobs.push({raw:data.frame?.pixels?.byteLength||0,scan:!!data.scan,output:!!data.rawOutput});
        return post(data,transfer);
      };
      return worker;
    };
    TypeRUpscale(k=>k,"");
  });
  const click=label=>page.evaluate(label=>{
    const button=[...document.querySelectorAll(".upscale button")].find(b=>b.textContent===label&&!b.hidden);
    if(!button||button.disabled||button.closest("[inert]"))throw Error("Not ready "+label);
    button.click();
  },label);
  const idle=()=>page.waitForFunction(()=>document.querySelector(".upscale footer .btn--main")?.hidden===false,null,{timeout:80000});
  const pages=()=>page.evaluate(()=>Array.from(document.querySelectorAll(".upscale .up-page"),r=>[r.firstChild.textContent,r.children[2].title]));
  await idle();
  await page.pick(input);
  await click("Open Folder…");await idle();
  assert.deepEqual(await pages(),[[names[0],"MangaJaNai 1200p"],[names[1],"IllustrationJaNai"]]);
  await click("Upscale");await idle();
  assert.deepEqual(await pages(),[["001.png","✓ 001 ×2.png"],["002.png","✓ 002 ×2.png"]]);
  const sub=path.join(input,"Upscale");
  function check(dir,scale){
    const checked=[];
    for(const name of names){
      const target=path.join(dir,name.slice(0,-4)+" ×"+scale+".png");
      const bytes=fs.readFileSync(target);
      const pic=PNG.sync.read(bytes);
      assert.equal(pic.width,Math.round(29*scale));
      assert.equal(pic.height,Math.round(401*scale));
      const [r,g,b,a]=pic.data.slice(-4);
      assert.equal(a,255);
      if(name===names[0]){
        assert.ok(r===g&&g===b);
      }else{
        assert.ok(r>g+60&&r>b+60);
        assert.equal(pic.data[3],0);
      }
      checked.push([name,pic.width,pic.height,bytes.length]);
    }
    return checked;
  }
  const results=check(sub,2);
  await page.pick(dest);
  await click("Choose a folder…");await idle();
  await page.evaluate(()=>{
    const select=document.querySelector(".upscale .up-row label select");
    select.value="1.5";select.dispatchEvent(new Event("change"));
  });
  await click("Upscale");await idle();
  assert.deepEqual(await pages(),[["001.png","✓ 001 ×1.5.png"],["002.png","✓ 002 ×1.5.png"]]);
  results.push(...check(dest,1.5));
  const {queued,jobs}=await page.evaluate(()=>window.__upscaleTest);
  assert.deepEqual(queued,names.map(name=>({name,deferred:true})));
  assert.equal(jobs.length,6);
  assert.equal(jobs.filter(j=>j.scan).length,2);
  assert.equal(jobs.filter(j=>j.output).length,4);
  assert.ok(jobs.every(j=>j.raw===29*401*4));
  await click("Close");
  t.diagnostic(JSON.stringify(results));
};
