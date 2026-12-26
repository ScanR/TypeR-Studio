"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const http=require("node:http");
const {once}=require("node:events");
const {launch,workspace}=require("./driver.cjs");
const protocol=require("../../src/gemini-protocol");
const framed=body=>{
  const data="\n"+JSON.stringify(body)+"\n";
  return ")]}'\n\n"+data.length+data;
};
const candidate=["rc"];
candidate[12]=[{"8":[[[[null,null,null,[null,null,"alt","https://lh3.googleusercontent.com/gg-dl/image=s512-rj"]],["image"]]]]}];
const reply=framed([["wrb.fr",null,JSON.stringify([null,null,null,null,[candidate]])]]);
const quota=framed([["wrb.fr",protocol.RPC.usage,JSON.stringify([null,[[7,null,1,null,null,null,10],[14,null,2,null,null,null,50]]])]]);
function fixture(provider,replies){
  // Fresh, unrelated data stores share a test origin. A shared cookie,
  // editor objects in a login window, or sign-outs leaking across accounts
  // would all fail the connection or usage checks below.
  const key=localStorage.getItem("test-provider");
  if (key && key!==provider || window.TypeRDesktop || window.showSaveFilePicker?.name==="typerSave")return;
  localStorage.setItem("test-provider",provider);
  const png=new Uint8Array(33);
  png.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,64,0,0,0,64,8,6]);
  const json=body=>new Response(JSON.stringify(body));
  if (provider==="firefly") window.adobeIMS={
    isSignedInUser:()=>true,getAccessToken:()=>({token:"fixture",expire:Date.now()+600000})
  };
  if (provider==="gemini")window.WIZ_global_data={SNlM0e:"fixture",TuX5cc:"fr"};
  window.fetch=async(url,options)=>{
    if(url.includes("credits/balance"))return json({total:{quota:{total:22,available:11}}});
    if(url.includes("storage/image"))return json({images:[{id:"fixture-image"}]});
    if(url.endsWith("generate-fill")){
      const body=JSON.parse(options.body);
      if(body.prompt==="slow")await new Promise(r=>setTimeout(r,1500));
      return json({outputs:[{image:{presignedUrl:"https://result.s3.us-west-2.amazonaws.com/image.png"}}]});
    }
    if(url.startsWith("https://result.s3.")||url.startsWith("https://lh3.googleusercontent.com/"))return new Response(png);
    if(url.startsWith("https://content-push."))return new Response("file");
    if(url.includes("batchexecute"))return new Response(replies.quota);
    if(url.includes("StreamGenerate"))return new Response(replies.reply);
    throw Error("Unexpected request");
  };
}
test("Two isolated account views with local Adobe and Gemini responses",{timeout:55000},async t=>{
  const work=workspace(),hits=[];
  const server=http.createServer((req,res)=>{
    const provider=req.url.slice(1);
    hits.push(provider);
    res.writeHead(200,{"content-type":"text/html","cache-control":"no-store","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'"});
    res.end("<!doctype html><meta charset=utf-8><script>("+fixture+")("+JSON.stringify(provider)+","+JSON.stringify({reply,quota})+")</script>");
  });
  let page;
  t.after(async()=>{try{await page?.close();}finally{server.closeAllConnections();server.close();work.remove();}});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const env={TYPER_TEST_ACCOUNT_PORT:String(server.address().port)};
  page=await launch({...work,env});
  const api=(provider,action)=>page.evaluate(([provider,action])=>TypeRDesktop[provider][action](),[provider,action],10000);
  for(const name of ["firefly","gemini"]){
    assert.deepEqual(await api(name,"status"),{connected:false,connecting:false});
    assert.deepEqual(await api(name,name==="firefly"?"credits":"usage"),{status:"signedout"});
  }
  assert.deepEqual(hits,[]);
  for(const name of ["firefly","gemini"]){
    assert.equal((await api(name,"connect")).connected,true);
    const balance=await api(name,name==="firefly"?"credits":"usage");
    assert.equal(balance.status,"ready");
    assert.equal(name==="gemini"?balance.hours.remaining:balance.remaining,name==="gemini"?7:11);
    const png=await page.evaluate(async name=>{
      const image=new Uint8Array(33);
      image.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,64,0,0,0,64,8,6]);
      const request={image,mask:image,prompt:"edit",model:name==="firefly"?"firefly-fill":"nano-banana"};
      const api=TypeRDesktop[name];
      const result=await api.generate(name+"-1",request);
      if(!result.ok)throw Error(JSON.stringify(result));
      if(name==="firefly"){
        const first=api.generate("firefly-2",{...request,prompt:"slow"});
        if((await api.generate("firefly-2",request)).kind!=="busy")throw Error("Duplicate accepted");
        api.cancel("firefly-2");
        if((await first).kind!=="cancelled")throw Error("Cancel failed");
      }
      return result.value.length;
    },name,10000);
    assert.equal(png,33);
  }
  assert.deepEqual(await api("firefly","disconnect"),{connected:false,connecting:false});
  assert.equal((await api("gemini","status")).connected,true);
  await page.close({flush:true});
  page=await launch({...work,env});
  await api("gemini","status");
  await page.waitForFunction(async()=> (await TypeRDesktop.gemini.status()).connected);
  assert.equal((await api("firefly","status")).connected,false);
  assert.equal((await api("gemini","disconnect")).connected,false);
  assert.deepEqual(hits.filter(h=>/^(gemini|firefly)$/.test(h)),["firefly","gemini","gemini"]);
});
