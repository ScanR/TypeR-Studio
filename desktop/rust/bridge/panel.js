// The panel is an iframe of the same packaged origin. Share pickers without
// exposing native message handling to a page loaded from another origin.
if (window!==top && location.origin===origin && location.pathname.startsWith("/web/panel/")) {
  for (const name of ["showOpenFilePicker","showDirectoryPicker","showSaveFilePicker","queryLocalFonts"]) {
    if (typeof parent[name]==="function") window[name]=parent[name].bind(parent);
  }
}
// With custom menus AppKit no longer supplies the standard Edit key
// equivalents. Keep the editor's shortcuts first; use the focused field's
// own undo history for commands left unclaimed, also inside the panel.
if (location.origin===origin && (window===top || location.pathname.startsWith("/web/panel/")) && /Mac/.test(navigator.platform)) {
  addEventListener("load",()=>{
    addEventListener("keydown",event=>{
      if(!event.isTrusted||event.defaultPrevented||!event.metaKey||event.altKey||event.ctrlKey||event.isComposing)return;
      const field=event.target;
      if(!(field.matches?.("textarea,input:not([type=button]):not([type=checkbox])")||field.isContentEditable))return;
      const command=event.shiftKey ? (event.code==="KeyZ"?"redo":null) :
        ({KeyZ:"undo",KeyC:"copy",KeyX:"cut",KeyV:"paste",KeyA:"selectAll"})[event.code];
      if(!command)return;
      event.preventDefault();
      top.TypeRDesktop.textEdit(command,event);
    });
  },{once:true});
}
// WebKit groups even separate insertText commands in the panel into a
// single undo. Record replacements at beforeinput boundaries so pasting,
// formatting and inserting a grouped line can each be undone on their own.
// Use range edits, not retained copies of a whole chapter for every key.
if(window!==top && location.origin===origin && location.pathname.startsWith("/web/panel/") && /Mac/.test(navigator.platform)){
  const histories=new WeakMap();
  const script=field=>field?.matches?.("textarea.text-area");
  const selection=field=>[field.selectionStart,field.selectionEnd,field.selectionDirection];
  const editing=(field,command)=>{
    const history=histories.get(field);
    if(!history || field.value!==history.value || !/^(undo|redo)$/.test(command))return false;
    const undo=command==="undo";
    const step=(undo?history.past:history.future).pop();
    if(!step)return true;
    const {at,removed,inserted}=step;
    const from=undo?inserted:removed,to=undo?removed:inserted;
    field.setRangeText(to,at,at+from.length,"end");
    field.setSelectionRange(...(undo?step.before:step.after));
    (undo?history.future:history.past).push(step);
    history.value=field.value;
    history.pending=null;
    history.join=false;
    field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:undo?"historyUndo":"historyRedo"}));
    return true;
  };
  Object.defineProperty(window,"__typerScriptEdit",{value:editing});
  addEventListener("beforeinput",event=>{
    const field=event.target;
    if(!script(field))return;
    if(event.inputType==="historyRedo"||event.inputType==="historyUndo"){
      if(event.cancelable && editing(field,event.inputType==="historyUndo"?"undo":"redo"))event.preventDefault();
      return;
    }
    let history=histories.get(field);
    if(!history || history.value!==field.value){
      history={past:[],future:[],value:field.value};
      histories.set(field,history);
    }
    history.pending={before:selection(field),kind:event.inputType,composition:event.isComposing};
  },true);
  addEventListener("input",event=>{
    const field=event.target;
    if(!script(field))return;
    const history=histories.get(field);
    if(!history)return;
    const old=history.value,next=field.value,pending=history.pending;
    if(old===next)return;
    if(!pending){histories.delete(field);return;}
    history.pending=null;
    history.future.length=0;
    let at=Math.min(pending.before[0],field.selectionStart,old.length,next.length);
    // Browser corrections and formatted paste can replace a wider range
    // than the initial selection. Retain the common prefix and suffix only.
    if(!next.startsWith(old.slice(0,at)))at=0;
    while(at<old.length&&at<next.length&&old[at]===next[at])at++;
    let tail=Math.min(old.length-at,next.length-at,old.length-pending.before[1],next.length-field.selectionEnd);
    if(tail<0||!next.endsWith(old.slice(old.length-tail)))tail=0;
    while(tail<old.length-at&&tail<next.length-at&&old[old.length-tail-1]===next[next.length-tail-1])tail++;
    const step={at,removed:old.slice(at,old.length-tail),inserted:next.slice(at,next.length-tail),before:pending.before,after:selection(field)};
    const typing=pending.kind==="insertText"&&!step.removed&&!/[\r\n]/.test(step.inserted)&&step.inserted.length===1;
    const prev=history.past.at(-1);
    if(history.join&&typing&&prev&&prev.at+prev.inserted.length===at){
      prev.inserted+=step.inserted;
      prev.after=step.after;
    }else if(pending.composition&&history.composing&&prev&&prev.at===at&&prev.inserted===step.removed){
      prev.inserted=step.inserted;
      prev.after=step.after;
    }else{
      history.past.push(step);
      if(history.past.length>256)history.past.shift();
    }
    history.join=typing;
    history.composing=pending.composition;
    history.value=next;
  },true);
}
// In WebKitGTK, assigning multiline text while attached can leave hit
// testing one row below the visible script. Use the same native field and
// reset its value before layout, as happens on the initial mount. Ordinary
// typing, selection, composition and all other fields retain native editing.
if (window!==top && location.origin===origin && location.pathname.startsWith("/web/panel/") && parent.TypeRDesktop?.platform==="linux") {
  const proto=HTMLTextAreaElement.prototype;
  const value=Object.getOwnPropertyDescriptor(proto,"value");
  Object.defineProperty(proto,"value",{...value,set(text){
    if(!this.isConnected || !this.classList.contains("text-area") ||
        typeof text!=="string" || !/[\n\r]/.test(text) || value.get.call(this)===text)
      return value.set.call(this,text);
    const parent=this.parentNode, next=this.nextSibling;
    const active=this===document.activeElement;
    const top=parent.scrollTop, left=parent.scrollLeft;
    const y=this.scrollTop, x=this.scrollLeft;
    this.remove();
    try { value.set.call(this,text); }
    finally {
      parent.insertBefore(this,next?.parentNode===parent ? next : null);
      if(active)this.focus({preventScroll:true});
      parent.scrollTop=top;parent.scrollLeft=left;
      this.scrollTop=y;this.scrollLeft=x;
    }
  }});
}
// GTK passes Ctrl+Z through to the page even when the focused field
// has an undo entry. Keep text edits separate from the document history.
if (location.origin===origin && (window===top || location.pathname.startsWith("/web/panel/")) && top.TypeRDesktop?.platform==="linux") {
  addEventListener("load",()=>{
    addEventListener("keydown",event=>{
      if(!event.isTrusted||event.defaultPrevented||!event.ctrlKey||event.metaKey||event.altKey||event.isComposing)return;
      const field=event.target;
      if(!(field.matches?.("textarea,input:not([type=button]):not([type=checkbox])")||field.isContentEditable))return;
      const command=event.code==="KeyZ"?(event.shiftKey?"redo":"undo"):event.code==="KeyY"&&!event.shiftKey?"redo":null;
      if(command){
        event.preventDefault();
        document.execCommand(command);
      }
    });
  },{once:true});
}
