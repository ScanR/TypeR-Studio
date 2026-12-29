// Called once by migrate.cjs with an isolated COPY of the old data stores.
// No page from the site is loaded. No login, cookie or browser permission
// database is opened. Do not start Electron with the user's live profile.
"use strict";
const path=require("node:path"),fs=require("node:fs"),crypto=require("node:crypto");
const {app,protocol,session,BrowserWindow}=require("electron");
const stage=process.env.TYPER_TRANSFER_STAGE;
const copy=path.join(stage,"copy");
if(!path.isAbsolute(stage)||!fs.existsSync(path.join(stage,"export.lock")))throw Error("Expected migration staging directory");
app.setPath("userData",copy);
app.setPath("sessionData",copy);
app.commandLine.appendSwitch("disable-background-networking");
app.disableHardwareAcceleration();
app.dock?.hide();
protocol.registerSchemesAsPrivileged([{scheme:"typer",privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true}}]);

async function exportData(){
  const local=[];
  for(const name of Object.keys(localStorage)){
    if(name!=="typer-lang"&&!name.startsWith("typer.web.")&&!name.startsWith("typer.studio."))continue;
    if(/^typer\.studio\.(latestRelease|behindLater)$/.test(name))continue;
    if(/(apikey|password|token|secret|credential)/i.test(name))continue;
    let value=localStorage.getItem(name);
    if(name==="typer.web.generative"){
      // Device credentials are deliberately not transferable.
      try{const fields=JSON.parse(value);delete fields.keys;value=JSON.stringify(fields);}catch{continue;}
    }
    local.push([name,value]);
  }
  const encoder=new TextEncoder();
  const part=async data=>{
    const response=await fetch("/part",{method:"POST",body:data});
    if(!response.ok)throw Error("Staging write failed");
    return response.json();
  };
  const binary=async data=>{
    const parts=[];
    const step=8*1024*1024;
    for(let i=0;i<data.size;i+=step)parts.push(await part(data.slice(i,i+step)));
    return parts;
  };
  // Encode a structured clone, including shared history objects and cycles.
  const store=async obj=>{
    const seen=new Map(),table=[];
    async function add(value){
      if(value===null||typeof value==="string"||typeof value==="boolean"||
        (typeof value==="number"&&Number.isFinite(value)&&!Object.is(value,-0)))return value;
      if(seen.has(value))return {i:seen.get(value)};
      const i=table.length;table.push(null);seen.set(value,i);
      if(value===undefined)table[i]=["undefined"];
      else if(typeof value==="number")table[i]=["number",Object.is(value,-0)?"-0":String(value)];
      else if(typeof value==="bigint")table[i]=["bigint",String(value)];
      else if(value instanceof Date)table[i]=["date",value.getTime()];
      else if(value instanceof RegExp)table[i]=["regexp",value.source,value.flags];
      else if(value instanceof FileSystemHandle)table[i]=["detached"];
      else if(value instanceof Blob)table[i]=["blob",await binary(value),value.type,value.name,value.lastModified];
      else if(value instanceof ArrayBuffer)table[i]=["buffer",await binary(new Blob([value]))];
      else if(ArrayBuffer.isView(value))table[i]=["view",value.constructor.name,await add(value.buffer),value.byteOffset,value.byteLength];
      else if(value instanceof ImageData)table[i]=["pixels",await add(value.data),value.width,value.height];
      else if(value instanceof Map){
        const entries=[];for(const [k,v]of value)entries.push([await add(k),await add(v)]);
        table[i]=["map",entries];
      }else if(value instanceof Set){
        const values=[];for(const v of value)values.push(await add(v));
        table[i]=["set",values];
      }else{
        const entries=[];
        for(const [k,v]of Object.entries(value))entries.push([k,await add(v)]);
        table[i]=Array.isArray(value)?["array",entries,value.length]:["object",entries];
      }
      return {i};
    }
    const root=await add(obj);
    return binary(new Blob([encoder.encode(JSON.stringify({root,table}))]));
  };
  const read=req=>new Promise((resolve,reject)=>{
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  const list=new Set((await indexedDB.databases()).map(row=>row.name));
  const rows=[];
  const schema={
    "typer-web":["fonts","files"],
    "typer-web-library":["brushes","files","materials","pictures"],
    "typer-web-documents":["pixels","packages","documents"]
  };
  for(const [name,stores]of Object.entries(schema)){
    if(!list.has(name))continue;
    const db=await read(indexedDB.open(name));
    try{
      for(const storeName of stores){
        if(!db.objectStoreNames.contains(storeName))continue;
        const dbStore=()=>db.transaction(storeName).objectStore(storeName);
        for(const key of await read(dbStore().getAllKeys())){
          const row=await read(dbStore().get(key));
          if(storeName==="documents"){
            // A Chromium handle has no authority in the new application.
            // Preserve the work and require Save As to attach it to a file.
            row.handle=null;row.stamp=null;row.savedId=null;
          }
          rows.push([name,storeName,await store(row)]);
        }
      }
    }finally{db.close();}
  }
  return {version:1,rows,local:await store(local),settings:local.length};
}
app.whenReady().then(async()=>{
  session.defaultSession.webRequest.onBeforeRequest((info,done)=>done({cancel:!info.url.startsWith("typer://app/")}));
  let count=0;
  protocol.handle("typer",async req=>{
    if(req.url==="typer://app/web/")return new Response("<!doctype html><title>TypeR</title>",{headers:{"Content-Type":"text/html","Content-Security-Policy":"default-src 'none'; connect-src 'self'"}});
    if(req.url!=="typer://app/part"||req.method!=="POST")return new Response(null,{status:403});
    const bytes=Buffer.from(await req.arrayBuffer());
    if(bytes.length>8*1024*1024)throw Error("Oversized chunk");
    const id=++count;
    await fs.promises.writeFile(path.join(stage,id+".bin"),bytes,{flag:"wx",mode:0o600});
    return Response.json([id,bytes.length,crypto.createHash("sha256").update(bytes).digest("hex")]);
  });
  const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  await win.loadURL("typer://app/web/");
  const result=await win.webContents.executeJavaScript("("+exportData+")()");
  if(!result.rows.length&&!result.settings)throw Error("No TypeR data in this copy. Check the source profile.");
  fs.writeFileSync(path.join(stage,"manifest.json"),JSON.stringify(result),{flag:"wx",mode:0o600});
  win.destroy();app.exit(0);
}).catch(error=>{console.error(error.message);app.exit(1);});
