"use strict";
// Convert the same logical event used by the GTK and AppKit backends.
// WebView2 takes CSS pixels and DOM codes, independent of desktop scaling.
const virtual={
  Enter:13,Tab:9,Space:32,Backspace:8,Escape:27,Delete:46,PageDown:34,PageUp:33,Home:36,End:35,
  ArrowLeft:37,ArrowRight:39,ArrowDown:40,ArrowUp:38,Shift:16,Alt:18,Control:17,Meta:91,
};
const punctuation={";":["Semicolon",186],"=":["Equal",187],",":["Comma",188],"-":["Minus",189],
  ".":["Period",190],"/":["Slash",191],"[":["BracketLeft",219],"\\":["Backslash",220],
  "]":["BracketRight",221],"'":["Quote",222]};
module.exports=function edgeInput(msg){
  const {event,x,y,flags=0}=msg;
  const modifiers=((flags>>19)&1)|((flags>>17)&2)|((flags>>18)&4)|((flags>>14)&8);
  if(event==="text")return {cmd:"input",channel:"insert",params:{text:msg.text}};
  if(event==="down"||event==="up"){
    const pressed=event==="down",name=msg.key;
    const letter=/^[a-z]$/i.test(name),digit=/^\d$/.test(name);
    const [code,vk]=letter?["Key"+name.toUpperCase(),name.toUpperCase().charCodeAt(0)]:
      digit?["Digit"+name,name.charCodeAt(0)]:punctuation[name]||
        [name+(/^(Shift|Control|Alt|Meta)$/.test(name)?"Left":""),virtual[name]];
    if(!vk)throw Error("No virtual key for "+name);
    const printable=letter||digit||!!punctuation[name]||name==="Space";
    const text=pressed&&!(modifiers&7)&&(printable||name==="Enter")?msg.char:"";
    const key=printable?msg.char:name;
    return {cmd:"input",channel:"key",params:{type:!pressed?"keyUp":text?"keyDown":"rawKeyDown",modifiers,
      text,unmodifiedText:text?msg.plain:"",key,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk}};
  }
  if(event==="wheel")return {cmd:"input",channel:"mouse",params:{
    type:"mouseWheel",x,y,modifiers,deltaX:msg.deltaX,deltaY:msg.deltaY}};
  const down=/press|side-down/.test(event),up=/release|side-up/.test(event);
  const type=down?"mousePressed":up?"mouseReleased":"mouseMoved";
  const button=event==="move"?"none":event.startsWith("side-")?msg.button===3?"back":"forward":
    event.startsWith("right-")?"right":"left";
  const buttons=up?0:{none:0,left:1,right:2,back:8,forward:16}[button];
  return {cmd:"input",channel:"mouse",params:{
    type,x,y,button,buttons,modifiers,clickCount:down||up?msg.clicks||1:0}};
};
