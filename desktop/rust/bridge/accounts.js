// The editor only learns whether the session is connected, the user's quota
// and the resulting pixels. It has no reference to the sign-in webview.
const base64Of=bytes=>{
  if (typeof bytes.toBase64==="function") return bytes.toBase64();
  let data="";
  for(let i=0;i<bytes.length;i+=32768)data+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return btoa(data);
};
const accounts=new Map();
let sequence=0;
listen("account-reply",({seq,result})=>{
  const resolve=accounts.get(seq);
  if (!resolve) return;
  accounts.delete(seq);
  resolve(result);
});
for (const provider of ["gemini","firefly"]){
  const ask=(action,params={})=>new Promise((resolve,reject)=>{
    const seq=++sequence;
    accounts.set(seq,resolve);
    try {send("account",{provider,seq,action,...params});} catch(e){accounts.delete(seq);reject(e);}
  });
  const api=desktop[provider]={
    status:()=>ask("status"),
    connect:()=>ask("connect"),
    disconnect:()=>ask("disconnect"),
    cancel:id=>send("account",{provider,action:"cancel",id}),
    onState:fn=>listen(provider+"-state",fn),
    generate:async (id,{model,prompt,image,mask,size})=>{
      const valid=part=>part instanceof Uint8Array && part.byteLength<=32*1024*1024;
      if (!valid(image) || (mask!=null && !valid(mask)) || typeof prompt!=="string" || prompt.length>32000)
        return {ok:false,kind:"other",message:"Invalid image request."};
      const response=await ask("generate",{id,request:{model,prompt,size,image:base64Of(image),mask:mask?base64Of(mask):undefined}});
      if (response.ok) response.value=typeof Uint8Array.fromBase64==="function" ? Uint8Array.fromBase64(response.value) :
        Uint8Array.from(atob(response.value),ch=>ch.charCodeAt(0));
      return response;
    },
  };
  if (provider==="gemini"){
    api.maxConcurrent=2;
    api.usage=()=>ask("usage");
  } else api.credits=()=>ask("credits");
}
