// Start encoding as each canvas is read. This overlaps composite compression
// with reading the individual layers, and avoids sending the same RGBA bitmap
// through the editor, the dedicated worker and back to the editor.
{
  // Preserve the library's exact transparent-edge cropping for irregular
  // layers. The common full-page scan and background do not need a crop.
  function needsTrim({width,height,data}){
    const unpainted=(p,step,n)=>{
      for(let i=0;i<n;++i,p+=step)if(data[p]!==0)return false;
      return true;
    };
    return unpainted(3,4,width)||unpainted(4*width*(height-1)+3,4,width)||
      unpainted(3,4*width,height)||unpainted(4*width-1,4*width,height);
  }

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
  desktop.preparePsd=(psd,options)=>{
    if((psd.bitsPerChannel??8)!==8||(psd.colorMode??3)!==3)return;
    const large=!!options.psb;
    const tasks=new Set();
    let queued=0;
    async function encode(node,transfer,target,image){
      const {width,height,data}=image;
      let result;
      try{ result=await call("encode/psd",{width,height,target,large},data); }
      catch{
        // Native encoding is optional. If the operation is unsupported, the
        // normal writer gets the original bytes instead.
        transfer.push(data.buffer);
        return;
      }
      transfer.push(result.buffer);
      delete node.imageData;
      const meta=new DataView(result.buffer,result.byteOffset,20);
      const count=meta.getUint32(0,true);
      if(target==="composite"){
        node.typerComposite={alpha:count===4,data:result.subarray(20)};
        return;
      }
      const channels=[];
      let offset=20;
      for(let i=0;i<count;++i){
        const length=meta.getUint32(4+i*4,true);
        channels.push({id:i+3-count,compression:1,data:result.subarray(offset,offset+length)});
        offset+=length;
      }
      node.top|=0; node.left|=0;node.right=node.left+width;node.bottom=node.top+height;
      node.rawData={colorMode:3,bitsPerChannel:8,large,channels};
    }
    return {
      // Share a large readback and its native upload across two frames.
      // Keep saving even if the user hides the window between the two.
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
        if(target!=="composite"&&(options.compress||(options.trimImageData&&needsTrim(image))))return false;
        if(target==="composite"&&(width!==psd.width||height!==psd.height))return false;
        const bytes=image.data.byteLength;
        while(tasks.size&&(tasks.size>=2||queued+bytes>96*1024*1024))await Promise.race(tasks);
        queued+=bytes;
        const task=encode(node,transfer,target,image).finally(()=>{tasks.delete(task);queued-=bytes;});
        tasks.add(task);
        return true;
      },
      finish:()=>Promise.all(tasks)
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
