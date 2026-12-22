/**
 * Iris — the 3D eye (flag: eye3d).
 *
 * The page is the eyelid: one full-page WebGL2 canvas draws the skin, and a ray-traced
 * eyeball with a real cornea sits behind it. No library, no build step. It never touches
 * the microphone, Spotify or the network.
 *
 * stage.js tells it what is going on (IrisEye.state, .goal, .look) and calls cut() for the
 * blink between two songs. When WebGL2 is missing, software-only or lost, start() returns
 * false / onLost runs, and the 2D eye in iris.js is used instead.
 */
window.IrisEye = (() => {
const VERT = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`;

// Baked once per song: x = angle, y = distance from pupil. R relief, G pits, B collar shape, A streaks.
const MAP = `#version 300 es
precision highp float;uniform vec2 uSize;uniform float uSeed;out vec4 o;
float h(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float n(vec2 p,float per){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);float a=mod(i.x,per),b=mod(i.x+1.,per),y=i.y+uSeed*17.;
return mix(mix(h(vec2(a,y)),h(vec2(b,y)),f.x),mix(h(vec2(a,y+1.)),h(vec2(b,y+1.)),f.x),f.y);}
float fbm(vec2 p,float per){float s=0.,a=.5;for(int k=0;k<4;k++){s+=a*n(p,per);p*=2.;per*=2.;a*=.5;}return s/.9375;}
float ridge(vec2 p,float per){float s=0.,a=.55;for(int k=0;k<3;k++){float v=1.-abs(n(p,per)*2.-1.);s+=a*v*v;p*=2.;per*=2.;a*=.5;}return s;}
void main(){vec2 uv=gl_FragCoord.xy/uSize;float t=uv.x,r=uv.y;
float w=(fbm(vec2(t*20.,r*3.5),20.)-.5)*.008+(fbm(vec2(t*70.,r*7.+5.),70.)-.5)*.0022;
float a=ridge(vec2((t+w)*120.,r*1.1),120.),b=fbm(vec2((t+w*1.3)*460.,r*2.6+9.),460.),c=ridge(vec2((t-w*.8)*210.,r*1.7+40.),210.);
float fib=clamp(a*.42+c*.33+(b-.5)*.9+.12,0.,1.);
float pit=smoothstep(.60,.78,fbm(vec2((t+w)*52.,r*4.5+31.),52.));
float col=fbm(vec2(t*8.,3.),8.)*.62+fbm(vec2(t*44.,7.),44.)*.38;
o=vec4(fib,pit,col,fbm(vec2((t+w)*80.,r*1.2+57.),80.));}`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D uMap;uniform vec2 uC,uGaze;
uniform float uR,uPupil,uOpen,uExp,uRing,uSweep,uWave,uT;
uniform vec3 uBg,uBgP,uIn,uOut,uHi;out vec4 o;
const float RS=1.72,RC=1.28;
float h2(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
float bar(vec2 p,vec2 c,vec2 s){float r=min(s.x,s.y)*.8;vec2 d=abs(p-c)-s+r;return smoothstep(.005,-.005,length(max(d,0.))+min(max(d.x,d.y),0.)-r);}
vec3 iris(vec2 q,vec2 par,out float pm){
 float r=length(q),t=atan(q.y,q.x)/6.2831853+.5,p=uPupil,v=clamp((r-p)/(1.-p),0.,1.);
 vec4 m=textureLod(uMap,vec2(t,v),0.);
 vec2 q2=q+par*(m.r-.4)*.10;                         // fibres stand up from the surface
 t=atan(q2.y,q2.x)/6.2831853+.5;float v2=clamp((length(q2)-p)/(1.-p),0.,1.);m=textureLod(uMap,vec2(t,v2),0.);
 float e=.0011,dt=textureLod(uMap,vec2(t+e,v2),0.).r-textureLod(uMap,vec2(t-e,v2),0.).r,dr=textureLod(uMap,vec2(t,v2+.012),0.).r-textureLod(uMap,vec2(t,v2-.012),0.).r;
 vec2 rad=normalize(q+1e-5),tan_=vec2(-rad.y,rad.x);
 float slope=dot(tan_*dt+rad*dr*.7,vec2(.62,-.78));   // lit from the upper left
 float col=.25+(m.b-.5)*.34,k=smoothstep(col-.05,col+.26,v+(m.a-.5)*.42);
 vec3 c=mix(uIn,uOut,k);
 c*=.16+1.22*smoothstep(.12,.92,m.r);
 c*=1.+slope*1.05;
 c=mix(c,uHi,smoothstep(.62,.98,m.r)*(.55-.28*k));
 c=mix(c,uIn*1.1,smoothstep(.52,.74,m.a)*smoothstep(col+.42,col,v)*.45);
 c*=1.-.72*m.g*smoothstep(col,col+.08,v)*smoothstep(.86,.5,v);
 c+=uHi*exp(-pow((v-col)/.03,2.))*.20*m.r;
 c*=1.-.38*exp(-pow((v-col-.075)/.04,2.));
 c*=1.-.22*pow(.5+.5*cos((v+m.b*.08)*40.),6.)*smoothstep(.5,.7,v);
 c=mix(c,uOut*.05,pow(smoothstep(.62,1.,v),1.5)*.97);
 c*=mix(.25,1.,smoothstep(0.,.13,v));
 float px=1.5/uR;pm=smoothstep(p+px*2.,p-px,r+(m.r-.5)*.016);
 return mix(c,uBg*.05,pm);}
void main(){
 vec2 s=(gl_FragCoord.xy-uC)/uR;float px=1.3/uR;
 float d=length(s);
 vec3 bg=mix(uBg,uBgP,smoothstep(uWave-.5,uWave,d));
 // ---- lids: two curves that open and close
 vec2 l=s;l.y+=s.x*.045;float k=clamp(1.-pow(abs(l.x)/1.72,2.),0.,1.);
 float shut=-.50*k,op=clamp(uOpen,0.,1.3);
 float top=mix(shut,.90*pow(k,.72)+uGaze.y*.07*k,op),bot=mix(shut,-.86*pow(k,.86)+uGaze.y*.04*k,min(op,1.12));
 float dT=top-l.y,dB=l.y-bot,ins=min(dT,dB);
 float gap=smoothstep(0.,.02,uOpen);
 // ---- skin: the page swells over the eyeball
 vec2 b=l-uGaze*.16;float hgt=exp(-(b.x*b.x*.42+b.y*b.y*.80));
 vec2 g=vec2(-.84*b.x,-1.6*b.y)*hgt;
 vec3 skin=bg*(1.+dot(g,vec2(-.38,.62))*-.62*-1.);
 float cr=l.y-(top+.17+.13*(1.-op)*0.+.05*k);        // fold above the upper lid
 float fold=k*smoothstep(.15,.7,op);
 skin*=1.-.42*fold*exp(-pow(cr/.030,2.))*step(0.,k);skin+=bg*.30*fold*exp(-pow((cr-.055)/.05,2.));
 float seam=(1.-gap)+smoothstep(.25,0.,op);
 skin*=1.-.75*clamp(seam,0.,1.)*k*exp(-pow((l.y-shut)/.016,2.));
 float rim=smoothstep(-.050,-.004,ins)*smoothstep(0.,.12,k)*smoothstep(.02,.3,op);
 skin=mix(skin,mix(bg*1.9+.02,uHi*.5,.18),rim*.75);
 vec3 c=skin;
 float in_=smoothstep(-px,px,ins)*gap*smoothstep(0.,px*3.,top-bot);
 if(in_>0.){
  float ya=uGaze.x*.34,pi_=uGaze.y*.26;
  mat3 Ry=mat3(cos(ya),0,-sin(ya),0,1,0,sin(ya),0,cos(ya)),Rx=mat3(1,0,0,0,cos(pi_),sin(pi_),0,-sin(pi_),cos(pi_)),M=Ry*Rx,Mt=transpose(M);
  float zs=-sqrt(RS*RS-1.),zc=-sqrt(RC*RC-1.);vec3 piv=vec3(0,0,zs);
  vec3 ro=Mt*(vec3(s,4.)-piv)+piv,rd=Mt*vec3(0,0,-1);
  // white of the eye, kept in the song's own dark tone
  vec3 oc=ro-piv;float B=dot(oc,rd),D=B*B-(dot(oc,oc)-RS*RS);
  vec3 e=uBg*.12,N=vec3(0,0,1);
  if(D>0.){vec3 hp=ro+rd*(-B-sqrt(D));N=normalize(hp-piv);vec3 Nw=M*N;
   float lam=clamp(dot(Nw,normalize(vec3(-.45,.55,.8))),0.,1.);
   e=mix(uBg,uOut,.10)*(.16+.62*lam*lam);float rr=length(hp.xy);e*=mix(.30,1.,smoothstep(.96,1.30,rr));}
  vec3 cc=vec3(0,0,zc);oc=ro-cc;B=dot(oc,rd);D=B*B-(dot(oc,oc)-RC*RC);
  if(D>0.){vec3 hp=ro+rd*(-B-sqrt(D));
   if(hp.z>-.03){N=normalize(hp-cc);vec3 T=refract(rd,N,1./1.376);
    vec3 q=hp+T*((-.10-hp.z)/T.z);float r=length(q.xy)*1.03,pm;q.xy*=1.03;
    vec3 i=iris(q.xy,T.xy/T.z,pm);
    float lit=1.+.30*dot(q.xy,vec2(.70,-.71));i*=mix(lit,1.,pm)*uExp;
    i+=i*uHi*exp(-dot(q.xy-vec2(.36,-.44),q.xy-vec2(.36,-.44))*4.5)*.9*(1.-pm);
    i+=uHi*exp(-pow((r-uPupil-.09-.025*sin(uT*3.))/.016,2.))*.55*uRing+uHi*exp(-pow((r-uPupil-.2-.05*sin(uT*3.-1.))/.05,2.))*.13*uRing;
    float sw=pow(.5+.5*cos(atan(q.y,q.x)+uT*4.2),12.);i+=uHi*sw*.55*uSweep*smoothstep(uPupil,uPupil+.1,r)*smoothstep(1.,.7,r);
    i=mix(i,1.-.25*exp(-(i-.75)/.25),step(.75,i));
    e=mix(i,e,smoothstep(.955,1.03,length(hp.xy)));}}
  // reflections stay with the room while the eye turns underneath
  vec3 Nw=M*N,Rf=reflect(vec3(0,0,-1),Nw);vec2 f=Rf.xy/(1.+Rf.z);
  float cor=smoothstep(1.35,1.,length(s-uGaze*.4));
  // a window whose five panes are sound bars, upper left
  vec2 w=mat2(.985,.17,-.17,.985)*(f-vec2(-.232,.222))/1.42;w.y+=w.x*w.x*.9;
  float hs[5]=float[5](.040,.078,.104,.064,.034),win=0.;
  for(int i=0;i<5;i++)win+=bar(w,vec2((float(i)-2.)*.041,0.),vec2(.0150,hs[i]));
  float sp=win*clamp(.66+3.*(w.y-w.x*.8),.26,1.)*.94+exp(-dot(w,w)*40.)*.13;
  sp+=exp(-pow(length(f-vec2(.23,-.25))/.02,2.))*.5;
  sp+=smoothstep(.10,.0,abs(length(f-vec2(0.,-.05))-.52))*smoothstep(-.1,-.5,f.y)*.10;
  e+=vec3(1.,.97,.93)*clamp(sp,0.,1.)*cor;
  e+=mix(uHi,vec3(1.),.4)*exp(-pow((dB-.045)/.018,2.))*.16*k;        // wet line on the lower lid
  e*=mix(.16,1.,smoothstep(0.,.42,dT))*mix(.5,1.,smoothstep(0.,.12,dB));  // lid shadow
  c=mix(c,e,in_);}
 o=vec4(c+(h2(gl_FragCoord.xy)-.5)/255.,1.);}`;


function createGl(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    powerPreference: 'high-performance',
    failIfMajorPerformanceCaveat: true // no graphics card: the 2D eye is kinder to speech and playback
  });
  if (!gl) return null;
  const program = (fs) => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader failed');
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link failed');
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const a = gl.getActiveUniform(p, i);
      u[a.name] = gl.getUniformLocation(p, a.name);
    }
    return { p, u };
  };
  const mapP = program(MAP);
  const eyeP = program(FRAG);
  gl.bindVertexArray(gl.createVertexArray());
  const W = 4096;
  const H = 512;
  const tex = gl.createTexture();
  const fb = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  return {
    // The fibres of one iris. Done once per song, so every song has its own eye.
    bake(seed) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.viewport(0, 0, W, H);
      gl.useProgram(mapP.p);
      gl.uniform2f(mapP.u.uSize, W, H);
      gl.uniform1f(mapP.u.uSeed, seed);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    draw(values) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(eyeP.p);
      for (const [k, x] of Object.entries(values)) {
        const loc = eyeP.u[k];
        if (!loc) continue;
        if (typeof x === 'number') gl.uniform1f(loc, x);
        else if (x.length === 2) gl.uniform2fv(loc, x);
        else gl.uniform3fv(loc, x);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  };
}

// ---------------------------------------------------------------- state
const calm = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Written by stage.js.
const state = { mode: 'idle', hasSong: false, playing: false, shut: false }; // mode: idle | listening | thinking | choosing
const goal = { x: 0, y: 0, R: 0 }; // where the eye should be, in CSS px
const api = { state, goal, look: null, start, cut, paint, resize };

let canvas = null;
let gl = null;
let W = 1;
let H = 1;
let scale = 1;
let colours = null;
let before = [0, 0, 0]; // the page colour the wave is replacing
let held = null; // lids held at this opening during a cut
let cuts = 0;
let blinkAt = 0;
let pointer = null;
const cur = { open: 0, pupil: 0.3, exp: 0.8, ring: 0, sweep: 0, x: 0, y: 0, R: 0, gx: 0, gy: 0, wave: 9 };

function start(el, onLost) {
  canvas = el;
  try {
    gl = createGl(canvas);
  } catch (err) {
    console.warn('[Iris eye] 3D eye failed, using the 2D one:', err.message);
    gl = null;
  }
  if (!gl) return false;
  canvas.addEventListener('webglcontextlost', () => { gl = null; if (onLost) onLost(); }, { once: true });
  window.addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY, at: performance.now() };
  }, { passive: true });
  gl.bake(7);
  blinkAt = performance.now() + 5000;
  resize();
  requestAnimationFrame(frame);
  return true;
}

function resize() {
  if (!canvas) return;
  W = window.innerWidth;
  H = window.innerHeight;
  const d = Math.min(window.devicePixelRatio || 1, 1.5) * scale;
  const w = Math.max(1, Math.round(W * d));
  const h = Math.max(1, Math.round(H * d));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

// New colours (and, with a seed, a new iris). The page colour spreads out from the eye.
function paint(palette, seed) {
  before = colours ? colours.bg : rgb(palette.bg);
  if (colours && !calm.matches) cur.wave = 0;
  colours = { bg: rgb(palette.bg), outer: rgb(palette.outer), inner: rgb(palette.inner), hi: rgb(palette.hi) };
  if (gl && seed !== undefined) gl.bake(seed);
}

// A blink is the cut between two songs: shut on one, open on the next. `ready` is a promise
// for the new cover's colours, `swap` changes the page while the eye is shut. Only the newest
// cut swaps, so skipping quickly never shows a song that is already gone.
async function cut(ready, swap) {
  const id = ++cuts;
  const blink = gl && !calm.matches && !state.shut && !document.hidden;
  if (blink) held = 0;
  await Promise.all([ready, blink ? wait(170) : null]);
  if (id !== cuts) return;
  try { swap(); } finally {
    if (blink) await wait(90);
    if (id === cuts) {
      if (blink) cur.pupil = 0.16; // light floods in
      held = null;
      blinkAt = performance.now() + 6000;
    }
  }
}

// ---------------------------------------------------------------- frame
let last = 0;
let drawn = 0;
let slow = 0;
const ease = (k, to, tau, dt) => { cur[k] += (to - cur[k]) * (1 - Math.exp(-dt / tau)); };

function frame(now) {
  if (!gl) return;
  requestAnimationFrame(frame);
  if (document.hidden || !colours || !goal.R) return;
  const { mode, hasSong, playing, shut } = state;
  // Also while listening: 60 full-page frames a second would compete with the speech recognizer.
  const settled = held === null && cur.wave > 8 && Math.abs(cur.R - goal.R) < 1 && now < blinkAt - 60;
  if (settled && now - drawn < 30 && (window.IRIS_FLAGS || {}).eyeThrottle !== false) return; // ~30 fps unless it is moving
  // Weak graphics card: draw fewer pixels instead of dropping frames.
  if (now - drawn > 45 && now - drawn < 400) {
    if (++slow > 20 && scale > 0.5) { scale *= 0.75; slow = 0; resize(); }
  } else if (slow) slow -= 0.5;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = drawn = now;
  const still = calm.matches;

  // Lids: wide when listening, relaxed while playing, half shut when paused, shut with the mic off.
  let open = mode === 'listening' ? 1.17 : mode === 'thinking' ? 0.8 : mode === 'choosing' ? 1.04 : !hasSong ? 0.92 : playing ? 1 : 0.5;
  if (shut) open = 0;
  else if (held !== null) open = held;
  else if (!still && now > blinkAt) {
    if (now < blinkAt + 110) open = 0;
    else blinkAt = now + 5000 + Math.random() * 5000;
  }
  ease('open', open, open < cur.open ? (shut ? 0.16 : 0.045) : 0.13, dt);
  if (cur.open < 0.004) cur.open = 0;

  const [pupil, exposure, ring, sweep] =
    { listening: [0.47, 1.22, 1, 0], thinking: [0.21, 1.05, 0, 1], choosing: [0.34, 1.1, 0, 0] }[mode] ||
    (!hasSong ? [0.3, 0.95, 0, 0] : playing ? [0.33, 1.12, 0, 0] : [0.27, 0.8, 0, 0]);
  const alive = still ? 0 : 0.008 * Math.sin(now / 1100) + 0.005 * Math.sin(now / 430);
  ease('pupil', pupil + alive, pupil > cur.pupil ? 0.26 : 0.15, dt); // real pupils close faster than they open
  ease('exp', exposure, 0.22, dt);
  ease('ring', ring, 0.16, dt);
  ease('sweep', sweep, 0.2, dt);
  if (!cur.R || still) Object.assign(cur, goal);
  ease('x', goal.x, 0.22, dt);
  ease('y', goal.y, 0.22, dt);
  ease('R', goal.R, 0.22, dt);
  if (cur.wave < 8) cur.wave += dt * (1.2 + cur.wave * 2.6);

  // Gaze: at you when you talk, at a new title, at the option in question, else at the pointer.
  let gx = 0;
  let gy = 0;
  let at = null;
  const look = mode === 'listening' ? 'you' : api.look;
  if (look === 'right') gx = 0.8;
  else if (look === 'left') gx = -0.8;
  else if (look && look.getBoundingClientRect) {
    const r = look.getBoundingClientRect();
    at = { x: r.left + Math.min(r.width, 300) / 2, y: r.top + r.height / 2 };
  } else if (!look && pointer && now - pointer.at < 3500) at = pointer;
  if (at) {
    const dx = at.x - cur.x;
    const dy = cur.y - at.y;
    const l = Math.hypot(dx, dy) || 1;
    const m = Math.min(0.95, l / (l + W * 0.18));
    gx = (dx / l) * m;
    gy = (dy / l) * m;
  } else if (!look && !still) {
    gx = 0.2 * Math.sin(now / 4300) + 0.1 * Math.sin(now / 1640 + 2);
    gy = 0.1 * Math.sin(now / 5200 + 1);
  }
  ease('gx', gx, 0.1, dt);
  ease('gy', gy, 0.1, dt);

  const d = canvas.width / W;
  gl.draw({
    uC: [cur.x * d, (H - cur.y) * d], uR: cur.R * d, uGaze: [cur.gx, cur.gy], uPupil: cur.pupil, uOpen: cur.open,
    uExp: cur.exp, uRing: cur.ring, uSweep: cur.sweep, uWave: cur.wave, uT: still ? 0 : now / 1000,
    uBg: colours.bg, uBgP: before, uIn: colours.inner, uOut: colours.outer, uHi: colours.hi
  });
}

return api;
})();
