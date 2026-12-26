// An isolated migration page, before the editor has started. Restrict
// destinations to the same databases and key paths as the shared editor.
"use strict";
(async()=>{
  const send=message=>window.ipc.postMessage(JSON.stringify(message));
  const created=[],settings=[],dbs=new Map();
  const schema={
    "typer-web": [2,{fonts:"ps",files:"path"}],
    "typer-web-library":[1,{brushes:"id",files:"id",materials:"id",pictures:"id"}],
    "typer-web-documents":[2,{documents:"uid",pixels:"key",packages:"key"}],
  };
  const get=async name=>{
    const response=await fetch(name,{cache:"no-store"});
    if(!response.ok)throw Error("ReadFailed");
    return response;
  };
  const binary=async(parts,type="")=>{
    const result=[];
    for(const [id,length,hash]of parts){
      if(!Number.isSafeInteger(id)||id<=0)throw Error("InvalidPart");
      const data=await (await get(id+".bin")).arrayBuffer();
      const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",data));
      const hex=Array.from(digest,x=>x.toString(16).padStart(2,"0")).join("");
      if(data.byteLength!==length||hash!==hex)throw Error("CorruptPart");
      result.push(data);
    }
    return new Blob(result,{type});
  };
  const decode=async parts=>{
    const {root,table}=JSON.parse(await (await binary(parts)).text());
    const cache=new Map();
    const ref=async object=>{
      if(!object||typeof object!=="object")return object;
      const i=object.i;
      if(cache.has(i))return cache.get(i);
      if(!Number.isSafeInteger(i)||i<0||i>=table.length)throw Error("BadReference");
      const [tag,a,b,c,d]=table[i];
      let obj;
      switch(tag){
        case "undefined":return undefined;
        case "number":return Number(a);
        case "bigint":return BigInt(a);
        case "detached":return null;
        case "date":obj=new Date(a);break;
        case "regexp":obj=new RegExp(a,b);break;
        case "buffer":obj=await (await binary(a)).arrayBuffer();break;
        case "blob":{
          const blob=await binary(a,b);
          obj=c==null?blob:new File([blob],c,{type:b,lastModified:d});
          break;
        }
        case "view":{
          if(a==="DataView"){obj=new DataView(await ref(b),c,d);break;}
          if(!/^(?:Uint(?:8|8Clamped|16|32)|Int(?:8|16|32)|Float(?:16|32|64)|BigU?Int64|BigUint64)Array$/.test(a))throw Error("UnknownArray");
          const Type=window[a];
          obj=new Type(await ref(b),c,d/Type.BYTES_PER_ELEMENT);
          break;
        }
        case "pixels":obj=new ImageData(await ref(a),b,c);break;
        case "set":{
          obj=new Set();cache.set(i,obj);
          for(const value of a)obj.add(await ref(value));
          break;
        }
        case "map":{
          obj=new Map();cache.set(i,obj);
          for(const [k,v]of a)obj.set(await ref(k),await ref(v));
          break;
        }
        case "object":
        case "array":{
          obj=tag==="array"?new Array(b):{};
          cache.set(i,obj);
          for(const [k,v]of a)Object.defineProperty(obj,k,{value:await ref(v),writable:true,configurable:true,enumerable:true});
          break;
        }
        default:throw Error("UnknownValue");
      }
      cache.set(i,obj);
      return obj;
    };
    return ref(root);
  };
  const request=req=>new Promise((resolve,reject)=>{
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(Error("Busy"));
  });
  const create=async name=>{
    if(dbs.has(name))return dbs.get(name);
    if(!Object.hasOwn(schema,name))throw Error("UnknownDatabase");
    const [version,stores]=schema[name];
    const open=indexedDB.open(name,version);
    let fresh=false;
    open.onupgradeneeded=event=>{
      if(event.oldVersion!==0){open.transaction.abort();return;}
      fresh=true;
      for(const [store,keyPath]of Object.entries(stores)){
        const dest=open.result.createObjectStore(store,{keyPath});
        if(store==="documents")dest.createIndex("package","package");
      }
    };
    const db=await request(open);
    if(!fresh){db.close();throw Error("NotEmpty");}
    dbs.set(name,db);created.push(name);
    return db;
  };
  const close=()=>{for(const db of dbs.values())db.close();};
  let step="Preflight";
  try{
    if(localStorage.length!==0)throw Error("NotEmpty");
    if(indexedDB.databases&&(await indexedDB.databases()).some(db=>db.name?.startsWith("typer-")))throw Error("NotEmpty");
    const manifest=await (await get("manifest.json")).json();
    if(manifest.version!==1)throw Error("UnsupportedVersion");
    const local=await decode(manifest.local);
    step="Reading";
    for(const [name,store,parts]of manifest.rows){
      const db=await create(name);
      const record=await decode(parts);
      if(store==="documents"){record.handle=null;record.savedId=null;}
      await new Promise((resolve,reject)=>{
        const tx=db.transaction(store,"readwrite");
        tx.oncomplete=resolve;
        tx.onabort=tx.onerror=()=>reject(tx.error||Error("WriteFailed"));
        tx.objectStore(store).add(record);
      });
    }
    step="Settings";
    for(const [key,value]of local){
      if(!/^(?:typer-lang$|typer\.(?:web|studio)\.)/.test(key)||typeof value!=="string")throw Error("UnknownSetting");
      localStorage.setItem(key,value);settings.push(key);
    }
    close();
    send({ok:true,rows:manifest.rows.length,settings:settings.length});
  }catch(error){
    close();
    try{
      for(const key of settings)localStorage.removeItem(key);
      for(const name of created)await request(indexedDB.deleteDatabase(name));
    }catch{step="Rollback";}
    const code=error?.message==="NotEmpty"?"NotEmpty":error?.name||"Failed";
    send({ok:false,step,code});
  }
})();
