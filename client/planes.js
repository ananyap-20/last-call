import { PlaneGeometry, ShaderMaterial, Mesh, DoubleSide, CanvasTexture } from 'three';

const vertex = `
varying vec2 vUv; varying vec3 film;
uniform float clock;
uniform float kind;
uniform float breeze;
void main(){
 vUv=vec2(uv.x,1.-uv.y);
 vec3 p=position;
 if(kind==2.){
  float hair=(1.-smoothstep(.32,.57,vUv.x))*(1.-smoothstep(.09,.21,abs(vUv.y-.23)));
  float silk=pow(1.-vUv.x,2.)*smoothstep(.36,.74,vUv.y);
  p.y+=breeze*(hair*.011*sin(clock*2.+uv.x*9.)+silk*.021*sin(clock*2.35+uv.x*7.));
  p.x+=breeze*.009*hair*cos(clock*2.3+uv.y*8.);
  p.y+=breeze*.004*uv.y*sin(clock*1.75);
 }
 gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);film=vec3(vUv,1.)*gl_Position.w;
}`;

const fragment = `
uniform sampler2D art;
uniform float kind;
uniform float clock;
uniform float breeze;
uniform float grade;
uniform float shore;
varying vec2 vUv; varying vec3 film;
void main(){
 vec2 u=kind==0.?film.xy/film.z:vUv;
 if(kind==0.){
  float water=smoothstep(shore,shore+.075,u.y);
  float ripple=sin(185.*u.y+clock*2.7+sin(u.x*39.+clock))+sin(u.y*97.-clock*1.6+u.x*21.);
  u.x+=water*ripple*.0018*breeze;
  u.y+=water*sin(140.*u.y+clock*2.1+u.x*37.)*.0014*breeze;
 }
 if(kind==5.){u.x+=breeze*.006*sin(clock*3.+u.y*52.);u.y+=breeze*.009*sin(u.x*29.-clock*3.);}
 if(kind==4.){
  u.y=1.-u.y;
  u.x+=.025*sin(u.y*36.+clock*3.)+.014*sin(u.y*125.-clock);
 }
 vec4 c=texture2D(art,u);
 if(kind==5.)c.a*=.86; if(kind==4.) c.a*=.65*pow(1.-vUv.y,2.);
 if(kind==2.){
  float glow=exp(-length((u-vec2(.743,.224))*vec2(10.,14.)));
  c.rgb+=glow*vec3(.38,.56,.69)*(.79+.12*sin(clock*2.)*breeze);
 }
 if(kind>0.&&kind<4.){
  float edge=1.-texture2D(art,u+vec2(.005,-.005)).a;
  c.rgb+=vec3(.34,.23,.09)*edge;
 }
 if(kind==0.){
  float haze=.088*exp(-abs(u.y-shore+.12)*7.);
  c.rgb=mix(c.rgb,vec3(.85,.89,.91),haze);
 }
 c.rgb*=mix(vec3(.95,.994,1.03),vec3(1.06,1.,.944),grade);
 if(c.a<.01)discard;
 gl_FragColor=c;
}`;

export function plane(map, kind, shore = 1) {
  const geometry = kind === 2 ? new PlaneGeometry(1, 1, 44, 48) : new PlaneGeometry();
  const material = new ShaderMaterial({
    side: DoubleSide,
    transparent: kind !== 0,
    depthWrite: kind === 0,
    uniforms: {
      art: { value: map },
      kind: { value: kind },
      shore: { value: shore },
      breeze: { value: 1 },
      clock: { value: 0 },
      grade: { value: 0 },
    },
    vertexShader: vertex,
    fragmentShader: fragment,
  });
  const mesh = new Mesh(geometry, material);
  return mesh;
}

// Adjoining strips meet at the same world-space vertices. These skyline curves
// keep rooflines on the town plane and leave the open sky at infinity.
const horizons = [
  [
    [0.44, 0.43, 0.4, 0.39, 0.34, 0.32, 0.32, 0.35, 0.34, 0.25, 0.21],
    [0.55, 0.53, 0.54, 0.54, 0.53, 0.51, 0.43, 0.45, 0.39, 0.38, 0.29],
  ],
  [
    [0.54, 0.52, 0.5, 0.51, 0.48, 0.44, 0.47, 0.49, 0.51, 0.5, 0.5],
    [0.65, 0.64, 0.61, 0.63, 0.57, 0.58, 0.53, 0.57, 0.58, 0.59, 0.59],
  ],
  [
    [0.57, 0.52, 0.49, 0.37, 0.28, 0.25, 0.32, 0.25, 0.18, 0.12, 0.08],
    [0.72, 0.71, 0.63, 0.55, 0.55, 0.54, 0.46, 0.4, 0.31, 0.28, 0.25],
  ],
];
export function landscape(map, id) {
  const shore = [0.61, 0.69, 0.76][id];
  const depths = [-810, -590, -315, -130, 50];
  const samples = 80,
    levels = [0, 1, 2, 3, 4];
  const curve = (a, x) => {
    const i = Math.min(9, Math.floor(x * 10));
    return a[i] + (a[i + 1] - a[i]) * (x * 10 - i);
  };
  return levels.slice(1).map((level) => {
    const m = plane(map, 0, id === 1 ? 1 : shore);
    m.geometry.dispose();
    const g = (m.geometry = new PlaneGeometry(1, 1, samples, 1));
    const pos = g.attributes.position,
      uv = g.attributes.uv;
    for (let row = 0; row < 2; row++)
      for (let j = 0; j <= samples; j++) {
        const i = row * (samples + 1) + j,
          x = j / samples,
          l = level + row - 1;
        const y = [0, ...horizons[id].map((a) => curve(a, x)), shore, 1][l];
        uv.setXY(i, id === 1 ? 1 - x : x, 1 - y);
        const z = depths[l];
        const scale = (1200 - z) / 1200;
        pos.setXYZ(i, (x - 0.5) * 1672 * scale, (0.5 - y) * 941 * scale, z);
      }
    return m;
  });
}
