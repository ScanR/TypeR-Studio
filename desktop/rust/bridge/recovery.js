// JS owns DOM canvases and the immutable object graph shared by undo steps.
// Rust owns the versioned page, content-addressed blocks and commit order.
// This format is independent of the platform webview's quota and cache.
desktop.recoveryV1=(()=>{
  const chunk=8*1024*1024,inline=65536;
  const encoder=new TextEncoder(),decoder=new TextDecoder("utf-8",{fatal:true});
  const opened=call("recovery/open").catch(error=>({error,records:[],lost:[]}));
  const request=async(op,args,bytes,scratch=false)=>{
    const {epoch,error}=await opened;
    if(error)throw error;
    const reply=call("recovery/"+op,{epoch,...args},bytes);
    // fetch has copied its body. Only release temporary canvas strips,
    // file chunks or encoded records. A typed array may still be in use.
    if(scratch)retirePixels(bytes);
    return reply;
  };
  const requireValid=valid=>{
    if(!valid)throw new DOMException("Invalid document recovery data","NotReadableError");
  };
  const sumParts=parts=>parts.reduce((n,[,size])=>n+size,0);
  // Bound in-flight memory independently of page height. Strip writes
  // settle before the page can be committed.
  async function blocks(size,get,{step=chunk,rgba=false,scratch=false,prior}={}){
    const refs=[];
    for(let i=0;i<size;){
      const promises=[];
      for(let j=0;j<3&&i<size;j++,i+=step){
        const at=i,length=Math.min(size-at,step);
        const upload=async()=>{
          const bytes=await get(at,length);
          requireValid(bytes.byteLength===length);
          const old=prior?.[at/step];
          if(old?.[1]===length&&await unchanged(bytes,old[0]))return old;
          return [await request("put",{rgba,length},bytes,scratch),length];
        };
        promises.push(upload());
      }
      const batch=await Promise.allSettled(promises);
      for(const row of batch){
        if(row.status!=="fulfilled")throw row.reason;
        refs.push(row.value);
      }
    }
    return refs;
  }
  async function fetchBlocks(refs,put){
    let offset=0;
    for(let i=0;i<refs.length;i+=2){
      const parts=await Promise.all(refs.slice(i,i+2).map(async([key,length])=>{
        const data=await request("read",{key});
        requireValid(data.length===length);
        return data;
      }));
      for(const data of parts){
        // The consumer may retire the transfer after copying its bytes.
        const length=data.byteLength;
        put(offset,data);
        offset+=length;
      }
    }
  }
  const bytesOf=value=>new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
  // Backing buffers can be edited through aliases, even with just one
  // view in the record. Check each block before skipping a transfer.
  async function unchanged(bytes,key){
    if(!globalThis.crypto?.subtle)return false;
    try{
      const hash=await crypto.subtle.digest("SHA-256",bytes);
      return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("")===key;
    }catch{return false;}
  }
  const external=(value,prior)=>blocks(value.length,(i,n)=>value.subarray(i,i+n),{prior});
  const readArray=async refs=>{
    const total=sumParts(refs);
    requireValid(Number.isSafeInteger(total)&&total>=0&&total<=0x7fffffff);
    if(refs.length===1){
      // A single reply already owns an independent allocation. It has no
      // other readers, even if a different page references the same block.
      const data=await request("read",{key:refs[0][0]});
      requireValid(data.length===total);
      return data.buffer.byteLength===total?data.buffer:data.slice().buffer;
    }
    const dst=new Uint8Array(total);
    await fetchBlocks(refs,(at,data)=>{dst.set(data,at);retirePixels(data);});
    return dst.buffer;
  };
  function view(name,buffer,offset,length){
    if(name==="DataView")return new DataView(buffer,offset,length);
    requireValid(/^(?:Uint(?:8|8Clamped|16|32)|Int(?:8|16|32)|Float(?:16|32|64)|BigInt64|BigUint64)Array$/.test(name));
    const Type=window[name];
    requireValid(Type&&length%Type.BYTES_PER_ELEMENT===0);
    return new Type(buffer,offset,length/Type.BYTES_PER_ELEMENT);
  }
  // Pixel IDs are local to the page. A different same-sized canvas
  // under a reused ID is a new image. Never hold an undo canvas alive.
  const originals=new WeakMap();
  async function savePixels(source,previous){
    if(ArrayBuffer.isView(source))return {type:source.constructor.name,refs:await external(bytesOf(source),previous?.refs)};
    const {width:w,height:h}=source;
    if(!w||!h)return {w,h,refs:[]};
    const row=w*4;
    requireValid(row<=chunk);
    const ctx=source.getContext("2d",{willReadFrequently:true});
    const rows=Math.floor(chunk/row);
    const refs=await blocks(h*row,(at,n)=>ctx.getImageData(0,at/row,w,n/row).data,
      {step:rows*row,rgba:true,scratch:true});
    // A CPU and a GPU surface can unpremultiply a semitransparent
    // pixel differently. Preserve the layer's original surface setting.
    return {w,h,refs,cpu:!!ctx.getContextAttributes?.().willReadFrequently,scan:cachedScans.has(source)};
  }
  async function loadPixels(row){
    const {type,refs,w,h,cpu,scan}=row;
    if(type){
      const buffer=await readArray(refs);
      return view(type,buffer,0,buffer.byteLength);
    }
    requireValid(Number.isSafeInteger(w)&&Number.isSafeInteger(h)&&w>=0&&h>=0&&sumParts(refs)===w*h*4);
    const canvas=scan&&TypeRPhotoshop.pixelCanvas?TypeRPhotoshop.pixelCanvas(w,h):TypeRPhotoshop.newCanvas(w,h);
    if(w&&h){
      if(scan)cachedScans.add(canvas);
      const ctx=canvas.getContext("2d",cpu?{willReadFrequently:true}:undefined);
      await fetchBlocks(refs,(at,b)=>{
        requireValid(b.length%(w*4)===0);
        const data=new Uint8ClampedArray(b.buffer,b.byteOffset,b.byteLength);
        ctx.putImageData(new ImageData(data,w,b.length/(4*w)),0,at/(w*4));
        retirePixels(b);
      });
    }
    originals.set(row,new WeakRef(canvas));
    return canvas;
  }

  // Flat reference table, with a binary tail for small typed arrays.
  // JSON.stringify on the actual document would duplicate undo states,
  // drop -0 / undefined, flatten file handles and lose object identity.
  function graph(root){
    const seen=new Map(),table=[],tail=[],assets=[];
    let size=0;
    function add(value){
      if(value===null||typeof value==="string"||typeof value==="boolean"||
        (typeof value==="number"&&Number.isFinite(value)&&!Object.is(value,-0)))return value;
      if(typeof value==="number")return ["n",Object.is(value,-0)?"-0":String(value)];
      if(typeof value==="bigint")return ["i",String(value)];
      if(typeof value!=="object")return ["u"];
      if(seen.has(value))return seen.get(value);
      const ref=[table.length];
      seen.set(value,ref);
      table.push(null);
      let row;
      if(value instanceof FileSystemHandle)row=["h",value.kind,value.name,value.key];
      else if(value instanceof Date)row=["d",add(value.getTime())];
      else if(value instanceof RegExp)row=["r",value.source,value.flags];
      else if(value instanceof Set)row=["s",Array.from(value,add)];
      else if(value instanceof Map)row=["m",Array.from(value,([k,v])=>[add(k),add(v)])];
      else if(ArrayBuffer.isView(value))row=["v",value.constructor.name,add(value.buffer),value.byteOffset,value.byteLength];
      else if(value instanceof ImageData)row=["p",add(value.data),value.width,value.height,
        {colorSpace:value.colorSpace,pixelFormat:value.pixelFormat}];
      else if(value instanceof ArrayBuffer&&value.byteLength<=inline){
        row=["b",size,value.byteLength];size+=value.byteLength;
        tail.push(new Uint8Array(value));
      }else if(value instanceof ArrayBuffer||value instanceof Blob){
        row=["e",assets.length];
        assets.push(value);
      }else{
        const array=Array.isArray(value);
        const keys=Object.keys(value);
        const dense=array&&keys.length===value.length&&(!keys.length||keys.at(-1)===String(value.length-1));
        row=dense?["a",value.map(add)]:["o",keys.map(key=>[key,add(value[key])]),array?value.length:null];
      }
      table[ref[0]]=row;
      return ref;
    }
    return {root:add(root),table,tail,size,assets};
  }
  // Group independent single-block assets within the same in-flight
  // limits as blocks() and fetchBlocks(). Give a larger file the whole
  // budget, and settle the group before a failed save can be retried.
  const oneWrite=item=>(item instanceof Blob?item.size:item.byteLength)<=chunk;
  const oneRead=item=>item.refs.length<=1;
  async function assetsOf(items,transfer,single,limit){
    const rows=[];
    for(let i=0;i<items.length;){
      let end=i;
      while(end<items.length&&end-i<limit&&single(items[end]))end++;
      if(end<=i+1){
        rows.push(await transfer(items[i++]));
      }else{
        const batch=await Promise.allSettled(items.slice(i,end).map(transfer));
        for(const row of batch){
          if(row.status!=="fulfilled")throw row.reason;
          rows.push(row.value);
        }
        i=end;
      }
    }
    return rows;
  }
  async function saveAsset(item){
    if(item instanceof ArrayBuffer)return {refs:await external(new Uint8Array(item))};
    const refs=await blocks(item.size,async(i,n)=>new Uint8Array(await item.slice(i,i+n).arrayBuffer()),{scratch:true});
    return {refs,mime:item.type,name:item.name,lastModified:item.lastModified};
  }
  async function loadAsset({refs,mime,name,lastModified}){
    if(mime===undefined)return readArray(refs);
    const parts=[];
    await fetchBlocks(refs,(_,p)=>parts.push(p));
    const asset=name===undefined?new Blob(parts,{type:mime}):new File(parts,name,{type:mime,lastModified});
    for(const part of parts)retirePixels(part);
    return asset;
  }
  function unpack({root,table},tail,assets){
    const cache=new Map();
    function read(input){
      if(!Array.isArray(input))return input;
      const [i,val]=input;
      if(i==="n")return Number(val);
      if(i==="u")return undefined;
      if(i==="i")return BigInt(val);
      if(cache.has(i))return cache.get(i);
      requireValid(Number.isSafeInteger(i)&&i>=0&&i<table.length);
      const [tag,a,b,c,d]=table[i];
      let value;
      switch(tag){
        case "s":value=new Set();cache.set(i,value);for(const v of a)value.add(read(v));break;
        case "m":value=new Map();cache.set(i,value);for(const [k,v]of a)value.set(read(k),read(v));break;
        case "a":value=[];cache.set(i,value);for(const v of a)value.push(read(v));break;
        case "o":{
          value=b===null?{}:new Array(b);cache.set(i,value);
          for(const [k,v] of a)Object.defineProperty(value,k,{value:read(v),enumerable:true,writable:true,configurable:true});
          break;
        }
        case "h":value=reviveHandle({kind:a,name:b,key:c});break;
        case "d":value=new Date(read(a));break;
        case "r":value=new RegExp(a,b);break;
        case "b":requireValid(a>=0&&b>=0&&a+b<=tail.length);value=tail.slice(a,a+b).buffer;break;
        case "v":value=view(a,read(b),c,d);break;
        case "p":{
          requireValid(Array.isArray(a)&&table[a[0]]?.[0]==="v");
          value=new ImageData(read(a),b,c,d);
          // WebKit exposes a new typed view of the same pixels. Use that
          // object wherever the original ImageData.data was referenced.
          cache.set(a[0],value.data);
          break;
        }
        case "e":requireValid(a>=0&&a<assets.length);value=assets[a];break;
        default:requireValid(false);
      }
      cache.set(i,value);
      return value;
    }
    for(let i=0;i<table.length;i++)if(table[i][0]==="p")read([i]);
    return read(root);
  }

  // A single, full-length view is still writable. Keep short-lived
  // private copies of large selections, and compare the entire backing
  // buffer before reusing the content-addressed blocks. Do not retain
  // live page data or mistake another view of it for a snapshot.
  function sameBuffer(a,b){
    if(a.byteLength!==b.byteLength)return false;
    const words=a.byteLength>>>2;
    const left=new Int32Array(a,0,words),right=new Int32Array(b,0,words);
    // Compare four whole words per branch, including arbitrary float bits.
    const end=words-words%4;
    for(let i=0;i<end;i+=4){
      if((left[i]^right[i])|(left[i+1]^right[i+1])|
          (left[i+2]^right[i+2])|(left[i+3]^right[i+3]))return false;
    }
    for(let i=end;i<words;i++)if(left[i]!==right[i])return false;
    if(a.byteLength%4){
      const x=new Uint8Array(a,words*4),y=new Uint8Array(b,words*4);
      for(let i=0;i<x.length;i++)if(x[i]!==y[i])return false;
    }
    return true;
  }
  // Package files use immutable bundle identities shared across pages.
  const packages=new WeakMap();
  function trackPackage(keep,files,data){
    if(keep.files===files)return;
    if(keep.files){
      const entry=packages.get(keep.files);
      if(entry&&--entry.users===0)packages.delete(keep.files);
    }
    keep.files=files;
    if(!files)return;
    const entry=packages.get(files);
    if(entry)entry.users++;
    else packages.set(files,{data,users:1});
  }
  const packAsset=async item=>{
    const g=graph(item);
    const assets=await assetsOf(g.assets,saveAsset,oneWrite,3);
    const graphBytes=encoder.encode(JSON.stringify({root:g.root,table:g.table,assets}));
    const bytes=new Uint8Array(4+graphBytes.length+g.size);
    new DataView(bytes.buffer).setUint32(0,graphBytes.length,true);
    bytes.set(graphBytes,4);
    let at=4+graphBytes.length;
    for(const tail of g.tail){bytes.set(tail,at);at+=tail.length;}
    return {refs:await external(bytes),assets};
  };
  const unpackAsset=async({refs})=>{
    const bytes=new Uint8Array(await readArray(refs));
    const n=new DataView(bytes.buffer).getUint32(0,true);
    const index=JSON.parse(decoder.decode(bytes.subarray(4,4+n)));
    const assets=await assetsOf(index.assets,loadAsset,oneRead,2);
    return unpack(index,bytes.subarray(4+n),assets);
  };
  const addParts=(keys,{refs})=>{for(const [key] of refs)keys.add(key);};
  // Protect at most one page's masks from collection during repeated
  // edits. Neither the page nor a discarded buffer is kept alive here.
  let recent=new WeakMap();
  // Keep the active tab on its direct path. Small background records
  // share directory flushes, not revisions or success/failure flags.
  function batch(){
    const pending=[];
    let failed,first;
    async function flush(){
      const pages=pending.splice(0).filter(p=>p.alive());
      let revisions=[];
      if(pages.length>1){
        try{
          const body=new Uint8Array(pages.reduce((n,p)=>n+p.bytes.length,0));
          let at=0;
          const rows=pages.map(({uid,rev,bytes})=>{
            body.set(bytes,at);
            at+=bytes.length;
            return {uid,rev,bytes:bytes.length};
          });
          const reply=await request("commit-many",{length:at,pages:rows},body,true);
          requireValid(Array.isArray(reply)&&reply.length===pages.length&&
            reply.every(rev=>rev===null||(typeof rev==="string"&&/^[a-f0-9]{32}$/.test(rev))));
          revisions=reply;
        }catch{} // A single commit retries with the original revision.
      }
      for(const [i,page] of pages.entries()){
        try{
          const rev=revisions[i];
          if((rev||page.alive())&&await page.commit(rev))page.kept();
        }catch(error){failed??=error;}
      }
    }
    return {
      async add(page){
        if(!pending.length)first=performance.now();
        pending.push(page);
        if(pending.length>=16||performance.now()-first>=80)await flush();
      },
      flush,
      async finish(){
        await flush();
        if(failed)throw failed;
      }
    };
  }
  async function save(record,used,files,keep,alive,pending,repair=false){
    const {uid,name,at}=record,keys=new Set();
    const pix=new Map(),g=graph(record),externalAssets=new WeakMap();
    // Do not hold other pages behind an external file or a large upload.
    let group=pending&&!files&&!g.assets.length&&g.size<=256*1024;
    if(pending&&!group)await pending.batch.flush();
    for(const [id,source]of used){
      if(!alive())return false;
      const cached=repair?undefined:keep.pixels?.get(id);
      const match=cached&&cached.w===source.width&&cached.h===source.height&&originals.get(cached)?.deref()===source;
      if(group&&!match&&(source.byteLength??source.width*source.height*4)>1048576){
        await pending.batch.flush();
        group=false;
      }
      const row=match?cached:await savePixels(source,cached);
      if(!row.type&&row!==cached)originals.set(row,new WeakRef(source));
      addParts(keys,row);pix.set(id,row);
    }
    let pkg;
    if(files){
      pkg=(!repair&&packages.get(files)?.data)||await packAsset(files);
      addParts(keys,pkg);
      for(const a of pkg.assets)addParts(keys,a);
    }
    const cached=recent.get(keep),held=new WeakMap();
    let budget=chunk;
    const assets=await assetsOf(g.assets,async item=>{
      const previous=repair?undefined:keep.assets?.get(item);
      let row;
      if(item instanceof Blob)row=previous||await saveAsset(item);
      else if(item.byteLength<=budget){
        budget-=item.byteLength;
        const copy=previous&&cached?.get(item);
        if(copy&&sameBuffer(item,copy)){
          held.set(item,copy);
          row=previous;
        }else{
          const bytes=new Uint8Array(item).slice();
          held.set(item,bytes.buffer);
          row={refs:await external(bytes,copy?undefined:previous?.refs)};
        }
      }else row={refs:await external(new Uint8Array(item),previous?.refs)};
      externalAssets.set(item,row);
      return row;
    },oneWrite,3);
    for(const row of assets)addParts(keys,row);
    if(!alive())return false;
    const head=encoder.encode(JSON.stringify({uid,name,at,blocks:Array.from(keys),rev:""}));
    const json=encoder.encode(JSON.stringify({root:g.root,table:g.table,assets,pixels:Array.from(pix),pkg}));
    const bytes=new Uint8Array(8+head.length+json.length+g.size);
    const meta=new DataView(bytes.buffer);
    meta.setUint32(0,head.length,true);bytes.set(head,4);
    meta.setUint32(4+head.length,json.length,true);bytes.set(json,8+head.length);
    let offset=8+head.length+json.length;
    for(const tail of g.tail){bytes.set(tail,offset);offset+=tail.length;}
    const rev=keep.revision;
    async function commit(accepted){
      try{
        keep.revision=accepted||await request("commit",{uid,rev,length:bytes.byteLength},bytes,true);
      }catch(error){
        // A file may have vanished or changed since the last save. Retry
        // once from the live data, with the original revision still required.
        if(!repair&&error.message==="RecoveryBlockError"&&alive())
          return save(record,used,files,keep,alive,null,true);
        throw error;
      }
      keep.pixels=pix;
      keep.assets=externalAssets;
      if(budget<chunk)recent=new WeakMap([[keep,held]]);
      else recent.delete(keep);
      trackPackage(keep,files,pkg);
      if(repair&&files)packages.get(files).data=pkg;
      return true;
    }
    if(group&&bytes.length<=256*1024){
      await pending.batch.add({uid,rev,bytes,alive,commit,kept:pending.kept});
      return false;
    }
    if(group)await pending.batch.flush();
    return alive()&&commit();
  }
  async function load(summary,keep,shelf){
    const {uid,rev}=summary;
    const bytes=await request("get",{uid,rev});
    const n=new DataView(bytes.buffer,bytes.byteOffset).getUint32(0,true);
    requireValid(n<=bytes.length-4);
    const index=JSON.parse(decoder.decode(bytes.subarray(4,n+4)));
    const assets=await assetsOf(index.assets,loadAsset,oneRead,2);
    keep.assets=new WeakMap();
    assets.forEach((value,i)=>{
      if(value instanceof Blob)keep.assets.set(value,index.assets[i]);
    });
    const record=unpack(index,bytes.subarray(n+4),assets);
    requireValid(record.uid===uid);
    if(index.pkg){
      const key="rust:"+record.package;
      if(!shelf.has(key)){
        shelf.set(key,unpackAsset(index.pkg));
        shelf.get(key).catch(()=>shelf.delete(key));
      }
      const files=await shelf.get(key);
      trackPackage(keep,files,index.pkg);
      record.idml.pkg.files=files;
    }
    keep.revision=rev;
    keep.pixels=new Map(index.pixels);
    return record;
  }
  function release(keep){
    recent.delete(keep);
    trackPackage(keep,null);
  }
  return {
    opened,save,load,loadPixels,batch,sharedViews:true,
    space:()=>request("space"),
    async forget(keep){
      if(keep.revision)await request("forget",{uid:keep.uid,rev:keep.revision});
      release(keep);
    },
    async forgetMany(keeps){
      const pages=keeps.map(({uid,revision:rev})=>({uid,rev}));
      const done=await request("forget-many",{pages});
      requireValid(Array.isArray(done)&&done.length===keeps.length&&done.every(ok=>typeof ok==="boolean"));
      done.forEach((ok,i)=>{if(ok)release(keeps[i]);});
      return done;
    }
  };
})();
