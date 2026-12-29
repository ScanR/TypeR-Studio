// Structured-cloned handles keep only their kind, display name and opaque key.
// std::fs and all access checks live in Rust. No Base64 for chapter or PSD data.
const CHUNK = 16 * 1024 * 1024;
// Overlap one read with the previous write. Settle both before aborting
// a lease. Reject a short read even when the Blob reports success.
async function sendBlob(blob,name,put,readError="NotReadableError"){
  const part=4*1024*1024;
  const total=blob.size;
  const owned=blob.slice===Blob.prototype.slice;
  const read=async at=>{
    const end=Math.min(at+part,total);
    const bytes=await blob.slice(at,end).arrayBuffer();
    if(bytes.byteLength!==end-at)throw new DOMException(name,readError);
    return new Uint8Array(bytes);
  };
  if(!total)return;
  let bytes=await read(0);
  for(let offset=part;offset<total;offset+=part){
    const [sent,next]=await Promise.allSettled([put(bytes,owned,offset-part),read(offset)]);
    if(sent.status==="rejected")throw sent.reason;
    if(next.status==="rejected")throw next.reason;
    bytes=next.value;
  }
  await put(bytes,owned,total-bytes.byteLength);
}
const snapshots = new WeakMap();
const fileKeys = new WeakMap();
// A metadata-only source already knows the exact revision it may read.
// Its caller wants an ArrayBuffer, so do not allocate a File, copy the
// bytes into the blob registry and immediately read them back.
const pairReads=platform==="linux";
const readStep=pairReads?4*1024*1024:CHUNK;
async function readRange(grant,offset,length,output){
  const bytes=grant.snapshot?
    await call("decode/psd-range",{snapshot:grant.snapshot,start:offset,end:offset+length}):
    await call("fs/read",{...grant,offset,length},undefined,undefined,output);
  if(bytes.byteLength!==length)throw new DOMException("Short read","NotReadableError");
  return bytes;
}
// Both parts of a pair must settle before we can release the output or
// report a failed read. The host checks the same stamp on every request.
async function readParts(grant,start,size,output){
  const parts=[];
  const read=async at=>{
    const length=Math.min(readStep,size-at);
    // Each concurrent read owns a disjoint, freshly zeroed range.
    const target=pairReads&&!grant.snapshot?output?.subarray(at,at+length):null;
    const data=await readRange(grant,start+at,length,target);
    if(data===target)return;
    if(output){
      output.set(data,at);
      retirePixels(data);
    }else parts[at/readStep]=data;
  };
  for(let offset=0;offset<size;){
    const first=read(offset);
    offset+=readStep;
    if(pairReads&&offset<size){
      const pair=await Promise.allSettled([first,read(offset)]);
      for(const row of pair)if(row.status==="rejected")throw row.reason;
      offset+=readStep;
    }else await first;
  }
  return parts;
}
async function sourceBytes(grant,start,size){
  if(size<=(pairReads?readStep:64*1024*1024))return (await readRange(grant,start,size)).buffer;
  const bytes=new Uint8Array(size);
  await readParts(grant,start,size,bytes);
  return bytes.buffer;
}

const memberIndexes = new WeakMap();
const listedInfo = new WeakMap();
// Sorting a chapter, restoring tabs and checking for external changes need
// names and stamps, not a copy of every Photoshop document. Only trust a
// listing for the immediate chapter import, never for a conflict check.
desktop.fileInfo = (handle, listed) => {
  if (handle?.typerRustHandle !== 1) return null;
  const fromList = listed && listedInfo.get(handle);
  if (listed) listedInfo.delete(handle);
  return Promise.resolve(fromList || call("fs/stat", {key:handle.key})).then(meta=>({
    metadataOnly:true, name:meta.name, lastModified:meta.modified, size:meta.size, type:meta.type
  }));
};

// An archive entry listing is often a few KiB for a chapter of hundreds
// of MiB. Keep a strong disk stamp, and materialise the full File only for
// non-page archives, an explicit download, or the compatibility reader.
desktop.openSource=async handle=>{
  if(handle?.kind==="archive"&&handle.openSource)return handle.openSource();
  if(handle?.typerRustHandle!==1||!/\.(?:zip|rar|tiff?|ps[db]|png|jpe?g|webp|atn|asl|aco|ase|idml|docx|7z)$/i.test(handle.name))return handle.getFile();
  const meta=await call("fs/stat",{key:handle.key});
  const result={metadataOnly:true,name:meta.name,lastModified:meta.modified,size:meta.size,type:meta.type};
  const grant={key:handle.key,stamp:meta.stamp};
  fileKeys.set(result,grant);
  if(/\.(atn|asl|aco|ase|idml|docx|zip|7z)$/i.test(handle.name)){
    Object.defineProperty(result,"arrayBuffer",{value:()=>sourceBytes(grant,0,meta.size)});
  }
  if(/\.ps[db]$/i.test(handle.name))return desktop.psdSource?.(result,grant)||handle.getFile();
  if(/\.(?:png|jpe?g|webp)$/i.test(handle.name)&&(!desktop.readPicture||meta.size>64*1024*1024))return handle.getFile();
  return result;
};
// Kits, scripts and InDesign packages share the same bounded ZIP reader.
// On disk it only reads members needed by the requested format. An IDML
// import transfers the XML in one packet instead of many small requests.
const pagePlans=new WeakMap();
desktop.packageLayout=files=>{
  const plan=pagePlans.get(files);
  pagePlans.delete(files);
  return plan;
};
desktop.readPackage=async(file,format,marks=false)=>{
  const grant=fileKeys.get(file);
  if(!grant&&(file.size??file.byteLength)>64*1024*1024)return;
  try{
    const body=grant?undefined:file instanceof Uint8Array?file:new Uint8Array(await file.arrayBuffer());
    const packet=await call("zip/package",{format,marks,...grant},body);
    if(format==="word")return packet?.text;
    const view=new DataView(packet.buffer,packet.byteOffset,packet.byteLength);
    const count=view.getUint16(0,true);
    const decoder=new TextDecoder();
    const files=[],fonts=[],json=[];
    let at=8;
    for(let i=0;i<count;i++){
      const n=view.getUint16(at,true),size=view.getUint32(at+4,true);
      at+=8;
      const path=decoder.decode(packet.subarray(at,at+n));
      at+=n;
      const data=packet.subarray(at,at+size);
      if(data.length!==size)return;
      if(format==="kit"){
        const name=path.split(/[\\/]/).pop();
        if(/\.json$/i.test(name))json.push({name,text:decoder.decode(data)});
        else fonts.push({name,buffer:data.slice().buffer});
      }else if(format==="materials")files.push({name:path,bytes:data});
      else files.push([path,data.slice()]);
      at+=size;
    }
    if(format==="idml"&&marks&&view.getUint16(2,true)===1){
      const offset=packet.byteLength-view.getUint32(4,true);
      if(offset<at)return;
      const model=JSON.parse(decoder.decode(packet.subarray(offset)));
      const members=Object.fromEntries(files);
      for(const item of model.items){
        if(!item.graphic?.offset)continue;
        const [start,end]=item.graphic.offset;
        if(start<0||end>offset-at||end<start)return;
        item.graphic.bytes=packet.subarray(at+start,at+end);
      }
      pagePlans.set(members,model);
      return members;
    }
    if(at!==packet.byteLength)return;
    if(format==="materials")return {bytes:packet.buffer,unpacked:files};
    return format==="kit"?{json,fonts}:Object.fromEntries(files);
  }catch{ /* The browser also accepts converted or unusual ZIP variants. */ }
};
desktop.exportLayout=async(files,pages,spreads,plan)=>{
  const entries=Object.entries(files).map(([name,data])=>({name,data}));
  for(let i=0;i<pages.length;i++){
    const image=pages[i].picture;
    if(image)entries.push({name:"art/"+spreads[i].pageSelf+".png",data:image});
  }
  entries.push({name:"index.json",data:new TextEncoder().encode(JSON.stringify(plan))});
  return layoutArchive(entries,"write-idml");
};
function layoutArchive(entries,method){
  const now=new Date();
  const time=(now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1);
  const day=(Math.max(now.getFullYear()-1980,0)<<9)|((now.getMonth()+1)<<5)|now.getDate();
  return desktop.writePackage(entries,new Uint8Array(),time,day,method);
}
desktop.updateLayout=async(files,changes)=>{
  const entries=Object.entries(files).map(([name,data])=>({name,data}));
  const encoder=new TextEncoder();
  entries.push({name:"typer/idml-changes.json",data:encoder.encode(JSON.stringify(changes))});
  const data=await layoutArchive(entries,"edit-idml");
  if(!data)return;
  const length=new DataView(data.buffer,data.byteOffset,data.byteLength).getUint32(0,true);
  const {members,removed,frames,added}=JSON.parse(new TextDecoder().decode(data.subarray(4,4+length)));
  let at=4+length;
  const fresh=new Map();
  for(const [name,n] of members){
    fresh.set(name,data.slice(at,at+n));at+=n;
  }
  const gone=new Set(removed);
  const next=Object.fromEntries(Object.entries(files).filter(([name])=>!gone.has(name))
    .map(([name,body])=>[name,fresh.get(name)||body]));
  for(const name of added)next[name]=fresh.get(name);
  next.mimetype=encoder.encode("application/vnd.adobe.indesign-idml-package");
  return {files:next,frames,blob:new Blob([data.subarray(at)])};
};
desktop.writePackage=async(entries,comment,time,day,method="write")=>{
  if(entries.length>5000||comment.length>65535)return;
  const encoder=new TextEncoder(),names=[];
  let size=8+comment.length;
  for(const entry of entries){
    if(entry.raw||!(entry.data instanceof Uint8Array))return;
    const name=encoder.encode(entry.name);
    size+=8+name.length+entry.data.length;
    if(name.length>65535||size>64*1024*1024)return;
    names.push(name);
  }
  const bytes=new Uint8Array(size),view=new DataView(bytes.buffer);
  view.setUint16(0,entries.length,true);
  view.setUint16(2,comment.length,true);
  view.setUint16(4,time,true);
  view.setUint16(6,day,true);
  bytes.set(comment,8);
  let at=8+comment.length;
  for(let i=0;i<entries.length;i++){
    const name=names[i],entry=entries[i];
    view.setUint16(at,name.length,true);
    view.setUint16(at+2,+!!entry.store,true);
    view.setUint32(at+4,entry.data.length,true);
    at+=8;
    bytes.set(name,at);at+=name.length;
    bytes.set(entry.data,at);at+=entry.data.length;
  }
  const out=await call("zip/package",{format:method},bytes).catch(()=>null);
  if(out)return method==="edit-idml"?out:new Blob([out]);
};
// The size and modification time exposed by a File can be identical
// for pages from different chapters. Keep a separate revision for the
// Harmonize cache, without retaining its File, channels or archive.
const memberVersions=new WeakMap(),localVersions=new WeakMap(),books=new WeakMap();
desktop.pageRevision=file=>{
  const stamp=fileKeys.get(file)?.stamp;
  if(!stamp)return memberVersions.get(file);
  const version={};
  localVersions.set(version,stamp);
  return version;
};
// Consecutive members of a book need only one disk check. Stop at
// the first change. Its read and digest can yield long enough for later
// pages to change, so the caller checks those again when it resumes.
desktop.verifiedPages=async entries=>{
  const files=[],checks=[];
  let previous;
  for(const [page,version] of entries){
    const handle=page.handle,book=books.get(version);
    if(book){
      if(handle?.memberRevision?.()!==version)break;
      if(book!==previous)files.push({key:book.key,stamp:book.stamp});
    }else{
      const stamp=localVersions.get(version);
      if(!stamp||handle?.typerRustHandle!==1)break;
      files.push({key:handle.key,stamp});
    }
    previous=book;
    checks.push({page,handle,version,book,index:files.length-1});
  }
  if(!files.length)return 0;
  try{
    const n=await call("fs/verified",{files});
    if(!Number.isInteger(n)||n<0||n>files.length)return 0;
    let valid=0;
    for(const {page,handle,version,book,index} of checks){
      if(index>=n||page.missing||page.handle!==handle)break;
      if(book&&(book.stamp!==files[index].stamp||handle.memberRevision()!==version))break;
      valid++;
    }
    return valid;
  }catch{return 0;} // An ordinary read reports the actual error.
};
desktop.chapterZip=async(file,handle,rar=false)=>{
  const raw=fileKeys.get(file);
  if(!raw?.stamp||!handle?.typerRustHandle||JSON.stringify(handle.key)!==JSON.stringify(raw.key))return;
  const grant={...raw,format:rar?"rar":"zip"};
  let entries;
  try{entries=await call("zip/index",grant);}
  catch(error){
    if(error.name==="NotSupportedError")return;
    throw error;
  }
  const read=async entry=>{
    const data=await call("zip/read",{...grant,member:entry.name});
    if(data.byteLength!==entry.size)throw new DOMException(entry.name,"NotReadableError");
    return data;
  };
  // Flow measures every unseen page in the same round. Share only the
  // in-flight directory scan. A subsequent request rechecks the file stamp.
  let pendingLayout;
  const layout=async entry=>{
    const stamp=grant.stamp;
    if(pendingLayout?.stamp!==stamp){
      const table=call("zip/layout",grant).then(rows=>new Map(rows)).finally(()=>{
        if(pendingLayout?.table===table)pendingLayout=null;
      });
      pendingLayout={stamp,table};
    }
    const hints=await pendingLayout.table;
    return {estimated:grant.stamp===stamp?hints.get(entry.name):undefined};
  };
  return {
    entries,read,
    readMetadata:(entry,typed)=>call("decode/psd-text",{...grant,member:entry.name,typed}),
    readPreview:(entry,ask,longest,display)=>ask==="size"?layout(entry):flowPreview({...grant,member:entry.name},ask,longest,display),
    memberRevision:entry=>memberVersions.get(entry),
    async readFile(entry,name,options,edit){
      let page;
      if(edit&&entry.size>=1048576&&/\.ps[db]$/i.test(name)){
        page=await desktop.archivePsd?.({...grant,member:entry.name},entry.size,name,options);
      }
      page??=byteFile([await read(entry)],name,options);
      // Rewriting a member gives it a new entry. Unchanged neighbours
      // retain their identity, subject to the archive revision check.
      if(edit){
        const version=memberVersions.get(entry)||{};
        books.set(version,grant);
        memberVersions.set(entry,version);
        memberVersions.set(page,version);
      }
      return page;
    },
    async snapshot(){
      const current=await handle.getFile();
      if(fileKeys.get(current)?.stamp!==grant.stamp)throw new Error("archive changed",{cause:"changed"});
      return current;
    },
    async rewrite(next,previous){

      const d=new Date(next.time*1000);
      const time=((Math.max(d.getFullYear()-1980,0)<<25)|((d.getMonth()+1)<<21)|(d.getDate()<<16)|
        (d.getHours()<<11)|(d.getMinutes()<<5)|(d.getSeconds()>>1))>>>0;
      const args={...grant,member:next.name,replaces:previous?.name,time:rar?next.time:time};
      let meta;
      try{
        const size=next.blob.size;
        if(size<=CHUNK && encodeURIComponent(next.name).length+encodeURIComponent(previous?.name||"").length<3000){
          const bytes=new Uint8Array(await next.blob.arrayBuffer());
          if(bytes.byteLength!==size)throw new DOMException(next.name,"DataError");
          const pending=call("zip/save",{...args,length:size},bytes);
          if(next.blob.arrayBuffer===Blob.prototype.arrayBuffer)retirePixels(bytes);
          meta=await pending;
        }else{
          const id=await call("zip/begin",{...args,size});
          try{
            await sendBlob(next.blob,next.name,(bytes,owned,at)=>{
              const sent=call("zip/append",{id,at,length:bytes.byteLength},bytes);
              if(owned)retirePixels(bytes);
              return sent;
            },"DataError");
            meta=await call("zip/finish",{id});
          }catch(error){
            await call("zip/abort",{id}).catch(()=>{});
            throw error;
          }
        }
      }catch(error){
        if(error.name==="InvalidModificationError"||error.name==="NotReadableError"||error.name==="NotFoundError")
          throw new Error("archive changed",{cause:"changed"});
        throw error;
      }
      grant.stamp=meta.stamp;
      snapshots.delete(handle);
      return {size:meta.size,lastModified:meta.modified};
    }
  };
};

desktop.sourceBlob=async file=>{
  if(memberIndexes.has(file))return new File([await file.arrayBuffer()],file.name,file);
  const grant=fileKeys.get(file);
  if(!file?.metadataOnly||!grant?.stamp)return file;
  const handle=new FileSystemFileHandle({key:grant.key,kind:"file",name:file.name});
  const current=await handle.getFile();
  if(fileKeys.get(current)?.stamp!==grant.stamp)throw new DOMException(file.name,"NotReadableError");
  return current;
};
// File grants are stamped snapshots. If the file changed on disk the
// native read is refused and the caller decodes the original File.
// Native preset import keeps a large ASL's pattern block on disk. A rare
// non-finite double is represented by its original bits, as in the web codec.
function restoredNumbers(value){
  if(!value||typeof value!=="object")return;
  if(value.bits){
    const unhex=s=>{
      const bytes=Uint8Array.from(s.match(/../g),v=>parseInt(v,16));
      return new DataView(bytes.buffer).getFloat64(0);
    };
    if(Array.isArray(value.bits)){
      value.bits.forEach((s,i)=>{if(s)value.values[i]=unhex(s);});
    }else value.value=unhex(value.bits);
    return;
  }
  if(Array.isArray(value)){
    for(const entry of value)restoredNumbers(entry);
  }else if(value.type!=="UnFl"){
    for(const field in value)restoredNumbers(value[field]);
  }
}
desktop.readPreset=async(format,file)=>{
  const grant=fileKeys.get(file);
  if(!grant&&file.size>64*1024*1024)return;
  const raw=grant?null:new Uint8Array(await file.arrayBuffer());
  const record=await call("preset/read",{format,...grant},raw);
  if(format!=="aco"&&format!=="ase")restoredNumbers(record);
  return record;
};
desktop.writePreset=async(format,record)=>{
  const bytes=new TextEncoder().encode(JSON.stringify(record));
  if(bytes.length<=64*1024*1024)return call("preset/write",{format},bytes);
};
// A scan is drawn while its last rows are still being decoded. Every band
// is requested at once and answered when it is ready.
let streams=0;
async function pageBands(file,grant){
  const parts=4,stream=++streams;
  const raw=grant?null:new Uint8Array(await file.arrayBuffer());
  const bands=Array.from({length:parts},(_,part)=>
    call("decode/page",{...grant,stream,part,parts},part?null:raw));
  // An early failure leaves the other answers unread.
  for(const band of bands)band.catch(()=>{});
  // Channels of the band, its samples, then for the first one the page.
  const first=await bands[0],view=new DataView(first.buffer,first.byteOffset+first.length-16,16);
  bands[0]=first.subarray(0,-16);
  return {width:view.getUint32(0,true),height:view.getUint32(4,true),resolution:view.getFloat64(8,true)||null,
    draw:async(canvas,side)=>{
      try{
        const add=drawPicture?.(canvas,side);
        if(!add)return false;
        for(let i=0;i<parts;i++){
          const band=await bands[i];
          bands[i]=null;
          const painted=add(band.subarray(4),band[0]);
          retirePixels(band);
          if(!painted)return false;
        }
        return true;
      }catch{return false;}
    }};
}
desktop.readPicture=async(file,{layer=false}={})=>{
  if(!file?.size||file.size>64*1024*1024||!/\.(?:png|jpe?g|webp)$/i.test(file.name))return;
  try{
    const grant=fileKeys.get(file);
    if(layer&&drawPicture&&platform!=="windows"&&supportsCompactPicture?.()&&file.size>=196608&&/\.jpe?g$/i.test(file.name)){
      try{return await pageBands(file,grant);}catch{ /* Not a plain scan. Decode it whole. */ }
    }
    const raw=grant?null:new Uint8Array(await file.arrayBuffer());
    const bytes=await call("decode/picture",{...grant,compact:!!supportsCompactPicture?.()},raw);
    if(!bytes||bytes.length<20)return;
    const view=new DataView(bytes.buffer,bytes.byteOffset,16);
    const width=view.getUint32(0,true),height=view.getUint32(4,true),count=width*height;
    if(!width||!height||count>32*1024*1024)return;
    const resolution=view.getFloat64(8,true)||null,channels=(bytes.length-16)/count;
    let data=bytes.subarray(16);
    if(layer&&drawPicture&&platform==="mac"&&count>=1024*1024){
      return {width,height,resolution,
        // A caller can draw more than once. Only the owner of the last
        // draw may release the private decoder packet, never the File.
        release(){retirePixels(data);data=null;},
        draw(canvas,side){
          if(!data||canvas.width!==width||canvas.height!==height)return false;
          try{return !!drawPicture(canvas,side)?.(data,channels);}
          catch{return false;}
        }
      };
    }
    const pixels=channels===4?new Uint8ClampedArray(data.buffer,data.byteOffset,data.length):expandPicture?.(data,count);
    if(channels!==4)retirePixels(bytes);
    if(!pixels)return;
    return {image:new ImageData(pixels,width,height),width,height,resolution};
  }catch{return;}
};

// Prefer a stamp-checked read directly from the file. Unsaved TIFFs from
// an archive use their own immutable bytes. JPEG-compressed tiles and
// uncommon layouts still use the platform decoder in the TIFF worker.
desktop.readTiff=async file=>{
  const grant=fileKeys.get(file);
  if(!grant&&file.size>64*1024*1024)return;
  try{
    const packet=grant?await call("tiff",grant):
      await call("tiff",{},new Uint8Array(await file.arrayBuffer()));
    const meta=new DataView(packet.buffer,packet.byteOffset,24);
    const width=meta.getUint32(0,true),height=meta.getUint32(4,true);
    if(packet.byteLength!==width*height*4+24)return;
    const rgba=new Uint8ClampedArray(packet.buffer,packet.byteOffset+24,width*height*4);
    return {image:new ImageData(rgba,width,height),width,height,resolution:meta.getFloat64(8,true),hasAlpha:!!meta.getUint8(16)};
  }catch{return;}
};

// Flow reads just the composite. Keep the opaque file reference on this
// side of the worker boundary. A modified snapshot falls back to its Blob.
// Reading View displays one opaque composite. It never uses Flow's
// screentone classification or its separate GPU image. The displayed
// pixels can be smaller than the original annotation coordinate system.
desktop.readingImage=(packet,reduced=false)=>{
  if(packet.byteLength<24)return;
  const header=new DataView(packet);
  const [width,height,w,h,by,size]=[0,4,8,12,16,20].map(i=>header.getUint32(i,true));
  const end=24+w*h*4;
  if(!w||!h||w>width||h>height||by!==1||end+size!==packet.byteLength)return;
  if(!reduced&&(w!==width||h!==height))return;
  const xmp=size?new TextDecoder().decode(new Uint8Array(packet,end,size)):"";
  const pixels=new Uint8ClampedArray(packet,24,w*h*4);
  const image=new ImageData(pixels,w,h);
  return {width,height,paintWidth:w,paintHeight:h,xmp,paint(ctx){
    try{ctx.putImageData(image,0,0);}finally{retirePixels(pixels);}
  }};
};
const flowPreview=(grant,ask,longest,display)=>call("flow",{ask,...grant,longest,display})
  .then(result=>result instanceof Uint8Array?result.buffer:result);
desktop.pagePreview = (ask, handle, file, longest, display) => {
  if(!file && handle?.kind==="archive" && (ask==="size" || /\.ps[db]$/i.test(handle.name))){
    return handle.readPreview?.(ask,longest,display);
  }
  const grant = fileKeys.get(file) || (handle?.typerRustHandle === 1 && { key:handle.key });
  if (grant && ask!=="size" && /\.tiff?$/i.test(file?.name || handle?.name)) {
    const source=file && grant.stamp ? file : desktop.openSource(handle);
    return Promise.resolve(source).then(desktop.readTiff).then(out=>out && {tiff:out.image});
  }
  if (!grant || (ask !== "size" && !/\.ps[db]$/i.test(file?.name || handle?.name))) return null;
  return flowPreview(grant,ask,longest,display);
};
let locating;
const locateStart = (name, directory) => {
  const id = crypto.randomUUID();
  locating = { id, name, directory, keys: new Map() };
  return id;
};
const locateEnd = async id => {
  const match = locating;
  if (!match || match.id !== id) return null;
  locating = null;
  if (match.keys.size !== 1) return null;
  return call("fs/where", { key: match.keys.values().next().value });
};

class FileSystemHandle {
  constructor({kind, name, key}) {
    this.kind = kind;
    this.name = name;
    this.key = key;
    this.typerRustHandle = 1;
  }
  async queryPermission({ mode } = {}) {
    if (locating && locating.name === this.name && locating.directory === (this.kind === "directory"))
      locating.keys.set(JSON.stringify(this.key), this.key);
    const ok = await call("fs/permission", { key: this.key, write: mode === "readwrite" });
    return ok ? "granted" : "denied";
  }
  requestPermission(options) { return this.queryPermission(options); }
  async isSameEntry(other) {
    if (other?.typerRustHandle !== 1 || other.kind !== this.kind) return false;
    if (this.key.token === other.key.token)
      return this.key.parts.length === other.key.parts.length && this.key.parts.every((part,i) => part === other.key.parts[i]);
    return call("fs/same", { key: this.key, other: other.key });
  }
}

// A File owns an immutable copy. Its first arrayBuffer() can use the
// original network allocation, which the PSD worker can then take over.
// Weak references allow this allocation to disappear under memory pressure.
// Later reads, slices, IndexedDB and structured cloning see an ordinary File.
const firstRead = new WeakMap();
function asBuffer() {
  const ref = firstRead.get(this);
  firstRead.delete(this);
  const buffer = ref?.buffer.deref();
  // Querying File.size can synchronously wait for WebKit's blob registry.
  if (buffer && buffer.byteLength === ref.size) return Promise.resolve(buffer);
  return File.prototype.arrayBuffer.call(this);
}
// Only pass private, freshly received bytes here. An archive member has
// its own immutable contents and never inherits the archive's file grant.
function byteFile(parts, name, options) {
  const file = new File(parts, name, options);
  const [data] = parts;
  if (parts.length===1 && data instanceof Uint8Array && data.buffer.byteLength===data.byteLength) {
    firstRead.set(file,{buffer:new WeakRef(data.buffer),size:data.byteLength});
    Object.defineProperty(file,"arrayBuffer",{configurable:true,value:asBuffer});
  }
  return file;
}
function snapshot(handle, parts, meta) {
  const file = byteFile(parts, meta.name, { type: meta.type, lastModified: meta.modified });
  snapshots.set(handle, { file: new WeakRef(file), stamp: meta.stamp });
  fileKeys.set(file, { key:handle.key, stamp:meta.stamp });
  return file;
}
class FileSystemFileHandle extends FileSystemHandle {
  async getFile() {
    const key = this.key;
    const old = snapshots.get(this), file = old?.file.deref();
    const {about:meta,bytes} = await call("fs/open", {key,known:file?old.stamp:undefined});
    if (file && old.stamp === meta.stamp) return file;
    if (bytes.byteLength === meta.size) return snapshot(this, meta.size ? [bytes] : [], meta);
    if(bytes.byteLength)throw new DOMException(this.name,"NotReadableError");
    // Use one transferable first read for files up to 64 MiB. Keep
    // larger snapshots in chunks until the caller requests their bytes.
    const out=meta.size<=64*1024*1024?new Uint8Array(meta.size):null;
    const parts=await readParts({key,stamp:meta.stamp},0,meta.size,out);
    const result=snapshot(this,out?[out]:parts,meta);
    for(const part of parts)retirePixels(part);
    return result;
  }
  async createWritable({mode,keepExistingData,typerRevision}={}) {
    const handle = this;
    const {id,size:original}=await call("fs/begin",{key:this.key,exclusive:mode==="exclusive",keep:Boolean(keepExistingData),revision:typerRevision});
    let size=original,position=0;
    let pending=null,buffered=0,source=null;
    const valid=at=>{
      if(!Number.isSafeInteger(at)||at<0)throw new TypeError("Invalid offset");
      return at;
    };
    const abort=async()=>{
      pending=null;
      source=null;
      await call("fs/abort",{id});
    };
    const put=async(bytes,owned=false)=>{
      const length=bytes.byteLength;
      const saved=call("fs/write",{id,offset:position,expected:size,length},bytes);
      // fetch has copied the bytes. A caller-owned view can still be reused.
      if(owned)retirePixels(bytes);
      await saved;
      position+=length;
      size=Math.max(size,position);
    };
    const flush=async()=>{
      if(!buffered)return;
      await put(pending.subarray(0,buffered));
      buffered=0;
    };
    const write=async data=>{
      try{
        // A single immutable PSD Blob can supply getFile immediately after
        // commit. A stream of many chunks never retains its previous bytes.
        source=data instanceof Blob && size===0 && position===0 && !buffered ? data : null;
        if(data && typeof data==="object" && !(data instanceof Blob) && !ArrayBuffer.isView(data) && "type" in data){
          await flush();
          if(data.type==="truncate"){
            const offset=valid(data.size);
            await call("fs/truncate",{id,offset,expected:size});
            size=offset;
            position=Math.min(position,size);
            return;
          }
          if(data.type==="seek"){position=valid(data.position);return;}
          if(data.type!=="write"||data.data==null)throw new TypeError("Invalid file operation");
          if(data.position!=null)position=valid(data.position);
          data=data.data;
        }
        // A streaming export can send thousands of small chunks. Keep only a
        // small combining buffer and transfer large blobs directly in slices.
        if(data instanceof Blob){
          await flush();
          await sendBlob(data,handle.name,put);
          return;
        }
        const bytes=ArrayBuffer.isView(data)?new Uint8Array(data.buffer,data.byteOffset,data.byteLength):
          data instanceof ArrayBuffer?new Uint8Array(data):new TextEncoder().encode(String(data));
        // A transfer can detach the caller's buffer during a native write.
        // Its view then reports zero bytes. Keep the requested length so
        // close cannot publish just the chunks already sent.
        const length=bytes.byteLength;
        if(!length)return;
        if(length<256*1024){
          pending??=new Uint8Array(512*1024);
          if(buffered+length>pending.length)await flush();
          if(bytes.byteLength!==length)throw new DOMException(handle.name,"NotReadableError");
          pending.set(bytes,buffered);
          buffered+=length;
          return;
        }
        if(buffered)await flush();
        for(let offset=0;offset<length;offset+=CHUNK){
          if(bytes.byteLength!==length)throw new DOMException(handle.name,"NotReadableError");
          await put(bytes.subarray(offset,offset+CHUNK));
        }
      }catch(error){await abort().catch(()=>{});throw error;}
    };
    const close=async()=>{
      try{
        await flush();
        const meta=await call("fs/commit",{id,size});
        if(source && source.size===size)snapshot(handle,[source],meta);
        else snapshots.delete(handle);
      }catch(error){await abort().catch(()=>{});throw error;}
      finally{pending=null;source=null;}
    };
    // WritableStream handles ordering, backpressure, late operations, pipeTo
    // and cancellation. Releasing a writer does not cancel its queued write.
    const stream=new WritableStream({write,close,abort});
    const enqueue=async value=>{
      const writer=stream.getWriter();
      try{return writer.write(value);}finally{writer.releaseLock();}
    };
    return Object.assign(stream,{
      write:enqueue,
      seek:position=>enqueue({type:"seek",position}),
      truncate:size=>enqueue({type:"truncate",size})
    });
  }
}
class FileSystemDirectoryHandle extends FileSystemHandle {
  async *values() {
    for (const entry of await call("fs/list",{key:this.key})) {
      const handle=reviveHandle(entry);
      if (entry.stat) listedInfo.set(handle,entry.stat);
      yield handle;
    }
  }
  async *keys() { for await (const h of this.values()) yield h.name; }
  async *entries() { for await (const h of this.values()) yield [h.name,h]; }
  [Symbol.asyncIterator]() { return this.entries(); }
  async getFileHandle(name,{create=false}={}) {
    return reviveHandle(await call("fs/child",{key:this.key,name,create}));
  }
  async getDirectoryHandle(name,{create=false}={}) {
    return reviveHandle(await call("fs/child",{key:this.key,name,directory:true,create}));
  }
  async removeEntry(name) { await call("fs/remove",{key:this.key,name}); }
  async resolve(other) {
    return other?.typerRustHandle ? call("fs/resolve",{key:this.key,other:other.key}) : null;
  }
}

for (const cls of [FileSystemHandle, FileSystemFileHandle, FileSystemDirectoryHandle]) {
  const builtIn = window[cls.name];
  if (!builtIn) window[cls.name] = cls;
  else if (Object.isExtensible(builtIn)) {
    Object.defineProperty(builtIn,Symbol.hasInstance,{value(obj) {
      return obj instanceof cls || Function.prototype[Symbol.hasInstance].call(this,obj);
    }});
  }
}
// FileSystemHandle is a structured-cloneable platform object in Chromium.
// A panel may temporarily intercept a method (for example to request
// permissions). Only its identity should go to IndexedDB, never a callback.
for (const proto of [FileSystemHandle.prototype, FileSystemFileHandle.prototype, FileSystemDirectoryHandle.prototype]) {
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name === "constructor") continue;
    const method = Object.getOwnPropertyDescriptor(proto, name).value;
    if (typeof method !== "function") continue;
    Object.defineProperty(proto, name, {
      configurable:true,
      get(){return method;},
      set(value){Object.defineProperty(this, name, {value, configurable:true, writable:true});}
    });
  }
}
const originalWriter=FileSystemFileHandle.prototype.createWritable;
const nativePsdTarget=handle=>handle instanceof FileSystemFileHandle&&
  handle.createWritable===originalWriter&&/\.ps[db]$/i.test(handle.name);
const reviveHandle = entry => entry.kind === "file" ? new FileSystemFileHandle(entry) : new FileSystemDirectoryHandle(entry);
const revive = (obj, depth=0) => {
  if (!obj || typeof obj !== "object" || depth>6) return;
  if (Array.isArray(obj)) {
    if (obj.length && typeof obj[0] === "object") for (const item of obj) revive(item,depth+1);
    return;
  }
  const proto = Object.getPrototypeOf(obj);
  if (proto && proto!==Object.prototype) return;
  if (obj.typerRustHandle===1 && obj.key?.token && Array.isArray(obj.key.parts)) {
    Object.setPrototypeOf(obj,obj.kind==="file"?FileSystemFileHandle.prototype:FileSystemDirectoryHandle.prototype);
    return;
  }
  for (const key of Object.keys(obj)) revive(obj[key],depth+1);
};
const checked = new WeakSet();
for (const [proto, key] of [[IDBRequest.prototype,"result"],[IDBCursorWithValue.prototype,"value"]]) {
  const desc = Object.getOwnPropertyDescriptor(proto,key);
  if (!desc?.get || !desc.configurable) continue;
  Object.defineProperty(proto,key,{...desc,get(){
    const value = desc.get.call(this);
    if (value && typeof value==="object" && !checked.has(value)) {checked.add(value);revive(value);}
    return value;
  }});
}
const pick = async (mode,options={}) => {
  const {id,multiple,types,suggestedName,excludeAcceptAllOption,startIn}=options;
  return (await call("pick", {mode,id,multiple,types,suggestedName,excludeAcceptAllOption,
    startIn:startIn?.typerRustHandle ? startIn.key : startIn, write:options.mode==="readwrite"})).map(reviveHandle);
};
Object.assign(window, {
  showOpenFilePicker: options => pick("open",options),
  showSaveFilePicker: async options => (await pick("save",options))[0],
  showDirectoryPicker: async options => (await pick("directory",options))[0],
});

const entriesFor = async (handles,drop=false) => {
  const entries = [];
  for (const h of handles) {
    const handle = reviveHandle(h);
    // A picture dropped on an asset library or pattern picker is consumed
    // directly by createImageBitmap, so retain normal File semantics there.
    const picture=drop && /\.(?:png|jpe?g|webp)$/i.test(h.name);
    const file=h.kind==="directory"?null:await (picture?handle.getFile():desktop.openSource(handle));
    entries.push({file,handle});
  }
  return entries;
};
listen("open", async handles => {
  const rows = await entriesFor(handles);
  if (rows.length) await TypeRApp.openFiles(rows);
});
let dragged = [];
listen("drag", async ({type,handles,position,altKey}) => {
  if (type==="dragenter") dragged=handles;
  if (type==="drop") dragged=await entriesFor(handles,true);
  const items=dragged.map(row=>({kind:"file",type:row.type || row.file?.type || "",
    getAsFile:()=>row.file || null,getAsFileSystemHandle:async()=>row.handle || null}));
  const dataTransfer={types:["Files"],items,files:dragged.map(item=>item.file).filter(Boolean)};
  const [x,y]=position;
  const target=document.elementFromPoint(x,y) || window;
  const event=new MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,altKey});
  Object.defineProperty(event,"dataTransfer",{value:dataTransfer});
  target.dispatchEvent(event);
  if(type==="drop" || type==="dragleave") dragged=[];
});

// A download initiated by the shared editor (including the panel) is a real
// Save dialog. Keep the Blob alive when the sender revokes its object URL.
let saveQueue = Promise.resolve();
function downloadLink(event) {
  const link=event.target?.closest?.("a[download]");
  if (!link || !/^(data:|blob:)/.test(link.href)) return;
  event.preventDefault();
  const data=fetch(link.href).then(r=>r.blob());
  saveQueue=saveQueue.then(async()=>{
    const dest=await showSaveFilePicker({suggestedName:link.download || "TypeR"});
    const writer=await dest.createWritable();
    await writer.write(await data);
    await writer.close();
  }).catch(e=>{if(e.name!=="AbortError") window.TypeRApp?.toast(String(e),true);});
}
function observeDownloads(win) {
  win.document.addEventListener("click",downloadLink,true);
  const proto = win.HTMLAnchorElement.prototype;
  const click = proto.click;
  proto.click = function() {
    if (!this.isConnected && this.hasAttribute("download") && /^(data:|blob:)/.test(this.href)) {
      downloadLink({target:this,preventDefault(){}});
      return;
    }
    return click.call(this);
  };
}
observeDownloads(window);
addEventListener("load",e=>{
  if (e.target?.id==="panel-frame" && e.target.contentDocument) observeDownloads(e.target.contentWindow);
},true);
