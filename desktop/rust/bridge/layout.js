// Word splitting and font metrics come from the same dictionaries and
// fonts the editor uses for drawing. Keep callbacks local to one operation,
// including when a font resolver re-enters the paragraph engine.
(()=>{
  let module,idle;
  desktop.layoutReady=call("layout").then(bytes=>WebAssembly.compile(bytes)).then(m=>{
    module=m;return true;
  }).catch(()=>false);
  function engine(callbacks,work){
    if(!module)return;
    const slot=idle||{current:null};
    idle=null;
    try{
      slot.api??=new WebAssembly.Instance(module,{measure:{
        width:(a,b,mode)=>slot.current.width(a,b,mode),
        margin:i=>slot.current.insets(i).total,
        candidates:(from,to)=>{
          slot.cuts=slot.current.cuts(from,to);
          return slot.cuts.length;
        },
        cut:i=>slot.cuts[i]
      }}).exports;
      slot.current=callbacks;
      const result=work(slot.api);
      if(slot.api.memory.buffer.byteLength<=4*1024*1024)idle=slot;
      return result;
    }finally{
      slot.current=slot.cuts=null;
    }
  }
  function classes(api,n){
    const p=api.text_classes(n);
    if(p)return new Uint8Array(api.memory.buffer,p,n);
  }
  function directions(api,text,kindOf,carry,join,letters){
    const out=classes(api,text.length);
    if(!out)return false;
    for(let i=0;i<text.length;i++){
      const c=text[i];
      let v=4;
      if(!i||!carry.test(c)){
        const k=kindOf(String.fromCodePoint(text.codePointAt(i)));
        v=k==="l"?1:k==="r"?2:k==="n"?3:0;
      }
      if(letters){
        if(/\s/.test(c))v|=16;
        if(join.test(c))v|=32;
      }
      out[i]=v;
    }
    if(letters){
      let at=0;
      for(const s of letters){out[at]|=64;at+=s.length;}
    }
    return true;
  }
  // A dictionary is immutable after loading and is shared by the Line
  // Breaks palette, automatic lettering and paragraph hyphenation.
  const loading=new Map();
  async function dictionary(language){
    if(loading.has(language))return loading.get(language);
    const task=(async()=>{
      if(!await desktop.layoutReady)return;
      const bytes=await call("dictionary",{language});
      const api=new WebAssembly.Instance(module,{measure:{width:()=>0,candidates:()=>0,margin:()=>0,cut:()=>0}}).exports;
      const ptr=api.language_bytes(bytes.length);
      if(!ptr)return;
      new Uint8Array(api.memory.buffer,ptr,bytes.length).set(bytes);
      if(!api.language_ready())return;
      return function points(word,mode=0){
        if(!word||word.length<4||word.length>1048576)return [];
        const p=api.word_input(word.length);
        const dst=new Uint16Array(api.memory.buffer,p,word.length);
        for(let i=0;i<word.length;i++)dst[i]=word.charCodeAt(i);
        const out=api.word_cuts(mode);
        const n=new Uint32Array(api.memory.buffer,out,1)[0];
        return Array.from(new Uint32Array(api.memory.buffer,out+4,n));
      };
    })().catch(()=>undefined);
    loading.set(language,task);
    const result=await task;
    if(!result)loading.delete(language);
    return result;
  }
  desktop.layout={
    dictionary,
    balance(edges,targets,width){
      return engine({width},api=>{
        const count=targets.length,ptr=api.line_targets(count);
        if(!ptr)return;
        new Float64Array(api.memory.buffer,ptr,count).set(targets);
        const out=api.balance_lines(edges.length-1);
        if(out)return Array.from(new Uint32Array(api.memory.buffer,out,count-1),k=>edges[k]);
      });
    },
    wrap(text,rules,width,indent,starts,soft,callbacks){
      if(!text||!Number.isFinite(width)||!Number.isFinite(indent))return;
      return engine(callbacks,api=>{
        const flags=classes(api,text.length);
        if(!flags)return;
        for(let i=0;i<flags.length;i++){
          const ch=text.charCodeAt(i);
          flags[i]=(ch===32||ch===9?1:0)|(starts?0:2);
        }
        if(starts)for(const i of starts)if(i<flags.length)flags[i]|=2;
        if(soft)for(const i of soft)if(i<flags.length)flags[i]|=4;
        if(rules)for(const m of text.matchAll(/[\p{L}\p{N}]/gu))flags[m.index]|=8;
        const ptr=api.wrap(width,indent,(rules?1:0)|(callbacks.insets?2:0),rules?.zone||0,
          Math.max(0,Math.ceil(rules?.pre||0)),Math.max(0,Math.ceil(rules?.post||0)));
        if(ptr)return new Uint32Array(api.memory.buffer,ptr,3*api.line_count()).slice();
      });
    },
    levels(text,rtl,kindOf,carry){
      if(!text)return [];
      return engine(null,api=>{
        if(!directions(api,text,kindOf,carry))return;
        const ptr=api.text_levels(+rtl);
        return Array.from(new Uint8Array(api.memory.buffer,ptr,text.length));
      });
    },
    order(levels){
      if(!levels.length)return [];
      return engine(null,api=>{
        const input=classes(api,levels.length);
        if(!input)return;
        input.set(levels);
        const ptr=api.text_order();
        return Array.from(new Uint32Array(api.memory.buffer,ptr,levels.length));
      });
    },
    boxes(text,rtl,x,w,letters,kindOf,carry,join,width){
      return engine({width},api=>{
        if(!directions(api,text,kindOf,carry,join,letters))return;
        const ptr=api.caret_boxes(+rtl,x,w);
        return new Float64Array(api.memory.buffer,ptr,text.length*3).slice();
      });
    }
  };
})();
