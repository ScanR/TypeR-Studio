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
  // Preserve UTF-16 positions across supplementary characters. Each
  // engine only needs the punctuation sets once, including nested calls.
  const languageRules=new WeakMap();
  function asian(text,rules){
    if(!text)return null;
    return engine(null,api=>{
      if(rules&&languageRules.get(api)!==rules){
        const start=api.asian_rules();
        const flags=new Uint8Array(api.memory.buffer,start,65536);
        flags.fill(0);
        rules.forEach((set,k)=>{for(const ch of set)flags[ch.charCodeAt(0)]|=1<<k;});
        languageRules.set(api,rules);
      }
      const ptr=api.asian_text(text.length);
      if(!ptr)return;
      const units=new Uint16Array(api.memory.buffer,ptr,text.length);
      for(let i=0;i<text.length;i++)units[i]=text.charCodeAt(i);
      if(rules){
        const marks=new Uint8Array(api.memory.buffer,api.asian_marks(),text.length);
        for(const m of text.matchAll(/\p{M}/gu))marks[m.index]=1;
      }
      const n=api.asian_work(+!rules);
      if(!n)return null;
      const locations=new Uint32Array(api.memory.buffer,api.asian_output(),n);
      return rules?new Set(locations):Array.from(locations,at=>[at,at+2]);
    });
  }
  desktop.layout={
    dictionary,asian,
    recover(paragraphs,rows,reach,size,measure){
      return engine({width:measure},api=>{
        let count=0;
        for(const p of paragraphs)count+=p.stops.length;
        const ptr=api.recover_widths(rows.length,paragraphs.length,count);
        if(!ptr)return null;
        const widths=new Float64Array(api.memory.buffer,ptr,rows.length);
        for(let i=0;i<rows.length;i++)widths[i]=rows[i]?rows[i].right-rows[i].left:0;
        const lengths=new Uint32Array(api.memory.buffer,api.recover_sizes(),paragraphs.length);
        const entries=new Uint32Array(api.memory.buffer,api.recover_ranges(),count*3);
        let at=0;
        for(let p=0;p<paragraphs.length;p++){
          const list=paragraphs[p].stops;
          lengths[p]=list.length;
          for(const stop of list){
            entries[at++]=stop.end;
            entries[at++]=stop.next;
            entries[at++]=(stop.hyphen?1:0)|(stop.last?2:0);
          }
        }
        const n=api.recover_run(reach,size);
        if(!n)return null;
        const lines=new Uint32Array(api.memory.buffer,api.recover_lines(),3*n);
        const result=[];
        for(let i=0;i<lines.length;i+=3){
          const p=lines[i],from=lines[i+1],index=lines[i+2];
          result.push([p,from,index===0xffffffff?null:paragraphs[p].stops[index]]);
        }
        return result;
      });
    },
    split(text,ranges,vertical,runOf){
      if(!text)return [[]];
      if(ranges.length===1){
        const {textStyle}=ranges[0],like=vertical?{vertical}:null;
        return text.split(/\r\n?|\n/).map(line=>line?[runOf(line,textStyle,like)]:[]);
      }
      return engine(null,api=>{
        const n=text.length,ptr=api.runs_mask(n,ranges.length);
        if(!ptr)return;
        const styles=[],ids=new Map();
        const cuts=new Uint32Array(api.memory.buffer,api.runs_styles(),ranges.length*3);
        for(let i=0;i<ranges.length;i++){
          const {from,to,textStyle}=ranges[i];
          if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to))return;
          if(!ids.has(textStyle)){ids.set(textStyle,styles.length);styles.push(textStyle);}
          cuts[3*i]=Math.max(0,Math.min(n,from));cuts[3*i+1]=Math.max(0,Math.min(n,to));cuts[3*i+2]=ids.get(textStyle);
        }
        const flags=new Uint8Array(api.memory.buffer,ptr,n);
        for(const m of text.matchAll(/[\p{M}ำຳ\r\n]/gu)){
          // The editor treats a UTF-16 low surrogate as carried. A mark
          // outside the BMP starts a new letter at its high surrogate.
          if(m[0].length===1)flags[m.index]=m[0]==="\r"?2:m[0]==="\n"?3:1;
        }
        for(const m of text.matchAll(/[\uDC00-\uDFFF]/g))flags[m.index]=1;
        const count=api.runs_split(),lines=api.runs_count(),like=vertical?{vertical}:null;
        const data=new Uint32Array(api.memory.buffer,api.runs_data(),count*4);
        const result=Array.from({length:lines},()=>[]);
        for(let j=0;j<data.length;j+=4){
          const style=data[j+3]===0xffffffff?{}:styles[data[j+3]];
          result[data[j]].push(runOf(text.slice(data[j+1],data[j+2]),style,like));
        }
        return result;
      });
    },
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
