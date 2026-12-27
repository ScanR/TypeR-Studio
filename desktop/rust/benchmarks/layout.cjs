"use strict";
module.exports=async function layout(art){
  const PS=TypeRPhotoshop,ops=PS.ops,ID=TypeRInDesign;
  const picture=Uint8Array.from(atob(art),c=>c.charCodeAt(0));
  const folder="Dialogues.idml",entries=[],docs=[];
  await TypeRFonts.ready(["WildjessNormal"]);
  Object.assign(PS.app.textDefaults,{font:"WildjessNormal",family:"Wildjess",style:"Normal",size:21});
  try{
    const pages=24,perPage=8;
    for(let i=0;i<pages;i++){
      const doc=ops.newDocument({name:"Page "+(i+1),width:860,height:1290,resolution:72,background:"#ffffff"});
      docs.push(doc);
      for(let j=0;j<perPage;j++){
        const text=(i+1)+"."+(j+1)+" Ça a marché !";
        ops.newText(180+365*(j%2),155+280*(j>>1),text,{width:240,height:98,autoHeight:false,verticalAlign:"top"},"horizontal");
      }
      entries.push({doc,picture});
    }
    await new Promise(requestAnimationFrame);
    const start=performance.now();
    const blob=await ID.exportPackage(folder,entries);
    const middle=performance.now();
    const read=await ID.read(new File([blob],folder));
    const end=performance.now();
    const book=read.model;
    if(book.pages.size!==pages||book.stories.size!==pages*perPage||read.embedded!==pages)throw Error("Missing IDML data");
    const text=Array.from(book.stories.values(),v=>Array.from(v.el.getElementsByTagName("Content"),el=>el.textContent).join("")).sort();
    const raw=Array.from(book.spreads,s=>s.doc.getElementsByTagName("Contents")[0].textContent.replace(/\s+/g,""));
    if(raw.some(b=>b!==art))throw Error("Embedded image bytes differ");
    const bytes=new TextEncoder().encode(JSON.stringify(text));
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("");
    return {ms:end-start,write:middle-start,read:end-middle,size:blob.size,hash,stories:text.length,embedded:read.embedded};
  }finally{for(const doc of docs)ops.closeDoc(doc);}
};
