precision highp float;
precision highp int;
uniform vec4 mapping[5];
#define inverseMap mapping[0]
#define bias mapping[1].xy
#define normal mapping[1].zw
#define slope mapping[2].xy
#define corners mapping[2].zw
#define origin mapping[3].xy
#define box mapping[3].zw
#define dest mapping[4].xy
#define magnify mapping[4].z
#define paint mapping[4].w
out vec4 color;
// Textures hold straight RGBA8, as read back from the page. Associate the
// alpha with the same integer rounding as the CPU sampler.
vec4 associate(vec4 straight){
 uvec4 ink=uvec4(straight*255.+.5);
 return vec4((ink.rgb*ink.a+127u)/255u,ink.a)/255.;
}
#ifdef RIM
// Only the pixels along the four sides, over a picture whose inside is
// already drawn. Two rows and two columns of 16 pixels are enough, at
// `sides` (top, bottom, left, right) in a picture of `extent`.
uniform highp sampler2D rows;
uniform highp sampler2D columns;
uniform ivec4 sides;
uniform ivec2 extent;
uniform bool erase;
uniform ivec2 shift;
vec4 tap(ivec2 p){
 p=clamp(p,ivec2(0),extent-1);
 if(p.y<sides.x+16)return associate(texelFetch(rows,ivec2(p.x,max(0,p.y-sides.x)),0));
 if(p.y>=sides.y)return associate(texelFetch(rows,ivec2(p.x,min(31,16+p.y-sides.y)),0));
 if(p.x<sides.z+16)return associate(texelFetch(columns,ivec2(max(0,p.x-sides.z),p.y),0));
 return associate(texelFetch(columns,ivec2(clamp(16+p.x-sides.w,16,31),p.y),0));
}
#else
uniform highp sampler2D image;
vec4 tap(ivec2 p){
 return associate(texelFetch(image,clamp(p,ivec2(0),textureSize(image,0)-1),0));
}
#endif
vec4 cubic(float t){
 float t2=t*t;float t3=t2*t;
 return vec4(1.-9.*t+15.*t2-7.*t3,16.-36.*t2+21.*t3,1.+9.*t+27.*t2-21.*t3,-6.*t2+7.*t3)/18.;
}
// Distances and the projection use the same local axes as the
// CPU sampler. Sampling in source pixels avoids seams at high zoom.
void main(){
#ifdef RIM
 // Translate on the integer pixel grid before adding half a pixel.
 // Folding the offset into the inverse transform changes edge rounding.
 ivec2 pos=ivec2(gl_FragCoord.xy)*ivec2(1,-1)+shift;
 vec2 uv=vec2(pos)+vec2(.5,-.5);
#else
 vec2 uv=vec2(gl_FragCoord.x,dest.y-gl_FragCoord.y);
#endif
 vec2 p=uv.x*inverseMap.xy+uv.y*inverseMap.zw+bias;
 vec2 dist=min(p,box-p)*normal;
#ifdef RIM
 if(min(dist.x,dist.y)>1.25)discard;
 if(erase){color=vec4(1.);return;}
#endif
 float coverage=min(1.,min(dist.x,dist.y)+.5);
 if(coverage<=0.){
    color=paint==0.?vec4(0.):paint==2.?vec4(1.):vec4(0.,0.,0.,1.);
    return;
 }
 if(coverage<.5&&max(dist.x,dist.y)<.5){
   bool opposite=(p.x>box.x*.5)!=(p.y>box.y*.5);
   float cosine=sign(slope.x)*sqrt(clamp(slope.x*slope.y,0.,1.));
   float join=max(dist.x,dist.y)+min(dist.x,dist.y)*(opposite?-cosine:cosine);
   coverage+=min(join,0.)*(opposite?corners.y:corners.x);
 }
 vec2 q=origin+clamp(p+(p-clamp(p,vec2(0.),box)).yx*slope,vec2(0.),box)-.5;
 ivec2 at=ivec2(floor(q));
 vec4 value;
 if(magnify>0.){
  vec4 x=cubic(fract(q.x)),y=cubic(fract(q.y));
  value=vec4(0);
  for(int j=0;j<4;++j){
    vec4 line=vec4(0);
    for(int i=0;i<4;++i)line+=tap(at+ivec2(i-1,j-1))*x[i];
    value+=line*y[j];
  }
  color=clamp(min(value,vec4(value.a)),0.,1.)*max(0.,coverage);
 }else{
  vec2 t=roundEven(fract(q)*256.)/256.;
  vec4 ab=mix(tap(at),tap(at+ivec2(1,0)),t.x);
  vec4 cd=mix(tap(at+ivec2(0,1)),tap(at+ivec2(1,1)),t.x);
  value=mix(ab,cd,t.y);
  if(coverage==1.){
    vec4 v=floor(value*4080.+.50012);
    color=floor((v+8.-step(vec4(2041.),v))/16.)/255.;
  }else color=value*max(0.,coverage);
 }
 if(paint!=0.){
    if(paint==2.)color.rgb+=1.-color.a;
    color.a=1.;
 }
}
