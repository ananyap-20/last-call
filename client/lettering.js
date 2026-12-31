import { CanvasTexture, ShaderMaterial, Mesh, DoubleSide } from 'three';
import { layout } from './vendor/lettra/layout';
import { buildTextGeometry } from './vendor/lettra/geometry';

// Bake the local Georgia face at display resolution. The atlas stays in memory.
// Pair advances are measured once, including the italic run's native kerning.
export function lettering(words) {
  const atlas = document.createElement('canvas');
  atlas.width = 2048;
  atlas.height = 512;
  const ctx = atlas.getContext('2d');
  ctx.font = 'italic 176px Georgia,serif';
  ctx.fontKerning = 'normal';
  ctx.fillStyle = 'white';
  const glyphs = {},
    kerning = {};
  const width = (c) => ctx.measureText(c).width;
  Array.from(new Set(words)).forEach((c, i) => {
    const x = (i % 8) * 256,
      y = Math.floor(i / 8) * 256;
    const m = ctx.measureText(c);
    ctx.fillText(c, x + 32, y + 192);
    const l = Math.ceil(m.actualBoundingBoxLeft),
      r = Math.ceil(m.actualBoundingBoxRight);
    glyphs[c] = [x + 32 - l, y + 12, l + r, 232, -l, 0, width(c)];
  });
  for (let i = 1; i < words.length; i++) {
    const pair = words.slice(i - 1, i + 1);
    kerning[pair] = width(pair) - width(pair[0]) - width(pair[1]);
  }
  const font = {
    name: 'Georgia',
    size: 176,
    lineHeight: 232,
    base: 180,
    atlas: { width: 2048, height: 512 },
    glyphs,
    kerning,
    distanceRange: 0,
  };
  const line = layout(font, words, { letterSpacing: -5 });
  const geometry = buildTextGeometry(line, { scale: 1 / line.width });
  const map = new CanvasTexture(atlas);
  map.flipY = false;
  const material = new ShaderMaterial({
    transparent: true,
    side: DoubleSide,
    depthWrite: false,
    uniforms: { map: { value: map }, phase: { value: 0 }, sun: { value: 0 } },
    vertexShader: `
 attribute float layoutX;
 varying vec2 vUv;
 varying float along;
 uniform float phase;
 void main(){
  vUv=uv;along=layoutX;
  vec3 p=position;
  p.z+=.15*sin(phase*3.14159+layoutX*1.7);
  p.y+=.032*pow(1.-layoutX,2.)*cos(phase*3.14159);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
 }`,
    fragmentShader: `
 varying vec2 vUv; varying float along;
 uniform sampler2D map; uniform float phase; uniform float sun;
 void main(){
 float a=texture2D(map,vUv).a;
 float light=smoothstep(-.1,1.,along+sun*.32);
 float reveal=smoothstep(0.,.18,phase*5.9-along)*smoothstep(0.,.28,(1.-phase)*3.2+along-1.);
 gl_FragColor=vec4(mix(vec3(.78,.88,.91),vec3(1.,.87,.6),light),a*reveal*.93);
 }`,
  });
  return new Mesh(geometry, material);
}
