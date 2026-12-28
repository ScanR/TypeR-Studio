// Word splitting and font metrics come from the same dictionaries and
// fonts the editor uses for drawing. Keep callbacks local to one operation,
// including when a font resolver re-enters the paragraph engine.
(()=>{
  let module;
  // Wrapping calls back to measure candidate lines, and a measurement
  // can in turn ask for a different font. Retain one instance per active
  // depth so a chapter does not instantiate a module for each paragraph.
  const idle=[];
  desktop.layoutReady=call("layout").then(bytes=>WebAssembly.compile(bytes)).then(m=>{
    module=m;return true;
  }).catch(()=>false);
  function instance(slot){
    return new WebAssembly.Instance(module,{measure:{
      width:(a,b,mode)=>slot.current.width(a,b,mode),
      margin:i=>slot.current.insets(i).total,
      surface_size:i=>slot.current.size(i),
      tan:Math.tan,hypot:Math.hypot,
      row_end:(row,p,n,last,count,flags)=>slot.current.rowEnd(row,p,n,last,count,flags),
      join_line:(i,ptr,n,prev)=>slot.current.joinLine(i,ptr,n,prev),
      action_count:i=>slot.current.count(i),
      action_kind:(id,i)=>slot.current.kind(id,i),
      candidates:(from,to)=>{
        slot.cuts=slot.current.cuts(from,to);
        return slot.cuts.length;
      },
      cut:i=>slot.cuts[i]
    }}).exports;
  }
  // A layer's index in its version of the document is stable. Keep
  // resolved rows with that document's current Map, but do not pin a
  // tree for every revision that remains in undo history.
  const trees=new WeakMap(),indexes=new WeakMap();
  let documentApi,loaded,retire;
  function bindTree(input){
    if(!module)return;
    const api=documentApi||=instance({});
    if(loaded?.deref()===input)return {api};
    loaded=null;
    const ptr=api.layer_input(input.byteLength/16);
    if(!ptr)return;
    new Uint8Array(api.memory.buffer,ptr,input.byteLength).set(new Uint8Array(input));
    const result=api.layer_build();
    if(!result)return;
    if(api.memory.buffer.byteLength>4*1024*1024&&!retire)retire=setTimeout(()=>{
      retire=loaded=documentApi=null;
    },3000);
    loaded=new WeakRef(input);
    return {api,result};
  }
  desktop.layerHierarchy=byId=>indexes.get(byId);
  desktop.singleMove=layer=>{
    if(!module||!layer||layer.link)return;
    const flags=(layer.locked||layer.locks?.position?64:0)|(layer.isBackground?32:0);
    return engine(null,api=>api.layer_movable(flags)?[layer.id]:[]);
  };
  desktop.layerTree=(layers,styled,full=false)=>{
    if(!module||!layers?.length||layers.length>262144)return;
    const ref=trees.get(layers);
    const cached=ref?.deref();
    if(cached)return cached;
    // A flat stack has no descendants or clipping to resolve.
    if(!full&&(ref===null||!layers.some(l=>l.group||l.kind==="group"||l.clipping))){
      if(ref!==null)trees.set(layers,null);
      return null;
    }
    const n=layers.length,byId=new Map(),index=new Map();
    for(let i=0;i<n;i++){
      const layer=layers[i];
      if(!layer.id||index.has(layer.id))return;
      byId.set(layer.id,layer);
      index.set(layer.id,i);
    }
    const input=new ArrayBuffer(16*n),fields=new Uint32Array(input),alpha=new Float64Array(input);
    const links=new Map();
    for(let i=0;i<n;i++){
      const layer=layers[i],folder=layer.kind==="group";
      if(layer.link&&!links.has(layer.link))links.set(layer.link,i+1);
      if(layer.group){
        const owner=index.get(layer.group);
        if(owner===undefined)return;
        fields[4*i]=owner+1;
      }
      fields[4*i+1]=(folder?1:0)|(layer.visible===false?2:0)|(layer.open===false?4:0)|
        (folder&&styled(layer)?8:0)|(layer.clipping?16:0)|(layer.isBackground?32:0)|
        (layer.locked||layer.locks?.position?64:0)|(layer.link?links.get(layer.link)<<8:0);
      alpha[2*i+1]=layer.opacity===undefined?1:layer.opacity;
    }
    const built=bindTree(input);
    if(!built)return;
    const words=new Uint32Array(built.api.memory.buffer,built.result,n*10).slice();
    const values=new Float64Array(words.buffer);
    const clip={clipped:new Set(),bases:new Set(),baseOf:new Map()};
    let anyStyled=false,last=0;
    for(let i=0;i<n;i++){
      const flags=words[10*i+1],base=words[10*i+2];
      if(flags&8)anyStyled=true;
      if(flags&16)clip.bases.add(layers[i].id);
      if(base){
        clip.clipped.add(layers[i].id);
        clip.baseOf.set(layers[i].id,layers[base-1]);
      }
      if(words[10*i+5]>last)last=words[10*i+5];
    }
    let slots,contents;
    function selected(layer){
      const i=index.get(layer.id);
      if(i!==undefined&&layers[i].group===layer.group)return i;
    }
    function actionSlots(){
      if(!slots){
        slots=Array(last).fill(null);
        for(let i=0;i<n;i++){
          const slot=words[10*i+5];
          if(slot)slots[slot-1]=layers[i].id;
        }
      }
      return slots;
    }
    function family(id){
      const i=index.get(id);
      if(i===undefined||layers[i].kind!=="group")return new Set([id]);
      const bound=bindTree(input);
      if(!bound)return;
      const {api}=bound;
      const addr=api.layer_family(i+1);
      if(!addr)return;
      const items=new Uint32Array(api.memory.buffer,addr),out=new Set();
      for(let j=1;j<=items[0];j++)out.add(layers[items[j]-1].id);
      return out;
    }
    function select(ids){
      if(!ids.length)return;
      const api=bindTree(input)?.api;
      if(!api)return;
      const ptr=api.layer_targets(ids.length);
      if(!ptr)return;
      const targets=new Uint32Array(api.memory.buffer,ptr,ids.length);
      for(let j=0;j<ids.length;j++){
        const i=index.get(ids[j]);
        if(i===undefined)return;
        targets[j]=i+1;
      }
      return api;
    }
    function expand(ids,move=false){
      const api=select(ids);
      if(!api)return;
      const ptr=api.layer_expand(move);
      if(!ptr)return;
      const data=new Uint32Array(api.memory.buffer,ptr);
      const result=new Array(data[0]);
      for(let i=0;i<result.length;i++)result[i]=layers[data[i+1]-1].id;
      return result;
    }
    function drop(ids,id,position,copy){
      const api=select(ids),dest=index.get(id);
      if(!api||dest===undefined)return;
      const ptr=api.layer_drop(dest+1,position==="inside"?2:position==="above"?1:0,!!copy);
      if(!ptr)return;
      const data=new Uint32Array(api.memory.buffer,ptr);
      const [at,group,selected,moved,other]=data;
      if(!selected)return null;
      const parent=group?layers[group-1].id:null;
      const chosen=new Array(selected),placed=new Array(moved),rest=new Array(other);
      let offset=5;
      for(let i=0;i<selected;i++)chosen[i]=layers[data[offset++]-1].id;
      for(let i=0;i<other;i++)rest[i]=layers[data[offset++]-1];
      for(let i=0;i<moved;i++){
        const layer=layers[data[offset++]-1],flags=data[offset++];
        placed[i]=flags&1?Object.assign({},layer,{group:parent,isBackground:false,clipping:!!(flags&2)}):layer;
      }
      return [chosen,placed,rest,at];
    }
    const tree={
      byId,clip,anyStyled,actionSlots,family,expand,drop,
      depth:i=>words[10*i],
      hidden:i=>!!(words[10*i+1]&1),
      folded:i=>!!(words[10*i+1]&2),
      isolated:i=>!!(words[10*i+1]&8),
      chain(layer){
        const i=selected(layer);
        if(i!==undefined)return {visible:layer.visible!==false&&!(words[10*i+1]&1),opacity:values[5*i+3]};
      },
      styledParent(layer,outer){
        const i=selected(layer);
        if(i!==undefined)return layers[words[10*i+(outer?4:3)]-1]||null;
      },
      inside(layer){
        const i=index.get(layer.id);
        return {visible:layer.visible!==false&&!(words[10*i+1]&4),opacity:values[5*i+4]};
      },
      contents(folder){
        if(byId.get(folder.id)!==folder||!(words[10*index.get(folder.id)+1]&8))return;
        if(!contents){
          contents=new Map();
          for(let i=0;i<n;i++){
            const nearest=words[10*i+3];
            if(!nearest)continue;
            let list=contents.get(nearest);
            if(!list)contents.set(nearest,list=[]);
            list.push(layers[i]);
          }
        }
        return contents.get(index.get(folder.id)+1)||[];
      }
    };
    indexes.set(byId,tree);trees.set(layers,new WeakRef(tree));
    return tree;
  };
  function engine(callbacks,work){
    if(!module)return;
    const slot=idle.pop()||{current:null};
    try{
      slot.api??=instance(slot);
      slot.current=callbacks;
      const result=work(slot.api);
      if(idle.length<4&&slot.api.memory.buffer.byteLength<=4*1024*1024)idle.push(slot);
      return result;
    }finally{
      slot.current=slot.cuts=null;
    }
  }
  // TypeR owns only these eight fields in a Photoshop XMP packet.
  // Leave unsupported input to the editor's per-property reader.
  const xmlFields=["sfx","warps","surfaces","offsurface","across","letters","strokes","studio"];
  const xmlLimit=32*1024*1024;
  const encodeXml=new TextEncoder(),readXml=new TextDecoder("utf-8",{ignoreBOM:true});
  desktop.psdProperties=xmp=>{
    if(!module||typeof xmp!=="string"||!xmp||xmp.length>xmlLimit)return;
    const values={};
    if(!xmp.includes("typer:")){
      for(const field of xmlFields)values[field]=[];
      return values;
    }
    try{
      return engine(null,api=>{
        const packet=encodeXml.encode(xmp);
        const ptr=api.xmp_input(packet.length);
        if(!ptr)return;
        new Uint8Array(api.memory.buffer,ptr,packet.length).set(packet);
        const out=api.xmp_values();
        if(!out)return;
        const ends=new Uint32Array(api.memory.buffer,api.xmp_offsets(),9);
        const utf8=new TextDecoder();
        for(let i=0;i<8;i++){
          const length=ends[i+1]-ends[i];
          const data=length?JSON.parse(utf8.decode(new Uint8Array(api.memory.buffer,out+ends[i],length))):[];
          values[xmlFields[i]]=Array.isArray(data)?data:[];
        }
        return values;
      });
    }catch{return;}
  };
  desktop.psdPacket=(xmp,settings)=>{
    if(!module||xmp!=null&&typeof xmp!=="string"||xmp?.length>xmlLimit)return;
    // TextEncoder replaces lone surrogates. Never change a foreign field
    // just because a third-party document contains an ill-formed string.
    if(xmp&&(xmp.isWellFormed?!xmp.isWellFormed():/[\ud800-\udfff]/u.test(xmp)))return;
    if(!xmp&&xmlFields.every(k=>!settings[k].length))return;
    try{
      return engine(null,api=>{
        const parts=[encodeXml.encode(xmp||"")];
        let n=parts[0].length;
        for(const key of xmlFields){
          const list=settings[key];
          const value=list.length?encodeXml.encode(JSON.stringify(list)):null;
          if(value&&(n+=value.length)>xmlLimit)return;
          parts.push(value);
        }
        const ptr=api.xmp_input(n);
        if(!ptr)return;
        const ends=new Uint32Array(api.memory.buffer,api.xmp_offsets(),9);
        const buf=new Uint8Array(api.memory.buffer,ptr,n);
        let at=0;
        for(let i=0;i<9;i++){
          const data=parts[i];
          if(data){buf.set(data,at);at+=data.length;}
          ends[i]=at;
        }
        const out=api.xmp_replace();
        if(!out)return;
        const length=new Uint32Array(api.memory.buffer,api.xmp_offsets(),1)[0];
        if(length)return readXml.decode(new Uint8Array(api.memory.buffer,out,length));
      });
    }catch{return;}
  };
  // Match Photoshop's surviving layers to the settings in their XMP.
  // Keep the original text/style objects and any unknown fields in place.
  desktop.psdAssignments=(layers,entries,kind,optional)=>{
    const groups=kind==="sfx",nearest=kind==="across",warp=kind==="warps";
    const source=groups?optional:layers;
    const n=source.length,m=entries.length;
    if(!module||!m||!n||n+m>524288)return;
    return engine(null,api=>{
      const ptr=api.metadata_input(n+m);
      if(!ptr)return;
      const keys=new Uint32Array(api.memory.buffer,ptr,(n+m)*6);
      const points=new Float64Array(api.memory.buffer,ptr,(n+m)*3);
      const symbols=new Map();
      function id(value){
        let key=symbols.get(value);
        if(!key){key=symbols.size+1;symbols.set(value,key);}
        return key;
      }
      const letters=new Map();
      const sorted=text=>Array.from(String(text).replace(/\s/g,"")).sort().join("");
      if(groups)for(const layer of layers){
        if(layer.kind==="text"){
          let runs=letters.get(layer.group);
          if(!runs)letters.set(layer.group,runs=[]);
          runs.push(layer.params.layerText.textKey);
        }
      }
      for(let i=0;i<n;i++){
        const layer=source[i];
        if(groups){
          keys[i*6]=id(layer.name);
          keys[i*6+1]=id(sorted(letters.get(layer.id)?.join("")||""));
          continue;
        }
        if(layer.kind!=="text")continue;
        const data=layer.params.layerText;
        if(kind==="letters"&&optional.has(data.textStyleRange))continue;
        let name=layer.name;
        if(warp){
          const shown=source[i+1];
          if(layer.visible!==false||!shown||shown.kind==="text"||shown.kind==="group"||
            shown.group!==layer.group||name!==String(shown.name)+" (text)")continue;
          name=shown.name;
        }
        keys[i*6]=id(name);
        keys[i*6+1]=id(data.textKey);
        if(nearest){
          const xy=data.textClickPoint;
          if(!Number.isFinite(xy?.horizontal)||!Number.isFinite(xy.vertical))return;
          points[i*3+1]=xy.horizontal;points[i*3+2]=xy.vertical;
        }
      }
      for(let j=0;j<m;j++){
        const entry=entries[j],i=n+j;
        if(!entry)continue;
        keys[i*6]=id(entry.name);
        keys[i*6+1]=groups?(entry.recipe.text?id(sorted(entry.recipe.text)):0):id(entry.text);
        if(nearest){
          const at=Array.isArray(entry.at)?entry.at:null;
          points[i*3+1]=at?Number(at[0]):NaN;points[i*3+2]=at?Number(at[1]):NaN;
        }
      }
      const out=api.metadata_assign(n,nearest?1:groups?2:0);
      if(out)return new Uint32Array(api.memory.buffer,out,m).slice();
    });
  };
  // Style objects can contain fields from Photoshop unknown to this
  // version. Rust operates on their indices, not a whitelist of fields.
  const textLimit=1048576;
  function editInput(api,lt,ranges,units,changes,markers,paragraphs=false){
    const n=lt.textKey.length;
    if(n>textLimit||!ranges?.length||ranges.length>textLimit||units>2*textLimit||changes>textLimit||markers>textLimit)return;
    const ptr=api.edit_input(n,ranges.length,units,changes,markers);
    if(!ptr)return;
    const records=new Uint32Array(api.memory.buffer,api.runs_styles(),ranges.length*3);
    for(let i=0;i<ranges.length;i++){
      const {from,to,textStyle}=ranges[i];
      if(!Number.isInteger(from)||!Number.isInteger(to)||from>0xffffffff||to>0xffffffff||(!textStyle&&!paragraphs))return;
      records[i*3]=Math.max(0,from);
      records[i*3+1]=Math.max(0,to);
      records[i*3+2]=i|(!paragraphs&&textStyle.kerning?0x80000000:0);
    }
    return ptr;
  }
  function putText(chars,pos,text){
    for(let i=0;i<text.length;i++)chars[pos+i]=text.charCodeAt(i);
    return pos+text.length;
  }
  function stringOf(units){
    let out="";
    for(let i=0;i<units.length;i+=8192)out+=String.fromCharCode(...units.subarray(i,i+8192));
    return out;
  }
  // A new array is published whenever the panel reparses its script.
  // Cache one tab, independently of the narrower status line parser.
  let links,retireLinks;
  function linkApi(){
    clearTimeout(retireLinks);
    retireLinks=setTimeout(()=>{links=null;},30000);
    links||={api:instance({})};
    return links.api;
  }
  desktop.exactRows=lines=>{
    if(!module||!Array.isArray(lines)||lines.length>131072)return;
    const api=linkApi();
    if(!api.link_input(0,lines.length,true))return;
    const input=new Uint32Array(api.memory.buffer,api.link_edges(),lines.length);
    const names=new Map();
    for(let i=0;i<lines.length;i++){
      const row=lines[i];
      if(!row||row.ignore||row.isPage||!row.text?.trim()){input[i]=0;continue;}
      let id=names.get(row.rawText);
      if(id===undefined)names.set(row.rawText,id=names.size+1);
      input[i]=id;
    }
    const ptr=api.link_unique(lines.length);
    if(!ptr)return;
    const rows=new Int32Array(api.memory.buffer,ptr,names.size).slice();
    return {get:raw=>rows[names.get(raw)-1],has:raw=>names.has(raw)};
  };
  function linkTable(lines){
    if(!module||!Array.isArray(lines)||lines.length>131072)return;
    const api=linkApi();
    if(links.rows?.deref()===lines)return api;
    let length=0;
    for(const row of lines){
      if(typeof row?.rawText!=="string"||(row.text!=null&&typeof row.text!=="string"))return;
      length+=row.text?.length||0;
      if(length>4194304)return;
    }
    links.rows=null;
    const ptr=api.link_input(length,lines.length,false);
    if(!ptr)return;
    const chars=new Uint16Array(api.memory.buffer,ptr,length);
    const edges=new Uint32Array(api.memory.buffer,api.link_edges(),lines.length);
    let at=0;
    for(let i=0;i<lines.length;i++){
      const row=lines[i];
      at=putText(chars,at,row.text||"");
      edges[i]=at|(row.ignore||row.isPage?0x80000000:0);
    }
    if(!api.link_build())return;
    links.rows=new WeakRef(lines);
    return api;
  }
  desktop.scriptMatch=(lines,text,kind)=>{
    if(typeof text!=="string"||text.length>4194304)return;
    const api=linkTable(lines);
    if(!api)return;
    const ptr=api.link_input(text.length,0,true);
    if(!ptr)return;
    putText(new Uint16Array(api.memory.buffer,ptr,text.length),0,text);
    return api.link_find(kind-1);
  };
  desktop.linkPastes=(lines,cursor,source,positions)=>{
    if(!source.length||source.length>131072||!Number.isInteger(cursor)||Math.abs(cursor)>0x7fffffff)return;
    let length=0;
    for(let i=0;i<source.length;i++){
      if(typeof source[i]!=="string"||Number.isInteger(positions?.[i])&&Math.abs(positions[i])>0x7fffffff)return;
      length+=source[i].length;
      if(length>4194304)return;
    }
    const api=linkTable(lines);
    if(!api)return;
    const ptr=api.link_input(length,source.length,true);
    if(!ptr)return;
    const chars=new Uint16Array(api.memory.buffer,ptr,length);
    const edges=new Int32Array(api.memory.buffer,api.link_edges(),2*source.length);
    let at=0;
    for(let i=0;i<source.length;i++){
      edges[2*i]=at=putText(chars,at,source[i]);
      edges[2*i+1]=Number.isInteger(positions?.[i])?positions[i]:-2147483648;
    }
    const result=api.link_paste(cursor);
    if(!result)return;
    return new Int32Array(api.memory.buffer,result,source.length).slice();
  };
  // Number only the lines the lettering panel can paste. Keep a single
  // tab warm between status changes. Release the script after inactivity.
  let scriptView,scriptTimer;
  function forgetScript(){
    scriptView=null;
    clearTimeout(scriptTimer);
  }
  desktop.scriptLine=(text,index,skip,tags,prefixes,restart)=>{
    if(!module)return;
    if(!text||text.length>4194304){forgetScript();return text?undefined:null;}
    if(!Number.isInteger(index)||index<0||index>text.length)return null;
    const groups=[skip,tags,prefixes];
    const current=scriptView;
    if(!current||text!==current.text||restart!==current.restart||!groups.every((g,i)=>
      g.length===current.groups[i].length&&g.every((s,j)=>s===current.groups[i][j]))){
      const count=skip.length+tags.length+prefixes.length;
      let length=text.length;
      for(const group of groups)for(const item of group){
        if(typeof item!=="string"||!item)return;
        length+=item.length;
      }
      const api=current?.api||instance({});
      const ptr=api.script_input(length,count);
      if(!ptr){forgetScript();return;}
      const chars=new Uint16Array(api.memory.buffer,ptr,length);
      const positions=new Uint32Array(api.memory.buffer,api.script_edges(),count);
      let at=putText(chars,0,text),n=0;
      for(const group of groups)for(const item of group){
        positions[n++]=at=putText(chars,at,item);
      }
      if(!api.script_update(text.length,skip.length,tags.length,restart)){
        forgetScript();return;
      }
      scriptView={api,text,restart,groups:groups.map(g=>g.slice())};
    }
    clearTimeout(scriptTimer);
    scriptTimer=setTimeout(forgetScript,60000);
    const {api}=scriptView;
    const number=api.script_line(index);
    if(number<0)return;
    if(!number)return null;
    const shown=stringOf(new Uint16Array(api.memory.buffer,api.script_text(),api.script_length()));
    return {number,page:api.script_page(),text:shown};
  };
  // A line panel indexes visible graphemes. Photoshop, the text cursor
  // and all range endpoints index code units instead.
  desktop.graphemes=text=>engine(null,api=>{
    const ptr=api.manual_input(text.length,0,0);
    if(!ptr)return;
    putText(new Uint16Array(api.memory.buffer,ptr,text.length),0,text);
    const n=api.manual_split();
    if(!n)return;
    const offsets=new Uint32Array(api.memory.buffer,api.manual_breaks(),n);
    const result=new Array(n);
    for(let i=0,from=0;i<n;i++){
      result[i]=text.slice(from,offsets[i]);from=offsets[i];
    }
    return result;
  });
  desktop.lineModel=(layer,rows,base,contains,lib)=>{
    if(rows.length>textLimit)return;
    const refs=[],text=[],ends=[];
    for(const row of rows){
      for(const run of row){
        if(typeof run.text!=="string")return;
        refs.push(run);text.push(run.text);
      }
      ends.push(refs.length);
    }
    const joined=text.join("");
    const controls={
      rowEnd(row,ptr,length,last,n,flags){
        const word=new Uint16Array(controls.memory.buffer,ptr,length);
        const prev=stringOf(word.subarray(length-last));
        const first=ends[row],after=ends[row+1];
        const following=first+1===after?text[first]:text.slice(first,after).join("");
        if(lib.betweenDots(prev,following[0])&&layer.cuts?.includes(lib.dotCut(n)))return 0;
        if(following&&lib.breaksBare(prev,lib.lettersOf(following.slice(0,16))[0])){
          if(flags&2||(!contains&&!layer.cuts?.length))return 0;
          const left=stringOf(layer.cuts?.length?word:word.subarray(Math.max(0,length-8)));
          return +lib.spaceLost(left,/^\S*/.exec(following)[0],contains,layer.cuts);
        }
        if(prev==="-"){
          const left=stringOf(word.subarray(0,length-1));
          return lib.realHyphen(left,/^\S*/.exec(following)[0],contains,layer.params.layerText.textKey,layer.cuts)?0:2;
        }
        return 1;
      }
    };
    return engine(controls,api=>{
      const ptr=api.manual_input(joined.length,refs.length,rows.length);
      if(!ptr)return;
      controls.memory=api.memory;
      putText(new Uint16Array(api.memory.buffer,ptr,joined.length),0,joined);
      const runs=new Uint32Array(api.memory.buffer,api.manual_runs(),refs.length*3);
      const blocks=new Uint32Array(api.memory.buffer,api.manual_rows(),rows.length*2);
      for(let i=0,at=0;i<text.length;i++){
        runs[3*i]=at+=text[i].length;
        runs[3*i+1]=+lib.HAS_CLUSTERS.test(text[i]);
      }
      for(let i=0;i<rows.length;i++){
        blocks[i*2]=ends[i];
        blocks[i*2+1]=(rows[i].hyphenated?1:0)|(rows[i].bare?2:0);
      }
      const result=api.manual_model();
      if(!result)return;
      const n=api.manual_letters();
      const data=new Uint32Array(api.memory.buffer,result,n*3);
      const chars=new Array(n);
      for(let i=0;i<n;i++){
        const key=data[3*i+2],run=refs[key&0x7fffffff];
        if(key>>>31)chars[i]={ch:" ",style:run.style||base};
        else {
          const ch=joined.slice(data[3*i],data[3*i+1]),style=run.style;
          chars[i]=run.vertical?{ch,style,vertical:true}:{ch,style};
        }
      }
      return {chars,breaks:Array.from(new Uint32Array(api.memory.buffer,api.manual_breaks(),api.manual_count()))};
    });
  };
  desktop.applyBreaks=(chars,set,lib)=>engine(null,api=>{
    const n=chars.length;
    if(n>textLimit)return;
    let units=0;
    for(const item of chars)units+=item.ch.length;
    if(units>textLimit)return;
    const ptr=api.manual_input(units,n,0);
    if(!ptr)return;
    const input=new Uint16Array(api.memory.buffer,ptr,units);
    const runs=new Uint32Array(api.memory.buffer,api.manual_runs(),n*3);
    for(let i=0,end=0,style=0;i<n;i++){
      const item=chars[i],previous=i&&chars[i-1];
      if(!previous||previous.style!==item.style)style=i;
      if(item.ch.length===1)input[end++]=item.ch.charCodeAt(0);
      else for(let j=0;j<item.ch.length;j++)input[end++]=item.ch.charCodeAt(j);
      runs[i*3]=end;
      runs[i*3+1]=style;
      let flags=0;
      if(i&&set.has(i)){
        const before=previous.ch===" "?chars[i-2]:previous;
        flags=before&&lib.breaksBare(before.ch,item.ch)?3:1;
      }
      runs[i*3+2]=flags;
    }
    const out=api.manual_apply();
    if(!out)return;
    const textKey=stringOf(new Uint16Array(api.memory.buffer,out,api.manual_size()));
    const data=new Uint32Array(api.memory.buffer,api.manual_ranges(),api.manual_range_count()*3);
    const marks=new Uint32Array(api.memory.buffer,api.manual_cuts(),api.manual_cut_count()*4);
    const ranges=[],cuts=[];
    for(let i=0;i<data.length;i+=3)ranges.push({from:data[i],to:data[i+1],textStyle:chars[data[i+2]].style});
    const text=marks.length?stringOf(new Uint16Array(api.memory.buffer,ptr,units)):"";
    for(let i=0;i<marks.length;i+=4){
      const kind=marks[i],a=marks[i+1],b=marks[i+2],c=marks[i+3];
      if(kind===1)cuts.push(lib.spaceKey(text.slice(a,b),text.slice(b+1,c)));
      else if(kind===2)cuts.push(lib.dotCut(a));
      else cuts.push(lib.hyphenKey(text.slice(a,b),text.slice(b,c)));
    }
    return {textKey,ranges,cuts};
  });
  desktop.boxScale=(before,after)=>engine(null,api=>{
    const a=before.textStyleRange,b=after.textStyleRange;
    const n=Math.min((before.textKey||"").length,(after.textKey||"").length);
    if(!n)return 1;
    if(n>textLimit||!a?.length||!b?.length)return;
    const count=a.length+b.length;
    const ptr=api.runs_sizes(count);
    if(!ptr)return;
    const input=new Float64Array(api.memory.buffer,ptr,count*3);
    let at=0;
    for(const list of [a,b])for(const {from,to,textStyle} of list){
      if(!Number.isInteger(from)||!Number.isInteger(to)||!textStyle)return;
      input[at++]=from;
      input[at++]=to;
      input[at++]=textStyle.impliedFontSize||textStyle.size||0;
    }
    const ratio=api.runs_ratio(n,a.length);
    if(Number.isFinite(ratio))return ratio;
  });
  desktop.lineStyles=(lines,fallback)=>engine(null,api=>{
    if(lines.length>textLimit||!fallback)return;
    let count=0;
    for(const line of lines)count+=line.runs.length;
    if(!api.runs_mask(1,count))return;
    const data=new Uint32Array(api.memory.buffer,api.runs_styles(),count*3);
    const ranges=[{textStyle:fallback}],index=new Map([[fallback,0]]);
    let at=0;
    for(let row=0;row<lines.length;row++)for(const {text,style} of lines[row].runs){
      if(!style||typeof text!=="string")return;
      let id=index.get(style);
      if(id===undefined){
        id=ranges.push({textStyle:style})-1;
        index.set(style,id);
      }
      data[at++]=row;
      data[at++]=text.length;
      data[at++]=id;
    }
    return editOutput(api,api.runs_lines(lines.length),ranges);
  });
  desktop.unwrapLines=(lt,contains,bare,space,hyphen)=>{
    const text=lt.textKey,ranges=lt.textStyleRange;
    if(typeof text!=="string")return;
    const right=/\S*/y;
    const callbacks={
      joinLine(index,ptr,length,prev){
        const cut=prev===45;
        if(!cut&&(index+1===text.length||!bare(String.fromCharCode(prev),String.fromCodePoint(text.codePointAt(index+1)))))return 1;
        const word=new Uint16Array(callbacks.memory.buffer,ptr,length);
        const left=stringOf(cut?word.subarray(0,length-1):word.subarray(Math.max(0,length-8)));
        right.lastIndex=index+1;
        const head=right.exec(text)[0];
        return cut?(hyphen(left,head,contains,text)?0:2):+space(left,head,contains);
      }
    };
    return engine(callbacks,api=>{
      const ptr=editInput(api,lt,ranges,text.length,0,0);
      if(!ptr)return;
      callbacks.memory=api.memory;
      putText(new Uint16Array(api.memory.buffer,ptr,text.length),0,text);
      const n=api.edit_apply(4,0,0);
      if(!n)return;
      const data=new Uint32Array(api.memory.buffer,api.runs_data(),n*4);
      const out=[];
      for(let i=0;i<data.length;i+=4){
        const style=ranges[data[i+2]].textStyle,last=out[out.length-1];
        if(last&&last.textStyle===style)last.to=data[i+1];
        else out.push({from:data[i],to:data[i+1],textStyle:style});
      }
      lt.textKey=stringOf(new Uint16Array(api.memory.buffer,api.edit_text(),api.edit_size()));
      lt.textStyleRange=out;
      for(const range of lt.paragraphStyleRange)range.to=lt.textKey.length;
      return true;
    });
  };
  function editOutput(api,count,ranges,patch){
    if(!count)return;
    const data=new Uint32Array(api.memory.buffer,api.runs_data(),count*4);
    const list=[],changed=patch&&new Map();
    let previous;
    for(let i=0;i<data.length;i+=4){
      const fix=data[i+3];
      let style=ranges[data[i+2]].textStyle;
      if(fix===0xfffffffe){
        if(!changed.has(style))changed.set(style,patch(JSON.parse(JSON.stringify(style))));
        style=changed.get(style);
      }else if(fix){
        style={...style};
        delete style.kerning;
        const auto=fix!==0xffffffff&&ranges[fix-1].textStyle.autoKern;
        if(auto)style.autoKern=auto;
        else delete style.autoKern;
      }
      // As in the web editor, equal adjacent styles become one deep
      // copy. Never share a mutable colour or stroke with a past state.
      const key=JSON.stringify(style);
      if(key===previous)list[list.length-1].to=data[i+1];
      else list.push({from:data[i],to:data[i+1],textStyle:JSON.parse(key)});
      previous=key;
    }
    return list;
  }
  desktop.editText=(lt,after,selection)=>engine(null,api=>{
    const before=lt.textKey;
    if(typeof before!=="string"||typeof after!=="string"||after.length>textLimit)return;
    const [a,b]=selection||[0xffffffff,0xffffffff];
    if(!Number.isInteger(a)||!Number.isInteger(b)||a<0||b<a||selection&&b>before.length)return;
    const units=before.length+after.length;
    const ptr=editInput(api,lt,lt.textStyleRange,units,0,0);
    if(!ptr)return;
    const chars=new Uint16Array(api.memory.buffer,ptr,units);
    putText(chars,putText(chars,0,before),after);
    return editOutput(api,api.edit_apply(0,a,b),lt.textStyleRange);
  });
  desktop.replaceText=(lt,hits,replacement)=>engine(null,api=>{
    if(typeof lt.textKey!=="string"||!hits?.length||hits.length>textLimit)return;
    const variable=Array.isArray(replacement);
    const paragraphs=lt.paragraphStyleRange||[];
    const n=lt.textKey.length;
    if(variable?replacement.length!==hits.length:typeof replacement!=="string")return;
    let units=n;
    if(variable){
      for(const value of replacement){
        if(typeof value!=="string")return;
        units+=value.length;
        if(units>2*textLimit)return;
      }
    }else units+=replacement.length;
    const ptr=editInput(api,lt,lt.textStyleRange,units,hits.length,paragraphs.length*2);
    if(!ptr)return;
    const chars=new Uint16Array(api.memory.buffer,ptr,units);
    const jobs=new Uint32Array(api.memory.buffer,api.edit_changes(),hits.length*4);
    let at=putText(chars,0,lt.textKey);
    if(!variable)putText(chars,n,replacement);
    for(let i=0;i<hits.length;i++){
      const {start,end}=hits[i];
      if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>n)return;
      const text=variable?replacement[i]:replacement;
      jobs[i*4]=start;jobs[i*4+1]=end;
      jobs[i*4+2]=at;jobs[i*4+3]=text.length;
      if(variable)at=putText(chars,at,text);
    }
    return finishReplacement(lt,paragraphs,api);
  });
  // Undefined requests the original editor path. A null result keeps
  // the layer, including the original line breaks and its raster, intact.
  desktop.reviseText=(lt,after,wrap)=>engine(null,api=>{
    const before=lt.textKey;
    if(typeof before!=="string"||typeof after!=="string")return;
    const paragraphs=lt.paragraphStyleRange||[];
    for(let wrapped=0;wrapped<=1;wrapped++){
      const units=before.length+after.length;
      const ptr=editInput(api,lt,lt.textStyleRange,units,0,paragraphs.length*2);
      if(!ptr)return;
      const chars=new Uint16Array(api.memory.buffer,ptr,units);
      putText(chars,putText(chars,0,before),after);
      const n=api.edit_revision(!lt.textShape?.[0]?.box,wrapped);
      if(n===0)return null;
      if(n>0)return finishReplacement(lt,paragraphs,api);
      if(n!==-1||!wrap||wrapped)return;
      after=wrap(after);
    }
  });
  function finishReplacement(lt,paragraphs,api){
    const markers=new Uint32Array(api.memory.buffer,api.edit_markers(),paragraphs.length*2);
    for(let i=0;i<paragraphs.length;i++){
      const {from,to}=paragraphs[i];
      if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<0||from>0xffffffff||to>0xffffffff)return;
      markers[i*2]=from;markers[i*2+1]=to;
    }
    const styles=editOutput(api,api.edit_apply(1,0,0),lt.textStyleRange);
    if(!styles)return;
    const result=new Uint16Array(api.memory.buffer,api.edit_text(),api.edit_size());
    const textKey=stringOf(result);
    const out={...lt,textKey,textStyleRange:styles};
    if(lt.paragraphStyleRange){
      const edges=new Uint32Array(api.memory.buffer,api.edit_markers(),paragraphs.length*2);
      out.paragraphStyleRange=paragraphs.map((p,i)=>({...p,from:edges[2*i],to:edges[2*i+1]}));
    }
    return out;
  }
  desktop.patchStyles=(lt,range,patch)=>engine(null,api=>{
    const [a,b]=range;
    if(!Number.isInteger(a)||!Number.isInteger(b)||a<0||b<0||a>0xffffffff||b>0xffffffff||typeof lt.textKey!=="string")return;
    if(!editInput(api,lt,lt.textStyleRange,0,0,0))return;
    return editOutput(api,api.edit_apply(2,a,b),lt.textStyleRange,patch);
  });
  desktop.copyStyles=(lt,letters)=>engine(null,api=>{
    if(typeof lt.textKey!=="string"||!letters.length)return;
    const n=letters.length;
    const extract=(ranges,paragraph)=>{
      if(!editInput(api,lt,ranges,0,0,n,paragraph))return;
      const points=new Uint32Array(api.memory.buffer,api.edit_markers(),n);
      for(let i=0;i<n;i++){
        const at=letters[i].at;
        if(!Number.isInteger(at)||at<0||at>=lt.textKey.length)return;
        points[i]=at;
      }
      const count=api.edit_apply(3,0,0);
      if(!count)return;
      if(!paragraph)return editOutput(api,count,ranges);
      const data=new Uint32Array(api.memory.buffer,api.runs_data(),count*4);
      const result=[];
      let previous;
      for(let i=0;i<count*4;i+=4){
        const source=ranges[data[i+2]];
        if(source===previous)result[result.length-1].to=data[i+1];
        else result.push({...JSON.parse(JSON.stringify(source)),from:data[i],to:data[i+1]});
        previous=source;
      }
      return result;
    };
    const text=extract(lt.textStyleRange,false),paras=extract(lt.paragraphStyleRange,true);
    if(text&&paras)return {text,paras};
  });
  // Keys can be either Photoshop's four-character codes or string IDs.
  // Let ATN resolve those aliases before passing typed values to Rust.
  function actionUnit(v){
    if(!v)return 0;
    if(v.type!=="UntF")return 1;
    switch(v.unit){
      case "#Pxl":return 2;
      case "#Prc":return 3;
      case "#Rlt":case "#Pnt":return 4;
      case "#Mlm":return 5;
      default:return 1;
    }
  }
  desktop.actionLength=(v,side,dpi,points=false)=>engine(null,api=>
    api.action_length(actionUnit(v),Number(v.value),side||0,dpi||72,points));
  desktop.actionGeometry=(kind,d,page,ATN)=>engine(null,api=>{
    const {get}=ATN,{width:w,height:h,resolution:dpi}=page;
    const field=(k,parent=d)=>get(parent,k);
    const value=(k,parent=d)=>field(k,parent)?.value;
    const n=(v,fallback=0)=>v?Number(v.value):fallback;
    if(kind==="select"||kind==="crop"){
      const a=field("Left"),b=field("Top "),c=field("Rght"),e=field("Btom");
      if(!a||!b||!c||!e)return;
      const ptr=api.action_frame(w,h,dpi||72,actionUnit(a),n(a),actionUnit(b),n(b),
        actionUnit(c),n(c),actionUnit(e),n(e),kind==="crop");
      return Array.from(new Float64Array(api.memory.buffer,ptr,4));
    }
    const a=field("Wdth"),b=field("Hght");
    if(kind==="transform"||kind==="place"){
      const offset=field("Ofst"),skew=field("Skew");
      const x=get(offset,"Hrzn"),y=get(offset,"Vrtc");
      const ptr=api.action_transform(w,h,dpi||72,n(a,100),n(b,100),n(field("Angl")),
        n(get(skew,"Hrzn")),n(get(skew,"Vrtc")),actionUnit(x),n(x),actionUnit(y),n(y));
      const [sx,sy,angle,kh,kv,dx,dy]=new Float64Array(api.memory.buffer,ptr,7);
      return {sx:a||kind==="transform"?sx:undefined,sy:b||kind==="transform"?sy:undefined,angle,kh,kv,dx:dx||0,dy:dy||0};
    }
    const op=kind==="image"?0:kind==="fit"?1:2;
    const flags=Number(!!value(["CnsP","limit","Rltv"][op]))|(op===0&&field("Intr")?2:0);
    const resolution=n(field("Rslt"),dpi);
    if(!(w>0&&h>0&&dpi>0)||![n(a),n(b),resolution].every(Number.isFinite))return;
    const ptr=api.action_size(op,w,h,dpi,actionUnit(a),n(a),actionUnit(b),n(b),resolution,flags);
    if(!ptr)return {skip:true};
    const [width,height,ppi]=new Float64Array(api.memory.buffer,ptr,3);
    return {width,height,resolution:ppi};
  });
  const actionChannels=[["Rd  ","Grn ","Bl  "],["redFloat","greenFloat","blueFloat"],["Gry "],["H   ","Strt","Brgh"],["Cyn ","Mgnt","Ylw ","Blck"]];
  desktop.actionColour=(v,ATN)=>engine(null,api=>{
    const {same,get}=ATN;
    const is=k=>same(v.classId,k);
    const space=is("RGBC")?(get(v,"redFloat")?1:0):is("Grsc")?2:is("HSBC")?3:is("CMYC")?4:-1;
    if(space<0)return null;
    const inputs=actionChannels[space].map(k=>Number(ATN.value(get(v,k))||0));
    if(!inputs.every(Number.isFinite))return;
    const ptr=api.action_colour(space,...inputs);
    const [r,g,b]=new Float64Array(api.memory.buffer,ptr,3);
    return {r,g,b};
  });
  desktop.actionFilter=(mode,radius,strength,threshold,uniform)=>engine(null,api=>
    !!api.action_filter(["median","dust","noise","sharp"].indexOf(mode),radius,strength,threshold,uniform));
  // Preflight visits referenced actions in order. A called action may
  // be missing, shared by several sets, or recursively call the first.
  desktop.actionCheck=(root,from,inspect)=>{
    if(!module||!Number.isSafeInteger(from)||from<0||from>0xffffffff)return;
    const actions=[root],ids=new Map([[root,0]]);
    return engine({
      count:id=>actions[id].items.length,
      kind:(id,i)=>{
        const child=inspect(actions[id].items[i]);
        if(child===false)return -1;
        if(!child)return 0;
        if(!ids.has(child)){
          ids.set(child,actions.length);
          actions.push(child);
        }
        return ids.get(child);
      }
    },api=>{
      const addr=api.action_check(from);
      if(!addr)return;
      const [id,step]=new Uint32Array(api.memory.buffer,addr,2);
      return id===0xffffffff?null:actions[id].items[step];
    });
  };
  // A fast action may perform several independent edits before the
  // next paint. Keep events synchronous for the document, recording,
  // save and undo logic. Only the repeated panel layout can wait.
  let fastSteps=0,frame=0,present;
  function showPanels(){
    if(!present)return;
    const fn=present;
    present=null;
    cancelAnimationFrame(frame);
    frame=0;
    fn();
  }
  desktop.deferActionFrame=fn=>{
    if(!fastSteps)return false;
    present=fn;
    if(!frame)frame=requestAnimationFrame(showPanels);
    return true;
  };
  const playing=new WeakMap(),players=[];
  desktop.actionSequence=(items,run,options,max,planOf,harmless,Stopped,Unplayable)=>{
    if(!module)return;
    const depth=run.depth;
    let slot=playing.get(run.pace);
    if(!slot){
      if(depth!==0)return;
      slot=players.pop()||{current:null};
      slot.api??=instance(slot);
      playing.set(run.pace,slot);
    }
    const api=slot.api;
    if(!api.action_enter(items.length,depth,max,performance.now()))return;
    let plan;
    const active={
      kind:(_,i)=>{
        if(run.cancelled())return -4;
        const item=items[i];
        if(!item.enabled)return -3;
        plan=planOf(item);
        if(plan)return 0;
        return harmless(item)?-2:-1;
      }
    };
    return {
      *[Symbol.iterator](){
        for(;;){
          const seconds=run.many||options.performance==="accelerated"?0:
            1+(options.performance==="pause"?options.pause:0);
          slot.current=active;
          const addr=api.action_next(depth,seconds);
          const [event,index,disabled,delay]=new Uint32Array(api.memory.buffer,addr,4);
          run.summary.disabled+=disabled;
          if(!event)return;
          if(event===2)throw new Stopped();
          if(event===3)throw new Unplayable(items[index]);
          const item=items[index],fast=!seconds&&!item.withDialog;
          if(fast)fastSteps++;
          else showPanels();
          try{yield {item,plan,delay};}
          finally{if(fast)fastSteps--;}
        }
      },
      paint(item){
        if(!api.action_paint(performance.now(),!!item.withDialog||(!run.many&&options.performance!=="accelerated")))return false;
        showPanels();
        return true;
      },
      shown:()=>api.action_shown(performance.now()),
      dirty:()=>api.action_dirty(),
      close(){
        if(!depth){
          showPanels();
          playing.delete(run.pace);
          slot.current=null;
          if(players.length<2)players.push(slot);
        }
      }
    };
  };
  // Frames are immutable. Surface references are weak so the index
  // cannot keep canvases alive after dropping edits or closing a page.
  let ledger;
  const fullIndex=new RangeError("History catalogue full");
  function account(){
    let sizes;
    const ids=new WeakMap(),frames=new WeakMap(),objects=[];
    const api=instance({current:{size:i=>{
      const item=objects[i]?.deref();
      return item?sizes(item):-1;
    }}});
    const collected=[];
    const found={add(item){
      let id=ids.get(item);
      if(id===undefined){
        if(objects.length>=131072)throw fullIndex;
        id=objects.length;
        objects.push(new WeakRef(item));
        ids.set(item,id);
      }
      collected.push(id);
    }};
    function input(n){
      const offset=api.history_input(n);
      if(!offset)throw RangeError("History batch too large");
      return new Uint32Array(api.memory.buffer,offset,n);
    }
    function frame(state,previous,visit){
      let id=frames.get(state);
      if(id)return id;
      collected.length=0;
      visit(state,found,new Set());
      input(collected.length).set(collected);
      id=api.history_frame(previous);
      if(!id)throw fullIndex;
      frames.set(state,id);
      return id;
    }
    const idsByDate=new Uint32Array(4097);
    function scan(doc,limit,minimum,visit,bytes){
      const steps=doc.history;
      if(steps.length>=idsByDate.length)return;
      let previous=0;
      for(let i=0;i<steps.length;i++){
        previous=idsByDate[i]=frame(steps[i].state,previous,visit);
      }
      const n=steps.length;
      idsByDate[n]=frame(doc.state,previous,visit);
      input(n+1).set(idsByDate.subarray(0,n+1));
      sizes=bytes;
      const used=api.history_size(Math.max(0,Math.min(doc.historyIndex,n-minimum)),limit);
      sizes=null;
      if(used<0)throw Error("Invalid history");
      const cut=api.history_discard();
      if(cut){
        steps.splice(0,cut);
        doc.historyIndex-=cut;
      }
      return used;
    }
    return {api,scan};
  }
  desktop.scanHistory=(doc,limit,minimum,visit,bytes)=>{
    if(!module)return;
    try{
      ledger??=account();
      return ledger.scan(doc,limit,minimum,visit,bytes);
    }catch(error){
      // A long session can fill the catalogue with revisions that no
      // longer exist. Try once with just this page's remaining frames.
      ledger=undefined;
      if(error===fullIndex){
        try{
          ledger=account();
          return ledger.scan(doc,limit,minimum,visit,bytes);
        }catch{ledger=undefined;}
      }
    }
  };
  desktop.mergeEdits=(doc,last,key,now)=>{
    if(!module)return;
    const api=(ledger??=account()).api;
    return !!api.history_merge(doc.historyIndex,doc.history.length,!!key&&last.coalesce===key,
      typeof key==="string"&&key.startsWith("gesture:"),now-last.time,last.id===doc.savedId);
  };
  desktop.historyDepth=(doc,max)=>{
    if(!module)return;
    return (ledger??=account()).api.history_push(doc.historyIndex,doc.history.length,max);
  };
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
      const api=instance({});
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
    // Each run supplies shaping and style information directly from the
    // renderer. The placement arrays refer to the current Wasm call only.
    row(runs,resolution,column,stops,lib){
      return engine(null,api=>{
        const position=new Float64Array(api.memory.buffer,api.row_start(+column,lib.tab),5);
        const placed=[];
        // Editors installed before lazy font selection use set() and runMetrics().
        const measure=lib.measure||lib.runMetrics;
        let cursor=0;
        if(stops)stops[0]=0;
        const mark=(from,to,inside,next)=>{
          for(let k=from+1;k<to;k++)stops[k]=inside;
          stops[to]=next;
        };
        for(let i=0;i<runs.length;i++){
          const run=runs[i],style=run.style,size=lib.sizePxOf(style,resolution);
          const shift=((style.impliedBaselineShift??style.baselineShift)||0)*(resolution/72);
          const spacing=column?lib.spacingOf(style):0;
          let pair=0;
          if(!column){
            if(!lib.measure)lib.set(style,size);
            const before=runs[i-1];
            if(before?.style.kerning&&!style.kerning&&style.autoKern!=="manual"&&before.text&&run.text&&lib.sameLetters(before.style,style,resolution)){
              const l=lib.shownText({text:before.text.slice(-1),style});
              const r=lib.shownText({text:run.text[0],style});
              pair=measure(l+r,style,size).width-measure(l,style,size).width-measure(r,style,size).width;
            }
          }
          api.row_style(size,style.horizontalScale||100,style.verticalScale||100,shift,style.kerning||0,spacing,pair);
          if(!column){
            const parts=style.kerning&&size?lib.lettersOf(run.text):run.text.includes("\t")?run.text.split(/(\t)/).filter(Boolean):[run.text];
            for(const text of parts){
              if(text==="\t"){api.row_tab();continue;}
              const shown=lib.shownText({text,style}),m=measure(shown,style,size);
              const a=m.actualBoundingBoxAscent,d=m.actualBoundingBoxDescent;
              api.row_text(m.width,m.actualBoundingBoxLeft,m.actualBoundingBoxRight,a,d,m.fontBoundingBoxAscent||a,m.fontBoundingBoxDescent||d,0,0);
              placed.push({run,shown,text,x:position[0],size,scaleX:position[2],scaleY:position[3],shift});
            }
            continue;
          }
          for(const piece of lib.columnPieces(run)){
            const {text}=piece,from=cursor;
            cursor+=text.length;
            if(text==="\t"){
              const next=api.row_tab();
              if(stops)mark(from,cursor,next,next);
              continue;
            }
            const shown=lib.shownText({text,style});
            if(piece.side){
              lib.set(style,size);
              const m=lib.columnMetrics(shown,style,size,spacing);
              const base=lib.uprightBaseOf(style,false).base;
              api.row_text(m.width,m.actualBoundingBoxLeft,m.actualBoundingBoxRight,m.actualBoundingBoxAscent,m.actualBoundingBoxDescent,0,0,piece.lift||0,base);
              const x=position[0],scaleX=position[2];
              placed.push({run,shown,x,size,scaleX,scaleY:position[3],shift:position[4]});
              if(stops){
                let at=0;
                for(const letter of lib.lettersOf(text)){
                  at+=letter.length;
                  const prefix=at===text.length?m:lib.columnMetrics(lib.shownText({text:text.slice(0,at),style}),style,size,spacing);
                  mark(from+at-letter.length,from+at,x,x+prefix.width*scaleX);
                }
              }
              continue;
            }
            const g=lib.uprightGlyph(style,shown);
            const next=api.row_glyph(g.w,g.left,g.right,g.rise,g.fall,g.base,g.dx,g.dy);
            placed.push({run,shown,x:position[0],size,scaleX:position[2],scaleY:position[3],shift,upright:g});
            if(stops)mark(from,cursor,position[0],next);
          }
        }
        const ptr=api.row_finish(+!runs.length);
        const [advance,ascent,descent,inkLeft,inkRight,fontAscent,fontDescent]=new Float64Array(api.memory.buffer,ptr,7);
        return {advance,ascent,descent,inkLeft,inkRight,fontAscent,fontDescent,placed};
      });
    },
    place(lines,frame,resolution,paragraph,firstOffset,capitals,axis,defaultSize,vertical,rtl,antiAlias,lib){
      return engine(null,api=>{
        const {measureRuns,sliceRuns,hangsOf,trailingTracking,showInOrder,sizePxOf,weightOf,rectFrom}=lib;
        const align=paragraph.alignment||"center";
        const flags=(frame?1:0)|(frame?.autoHeight?2:0)|(vertical?4:0)|(rtl?8:0)|
          (align==="right"?16:align==="left"?32:0)|(frame?.verticalAlign==="center"?64:0);
        api.type_frame(flags,frame?.width||0,frame?.height||0,firstOffset,capitals,axis,defaultSize,
          paragraph.autoLeadingPercentage||1.2,(paragraph.spaceBefore||0)+(paragraph.spaceAfter||0));
        const result=[];
        let values,where=0;
        for(const runs of lines){
          let text="",bold=false;
          for(const run of runs){
            const style=run.style;
            api.type_leading(sizePxOf(style,resolution),style.autoLeading===false?style.leading:0,resolution);
            text+=run.text;bold||=!!style.syntheticBold;
          }
          const tabs=text.includes("\t");
          const justify=!!frame&&!vertical&&paragraph.justify&&(!runs.lastInParagraph||paragraph.justify==="all")&&!tabs;
          const pieces=justify?runs.flatMap(run=>run.text.split(/( +)/).filter(Boolean).map(text=>({...run,text}))):runs;
          const m=measureRuns(pieces,resolution);
          if(!api.type_next(+!!runs.firstInParagraph,+!runs.length,m.fontDescent,+!!text.trim()))continue;
          let lastGap=text.length;
          while(lastGap>0&&(text[lastGap-1]===" "||text[lastGap-1]==="\t"))lastGap--;
          const spaces=lastGap<text.length;
          const shown=spaces?measureRuns(sliceRuns(runs,0,lastGap),resolution):m;
          const hang=paragraph.hangingRoman&&frame?hangsOf(shown):null;
          const start=(paragraph.startIndent||0)+(runs.firstInParagraph?paragraph.firstLineIndent||0:0)+(runs.insets?.[rtl?"right":"left"]||0);
          const end=(paragraph.endIndent||0)+(runs.insets?.[rtl?"left":"right"]||0);
          const tab=tabs&&frame&&align!=="left"?text.lastIndexOf("\t",lastGap-1):-1;
          const from=tab<0?NaN:measureRuns(sliceRuns(runs,0,tab+1),resolution).advance;
          const count=justify||tab>=0?m.placed.length:0;
          const p=api.type_pieces(count);
          if(!p)return;
          let items;
          if(count){
            items=new Float64Array(api.memory.buffer,p,2*count);
            for(let i=0;i<count;i++){
              const item=m.placed[i],s=item.text;
              items[2*i]=item.x;
              items[2*i+1]=justify&&s?(s.startsWith(" ")?-s.length:s.length):0;
            }
          }
          const gaps=justify?text.trim().split(" ").length-1:0;
          const ptr=api.type_line(shown.advance,trailingTracking(shown),hang?hang[0]:0,hang?hang[1]:0,start,end,
            +!!justify,justify?text.length-text.trimStart().length:0,lastGap,gaps,from);
          if(where!==ptr||!values?.length){
            where=ptr;values=new Float64Array(api.memory.buffer,ptr,7);
          }
          const baseline=values[0],lead=values[1],x=values[2],extra=values[3],firstGap=values[4],shift=values[5];
          if(items)for(let i=0;i<count;i++)m.placed[i].x=items[2*i];
          let line;
          if(tab>=0){
            m.inkRight+=x;
            line={runs,m,x:0,baseline,lead,tabShift:{from:tab+1,dx:x}};
          }else{
            m.inkRight+=shift;m.advance+=shift;
            const ordered=vertical||tabs?m:showInOrder(m,rtl,spaces?m.advance-shown.advance-extra*gaps:0);
            line={runs,m:ordered,x,baseline,lead,extra,firstGap,lastGap};
          }
          result.push(line);
          if(!runs.length)continue;
          let right=0,down=0;
          if(bold)for(const item of m.placed)if(item.run.style.syntheticBold){
            const weight=weightOf(item.run.style,item.size,antiAlias);
            right=Math.max(right,weight.right);down=Math.max(down,weight.down);
          }
          api.type_ink(line.m.inkLeft,line.m.inkRight,m.ascent,m.descent,right,down);
        }
        const ptr=api.type_finish();
        const [l,t,r,b,shift,contentHeight,height,overflow,cutsText]=new Float64Array(api.memory.buffer,ptr,9);
        if(shift)for(const line of result)line.baseline+=shift;
        const box=rectFrom(l,t,r,b),set=frame?{width:frame.width,height}:null;
        const layout={lines:result,box,frame:set,overflow:!!overflow,cutsText:!!cutsText,contentHeight,firstOffset,shift,wrapped:lines};
        if(vertical)Object.assign(layout,{vertical:true,straight:{box,frame:set},box:rectFrom(-b,l,-t,r),frame:set?{width:set.height,height:set.width}:null});
        return layout;
      });
    },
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
      desktop.textSample?.(text);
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
