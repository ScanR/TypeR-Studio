#version 300 es
// Normalized RGBA8 textures, already premultiplied. Keep the same mode
// numbers and integer rounding as styles/layers.rs for every pass.
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D backdrop;
uniform sampler2D source;
uniform uint mode;
uniform uint opacity;
uniform bool software;
uniform ivec2 origin;
uniform ivec2 extent;
out vec4 result;
int ymin(ivec3 v){return min(v.r,min(v.g,v.b));}
int ymax(ivec3 v){return max(v.r,max(v.g,v.b));}
int lum(ivec3 v){return 30*v.r+59*v.g+11*v.b;}
// Wide products are only needed at rounding thresholds. GLSL ES 3.00
// has no 64-bit integers. Both operands fit in 31 bits.
uvec2 product(uint a,uint b){
  uint low=(a&65535u)*(b&65535u);
  uint mid=(a>>16)*(b&65535u)+(a&65535u)*(b>>16)+(low>>16);
  return uvec2((a>>16)*(b>>16)+(mid>>16),(mid<<16)+(low&65535u));
}
bool atLeast(int x,int y,int n,int m){
  if(x>=0&&y>=0)return true;
  if(x<0&&y<0)return false;
  uvec2 a=product(uint(abs(x)),uint(n)),b=product(uint(abs(y)),uint(m));
  if(a==b)return true;
  bool greater=a.x>b.x||(a.x==b.x&&a.y>b.y);
  return greater==(x>0);
}
uint quantize(int base,int offset,int m,int n){
  float value=(float(base)+float(offset)*(float(m)/float(n)))/6502500.;
  float low=floor(value);
  if(abs(value-low-.5)>.00025)return uint(max(0.,floor(value+.5)));
  int threshold=int(low)*6502500+3251250;
  return uint(low)+(atLeast(base-threshold,offset,n,m)?1u:0u);
}
uvec3 coupled(uvec3 base,uvec4 dest,uvec4 fg,uint k){
  ivec3 d=ivec3(dest.rgb),s=ivec3(fg.rgb);
  int a=int(dest.a),b=int(fg.a);
  ivec3 c=mode==13u||mode==15u?s:d;
  int y=mode==16u?lum(s)*a:lum(d)*b;
  ivec3 delta=100*c-lum(c);
  int ds=ymax(s)-ymin(s),dd=ymax(d)-ymin(d);
  int m=mode==13u?b*dd:mode==14u?a*ds:mode==15u?a:b;
  int n=mode==13u?ds:mode==14u?dd:1;
  int room=100*a*b-y;
  if(n==0){m=0;n=1;}
  else if(-ymin(delta)*m>y*n){m=y;n= -ymin(delta);}
  else if(ymax(delta)*m>room*n){m=room;n=ymax(delta);}
  ivec3 start=100*ivec3(base)+int(k)*y;
  delta*=int(k);
  return uvec3(quantize(start.r,delta.r,m,n),quantize(start.g,delta.g,m,n),quantize(start.b,delta.b,m,n));
}
// Match layers.rs, including values within one float ulp of a half
// step. Soft light is the only one of these modes requiring a root.
uint softLight(uint p,uint q,uint a,uint b,uint k){
  uint center=p*65025u+q*k*(255u-a);
  if(2u*q<=b){
    uint n=center*a-(b-2u*q)*k*p*(a-p);
    return (n+65025u*a/2u)/(65025u*a);
  }
  uint t=(2u*q-b)*k;
  if(4u*p<=a){
    uint ramp=p*(16u*p*p+3u*a*(a-4u*p));
    return quantize(int(100u*center),int(100u*t),int(ramp),int(a*a));
  }
  uint start=center-t*p;
  float value=(float(start)+float(t)*sqrt(float(p*a)))/65025.;
  float low=floor(value);
  if(abs(value-low-.5)>.00025)return uint(floor(value+.5));
  // Compare 2*t*sqrt(p*a) with the remaining distance to a
  // half step by squaring both sides. Both operands fit in 25 bits.
  uint halfStep=(uint(low)*2u+1u)*65025u;
  if(2u*start>=halfStep)return uint(low)+1u;
  uint remaining=halfStep-2u*start;
  uvec2 x=product(2u*t*p,2u*t*a),y=product(remaining,remaining);
  return uint(low)+(x.x>y.x||(x.x==y.x&&x.y>=y.y)?1u:0u);
}
uint burnDodge(uint base,uint p,uint q,uint a,uint b,uint k){
  uint n,d;
  if(mode==11u){
    d=max(1u,q);
    uint loss=(a-p)*b;
    n=p==a?a*d:max(a*q,loss)-loss;
  }else{
    d=max(1u,b-q);
    n=p==0u?0u:q==b?a:min(p*b,a*d);
  }
  return (base*d+n*b*k+65025u*d/2u)/(65025u*d);
}
uvec3 round255(uvec3 x){return (x+127u)/255u;}
uvec3 blend(uvec3 p,uvec3 q,uint a,uint b){
  if(mode==1u)return p*q;
  if(mode==2u)return p*b+q*a-p*q;
  if(mode==3u)return min(p*b,q*a);
  if(mode==4u)return max(p*b,q*a);
  if(mode==5u)return p*b+q*a-2u*p*q;
  if(mode==6u)return max(p*b,q*a)-min(p*b,q*a);
  if(mode==7u||mode==8u){
    bvec3 above=mode==7u?greaterThan(p*2u,uvec3(a)):greaterThan(q*2u,uvec3(b));
    uvec3 low=2u*p*q;
    uvec3 high=a*b-2u*(a-p)*(b-q);
    return uvec3(above.r?high.r:low.r,above.g?high.g:low.g,above.b?high.b:low.b);
  }
  return uvec3(0);
}
uvec4 composite(uvec4 dest,uvec4 fg){
  uint k=opacity;
  if(k==0u||fg.a==0u)return dest;
  if(software&&k<255u&&mode==0u){
    uint scale=k+1u;
    return (fg*scale+dest*(256u-(fg.a*scale)/255u))>>8;
  }
  if(software&&k<255u&&(mode<10u||mode==17u)){
    fg=(fg*k+127u)/255u;
    k=255u;
  }
  if(mode==9u)return min(uvec4(255),dest+(fg*k+127u)/255u);
  if(mode==0u)return (dest*(65025u-fg.a*k)+fg*(k*255u)+32512u)/65025u;
  uint a=dest.a;
  uint b=fg.a;
  if(a==0u||b==0u)return a==0u&&mode!=17u?(fg*k+127u)/255u:dest;
  uvec3 p=dest.rgb;
  uvec3 q=fg.rgb;
  if(mode==17u)return uvec4((p*(65025u-b*k)+q*k*a+32512u)/65025u,a);
  uint alpha=(a*65025u+b*k*(255u-a)+32512u)/65025u;
  uvec3 base=p*(65025u-b*k)+q*(k*(255u-a));
  uvec3 rgb;
  if(software&&(mode==5u||mode==6u)){
    rgb=p+q-2u*round255(mode==5u?p*q:min(p*b,q*a));
  }else if(mode>=13u){
    rgb=coupled(base,dest,fg,k);
  }else if(mode==10u){
    rgb=uvec3(softLight(p.r,q.r,a,b,k),softLight(p.g,q.g,a,b,k),softLight(p.b,q.b,a,b,k));
  }else if(mode==11u||mode==12u){
    rgb=uvec3(burnDodge(base.r,p.r,q.r,a,b,k),burnDodge(base.g,p.g,q.g,a,b,k),burnDodge(base.b,p.b,q.b,a,b,k));
  }else rgb=(base+blend(p,q,a,b)*k+32512u)/65025u;
  return uvec4(min(rgb,uvec3(alpha)),alpha);
}
// Uploads are straight RGBA8 with the first row on top. An intermediate
// frame is associated and already in the orientation of the target.
uniform bool straightBase;
uvec4 samplePixel(sampler2D image,ivec2 location,int height,bool raw){
  if(raw)location.y=height-1-location.y;
  uvec4 ink=uvec4(texelFetch(image,location,0)*255.+.5);
  if(raw)ink.rgb=round255(ink.rgb*ink.a);
  return ink;
}
void main(){
  ivec2 dst=ivec2(gl_FragCoord.xy),src=dst-origin;
  uvec4 d=samplePixel(backdrop,dst,textureSize(backdrop,0).y,straightBase);
  if(any(lessThan(src,ivec2(0)))||any(greaterThanEqual(src,extent))){result=vec4(d)/255.;return;}
  uvec4 s=samplePixel(source,src,extent.y,true);
  result=vec4(composite(d,s))/255.;
}
