"use strict";
module.exports=async function saveLocal({large=false,kind="color",extension="psd",runs=3,mode="editor",reopen=false,details=true,layers=1,full=true}){
  const PS=TypeRPhotoshop,ops=PS.ops,desktop=window.TypeRDesktop;
  const w=large?2400:851,h=large?3500:711;
  const name="Scan."+extension,gray=kind==="gray";
  let doc=ops.newDocument({name,width:w,height:h,resolution:300,background:"#ffffff"});
  const src=PS.newCanvas(w,h),ctx=src.getContext("2d");
  const trim=kind==="trim";
  const rect=trim?[45,81,w-92,h-137]:[0,0,w,h];
  const image=ctx.createImageData(rect[2],rect[3]);
  const pack=new Uint32Array(image.data.buffer);
  let seed=45;
  for(let i=0;i<pack.length;i++){
    const v=seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    pack[i]=kind==="blank"?0:kind==="flat"?0xffaaaaaa:(gray||kind==="mono")?0xff000000|((v>>>24)*65793):v|0xff000000;
  }
  ctx.putImageData(image,rect[0],rect[1]);
  const layer=PS.newRaster("Scan",{bitmap:src,left:trim?-7:0,top:trim?15:0});
  PS.commitEdit(doc,"Add",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
  if(kind==="mask"){
    ops.rectangle(19,5,w-38,h-29);
    ops.addMask("revealSelection",[layer.id]);
    ops.quietSelection(null,"Deselect");
  }
  let story;
  if(layers){
    for(let i=0;i<layers;i++)story=ops.newText(180+(i*321%Math.max(1,w-440)),160+(i*319%Math.max(1,h-220)),"Ici, la page "+i+".");
  }
  const hashes=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),b=>b.toString(16).padStart(2,"0")).join("");
  const raw=[];
  let row;
  if(gray)PS.commitEdit(doc,"Gray",{colorMode:PS.GRAYSCALE});
  const old=Worker.prototype.postMessage;
  const pre=desktop.psdWriter;
  const saveRaw=mode!=="editor";
  let handle=saveRaw?await showSaveFilePicker({suggestedName:name}):null;
  if(handle)doc.handle=handle;
  Worker.prototype.postMessage=function(v,...args){
    if(v.type==="write"&&row){
      const layers=v.payload.psd.children;
      const scan=layers.find(n=>n.name==="Scan");
      row.reused=!!scan?.rawData;
      row.borrowed=!!scan?.rawData?.channels?.some(c=>c.data?.slot);
      row.direct=!!v.payload.direct;
      row.psb=!!v.payload.options.psb;
      row.mode=v.payload.psd.colorMode;
      if(row.direct&&mode==="fallback")throw Error("forced fallback");
    }
    return old.call(this,v,...args);
  };
  if(pre)desktop.psdWriter=function(...args){
    const writer=pre(...args);
    if(!writer)return;
    const commit=writer.store;
    writer.store=async data=>{
      row.plan=data.length;
      const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
      const n=view.getUint32(4,true);
      row.slots=Array.from({length:n+1},(_,i)=>view.getUint32(20+12*i,true)).filter(Boolean).length;
      return commit(data);
    };
    return writer;
  };
  try{
    for(let i=0;i<runs;i++){
      if(i&&story)ops.setText(story.id,"Prise "+i+".");
      if(i&&!story)ops.newLayer("Calque "+i);
      row={};
      const start=performance.now();
      if(saveRaw){
        const writer=desktop.psdWriter(handle);
        try{
          const answer=await TypeRPSD.write(doc,name,writer);
          if(answer!==writer.file){
            await writer.abort();
            const file=await handle.createWritable();
            await file.write(answer);
            await file.close();
          }
        }finally{await writer.abort();}
      }else{
        if(!await (i?TypeRApp.save():TypeRApp.saveAs()))throw Error("Save refused");
        handle=doc.handle;
      }
      const elapsed=performance.now()-start;
      const stat=await (desktop.fileInfo?.(handle)||handle.getFile());
      const saved={...row,ms:elapsed,size:stat.size,dirty:PS.isDirty(doc),registered:!!PS.app.files.get(doc.path)?.metadataOnly};
      row=null;
      if(details){
        const file=await handle.getFile(),bytes=new Uint8Array(await file.arrayBuffer());
        saved.file=typeof File==="function"&&file instanceof File;
        if(full){
          const lib=await TypeRPSD.library();
          const root=lib.readPsd(bytes,{useRawData:true,skipCompositeImageData:true,skipThumbnail:true});
          const scan=root.children.find(n=>n.name==="Scan");
          const pix=lib.getLayerImageData(scan);
          saved.modified=!!scan.text;
          saved.rect=[scan.left,scan.top,scan.right,scan.bottom];
          saved.exact=kind==="blank"?!pix||!pix.width:!!pix&&pix.data.length===image.data.length&&image.data.every((v,i)=>pix.data[i]===v);
        }
        saved.sha=await hashes(bytes);
        if(i===runs-1){
          const expected=await TypeRPSD.write(doc,name);
          const next=new Uint8Array(expected.buffer||expected,expected.byteOffset||0,expected.byteLength);
          saved.reference=await hashes(next);
          saved.diff=bytes.findIndex((v,i)=>v!==next[i]);
        }
      }
      raw.push(saved);
      if(reopen&&!i&&runs>1){
        ops.closeDoc(doc);
        const file=await desktop.openSource(handle);
        doc=await ops.openBlob(file,name,undefined,handle);
        story=doc.state.layers.find(l=>l.kind==="text");
      }
    }
    return raw;
  }finally{ops.closeDoc(doc);Worker.prototype.postMessage=old;if(pre)desktop.psdWriter=pre;}
};
