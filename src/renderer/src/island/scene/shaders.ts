// Three steps. 1: everything that stands still, at double size, into two pictures (colour + marks, depth + number). 2: pick one real sample per pixel, so pixels stay crisp.
// 3: the light part that runs a few times a second: sky, water, fire, dark lines, faded things, the chosen building.
// The day picture is the approved page's, line for line. Added here: night (NIGHT, uNight) and the second sky.
import type { Light } from './layout';
import { LIT_BELOW, MOVES, OWN, PART, SHINES, STEPS } from './portal';

const f3 = (v: number): string => v.toFixed(3);
/** Dusk: darker, turned to violet, and round every lamp the day colours come back warm in seven steps. */
/** Lamps that come by and by, beside the ones that are always there. */
export const SPARE = 16;
const night = (lights: Light[]): string => `uniform float uNight,uFlame,uWinter;uniform vec4 uLP[${SPARE}];uniform int uLN;
const vec4 LP[${lights.length}]=vec4[${lights.length}](${lights.map((l) => `vec4(${[...l.at, l.r].map(f3).join()})`).join()});
const vec4 LC[${lights.length}]=vec4[${lights.length}](${lights.map((l) => `vec4(${[...l.rgb, l.warm ? l.power : -l.power].map(f3).join()})`).join()});
vec3 night_(vec3 c,vec3 w,int id,ivec2 p){
 float g=dot(c,vec3(.3,.59,.11));vec3 l=(c*.86+g*.14)*mix(vec3(.6,.5,.84),vec3(.44,.52,.82),uWinter)+mix(vec3(.045,.012,.105),vec3(.02,.028,.1),uWinter);l*=.72+mix(.42,.3,uWinter)*g;
 int bx=p.x&3,by=p.y&3,q=bx^by;float bay=float(((q&1)<<3)|((by&1)<<2)|(q&2)|((by&2)>>1))/16.-.47,warm=0.,keep=0.;vec3 glow=vec3(0.);
 for(int i=0;i<${lights.length};i++){vec3 d=w-LP[i].xyz;float a=dot(d,d)/(LP[i].w*LP[i].w);if(a>=1.)continue;
  float s=clamp(floor((pow(1.-a,1.3)+bay*.09)*7.+.5)/7.,0.,1.);if(i==0)s*=uFlame;float pw=abs(LC[i].w);bool hot=LC[i].w>0.;if(hot){warm=max(warm,s*pw);if(a<.4)keep=1.;}else if(a<.4)keep=max(keep,2.);glow+=s*LC[i].rgb*pw*(hot?.3:1.);}
 for(int i=0;i<uLN;i++){vec3 d=w-uLP[i].xyz;float a=dot(d,d)/(uLP[i].w*uLP[i].w);if(a>=1.)continue;
  float s=clamp(floor((pow(1.-a,1.3)+bay*.09)*7.+.5)/7.,0.,1.);warm=max(warm,s*.62);if(a<.4)keep=1.;glow+=s*.186*vec3(1.,.62,.28);}
 vec3 o=l*(1.-warm*.8)+c*vec3(1.02,.84,.6)*warm*.8+glow*(c*.75+.1);
 if(id<200&&(id>0||uLN>0)&&((keep==1.&&c.r>.86&&c.g>.55&&c.b<.72&&c.r-c.b>.24)||(keep==2.&&c.b>.72&&c.g>.55)))o=min(c*1.04+.03,vec3(1.));
 return clamp(o,0.,1.);}
`;
const PROJ = `precision highp float;precision highp int;
uniform vec4 uCam,uC;uniform vec2 uBuf;            // cos, sin, scale, samples per pixel | pivot, place in the buffer
const float FAR=80.;
vec4 project_(vec3 p){vec2 d=p.xy-uC.xy;float X=d.x*uCam.x-d.y*uCam.y,Y=d.x*uCam.y+d.y*uCam.x;
 return vec4((X-Y)*24.*uCam.z+uC.z,(X+Y)*12.*uCam.z-p.z*29.3939+uC.w,-((X+Y)*.6124+p.z*.5),1.);}
vec2 turn_(vec2 n){return vec2(n.x*uCam.x-n.y*uCam.y,n.x*uCam.y+n.y*uCam.x);}
vec4 clip_(vec4 q){return vec4(q.xy*uCam.w/uBuf*2.-1.,q.z/40.,1.);}
`
const OUT = `layout(location=0) out vec4 o0;layout(location=1) out vec4 o1;
vec4 pack_(float z,float id){int q=int(z*16777215.);return vec4(float(q>>16),float((q>>8)&255),float(q&255),id)/255.;}
`
export const pointVS = PROJ + `in vec4 aP;in vec4 aN,aC;in vec3 aV;uniform vec3 uLo,uAt;uniform vec3 uTurn;flat out vec4 vC;
void main(){vec3 p=uLo+(aP.xyz+.5)/34.;p.xy-=uTurn.z;p=vec3(p.x*uTurn.x-p.y*uTurn.y+uTurn.z,p.x*uTurn.y+p.y*uTurn.x+uTurn.z,p.z)+uAt;
 vec2 n=turn_(vec2(aN.x*uTurn.x-aN.y*uTurn.y,aN.x*uTurn.y+aN.y*uTurn.x));
 if((n.x+n.y)*.6124+aN.z*.5<-.27){gl_Position=vec4(9.,9.,9.,1.);return;}
 float ds=clamp(.5+.5*(n.y-n.x),0.,1.)-aC.w;vec3 c=aC.xyz+aV*vec3(.5,.1*2.04,.3*2.04)*ds;c.x=min(c.x,max(.9,aC.x));vC=vec4(c,floor(aN.w*127.+.5));
 vec4 q=project_(p);q.xy=(floor(q.xy*uCam.w)+(uCam.w>1.5?.5:1.))/uCam.w;gl_Position=clip_(q);gl_Position.z-=aP.w*.0028;gl_PointSize=uCam.w+1.;}`
export const pointFS = `precision highp float;precision highp int;flat in vec4 vC;uniform float uId;uniform vec4 uCam;` + OUT + `
void main(){vec2 c=floor(gl_PointCoord*(uCam.w+1.));bool core=uCam.w>1.5?(c==vec2(1.)):(c==vec2(0.,1.));float z=gl_FragCoord.z+(core?0.:.001125);gl_FragDepth=z;
 o0=vec4(vC.xyz,(vC.w+(core?0.:128.))/255.);o1=pack_(z,uId);}`
export const landVS = PROJ + `in vec3 position,aUV,aN;in float aS;out vec3 vUV;out vec3 vN;flat out float vS;
void main(){vec2 n=turn_(aN.xy);vUV=aUV;vN=vec3(n,aN.z);vS=aS;gl_Position=clip_(project_(position));}`
export const landFS = `precision highp float;precision highp int;precision highp sampler2D;in vec3 vUV,vN;flat in float vS;uniform sampler2D tLand;uniform float uWinter;` + OUT + `
float h2_(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float soft_(vec2 p){vec2 i=floor(p),f=p-i;f=f*f*(3.-2.*f);return mix(mix(h2_(i),h2_(i+vec2(1.,0.)),f.x),mix(h2_(i+vec2(0.,1.)),h2_(i+1.),f.x),f.y);}
// Winter: k as it would be drawn, t as it was painted (L, a, b; a and b with .5 for nothing). Snow on what lies flat, thinner where people walk, a lip and frost on what hangs.
vec3 snow_(vec3 k,vec3 t,int kind,vec2 uv,float up){float a=t.y-.5,b=t.z-.5;bool green=a<-.025&&b>.03;
 if(up>.7){float n=soft_(uv/11.)*.65+soft_(uv/4.)*.35;
  if(green||kind==2){float l=t.x>.8?.985:t.x>.66?.965:t.x>.56?.93:.87;if(n>.66)l-=.03;return vec3(l,.498,.5-(1.-l)*.32-.01);}
  float d=clamp((n-.36)*3.,0.,1.);d=d>.62?1.:d>.25?.55:.16;vec3 s=vec3(.955,.498,.484);return mix(vec3(k.x*.94,.5+(k.y-.5)*.6,.5+(k.z-.5)*.45),s,d*.86);}
 if(green||kind==2){if(t.x>.60)return vec3(min(.96,t.x*.34+.70),.497,.478);return vec3(k.x*.86+.06,.5+(k.y-.5)*.38,.5+(k.z-.5)*.10-.022);}
 return vec3(k.x,.5+(k.y-.5)*.8,.5+(k.z-.5)*.72-.006);}
const vec3 V[4]=vec3[4](vec3(.2,-.002,.09),vec3(.21,.001,.058),vec3(.13,-.012,.035),vec3(0.));
void main(){if((vN.x+vN.y)*.6124+vN.z*.5<-.3)discard;vec4 t=texelFetch(tLand,ivec2(vUV.xy),0);int c=int(t.a*255.+.5);if(c==0)discard;c--;if(float((c>>2)&3)<vUV.z-.5)discard;
 float g=clamp(t.x/(vS>.7?.7:.5),.15,1.15),ds=clamp(.5+.5*(vN.y-vN.x),0.,1.)-vS;vec3 k=t.xyz+V[c&3]*vec3(g,g*2.,pow(g,1.9)*2.)*ds;float mark=c>15?6.:4.;
 if(uWinter>.5)k=snow_(k,t.xyz,c&3,vUV.xy,vN.z);
 o0=vec4(k,mark/255.);o1=pack_(gl_FragCoord.z,0.);}`
// flat water and falling water: only their place is drawn here, the moving picture comes in step 3
export const wetVS = PROJ + `in vec3 position,aN;in vec4 aR;in float aId;out vec4 vR;flat out float vId;
void main(){vec2 n=turn_(aN.xy);vR=aR;vId=aId;gl_Position=(aN.z<.5&&n.x+n.y<.12)?vec4(9.,9.,9.,1.):clip_(project_(position));}`
export const wetFS = `precision highp float;precision highp int;in vec4 vR;flat in float vId;` + OUT + `
void main(){if(vId<219.5&&vR.z>0.){vec2 q=vec2(vR.x,min(vR.y,vR.w-vR.y));if(q.x<vR.z&&q.y<vR.z&&length(vR.z-q)>vR.z)discard;}
 if(vId>219.5&&vR.w>0.){float h=fract(sin(floor(vR.x*34./3.)*12.9898)*43758.5);if((vR.y-2.6)/(vR.w-2.6)>=.15+.85*h)discard;}
 o0=vec4(.8,.4,.45,3./255.);o1=pack_(gl_FragCoord.z,vId);}`
export const quadVS = `precision highp float;in vec3 position;void main(){gl_Position=vec4(position.xy,0.,1.);}`
export const resolveFS = `precision highp float;precision highp int;precision highp sampler2D;uniform sampler2D tA,tB;uniform float uSS;layout(location=0) out vec4 o0;layout(location=1) out vec4 o1;
float dep(vec4 b){return dot(floor(b.xyz*255.+.5),vec3(65536.,256.,1.))/16777215.;}
void main(){ivec2 p=ivec2(gl_FragCoord.xy);if(uSS<1.5){o0=texelFetch(tA,p,0);o0.a=mod(floor(o0.a*255.+.5),128.)/255.;o1=texelFetch(tB,p,0);return;}
 vec4 a[4],b[4];float z[4],zn=2.;int n=0,cores=0;bool core[4];
 for(int i=0;i<4;i++){ivec2 q=p*2+ivec2(i&1,i>>1);b[i]=texelFetch(tB,q,0);a[i]=texelFetch(tA,q,0);z[i]=b[i].a>.999?3.:dep(b[i]);if(z[i]<2.){n++;zn=min(zn,z[i]);}}
 if(n<2){o0=vec4(0.);o1=vec4(1.);return;}
 for(int i=0;i<4;i++){core[i]=a[i].a<.5&&z[i]<zn+.0015;if(core[i])cores++;}
 int k=0;float best=1e9;for(int i=0;i<4;i++){bool on=cores>0?core[i]:z[i]<2.;if(!on)continue;float s=z[i]*.16;for(int j=0;j<4;j++)if(cores>0?core[j]:z[j]<2.)s+=length((a[i].xyz-a[j].xyz)*vec3(1.,.5,.5));if(s<best){best=s;k=i;}}
 o0=a[k];o0.a=mod(floor(o0.a*255.+.5),128.)/255.;o1=b[k];}`
export const sceneFS = (nw: number, nf: number, nr: number, lights: Light[]): string => `precision highp float;precision highp int;precision highp sampler2D;
uniform sampler2D tA,tB,tA2,tB2,tSky,tPal,tSide,tMist,tGate;uniform int uStep;uniform vec4 uCam,uC;uniform vec2 uOff,uSize,uSky;uniform float uPh,uT,uGhost,uSel,uLine,uSelOn;uniform sampler2D tSkyN;
uniform float uFlakes;
uniform vec4 wR[${nw}],wZ[${nw}],fA[${nf}],fB[${nf}],rock[${nr}];uniform vec3 W0,W1,W2,WW;
out vec4 o;const float TAU=6.28318;
${night(lights)}float dep(vec4 b){return dot(floor(b.xyz*255.+.5),vec3(65536.,256.,1.))/16777215.*80.-40.;}
float hs(float a,float b){return fract(sin(a)*b);}
vec3 srgb(vec3 c){float l=c.x+.3963377774*c.y+.2158037573*c.z,m=c.x-.1055613458*c.y-.0638541728*c.z,s=c.x-.0894841775*c.y-1.291485548*c.z;l=l*l*l;m=m*m*m;s=s*s*s;
 vec3 r=clamp(vec3(4.0767416621*l-3.3077115913*m+.2309699292*s,-1.2684380046*l+2.6097574011*m-.3413193965*s,-.0041960863*l-.7034186147*m+1.707614701*s),0.,1.);return mix(r*12.92,1.055*pow(r,vec3(1./2.4))-.055,step(.0031308,r));}
vec3 snap_(vec3 lab){ivec3 q=ivec3(srgb(lab)*255.+.5)>>2;return texelFetch(tPal,ivec2((q.g&7)*64+q.b,q.r*8+(q.g>>3)),0).rgb;}
// Winter: what is green gets frost, brighter where the light is
vec3 frost_(vec3 c){float a=c.y,b=c.z;float k=clamp((-a-.012)*40.,0.,1.)*clamp((b-.012)*30.,0.,1.);if(k<=0.)return c;float l=c.x>.72?c.x*.5+.46:c.x*.92+.03;return mix(c,vec3(l,a*.30-.004,b*.05-.020),k*.92);}
float flake_(vec2 p,float cell,float fall,float seed){float s=floor(uT*8.);p.y-=floor(s*fall);vec2 c=floor(p/cell);float r=hs(c.x*17.3+c.y*91.7+seed,43758.5);if(r>.42)return 0.;
 vec2 q=p-c*cell,m=vec2(4.+floor(r*61.)-floor(r*61./(cell-8.))*(cell-8.)+floor(1.6*sin(s*.16+r*40.)+.5),3.+floor(fract(r*37.)*(cell-6.)));vec2 d=q-m;return d.x>=0.&&d.y>=0.&&d.x<(seed<2.?2.:1.)&&d.y<(seed<2.?2.:1.)?1.:0.;}
vec3 dec(vec4 a){return vec3(a.x,a.yz*.5-.25);}
vec2 world(float A,float S){float X=(S+A)*.5,Y=(S-A)*.5;return vec2(X*uCam.x+Y*uCam.y,-X*uCam.y+Y*uCam.x)+uC.xy;}
vec3 water(int i,vec2 p){float z=wZ[i].x;vec2 s=vec2((p.x-uC.z)/(24.*uCam.z),(p.y-uC.w+z*29.3939)/(12.*uCam.z)),w=world(s.x,s.y);w=(floor(w*34.)+.5)/34.;
 vec4 r=wR[i];bool al=wZ[i].y>.5;float a=al?w.y:w.x,c=al?w.x:w.y,c0=al?r.x:r.z,c1=al?r.y:r.w,b=min(c-c0,c1-c),wob=.05*sin(a*3.1)+.04*sin(a*7.3+1.),rd=wZ[i].z;vec3 C=W0;
 if(rd>0.){vec2 q=vec2(w.x-r.x,min(w.y-r.z,r.w-w.y));if(q.x<rd&&q.y<rd)b=min(b,rd-length(rd-q));}
 if(z<1.2&&c-c0<.36+wob)C=W1;
 float st=floor((c-c0)*17.),h=hs(st*127.1,43758.5),h2=hs(st*311.7,4375.5);if(h2<.3&&fract(a/2.6-uPh+h)<.13+.15*h&&b>.25)C=W2;if(h2>.86&&fract(a/2.6-uPh+h*1.7)<.12&&b>.3)C=WW;
 if(b<.05+(sin(a*2.1-uPh*TAU+sin(a*5.)*1.1)>.1?.05:0.))C=WW;
 for(int k=0;k<${nr};k++){if(abs(rock[k].z-z)>.3)continue;vec2 d=w-rock[k].xy;float l=length(d);if(l>.9)continue;if(abs(l-.56-.02*sin(uPh*TAU))<.022||(abs(l-.72-.03*sin(uPh*TAU+1.))<.018&&sin(atan(d.y,d.x)*3.+2.)>.1))C=WW;}
 for(int k=0;k<${nf};k++){bool sx=fB[k].y<.5;
  if(abs(fB[k].x-z)<.15&&fB[k].w<.5){float m=(fA[k].y+fA[k].z)*.5,L=(fA[k].z-fA[k].y)*.5;vec2 d=sx?vec2(w.x-fA[k].x,w.y-m):vec2(w.y-fA[k].x,w.x-m);float l=length(vec2(d.x,max(abs(d.y)-L*.6,0.))),q=L/.68,an=atan(d.y,d.x);
   if(l<(.34+.07*sin(an*9.+uPh*TAU))*q)C=WW;for(int e=0;e<3;e++){float ef=float(e),rr=e==0?.62:e==1?.92:1.25,ct=e==0?0.:e==1?.35:.6;if(abs(l-(rr+.06*sin(uPh*TAU+ef))*q)<.022&&sin(an*6.+ef*2.1)>ct)C=WW;}}
  if(abs(fA[k].w-z)<.12){float e=(fA[k].x-(sx?w.x:w.y))*fB[k].z,cc=sx?w.y:w.x;if(cc>fA[k].y&&cc<fA[k].z&&e<.12+.14*(sin(cc*17.)+sin(cc*29.+2.))&&e>-.2)C=WW;}}
 if(uWinter>.5){float edge=.30+wob*1.6+.06*sin(a*13.)+.035*sin(a*29.+c);if(z>1.5)edge*=.5;
  C=C==WW?vec3(.965,-.008,-.016):vec3(C.x*.86+.02,-.022,-.066);if(b<edge)C=b>edge-.035?vec3(.98,-.004,-.01):abs(fract((a*2.+c*3.)+.3*sin(a*6.))-.5)<.045?vec3(.97,-.006,-.012):b<edge*.5?vec3(.945,-.012,-.022):vec3(.89,-.022,-.036);}
 return C;}
vec3 fall(int i,vec2 p){bool sx=fB[i].y<.5;float A=(p.x-uC.z)/(24.*uCam.z),c=fA[i].x-(sx?uC.x:uC.y),co=uCam.x,si=uCam.y;      // the point of the sheet behind this pixel
 float S=sx?(2.*c-(co-si)*A)/(co+si):(2.*c+(co+si)*A)/(co-si);vec2 w=world(A,S);float z=(S*12.*uCam.z-(p.y-uC.w))/29.3939,a=(floor((sx?w.y:w.x)*34.)+.5)/34.,t=(floor((fA[i].w-z)*34.)+.5)/34.;
 bool mist=fB[i].w>.5;ivec2 sz=mist?textureSize(tMist,0):textureSize(tSide,0);int n=sz.y,x=clamp(int((a-fA[i].y)/(fA[i].z-fA[i].y)*float(sz.x-1)),0,sz.x-1);float g=floor((a-fA[i].y)*34./3.);int of=int(fract(sin(g*91.7)*43758.5)*float(n)),sp=mod(g,3.)<.5?2:1;
 int k=int(t*34.)-int(uPh*float(n)+.5)*sp+of+n*4;k=k-(k/n)*n;vec3 C=dec(mist?texelFetch(tMist,ivec2(x,k),0):texelFetch(tSide,ivec2(x,k),0));
 if(min(a-fA[i].y,fA[i].z-a)<.06)C=WW;if(t<.14+.1*(sin(a*17.)+sin(a*29.+2.)))C=WW;
 if(mist){float q=(t-2.6)/(fA[i].w-fB[i].x-2.6),h=hs(floor(a*34./3.)*12.9898,43758.5);if(q>.5*h)C=C*.4+W2*.6;}else if(fA[i].w-t-fB[i].x<.16+.05*sin(a*21.+uPh*TAU))C=WW;
 if(uWinter>.5)C=vec3(C.x*.93+.02,C.y*.5,C.z*.72-.03);
 return C;}
vec3 look(sampler2D A,sampler2D B,ivec2 p,vec4 b){vec4 a=texelFetch(A,p,0);int f=int(a.a*255.+.5),id=int(b.a*255.+.5),m=id>=200?0:f&${MOVES | SHINES | OWN};vec3 c=dec(a);
 if((m&${MOVES})!=0){ivec2 g=ivec2(a.xy*255.+.5);c=dec(texelFetch(tGate,ivec2((g.y+uStep)%${STEPS},g.x),0));}      // the Portal: a and b say where in the table its colour is
 if(id>=220&&id<255)c=fall(id-220,vec2(p)+.5);else if(id>=200&&id<220)c=water(id-200,vec2(p)+.5);
 else{
  float s=floor(uT*8.),cl=floor(float(p.x)/2.);int up=int(floor(hs(cl*17.3+s*3.1,4375.5)*3.));ivec2 q=p+ivec2(int(floor(hs(float(p.y)*.7+s,937.3)*2.99))-1,up);   // flames: colours climb a little
  if((f&8)!=0||up>0){vec4 fa=texelFetch(A,q,0);if((int(fa.a*255.+.5)&8)!=0){c=dec(fa);f=10;m=0;}}
  if((f&10)==0){float z=dep(b),e=-9.;ivec2 m=textureSize(B,0)-1;for(int i=0;i<4;i++){ivec2 q=clamp(p+ivec2(i==0?-1:i==1?1:0,i==2?-1:i==3?1:0),ivec2(0),m);vec4 k=texelFetch(B,q,0);e=max(e,(k.a>.999?999.:dep(k))-z);}
   if(e>1.1||(e>.42&&(f&1)==0)){float t=min(c.x,.30+.28*max(c.x-.3,0.));c=vec3(t,c.y*.75+.008,c.z*.75-(c.x>t+.1?.012:0.));}}}
 if(uWinter>.5&&m==0&&id<200&&(f&8)==0)c=frost_(c);
 c=m==0?snap_(c):srgb(c);if(uNight>0.&&(m&${SHINES})!=0)c=mix(c,min(c*1.04+.02,1.),uNight);else if(uNight>0.){vec2 q=vec2(p)+.5;float d=dep(b),A=(q.x-uC.z)/(24.*uCam.z),S=(q.y-uC.w-58.7878*d)/(12.*uCam.z+36.0016);c=mix(c,night_(c,vec3(world(A,S),-2.*(d+.6124*S)),id,p),uNight);}
 return c;}
void main(){ivec2 s=ivec2(gl_FragCoord.xy),p=s+ivec2(uOff),sz=textureSize(tA,0),ss=textureSize(tSky,0);
 ivec2 k=ivec2(int(mod(float(s.x)+uSky.x,float(ss.x))),clamp(s.y+int(uSky.y),0,ss.y-1));vec3 c=texelFetch(tSky,k,0).rgb;if(uNight>0.)c=mix(c,texelFetch(tSkyN,k,0).rgb,uNight);float on=0.;
 if(p.x>=0&&p.y>=0&&p.x<sz.x&&p.y<sz.y){vec4 b=texelFetch(tB,p,0),b2=b;bool ghost=false;if(uGhost>0.){b2=texelFetch(tB2,p,0);ghost=b2!=b;}
  vec3 sky=c;if(b.a<.999){c=look(tA,tB,p,b);on=1.;}if(ghost){on=1.;vec3 u=b2.a<.999?look(tA2,tB2,p,b2):sky;c=mix(c,u,uGhost*.72);}
  if(uSelOn>.5){bool in_=abs((ghost?b2.a:b.a)*255.-uSel)<.5;if(!in_){int r=int(uLine);for(int i=0;i<8&&!in_;i++)for(int q=1;q<=r;q++){vec2 d=i<4?vec2(i==0?1:i==1?-1:0,i==2?1:i==3?-1:0):vec2(i<6?1:-1,(i&1)==0?1:-1);if(i>3&&q*10>r*8)break;ivec2 e=p+ivec2(d)*q;if(e.x<0||e.y<0||e.x>=sz.x||e.y>=sz.y)continue;float v=uGhost>.5?texelFetch(tB2,e,0).a:texelFetch(tB,e,0).a;if(abs(v*255.-uSel)<.5){in_=true;on=1.;c=vec3(1.,.972,.89);break;}}}}
 }
 if(uFlakes>0.){vec2 q=vec2(p);float d=max(max(flake_(q,46.,1.,1.),flake_(q+17.,34.,2.,3.)),flake_(q+7.,23.,1.,5.)*.8);if(d>0.){on=1.;c=mix(c,mix(vec3(1.),vec3(.70,.78,.98),uNight),d);}}
 o=vec4(c,on);}`
/** uView: from picture pixels to the target, either the small picture or, while the camera glides, the screen itself. uPad: room round the cell for its soft edge. */
export const manVS = `precision highp float;in vec3 position;uniform vec4 uBox,uView;uniform float uPad;out vec2 vP,vS;void main(){vS=uBox.xy-uPad+position.xy*(uBox.zw+2.*uPad);vP=vS-uBox.xy;gl_Position=vec4(vS*uView.xy+uView.zw,0.,1.);}`
export const manFS = (lights: Light[]): string => `precision highp float;precision highp int;precision highp sampler2D;in vec2 vP,vS;uniform sampler2D tMan,tA,tB;uniform vec4 uBox;uniform float uPart;      // half a screen pixel in picture pixels while the camera glides, else 0
uniform vec2 uOff,uCell;uniform vec3 uFoot;uniform float uShadow;uniform vec3 uWorld;out vec4 o;
uniform float uBit,uRim,uSel,uFade;      // a small part of the Portal: how far its front is before its middle, less than 0 for figures | the light line round it | the Portal's number | how much of it there is
vec4 cell(ivec2 c){return c.x<0||c.y<0||c.x>=int(uBox.z)||c.y>=int(uBox.w)?vec4(0.):texelFetch(tMan,ivec2(uCell)+c,0);}
bool of_(vec2 c){return all(greaterThanEqual(c,vec2(0.)))&&all(lessThan(c,vec2(${PART}.)))&&texelFetch(tMan,ivec2(uCell+c),0).a>.5;}
${night(lights)}float dep(vec4 b){return b.a>.999?99.:dot(floor(b.xyz*255.+.5),vec3(65536.,256.,1.))/16777215.*80.-40.;}
void main(){ivec2 p=ivec2(floor(vS))+ivec2(uOff);float z=dep(texelFetch(tB,p,0));vec2 g=floor(vP),f=g+uBox.xy-uFoot.xy;      // p: the ground behind; f: from their foot, in steps of their own pixels
 if(uShadow>0.){int fl=int(texelFetch(tA,p,0).a*255.+.5);vec2 e=vec2((f.x-1.)/12.,f.y/4.2)/uShadow;if(dot(e,e)>=1.||(fl&4)==0||abs(z-uFoot.z)>.8)discard;o=vec4(.14,.2,.16,.26);return;}
 if(uBit>=0.){vec2 c=floor(vP)-uRim;if(uFoot.z-uBit>=z)discard;
  if(of_(c)){ivec2 q=ivec2(uCell+c);vec3 a=texelFetch(tMan,q,0).rgb;if(uNight>0.)a=mix(a,texelFetch(tMan,q+ivec2(0,${LIT_BELOW}),0).r>.5?min(a*1.04+.02,1.):night_(a,uWorld,0,p),uNight);o=vec4(a,uFade);return;}
  if(uRim>.5&&abs(texelFetch(tB,p,0).a*255.-uSel)>.5)for(float r=1.;r<=uRim;r++)for(int i=0;i<8;i++){if(i>3&&r*10.>uRim*8.)break;vec2 d=i<4?vec2(i==0?1:i==1?-1:0,i==2?1:i==3?-1:0):vec2(i<6?1:-1,(i&1)==0?1:-1);if(of_(c+d*r)){o=vec4(1.,.972,.89,uFade);return;}}
  discard;}
 vec4 t=cell(ivec2(g));
 if(uPart>0.){vec2 a=vP-uPart,b=vP+uPart;ivec2 i=ivec2(floor(a));vec2 w=clamp((vec2(i+1)-a)/(b-a),0.,1.);vec4 c=vec4(0.);      // each screen pixel takes its share, as the ground does
  for(int n=0;n<4;n++){ivec2 d=ivec2(n&1,n>>1);vec4 q=cell(i+d);if(q.a>.5)c+=vec4(q.rgb*q.rgb,1.)*(d.x==0?w.x:1.-w.x)*(d.y==0?w.y:1.-w.y);}t=c.a>.01?vec4(sqrt(c.rgb/c.a),c.a):vec4(0.);}
 if(t.a<(uPart>0.?.01:.5)||uFoot.z-.25-max(-f.y,0.)/29.39*.5>=z)discard;vec3 c=t.rgb;if(uNight>0.)c=mix(c,night_(c,uWorld+vec3(0.,0.,max(-f.y,0.)/29.39),0,ivec2(floor(uBox.xy+.5)+g+uOff)),uNight);o=vec4(c,uPart>0.?t.a:1.);}`
export const blitFS = `precision highp float;precision highp int;precision highp sampler2D;uniform sampler2D tS,tSky,tSkyN;uniform float uNight;uniform vec3 uK;uniform vec2 uSh,uSky;out vec4 o;
vec4 isle(ivec2 i){return texelFetch(tS,min(i,textureSize(tS,0)-1),0);}
vec4 sky(ivec2 i){ivec2 n=textureSize(tSky,0),j=ivec2(((i.x%n.x)+n.x)%n.x,clamp(i.y,0,n.y-1));vec4 c=texelFetch(tSky,j,0);return uNight>0.?mix(c,texelFetch(tSkyN,j,0),uNight):c;}
void part(vec2 p,out ivec2 i,out vec2 w){vec2 a=(p-.5)/uK.x,b=(p+.5)/uK.x;i=ivec2(floor(a));w=clamp((vec2(i+1)-a)/(b-a),0.,1.);}
void main(){vec2 p=vec2(gl_FragCoord.x,uK.z-gl_FragCoord.y),s=p+uSh,q=p+uSky;
 if(uK.y<.5){vec4 c=isle(ivec2(s/uK.x));o=vec4(c.a>.5?c.rgb:sky(ivec2(floor(q/uK.x))).rgb,1.);return;}      // whole steps: plain squares
 ivec2 i,j;vec2 w,v;part(s,i,w);part(q,j,v);vec4 c=vec4(0.);vec3 k=vec3(0.);                                  // part steps, while the camera glides: each device pixel takes its share, so nothing hops and the squares stay even
 for(int n=0;n<4;n++){ivec2 d=ivec2(n&1,n>>1);float a=(d.x==0?w.x:1.-w.x)*(d.y==0?w.y:1.-w.y),b=(d.x==0?v.x:1.-v.x)*(d.y==0?v.y:1.-v.y);vec4 t=isle(i+d),g=sky(j+d);if(t.a>.5)c+=vec4(t.rgb*t.rgb,1.)*a;k+=g.rgb*g.rgb*b;}
 o=vec4(sqrt(c.rgb+k*(1.-c.a)),1.);}`
