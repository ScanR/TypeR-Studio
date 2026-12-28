// Several Rust threads for the kernels that must finish inside the current
// event. The page's thread reads canvas bands and writes the results while
// the crew computes, so a full page costs little more than its transfer.
// Without shared memory every caller keeps its single-threaded path.
const crew=(()=>{
  const SLOTS=12,INTS=8,HEAD=16,STEPS=256,DATA=65536;
  const FREE=0,READY=1,BUSY=2,DONE=3,FAILED=4;
  // Each slot holds a small program: planes to fill, exports to call, and
  // the plane to hand back. Offsets are relative to the slot's own bytes.
  function execute(api,buffer,slot,names,layout){
    const [ints,head,steps,slots]=layout;
    const info=new Int32Array(buffer,(head+slot*ints)*4,ints);
    const base=info[1],n=info[2];
    const program=new Float64Array(buffer,(head+slots*ints)*4+slot*steps*8,steps);
    const target=(plane,count,size)=>{
      const at=api.plane(plane,count);
      return new Uint8Array(api.memory.buffer,at,size);
    };
    for(let i=0;i<n;){
      const code=program[i++];
      if(code<0){
        const plane=program[i++],count=program[i++],at=program[i++],size=program[i++];
        const view=target(plane,count,size);
        view.set(new Uint8Array(buffer,at<0?-at:base+at,size));
      }else{
        const args=program.slice(i+1,i+1+program[i]);
        i+=1+args.length;
        if(api[names[code]](...args)===0)return false;
      }
    }
    const size=info[4];
    new Uint8Array(buffer,base+info[3],size).set(target(info[5],size/4,size));
    return true;
  }
  // WebKit compiles a kernel for speed only after it has run for a while.
  // One thread rehearses small pictures when the first crew starts. The
  // compiled code belongs to the module, so every thread gets it.
  function rehearse(api){
    const w=256,h=96,size=w*h;
    const paint=(n,alpha,colour)=>{
      const at=api.plane(0,n),view=new Uint32Array(api.memory.buffer,at,n);
      for(let i=0;i<n;i++){
        const v=Math.imul(i,2654435761)>>>8;
        view[i]=(colour?v&0xffffff:(v&255)*0x10101)|(alpha?i<<24:0xff000000);
      }
    };
    const turn=[.8,.21,-.21,.8,20,0,0],zoom=[1.4,.2,-.2,1.4,20,0,0];
    const programs=[];
    for(const [alpha,colour]of [[0,0],[0,1],[1,1]]){
      programs.push([alpha,colour,"scale_strip",[w,h,w/2,h/2,0,0,w/2,h/2,0,h/2],size/4]);
      programs.push([alpha,colour,"scale_strip",[w,h,200,75,0,0,200,75,0,75],15000]);
      programs.push([alpha,colour,"scale_strip",[w,h,384,144,0,0,384,144,0,144],384*144]);
      for(const m of [turn,zoom])programs.push([alpha,colour,"transform_strip",[w,h,320,120,0,0,w,h,...m,0,120],38400]);
    }
    for(const [alpha,colour,name,args,out]of programs){
      const end=performance.now()+3;
      let rounds=0;
      do{
        paint(size,alpha,colour);
        api.plane(1,out);
        api[name](...args);
      }while(++rounds<4||performance.now()<end&&rounds<24);
    }
  }
  function attend(execute,rehearse){
    onmessage=({data:{module,memory,names,layout,first}})=>{
      const [ints,head,,slots]=layout;
      const api=new WebAssembly.Instance(module,{math:Math}).exports;
      if(first)try{rehearse(new WebAssembly.Instance(module,{math:Math}).exports);}catch{ /* Only a warm-up. */ }
      const board=new Int32Array(memory.buffer);
      Atomics.add(board,2,1);
      while(!Atomics.load(board,1)){
        const turn=Atomics.load(board,0);
        let worked=false;
        for(let s=0;s<slots;s++){
          const at=head+s*ints;
          if(Atomics.compareExchange(board,at,1,2)!==1)continue;
          worked=true;
          let done=false;
          try{done=execute(api,memory.buffer,s,names,layout);}catch{ /* The page repeats this band. */ }
          Atomics.compareExchange(board,at,2,done?3:4);
        }
        if(!worked)Atomics.wait(board,0,turn);
      }
      close();
    };
  }
  const layout=[INTS,HEAD,STEPS,SLOTS];
  const seats=Math.max(1,Math.min(4,(navigator.hardwareConcurrency||4)-2));
  let module,names,codes,memory,board,workers,timer,url,trained=false,used=0,refused=typeof WeakRef!=="function";
  function dismiss(){
    clearTimeout(timer);
    timer=null;
    if(!workers)return;
    Atomics.store(board,1,1);
    Atomics.notify(board,0);
    for(const worker of workers)worker.terminate();
    workers=memory=board=null;
  }
  function rest(){
    const left=used+6000-performance.now();
    if(left>0)timer=setTimeout(rest,left);
    else dismiss();
  }
  // Starting costs about a millisecond and answers from the next task on.
  // Call it when a gesture begins, well before the command that needs it.
  function warm(){
    used=performance.now();
    if(refused||workers||!module)return;
    try{
      memory=new WebAssembly.Memory({initial:2,maximum:4096,shared:true});
      board=new Int32Array(memory.buffer);
      url ||= URL.createObjectURL(new Blob(["("+attend+")("+execute+","+rehearse+");"],{type:"text/javascript"}));
      workers=[];
      for(let i=0;i<seats;i++){
        const worker=new Worker(url,{name:"typer-crew"});
        workers.push(worker);
        worker.postMessage({module,memory,names,layout,first:!trained&&!i});
      }
      trained=true;
      timer ||= setTimeout(rest,6000);
    }catch{
      // Shared memory is off in this web view.
      refused=true;
      for(const worker of workers||[])worker.terminate();
      workers=memory=board=null;
    }
  }
  function enlist(compiled){
    module=compiled;
    names=WebAssembly.Module.exports(module).filter(e=>e.kind==="function").map(e=>e.name);
    codes=new Map(names.map((name,i)=>[name,i]));
    // An empty window needs no threads. See also preparePage in raster.js.
    const wake=()=>{if(window.TypeRPhotoshop?.app.docs.length)warm();};
    for(const event of ["pointerdown","keydown","wheel","pointermove"])
      addEventListener(event,wake,{capture:true,passive:true});
  }
  // Asking also starts one, for the commands that follow.
  const present=()=>{
    warm();
    return !!workers&&Atomics.load(board,2)>0;
  };
  // `count` bands, each with at most `size` bytes of its own. prepare(i,job)
  // describes a band on the page's thread and finish(i,bytes) receives the
  // result, in any order. When bands read the same pixels, `common` holds
  // them once: {bytes,parts,load(i,view),needs(i)}, where band i can start
  // after its first needs(i) parts.
  function run(api,{count,size,common,prepare,finish}){
    if(!present())return false;
    const slots=Math.min(SLOTS,count,seats+2),room=Math.ceil(size/64)*64;
    const start=DATA+Math.ceil((common?.bytes||0)/64)*64;
    const need=Math.ceil((start+slots*room)/65536)-memory.buffer.byteLength/65536;
    if(need>0){
      try{memory.grow(need);}catch{return false;}
    }
    const buffer=memory.buffer;
    board=new Int32Array(buffer);
    const own=new Array(slots).fill(-1);
    let next=0,finished=0,loaded=0,okay=true,idle=0,since=0;
    const job={
      write(...values){
        if(this.n+values.length>STEPS)throw Error("Band program too long");
        this.program.set(values,this.n);
        this.n+=values.length;
      },
      // Fill a plane from the band's own copy, or from the common pixels.
      input(plane,pixels,data){
        const bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
        if(this.at+bytes.length>room)throw Error("Band too large");
        new Uint8Array(buffer,this.base+this.at,bytes.length).set(bytes);
        this.write(-1,plane,pixels,this.at,bytes.length);
        this.at+=Math.ceil(bytes.length/16)*16;
      },
      share(plane,pixels,at,length){this.write(-1,plane,pixels,-DATA-at,length);},
      size(plane,pixels){this.write(-1,plane,pixels,0,0);},
      call(name,...args){this.write(codes.get(name),args.length,...args);},
      output(plane,length){this.plane=plane;this.length=length;}
    };
    const table=s=>(HEAD+SLOTS*INTS)*4+s*STEPS*8;
    const take=s=>{
      try{return execute(api,buffer,s,names,layout);}catch{return false;}
    };
    const settle=(s,done)=>{
      const at=HEAD+s*INTS;
      if(done&&okay)finish(own[s],new Uint8Array(buffer,board[at+1]+board[at+3],board[at+4]));
      else okay=false;
      own[s]=-1;
      Atomics.store(board,at,FREE);
      finished++;
    };
    try{
      while(finished<count&&(okay||own.some(i=>i>=0))){
        let moved=false,open=-1,ready=-1;
        for(let s=0;s<slots;s++){
          if(own[s]<0){open=s;continue;}
          const state=Atomics.load(board,HEAD+s*INTS);
          if(state===DONE||state===FAILED){settle(s,state===DONE||take(s));open=s;moved=true;}
          else if(state===READY&&(ready<0||own[s]<own[ready]))ready=s;
        }
        if(okay&&open>=0&&next<count&&(!common||common.needs(next)<=loaded)){
          const at=HEAD+open*INTS;
          Object.assign(job,{base:start+open*room,at:0,n:0,program:new Float64Array(buffer,table(open),STEPS)});
          prepare(next,job);
          const out=job.at;
          if(out+job.length>room)throw Error("Band too large");
          board.set([job.base,job.n,out,job.length,job.plane],at+1);
          own[open]=next++;
          Atomics.store(board,at,READY);
          Atomics.add(board,0,1);
          Atomics.notify(board,0,1);
          idle=0;
          continue;
        }
        if(okay&&common&&loaded<common.parts){
          common.load(loaded++,new Uint8Array(buffer,DATA,common.bytes));
          idle=0;
          continue;
        }
        if(moved){idle=0;continue;}
        if(ready>=0&&Atomics.compareExchange(board,HEAD+ready*INTS,READY,BUSY)===READY){
          settle(ready,take(ready));
          idle=0;
          continue;
        }
        // Every remaining band is being computed. A thread which never
        // answers must not freeze the editor. Its inputs are still here.
        if(!idle++)since=performance.now();
        else if(idle%4096===0&&performance.now()-since>1500){
          for(let s=0;s<slots;s++)if(own[s]>=0&&Atomics.compareExchange(board,HEAD+s*INTS,BUSY,FREE)===BUSY)settle(s,take(s));
          refused=true;
        }
      }
    }catch{okay=false;}
    if(!okay||refused){
      // A band may still be running. Never reuse this memory.
      dismiss();
      return okay&&finished===count;
    }
    used=performance.now();
    return true;
  }
  return {enlist,warm,run,present,get seats(){return seats;}};
})();
