// Start encoding as each canvas is read. This overlaps composite compression
// with reading the individual layers, and avoids sending the same RGBA bitmap
// through the editor, the dedicated worker and back to the editor.
{
  // Only for the panel's text scans and detached metadata preflight.
  // Never add this private representation to the chapter or recent files.
  desktop.psdMetadata=(handle,typed=false)=>{
    if(!handle||!/[.]ps[db]$/i.test(handle.name))return;
    const pending=handle.kind==="archive"?handle.psdMetadata?.(typed):
      handle.typerRustHandle===1&&call("decode/psd-text",{key:handle.key,typed});
    if(!pending)return;
    return pending.then(source=>
      source instanceof Uint8Array?new File([source],handle.name):window.TypeRPSD.readText(null,null,source))
      .catch(()=>handle.getFile());
  };

  // This descriptor is private to the editor. A user-visible getFile()
  // remains a real, immutable File with the browser's slice/clone semantics.
  desktop.psdSource=(file,grant,saved=false)=>{
    if(!window.TypeRPSD?.readIndexed||(!saved&&file.size<1048576)||typeof FinalizationRegistry!=="function")return;
    const size=file.size;
    Object.defineProperties(file,{
      arrayBuffer:{configurable:true,value:()=>sourceBytes(grant,0,size)},
      slice:{value:(start,end)=>({arrayBuffer:async()=>{
        if(Number.isInteger(start)&&Number.isInteger(end)&&start>=0&&end>=start&&end<=size)
          return sourceBytes(grant,start,end-start);
        return (await desktop.sourceBlob(file)).slice(start,end).arrayBuffer();
      }})}
    });
    return file;
  };
  const dispose=id=>call("decode/psd-release",{snapshot:id}).catch(()=>{});
  const originals=typeof FinalizationRegistry==="function"?new FinalizationRegistry(dispose):null;
  const sourceParts=new WeakMap();
  function pinnedOriginal(snapshot,size){
    const original={
      snapshot,
      slice(start,end){
        // Keep the original open for as long as any layer refers to an
        // untouched compressed channel, even after an atomic Save As.
        const pinned=this;
        const part={async arrayBuffer(){
          if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||
             start<0||end<start||end>size)throw new DOMException("PSD","DataError");
          // Keep the original alive through the last range read. Release
          // belongs to the finalizer of this snapshot, not its slices.
          const id=pinned.snapshot;
          const bytes=await sourceBytes(pinned,start,end-start);
          if(pinned.snapshot!==id)throw new DOMException("PSD","NotReadableError");
          return bytes;
        }};
        sourceParts.set(part,{pinned,start,end});
        return part;
      }
    };
    originals.register(original,snapshot,original);
    fileKeys.set(original,{snapshot});
    return original;
  }

  // A local Save can refer to an untouched original without downloading
  // its channels and uploading them back into the same process.
  async function borrowChannels(id,parts){
    if(!parts.fromFile||!parts.channels.length)return;
    const ranges=[],refs=[];
    let snapshot;
    for(const {part,compression} of parts.channels){
      if(!part){refs.push(null);continue;}
      const ref=sourceParts.get(part);
      if(!ref||!(compression>=0&&compression<=3)||
          (snapshot&&ref.pinned.snapshot!==snapshot))return;
      snapshot=ref.pinned.snapshot;
      refs.push(ref);
      ranges.push([ref.start,ref.end]);
    }
    if(!snapshot||ranges.length>64)return;
    let slot;
    try{slot=await call("encode/psd-pin",{id,snapshot,ranges});}catch{return;}
    return parts.channels.map(({id,compression},i)=>({
      id,compression,data:refs[i]?{slot:slot++,start:0,length:refs[i].end-refs[i].start}:undefined
    }));
  }

  // A copy-only batch still checks the original file. Unsupported or
  // malformed channel data must take the regular document reader.
  desktop.psdCopyInfo=async file=>{
    const ref=fileKeys.get(file);
    if(ref?.stamp){
      const packet=await call("decode/psd-text",{...ref,copy:true}).catch(()=>null);
      if(packet)return packet.buffer;
    }
  };
  desktop.copyPsd=async(file,handle)=>{
    const source=fileKeys.get(file);
    if(!source?.stamp||!nativePsdTarget(handle)||
        file.name.slice(-4).toLowerCase()!==handle.name.slice(-4).toLowerCase())return false;
    await call("fs/copy-psd",{...source,other:handle.key});
    snapshots.delete(handle);
    return true;
  };

  // Only for plain granted disk handles. Archives, custom writable streams
  // and export/download all retain their existing byte-oriented contracts.
  desktop.psdRevision=async(handle,file,expected)=>{
    if(!expected||!nativePsdTarget(handle))return;
    // Modification dates exposed on File have millisecond precision. Keep
    // using that check for restored documents with no native snapshot.
    const {size,modified,stamp}=await call("fs/stat",{key:handle.key});
    const original=fileKeys.get(file)?.stamp;
    return {stamp,changed:expected!==size+":"+modified||!!original&&original!==stamp};
  };
  desktop.psdWriter=(handle,revision)=>{
    if(!originals||!nativePsdTarget(handle))return;
    const key=handle.key;
    // Capture the destination stamp before the first asynchronous readback.
    const reservation=call("fs/begin",{key,exclusive:true,revision}).then(
      result=>({id:result.id}),error=>({error})
    );
    let closed=false;
    const writer={
      started:false,
      async reserve(){
        const {id,error}=await reservation;
        if(error)throw error;
        if(closed)throw new DOMException("PSD","InvalidStateError");
        return id;
      },
      async store(plan){
        writer.started=true;
        const id=await writer.reserve();
        const size=await call("encode/psd-file",{id},plan);
        return writer.commit(id,size);
      },
      // A worker without the native codec can still finish on the same
      // write lease. This keeps the original stamp while encoding.
      async storeBytes(result){
        writer.started=true;
        const id=await writer.reserve();
        const data=result instanceof Uint8Array?result:new Uint8Array(result);
        for(let pos=0;pos<data.length;pos+=CHUNK){
          const bytes=data.subarray(pos,pos+CHUNK);
          await call("fs/write",{id,expected:pos,offset:pos,length:bytes.byteLength},bytes);
        }
        return writer.commit(id,data.length);
      },
      async commit(id,size){
        const meta=await call("fs/commit",{id,size});
        closed=true;
        snapshots.delete(handle);
        const info={metadataOnly:true,name:meta.name,lastModified:meta.modified,size:meta.size,type:meta.type};
        const grant={key,stamp:meta.stamp};
        fileKeys.set(info,grant);
        // Keep even a small saved file as a stamped source. The public
        // handle's getFile() still creates a true immutable File.
        desktop.psdSource(info,grant,true);
        writer.file=info;
        return info;
      },
      async snapshot(){
        if(!writer.file)return;
        try{return pinnedOriginal(await call("decode/psd-pin",fileKeys.get(writer.file)),writer.file.size);}
        catch{return;}
      },
      async abort(){
        if(closed)return;
        closed=true;
        const {id}=await reservation;
        if(id)await call("fs/abort",{id}).catch(()=>{});
      }
    };
    return writer;
  };
  // A chapter page gets the same indexed decoder as a standalone PSD.
  // Keep the member separate from fileKeys. Reading or copying this page
  // must never use the grant for the entire ZIP or RAR.
  desktop.archivePsd=async(grant,size,name,options)=>{
    if(!originals||!window.TypeRPSD?.readIndexed)return;
    window.TypeRPSD?.prepareReader?.();
    const packet=await call("decode/psd-member",grant);
    if(packet instanceof Uint8Array){
      if(packet.byteLength!==size)throw new DOMException(name,"NotReadableError");
      return byteFile([packet],name,options);
    }
    const {about,bytes}=packet;
    const at=bytes.length-32;
    if(!about.indexed||about.size!==size||at<26)throw new DOMException(name,"NotReadableError");
    const original=pinnedOriginal(new TextDecoder().decode(bytes.subarray(at)),size);
    const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+at);
    // openBlob checks the 26-byte header before creating any canvas.
    // Other consumers, including the JS fallback, can read arbitrary ranges.
    const read=async(start,end)=>{
      if(end<=start)return new ArrayBuffer(0);
      if(end<=26)return buffer.slice(start,end);
      return original.slice(start,end).arrayBuffer();
    };
    const clamp=n=>n<0?Math.max(size+n,0):Math.min(size,n);
    const file={metadataOnly:true,name,size,...options};
    Object.defineProperties(file,{
      arrayBuffer:{value:()=>read(0,size)},
      slice:{value:(start=0,end=size)=>({arrayBuffer:()=>read(clamp(start),clamp(end))})}
    });
    memberIndexes.set(file,{original,buffer});
    return file;
  };
  desktop.psdIndex=async file=>{
    const member=memberIndexes.get(file);
    if(member){
      // A retry can still need original channels. Their finalizer owns
      // the snapshot until both the page and its edited layers are gone.
      return {original:member.original,buffer:member.buffer.slice(0),abort(){}};
    }
    const ref=fileKeys.get(file);
    if(!originals||!file.metadataOnly||!ref?.stamp)return;
    const bytes=await call("decode/psd-index",ref);
    if(!bytes||bytes.length<58)return;
    const offset=bytes.length-32;
    const snapshot=new TextDecoder().decode(bytes.subarray(offset));
    const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+offset);
    const original=pinnedOriginal(snapshot,file.size);
    return {buffer,original,abort(){originals.unregister(original);dispose(snapshot);}};
  };

  // A worker can ask to decode regions of this one snapshot. It never
  // receives the session credential, paths or a general file grant.
  desktop.psdReader=file=>{
    const ref=fileKeys.get(file);
    if(!ref)return null;
    const {port1,port2}=new MessageChannel();
    port1.onmessage=async({data:{depth,large,regions,merged,alpha,packed}})=>{
      try{
        if(packed){
          if(!ref.snapshot)throw Error("No PSD snapshot");
          const {from,to}=packed;
          if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||
             to<=from||to-from>8*1024*1024)throw Error("Invalid channel span");
          const buffer=await file.slice(from,to).arrayBuffer();
          port1.postMessage({buffer},[buffer]);
          return;
        }
        const bytes=merged?await call("decode/psd-merged",{...ref,alpha}):await call("decode/psd",{...ref,depth,large,regions});
        port1.postMessage({buffer:bytes.buffer},[bytes.buffer]);
      }catch{port1.postMessage({});}
    };
    let thumbnail;
    return {port:port2,close:()=>port1.close(),
      keepPreview(canvas){if(thumbnail&&canvas)firstThumbs.set(canvas,thumbnail);},
      composite:async(alpha,w,h,thumb=0)=>{
        const long=Math.max(w,h),size=w*h*4;
        const side=platform==="mac"&&Number.isInteger(thumb)&&thumb>0&&thumb<=160&&
          size>=4*1024*1024&&size<=64*1024*1024&&long<=60000?thumb:0;
        const bytes=await call("decode/psd-merged",{...ref,alpha,side});
        thumbnail=null;
        if(bytes.byteLength!==size){
          const tw=Math.max(1,Math.round(side*w/long)),th=Math.max(1,Math.round(side*h/long));
          if(!side||bytes.byteLength!==size+tw*th*4)throw new DOMException("Composite","DataError");
          // withCanvases retires the packet as soon as the full-sized
          // pixels have been drawn. Only the small independent copy lives on.
          const copy=new Uint8ClampedArray(bytes.buffer,bytes.byteOffset+size,tw*th*4).slice();
          thumbnail={image:new ImageData(copy,tw,th),long,side,tw,th};
        }
        return {typerImage:true,typerDecoded:true,width:w,height:h,data:new Uint8ClampedArray(bytes.buffer,bytes.byteOffset,size)};
      }};
  };
  desktop.preparePsd=(psd,options,features,writer)=>{
    const mode=psd.colorMode??3;
    if((psd.bitsPerChannel??8)!==8||(mode!==1&&mode!==3))return;
    const large=!!options.psb,gray=mode===1,trim=!!options.trimImageData;
    const tasks=new Set();
    let queued=0;
    async function encode(job,target){
      const {node,image,transfer}=job;
      const {width,height,data}=image;
      let packet;
      try{
        const compact=compactCanvas?.(data,true);
        const shared=!!compact&&!gray&&features?.sharedGray===true;
        const request={width,height,target,large,gray,trim,channels:compact?.channels,shared,writer};
        const pending=call("encode/psd",request,compact?.data||data);
        // fetch has taken its own copy. Only compactCanvas owns the short
        // buffer. The original RGBA may still be needed to retry the save.
        if(compact)retirePixels(compact.data);
        packet=await pending;
      }
      catch{ /* Send the original snapshot to the worker for compression. */ }
      // Remove the task synchronously with delivery. A .finally()
      // handler would leave a tick in which an already completed job
      // could acquire a port and the worker would never get a message.
      tasks.delete(job);queued-=data.byteLength;
      if(job.deliver){
        const retry=job.retry;
        job.deliver(packet?{typerChannels:packet}:{imageData:retry},packet?.buffer||retry.data.buffer);
        if(packet)retirePixels(retry.data);
      }else if(packet){
        transfer.push(packet.buffer);
        delete node.imageData;
        node.typerChannels=packet;
      }else if(!transfer.includes(data.buffer))transfer.push(data.buffer);
    }
    const outstanding=()=>Array.from(tasks,job=>job.pending);
    return {
      direct:!!writer,
      borrow:writer?parts=>borrowChannels(writer,parts):undefined,
      // Let the PSD worker compress its own small layers while the host
      // finishes the last scanned page or composite. At most two packets
      // can remain pending when the tree leaves the editor.
      stream(transfer){
        if(!tasks.size||typeof MessageChannel!=="function")return;
        const {port1,port2}=new MessageChannel();
        const count=tasks.size;
        let next=0,pending=count;
        for(const job of tasks){
          const id=next++;
          const buffer=job.image.data.buffer;
          // Posting the tree or another failed job can detach this buffer
          // before we hear back. Give a shared snapshot its own retry copy.
          const shared=transfer.includes(buffer)||
            Array.from(tasks).some(other=>other!==job&&other.image.data.buffer===buffer);
          job.retry=shared?{...job.image,data:new Uint8ClampedArray(job.image.data)}:job.image;
          delete job.node.imageData;
          job.node.typerPending=id;
          job.deliver=(image,buffer)=>{
            try{port1.postMessage({id,...image},[buffer]);}
            catch{port1.postMessage({id,error:true});}
            finally{if(--pending===0)port1.close();}
          };
        }
        transfer.push(port2);
        return {count,port:port2};
      },
      afterRead(image){
        if(platform!=="mac"||image.width*image.height<4000000||document.visibilityState!=="visible")return;
        return new Promise(resolve=>{
          const frame=requestAnimationFrame(()=>{clearTimeout(timer);resolve();});
          const timer=setTimeout(()=>{cancelAnimationFrame(frame);resolve();},20);
        });
      },
      async add(node,transfer,index){
        const image=node.imageData;
        if(!image||node.rawData||node.mask||node.realMask||image.data.BYTES_PER_ELEMENT!==1)return false;
        const {width,height}=image,n=width*height;
        if(n<262144||n>33554432||image.data.byteOffset!==0||image.data.buffer.byteLength!==4*n)return false;
        const target=index===-1?"composite":index||options.noBackground?"layer":"background";
        if(target!=="composite"&&options.compress)return false;
        if(target==="composite"&&(width!==psd.width||height!==psd.height))return false;
        const bytes=image.data.byteLength;
        while(tasks.size&&(tasks.size>=2||queued+bytes>96*1024*1024))await Promise.race(outstanding());
        queued+=bytes;
        const job={node,transfer,image};
        tasks.add(job);
        job.pending=encode(job,target);
        return true;
      },
      finish:()=>Promise.all(outstanding())
    };
  };
}
// Pass one compact set of character ranges per edited layer. Keep the
// unedited Photoshop records out of the request, except for their model
// number and text used to verify ownership of that model.
{
  let original;
  const index=n=>Number.isSafeInteger(n)&&n>=0?n:null;
  desktop.readPsdType=async block=>{
    if(!block||typeof block!=="string")return [];
    try{return await call("decode/text-block",{block});}
    catch{return null;}
  };
  desktop.writePsdType=async (root,written,template)=>{
    const existing=typeof root.engineData==="string"&&!!root.engineData;
    if(!written.size)return existing;
    const kept=[],edited=[],edits=[];
    const visit=nodes=>{
      for(const node of nodes||[]){
        if(node.text&&!written.has(node))kept.push(node);
        if(node.children)visit(node.children);
      }
    };
    visit(root.children);
    const ps=window.TypeRPhotoshop;
    const style=s=>[!!s&&s.autoKern==="opticalKern"&&!s.kerning,!s||s.contextualLigatures!==false,
        ps.textLanguageBlockNumber(s&&s.textLanguage)];
    for(const [node,layer]of written){
      const lt=layer.params.layerText,all=lt.textStyleRange||[];
      const first=all[0]?.textStyle;
      const split=node.text.styleRuns&&lt.textKey;
      const ranges=split?all.map(r=>[r.from,r.to,style(r.textStyle)]):[];
      const paragraph=lt.paragraphStyleRange?.[0]?.paragraphStyle;
      const way=ps.verticalOf(lt)?null:ps.textDirectionOf(lt)==="rtl"?1:
        paragraph?.directionType==="dirLeftToRight"?0:null;
      const attributes={prior:index(layer.raw?.text?.index),ranges,way,fallback:style(split?null:first)};
      edits.push({attributes,text:node.text});
      edited.push(node);
    }
    const block=existing?root.engineData:(original??=template());
    let result;
    try{
      result=await call("encode/text-block",{existing,block,edits,
        kept:kept.map(n=>[index(n.text.index),String(n.text.text||"")])});
    }catch{return;}
    if(result?.indices?.length!==edited.length||result?.valid?.length!==kept.length)return;
    const unnumber=node=>{node.text={...node.text,index:-1};};
    kept.forEach((node,i)=>{if(!result.valid[i])unnumber(node);});
    edited.forEach((node,i)=>{
      const assigned=result.indices[i];
      if(assigned<0)unnumber(node);
      else node.text.index=assigned;
    });
    if(result.block)root.engineData=result.block;
    else delete root.engineData;
    return !!result.block;
  };
}
