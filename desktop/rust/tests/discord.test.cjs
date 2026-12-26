"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const net=require("node:net");
const fs=require("node:fs");
const path=require("node:path");
const {once}=require("node:events");
const {launch,wait}=require("./driver.cjs");
function frame(op,data){
  const payload=Buffer.from(JSON.stringify(data));
  const header=Buffer.alloc(8);
  header.writeUInt32LE(op);header.writeUInt32LE(payload.length,4);
  return Buffer.concat([header,payload]);
}
test("Discord via a private socket, fragmented frames, ping, cancellation",{skip:process.platform==="win32"},async t=>{
  const profile=fs.mkdtempSync("/tmp/typer-presence-");
  const folder=path.join(profile,"Discord");
  fs.mkdirSync(folder);
  const seen=[];
  let closed=false;
  const server=net.createServer(client=>{
    let pending=Buffer.alloc(0);
    client.on("close",()=>{closed=true;});
    client.on("data",chunk=>{
      pending=Buffer.concat([pending,chunk]);
      while(pending.length>=8 && pending.readUInt32LE(4)+8<=pending.length){
        const op=pending.readUInt32LE(0),end=pending.readUInt32LE(4)+8;
        const data=JSON.parse(pending.subarray(8,end));
        pending=pending.subarray(end);
        seen.push({op,data});
        if(op===0){
          const ready=frame(1,{evt:"READY",data:{}});
          client.write(ready.subarray(0,5));
          setTimeout(()=>client.write(Buffer.concat([ready.subarray(5),frame(3,{echo:"test"})])),35);
        }
      }
    });
  });
  const until=async fn=>{for(let i=0;i<150&&!fn();i++)await wait(50);assert.ok(fn());};
  server.listen(path.join(folder,"discord-ipc-0"));
  await once(server,"listening");
  let page;
  t.after(async()=>{try{await page?.close();}finally{server.close();fs.rmSync(profile,{recursive:true,force:true});}});
  page=await launch({profile,env:{TYPER_TEST_DISCORD:"1"}});
  assert.equal(await page.evaluate(()=>TypeRDesktop.discord.available()),true);
  await until(()=>seen.length>=3);
  assert.deepEqual(seen[0],{op:0,data:{client_id:"123",v:1}});
  assert.equal(seen.find(e=>e.op===4).data.echo,"test");
  assert.equal(seen.find(e=>e.op===1).data.cmd,"SET_ACTIVITY");
  await page.evaluate(()=>{TypeRDesktop.discord.set({details:"chapter  1",state:"Working"});TypeRDesktop.discord.set({details:"chapter  2",state:"Text"});});
  await until(()=>seen.filter(e=>e.op===1).length===2);
  assert.equal(seen.filter(e=>e.op===1).at(-1).data.args.activity.details,"chapter 2");
  await page.evaluate(()=>TypeRDesktop.discord.set(null));
  await until(()=>closed);
});
