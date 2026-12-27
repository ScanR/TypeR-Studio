// Start encoding as each canvas is read. This overlaps composite compression
// with reading the individual layers, and avoids sending the same RGBA bitmap
// through the editor, the dedicated worker and back to the editor.
{
  // Only for the panel's text scans and detached metadata preflight.
  // Never add this private representation to the chapter or recent files.
  desktop.psdMetadata=(handle,typed=false)=>{
    if(handle?.typerRustHandle!==1||!/[.]ps[db]$/i.test(handle.name))return;
    return call("decode/psd-text",{key:handle.key,typed}).then(source=>
      source instanceof Uint8Array?new File([source],handle.name):window.TypeRPSD.readText(null,null,source))
      .catch(()=>handle.getFile());
  };

  // This descriptor is private to the editor. A user-visible getFile()
  // remains a real, immutable File with the browser's slice/clone semantics.
  desktop.psdSource=(file,grant)=>{
    if(!window.TypeRPSD?.readIndexed||file.size<1048576||typeof FinalizationRegistry!=="function")return;
    Object.defineProperties(file,{
      arrayBuffer:{value:async()=>(await desktop.sourceBlob(file)).arrayBuffer()},
      slice:{value:(start,end)=>({arrayBuffer:async()=>{
        if(start>=0&&end>=start&&end<=file.size&&end-start<=64*1024*1024)
          return (await call("fs/read",{...grant,offset:start,length:end-start})).buffer;
        return (await desktop.sourceBlob(file)).slice(start,end).arrayBuffer();
      }})}
    });
    return file;
  };
  const dispose=id=>call("decode/psd-release",{snapshot:id}).catch(()=>{});
  const originals=typeof FinalizationRegistry==="function"?new FinalizationRegistry(dispose):null;
  desktop.psdIndex=async file=>{
    const ref=fileKeys.get(file);
    if(!originals||!file.metadataOnly||!ref?.stamp)return;
    const bytes=await call("decode/psd-index",ref);
    if(!bytes||bytes.length<58)return;
    const offset=bytes.length-32;
    const snapshot=new TextDecoder().decode(bytes.subarray(offset));
    const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+offset);
    const original={
      snapshot,
      slice(start,end){
        // Keep the original open for as long as any layer refers to an
        // untouched compressed channel, even after an atomic Save As.
        const pinned=this;
        return {async arrayBuffer(){
          const bytes=await call("decode/psd-range",{snapshot:pinned.snapshot,start,end});
          return bytes.buffer;
        }};
      }
    };
    originals.register(original,snapshot,original);
    fileKeys.set(original,{snapshot});
    return {buffer,original,abort(){originals.unregister(original);dispose(snapshot);}};
  };

  // A worker can ask to decode regions of this one snapshot. It never
  // receives the session credential, paths or a general file grant.
  desktop.psdReader=file=>{
    const ref=fileKeys.get(file);
    if(!ref)return null;
    const {port1,port2}=new MessageChannel();
    port1.onmessage=async({data:{depth,large,regions,merged,alpha}})=>{
      try{
        const bytes=merged?await call("decode/psd-merged",{...ref,alpha}):await call("decode/psd",{...ref,depth,large,regions});
        port1.postMessage({buffer:bytes.buffer},[bytes.buffer]);
      }catch{port1.postMessage({});}
    };
    return {port:port2,close:()=>port1.close()};
  };
  desktop.preparePsd=(psd,options,features)=>{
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
        const request={width,height,target,large,gray,trim,channels:compact?.channels,shared};
        packet=await call("encode/psd",request,compact?.data||data);
      }
      catch{ /* Send the original snapshot to the worker for compression. */ }
      // Remove the task synchronously with delivery. A .finally()
      // handler would leave a tick in which an already completed job
      // could acquire a port and the worker would never get a message.
      tasks.delete(job);queued-=data.byteLength;
      if(job.deliver){
        job.deliver(packet?{typerChannels:packet}:{imageData:image},packet?.buffer||data.buffer);
      }else if(packet){
        transfer.push(packet.buffer);
        delete node.imageData;
        node.typerChannels=packet;
      }else transfer.push(data.buffer);
    }
    const outstanding=()=>Array.from(tasks,job=>job.pending);
    return {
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
