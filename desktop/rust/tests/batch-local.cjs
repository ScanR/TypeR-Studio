"use strict";
async function batch({formats={jpeg:false,png:false,webp:false,psd:true},source="folder",watch=false}={}){
  const api=TypeRDesktop,root=window.benchDirectory;
  const before=api.copyPsd,writer=api.psdWriter;
  const prior=window.showDirectoryPicker;
  let copied=0,encoded=0,files=0,scans=0;
  const check=api.psdCopyInfo;
  if(before&&watch){
    api.psdCopyInfo=async file=>{
      const info=await check(file);
      if(info)scans++;
      return info;
    };
    api.copyPsd=async(...args)=>{
      const result=await before(...args);
      if(result)copied++;
      return result;
    };
    api.psdWriter=handle=>{
      const sink=writer(handle);
      if(!sink)return;
      const save=sink.store;
      sink.store=async data=>{encoded++;return save(data);};
      return sink;
    };
  }
  window.showDirectoryPicker=async()=>root;
  localStorage.setItem("typer.web.batchSave",JSON.stringify({
    source,target:"same",formatFolders:true,formats,
  }));
  const find=selector=>document.querySelector("#modal[open] "+selector);
  const wait=async ready=>{
    const timeout=performance.now()+8000;
    for(;;){
      const value=ready();
      if(value)return value;
      if(performance.now()>timeout)throw Error("Batch dialog: "+document.querySelector("#modal[open]")?.textContent?.slice(0,320));
      await new Promise(resolve=>setTimeout(resolve,16));
    }
  };
  try{
    const going=TypeRApp.batchSave();
    const pick=await wait(()=>find(".bsave__folder button"));
    if(source==="folder")pick.click();
    const ok=await wait(()=>find(".modal__foot .btn--main:not([disabled])"));
    const t0=performance.now();
    ok.click();
    let done=false,replace=false;
    going.finally(()=>{done=true;});
    for(let i=0;i<180&&!done;i++){
      if(find(".batch ul")){
        replace=true;
        find(".modal__foot .btn--main").click();
      }
      await new Promise(resolve=>setTimeout(resolve,8));
    }
    await going;
    const ms=performance.now()-t0;
    const dir=await root.getDirectoryHandle("PSD");
    for await(const entry of dir.values())if(entry.kind==="file")files++;
    return {copied,encoded,files,ms,replace,scans};
  }finally{
    window.showDirectoryPicker=prior;
    if(before&&watch){api.copyPsd=before;api.psdWriter=writer;api.psdCopyInfo=check;}
  }
}
module.exports=batch;
