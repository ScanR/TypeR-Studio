"use strict";
// Unlike macOS, Linux assigns all of the webview and renderer helpers to the
// application cgroup. Include helpers born after the initial sample and CPU
// from processes that already exited, without counting shared buffers twice.
const fs=require("node:fs"),path=require("node:path");
const active=new Map();
function make(exe,target){
  const root=process.env.TYPER_BENCH_CGROUP;
  if(!root||!path.resolve(root).startsWith("/sys/fs/cgroup/"))throw Error("Run the benchmarks through bash benchmarks/linux.sh");
  const dir=fs.mkdtempSync(path.join(root,"app-"));
  const file=key=>path.join(dir,key);
  const read=key=>fs.readFileSync(file(key),"utf8").trim();
  const number=(text,what)=>{
    const value=Number(text.match(new RegExp("^"+what+" (\\d+)$","m"))?.[1]);
    if(!Number.isFinite(value))throw Error("Missing cgroup counter "+what);
    return value;
  };
  const measure=()=>{
    const stat=read("memory.stat");
    // All anonymous pages and shared-memory buffers, excluding the file
    // cache, kernel bookkeeping and executable mappings.
    return number(stat,"anon")+number(stat,"shmem");
  };
  const attach=app=>{
    const pid=app.child.pid;
    active.set(pid,measure);
    app.child.once("exit",()=>active.delete(pid));
    app.memory=()=>{
      const pids=read("cgroup.procs").split(/\s+/).map(Number);
      if(!pids.includes(pid))throw Error("The application left its cgroup");
      const processes=[pid,...pids.filter(p=>p!==pid)].map(pid=>{
        let name;
        try{
          const command=fs.readFileSync("/proc/"+pid+"/cmdline","utf8").replaceAll("\0"," ");
          const role=command.match(/(?:^| )--type=([\w-]+)/)?.[1];
          name=role||path.basename(command.split(" ")[0]);
        }catch{}
        return {pid,name:name||"exited"};
      });
      const needed=target==="rust"?["WebKitNetworkProcess","WebKitWebProcess"]:["renderer"];
      if(!needed.every(role=>processes.some(p=>p.name===role)))
        throw Error("Incomplete process group "+JSON.stringify(processes));
      return {processes,physical:measure(),cpu_ns:number(read("cpu.stat"),"usage_usec")*1000,
        source:"cgroup-v2-anon+shmem"};
    };
  };
  return {command:{exe:"/bin/sh",args:["-ec",'echo $$ > "$1"; exec "$2"',"typer-bench",file("cgroup.procs"),exe]},attach};
}
async function monitor(pids) {
  const measure=active.get(pids[0]);
  if(!measure)throw Error("Missing benchmark cgroup");
  let peak=0,total=0,count=0,failure;
  const sample=()=>{
    const value=measure();
    peak=Math.max(peak,value);
    count++;total+=value;
  };
  sample();
  const timer=setInterval(()=>{
    try{sample();}
    catch(error){failure=error;clearInterval(timer);}
  },10);
  return async()=>{
    clearInterval(timer);
    if(failure)throw failure;
    sample();
    return {peak,mean:total/count,count};
  };
}
module.exports={make,monitor};
