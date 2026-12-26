// Runs only in the provider's own top-level document. This window does not
// receive the editor protocol, native commands or any grant to local files.
const {base64,unbase64}=require("./provider-bytes");
const jobs=new Map();
const post=window.ipc.postMessage.bind(window.ipc);
const respond=(seq,result)=>post(JSON.stringify({seq,result,nonce}));
const service=(()=>{
  if (provider==="firefly") {
    const {readSession,readGenerationContext}=require("./firefly-session-context");
    const {fetchCredits}=require("./firefly-credits");
    const {createClient,FireflyError}=require("./firefly-client");
    const session=()=>{
      const active=readSession();
      if (!active?.token || !(active.expires>Date.now()+15000))throw new FireflyError("adobeauth","Sign in to Adobe Firefly.");
      return active;
    };
    const client=createClient({credentials:async()=>({...session(),...await readGenerationContext()}),fetch:(...args)=>fetch(...args)});
    return {
      async connected(){return Boolean(session());},
      credits:signal=>fetchCredits((...args)=>fetch(...args),session().token,signal),
      generate:async(request,signal)=>({value:await client.generate(request,signal)}),
      error:FireflyError
    };
  }
  const {createService,pageCall}=require("./gemini-core");
  const protocol=require("./gemini-protocol");
  const {GeminiError}=protocol;
  const conversation=crypto.randomUUID().toUpperCase();
  const call=async(request,signal)=>{
    signal?.throwIfAborted();
    const response=await pageCall(request,signal);
    signal?.throwIfAborted();
    if(response.error) throw new GeminiError("googleauth","Sign in to Google in Generative Fill settings.");
    return response;
  };
  const session=async()=>{
    const result=await call({kind:"session"});
    return {connected:result.signedIn,language:result.language};
  };
  const {generate}=createService({call,conversation,requestFetch:(...args)=>fetch(...args),session});
  return {
    async connected(){return (await session()).connected;},
    async usage(signal){
      const answer=await call({kind:"post",...protocol.usageRequest(conversation)},signal);
      return answer.status===200 ? protocol.readUsage(answer.text) : null;
    },
    generate,error:GeminiError
  };
})();
let last;
const check=async()=>{
  let connected=false;
  try {connected=!!await service.connected();}catch{}
  if (last!==connected){last=connected;post(JSON.stringify({nonce,connected}));}
};
const handle=async(token,command)=>{
  if (token!==nonce || location.origin!==origin) return;
  const {seq,action,request}=command;
  if (action==="cancel"){jobs.get(seq)?.abort();return;}
  if (!["generate","credits","usage"].includes(action))return;
  const controller=new AbortController();
  jobs.set(seq,controller);
  try {
    if (action==="generate"){
      request.image=unbase64(request.image);
      if (request.mask!==undefined)request.mask=unbase64(request.mask);
      const result=await service.generate(request,controller.signal);
      controller.signal.throwIfAborted();
      respond(seq,{ok:true,value:base64(result.value),reduced:!!result.reduced});
    }else{
      const data=await service[action](AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]));
      respond(seq,data ? {status:"ready",...data,updatedAt:Date.now()} : {status:"unavailable"});
    }
  } catch(e) {
    if(action!=="generate") respond(seq,{status:"unavailable"});
    else if(controller.signal.aborted) respond(seq,{ok:false,kind:"cancelled"});
    else if(e instanceof service.error) respond(seq,{ok:false,kind:e.kind,message:e.message?.slice(0,500)});
    else respond(seq,{ok:false,kind:"network",message:"Service unavailable."});
  } finally {jobs.delete(seq);}
};
Object.defineProperty(window,"__typerProvider",{value:handle});
const poll=async()=>{await check();setTimeout(poll,last?60000:1500);};
addEventListener("load",poll,{once:true});
