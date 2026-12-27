"use strict";
const path=require("node:path");
const {archive}=require("./zip-fixture.cjs");
const pkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging";
function build({spreads=3,columns=7,art=true,linked=true,stress=0}={}){
  const files=[];
  const place=(name,data)=>files.push({name,data:Buffer.from(data)});
  const put=(name,body,kind)=>place(name,'<?xml version="1.0" encoding="UTF-8"?><idPkg:'+kind+' xmlns:idPkg="'+pkg+'">'+body+'</idPkg:'+kind+'>');
  place("mimetype","application/vnd.adobe.indesign-idml-package");
  let map='<Layer Self="top" Name="Bulles"/><Layer Self="hidden" Name="Dessous" Visible="false"/><Layer Self="ink" Name="Tracé"/>';
  map+='<idPkg:Styles src="Tools/Polices.xml"/><idPkg:Graphic src="Graphics.xml"/>';
  put("Tools/Polices.xml",[
    '<ParagraphStyle Self="ParagraphStyle/Base" Leading="16" Tracking="-7" AutoLeading="95" FillColor="Color/A" FontStyle="Bold" PointSize="11.25"><Properties><AppliedFont>Wildjess</AppliedFont></Properties></ParagraphStyle>',
    '<ParagraphStyle Self="ParagraphStyle/Parole" Justification="RightAlign" Underline="true"><Properties><BasedOn>Base</BasedOn></Properties></ParagraphStyle>',
    '<CharacterStyle Self="CharacterStyle/It" FillColor="Color/B" FontStyle="Italic" RotateSingleByteCharacters="true"/>',
    '<CharacterStyle Self="CharacterStyle/Sub" Position="Subscript" BaselineShift="-2.5" HorizontalScale="92" Skew="18" StrokeColor="Color/B" BasedOn="CharacterStyle/It"/>',
    '<ObjectStyle Self="ObjectStyle/Pad" FillColor="Tint/C" StrokeColor="Color/A" StrokeWeight="0.5"><TextFramePreference VerticalJustification="CenterAlign"><Properties><InsetSpacing><ListItem>1</ListItem><ListItem>2.5</ListItem><ListItem>1</ListItem><ListItem>3.5</ListItem></InsetSpacing></Properties></TextFramePreference></ObjectStyle>',
    '<ObjectStyle Self="ObjectStyle/Box" BasedOn="ObjectStyle/Pad" FillColor="Swatch/None" StrokeWeight="0"/>'
  ].join(""),"Styles");
  put("Graphics.xml",[
    '<Color Self="Color/A" Space="LAB" ColorValue="65.25 14.28 58"/>',
    '<Color Self="Color/B" Space="RGB" ColorValue="187 70 105"/>',
    '<Color Self="Color/Black" Space="CMYK" ColorValue="4 32 0 84"/>',
    '<Tint Self="Tint/C" BaseColor="Color/Black" TintValue="32.5"/>'
  ].join(""),"Graphic");
  put("Resources/Fonts.xml",'<Font FontFamily="Wildjess" FontStyleName="Bold" PostScriptName="WildjessBold"/>',"Fonts");
  const rect=(w,h)=>'<Properties><PathGeometry><GeometryPathType PathOpen="false"><PathPointArray>'+
    [[0,0],[0,h],[w,h],[w,0]].map(([x,y])=>'<PathPointType Anchor="'+x+' '+y+'"/>').join("")+
    '</PathPointArray></GeometryPathType></PathGeometry></Properties>';
  const grid=({page,index})=>'<Page Self="p'+index+'" Name="Planche '+(index+1)+'" ItemTransform="1 0 0 1 '+(page*128)+' 0" GeometricBounds="0 0 144 128"/>';
  let image="";
  if(art){
    const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
    const png=new PNG({width:192,height:216});
    for(let i=0;i<png.data.length;i++)png.data[i]=i%4===3?255:(i*17+(i>>>10))&255;
    image=PNG.sync.write(png).toString("base64").replace(/.{72}/g,"$&\n");
  }
  for(let k=0;k<spreads;k++){
    const name="Spreads/Double"+k+".xml";
    map+='<idPkg:Spread src="'+name+'"/>';
    const base=2*k;
    let spread=grid({index:base,page:0})+grid({index:base+1,page:1});
    if(art)spread+='<Rectangle Self="page'+k+'" ItemLayer="ink">'+rect(126,144)+
      '<Image Self="art'+k+'"><Properties><GraphicBounds Left="0" Top="0" Right="128" Bottom="144"/><Contents>'+image+'</Contents></Properties></Image></Rectangle>';
    if(linked)spread+='<Rectangle Self="path'+k+'" ItemLayer="ink" ItemTransform="1 0 0 1 131 3">'+rect(116,124)+
      '<Image Self="im'+k+'"><Link LinkResourceURI="file:/a/b/Planche%20'+k+'.png"/></Image></Rectangle>';
    spread+='<Group Self="g'+k+'" ItemLayer="top" ItemTransform="0.94 0.02 -0.02 0.94 8 3">';
    for(let i=0;i<2*columns;i++){
      const n=k*2*columns+i,id="s"+n;
      const file="Stories/Pages_"+id+".xml";
      map+='<idPkg:Story src="'+file+'"/>';
      const vertical=n%2===1;
      const content=[
        '<StoryPreference OpticalMarginAlignment="true" StoryOrientation="'+(vertical?"Vertical":"Horizontal")+'"/>',
        '<ParagraphStyleRange AppliedParagraphStyle="Parole" Ligatures="false">',
        '<CharacterStyleRange AppliedCharacterStyle="Sub"><Content>Où&#x200B; ça </Content></CharacterStyleRange>',
        '<CharacterStyleRange AppliedCharacterStyle="It" Tatechuyoko="true"><Content>12</Content></CharacterStyleRange>',
        '<CharacterStyleRange AppliedCharacterStyle="It"><Content>34/01</Content><Content>　</Content></CharacterStyleRange>',
        '<CharacterStyleRange AppliedCharacterStyle="It" Tatechuyoko="true"><Content>!?</Content><Br/><Content>9</Content></CharacterStyleRange>',
        '<CharacterStyleRange FillColor="Color/A" StrokeWeight="0.8" StrokeColor="Color/B" Capitalization="SmallCaps" KerningMethod="Manual" StrikeThru="true">',
        '<Content>🍬&#xad; &#x9;🦀&#x2028;Oui&#xfeff;!</Content><Note><Content>non</Content></Note><Change ChangeType="DeletedText"><Content>non</Content></Change>',
        '<Change ChangeType="InsertedText"><TextVariableInstance ResultText=" &amp; '+n+'"/></Change><Br/></CharacterStyleRange>',
        '</ParagraphStyleRange>'
      ].join("");
      const lots=Array.from({length:stress},(_,j)=>'<CharacterStyleRange Tracking="'+j+'"><Content>Go '+j+'.</Content></CharacterStyleRange>').join("");
      put(file,'<Story Self="'+id+'">'+(n%12===7?"<ParagraphStyleRange/>":content)+lots+'</Story>',"Story");
      const x=(i>=columns?134:5)+(i%2)*49,y=6+(i%columns)*9;
      spread+='<TextFrame Self="f'+n+'" Name="Détail '+n+'" ParentStory="'+id+'" AppliedObjectStyle="ObjectStyle/'+(n%3?"Box":"Pad")+'" '+
        (i%6===1?'ItemLayer="hidden" ':i%6===2?'Visible="false" ':"")+
        'ItemTransform="1.02 -0.15 0.13 0.95 '+x+' '+y+'">'+rect(44,55)+
        (i%4===1?'<ContentTransparencySetting><OuterGlowSetting Applied="true" Technique="Precise" EffectColor="Color/Black" Size="1.23" Opacity="68.25"/></ContentTransparencySetting>':"")+
        '<TransparencySetting><BlendingSetting Opacity="57.25"/></TransparencySetting></TextFrame>';
    }
    spread+='</Group>';
    put(name,'<Spread Self="double'+k+'">'+spread+'</Spread>',"Spread");
  }
  place("designmap.xml",'<Document xmlns:idPkg="'+pkg+'">'+map+'</Document>');
  return archive(files).bytes;
}
module.exports={build};
