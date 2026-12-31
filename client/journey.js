import { WebGLRenderer, PerspectiveCamera, Scene, Texture, Group, SRGBColorSpace } from 'three';
import { landscape, plane } from './planes';
import { lettering } from './lettering';
import { canopy } from './canopy';
const clamp = (x) => Math.max(0, Math.min(x, 1));
const ease = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x));
const mix = (a, b, t) => a + (b - a) * t;
const names = ['river', 'roof', 'gate'];
const D = 1200;
function at(m, x, y, z, w, h) {
  const k = 1 - z / D;
  m.position.set((x - 836) * k, (470.5 - y) * k, z);
  m.scale.set(w * k, h * k, 1);
}
function texture(img) {
  const t = new Texture(img);
  t.flipY = false;
  t.needsUpdate = true;
  return t;
}
function diorama(images, id) {
  const [base, actor, distant] = images.slice(0, 3).map(texture);
  const g = new Group();
  const layers = landscape(base, id);
  const subject = plane(actor, id + 1);
  g.add(...layers, subject);
  subject.renderOrder = 6;
  const all = [...layers, subject];
  let trail, reflection, tender;
  if (!id) {
    trail = plane(distant, 5);
    reflection = plane(actor, 4);
    trail.renderOrder = 4;
    reflection.renderOrder = 3;
    all.push(trail, reflection);
    g.add(trail, reflection);
  } else if (id === 1) {
    tender = plane(distant, 1);
    all.push(tender);
    g.add(tender);
  }
  function update(t, travel, grade, quiet) {
    const wave = quiet ? 0 : Math.sin(t * 2.55);
    for (const m of all) {
      const u = m.material.uniforms;
      u.clock.value = t;
      u.grade.value = grade;
      u.breeze.value = quiet ? 0 : 1;
    }
    if (id === 0) {
      const x = 1230 - 169 * travel,
        y = 720 - 93 * travel + wave * 2.6,
        k = 1 - 0.39 * travel;
      at(subject, x, y - 77 * k, 110, 320 * k, 163 * k);
      subject.rotation.z = wave * 0.014;
      subject.rotation.x = quiet ? 0 : 0.042 * Math.cos(t * 2);
      at(reflection, x + 4, y + 40 * k, 90, 314 * k, 87 * k);
      reflection.rotation.z = -subject.rotation.z;
      at(trail, x + 93 * k, y + 69 * k, 100, (697 + wave * 6) * k, 304 * k);
      trail.rotation.z = wave * 0.01;
    } else if (id === 1) {
      at(subject, 1392, 584, 190, -560, 718);
      at(tender, 535 + travel * 105, 695 + travel * 24 + wave, 12, -55 - travel * 13, 34 + travel * 6);
      tender.rotation.z = wave * 0.035;
    } else {
      at(subject, 1497, 686 + wave * 1.4, 152, 368, 528);
      subject.rotation.z = wave * 0.004;
    }
  }
  return { g, update };
}

export function journey(canvas, ready) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    powerPreference: 'high-performance',
  });
  if (!gl) return null;
  const renderer = new WebGLRenderer({ canvas, context: gl });
  const scene = new Scene(),
    cam = new PerspectiveCamera((2 * Math.atan(470.5 / D) * 180) / Math.PI, 1672 / 941, 10, 4000);
  const stages = [],
    loading = new Set();
  const titles = ['Flat 204', 'Terrace', 'East gate'].map(lettering);
  const leaf = canopy(),
    near = canopy();
  near.renderOrder = 52;
  scene.add(leaf, near, ...titles);
  let width,
    height,
    small,
    quality = 1;
  function size(w, h) {
    width = w;
    height = h;
    small = w <= 850;
    const scale = Math.min(devicePixelRatio, small ? 1.15 : 1.4, Math.sqrt(1800000 / (w * h))) * quality;
    renderer.setSize(Math.round(w * scale), Math.round(h * scale), false);
  }
  window.paintLayer = async (name, urls) => {
    const id = names.indexOf(name);
    const images = await Promise.all(
      urls.map(async (url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        return img;
      }),
    );
    const set = (stages[id] = diorama(images, id));
    if (id === 0) {
      const map = texture(images[3]);
      map.flipY = true;
      map.colorSpace = SRGBColorSpace;
      leaf.material.map = near.material.map = map;
      leaf.material.needsUpdate = near.material.needsUpdate = true;
    }
    set.g.visible = false;
    scene.add(set.g);
    ready();
  };
  function load(i) {
    if (loading.has(i) || i < 0 || i >= names.length) return;
    loading.add(i);
    const s = document.createElement('script');
    s.src = names[i] + '.layer.js';
    s.onerror = () => {
      loading.delete(i);
      canvas.hidden = true;
    };
    document.head.append(s);
  }
  load(0);
  // Stagger decoding and GPU uploads. A fast scroll promotes the needed shot.
  setTimeout(() => load(1), 550);
  setTimeout(() => load(2), 1450);
  let shown = -1;
  function draw(p, t, dx, dy, quiet) {
    const chapter = Math.round(p),
      id = chapter % 3;
    if (!stages[0] || !stages[id]) {
      load(id);
      return;
    }
    if (shown !== id) {
      stages.forEach((stage, i) => (stage.g.visible = i === id));
      shown = id;
      canvas.hidden = false;
    }
    const d = p - chapter,
      beat = Math.min(2, Math.floor(p)),
      f = p - beat;
    const strength = quiet ? 0 : ease((Math.abs(d) - 0.04) / 0.46);
    // Move up out of the water, down past the roof, then around the tree.
    const direction = [1, -1, 1][beat];
    const travel =
      chapter === 0 ? ease(p * 2) : chapter === 3 ? 0.63 + 0.37 * ease((p - 2.5) * 2) : ease(d + 0.5);
    const grade = ease(p / 3) * 0.6 + 0.19 * strength;
    const actorX = [1225, 1340, 1410, 1110][chapter];
    const actorY = [637, 365, 490, 618][chapter];
    const wide = width / height;
    const filmH = Math.min(941, 1672 / wide) / (1.045 + strength * 0.12);
    const filmW = filmH * wide;
    const cropX = clamp((1.78 - wide) / 1.15);
    const anchor = small ? 0.55 : 0.735;
    const cx = Math.max(
      filmW / 2,
      Math.min(1672 - filmW / 2, mix(836, actorX - (anchor - 0.5) * filmW, cropX)),
    );
    const cy =
      clamp((actorY - filmH * (small ? (chapter === 0 ? 0.72 : 0.3) : 0.56)) / (941 - filmH)) *
        (941 - filmH) +
      filmH / 2;
    const sign = d >= 0 ? 1 : -1;
    cam.setViewOffset(1672, 941, cx - filmW / 2, cy - filmH / 2, filmW, filmH);
    cam.position.set(
      dx * 12 + sign * strength * 32,
      dy * 8 + direction * sign * strength * 34,
      D - strength * 147,
    );
    stages[id].update(t, travel, grade, quiet);
    const zCam = cam.position.z;
    titles.forEach((m, i) => {
      m.visible = !quiet && beat === i && f > 0.13 && f < 0.82;
      if (!m.visible) return;
      const u = ease((f - 0.16) / 0.52);
      const z = mix(340, -445, ease(u * 2.3));
      const k = (zCam - z) / D;
      const w = filmW * k * (0.44 + u * 0.55);
      m.position.set(
        cam.position.x + (cx - 836 + filmW * (0.17 - u * 0.38)) * k,
        cam.position.y + (470.5 - cy + filmH * (u - 0.55) * 0.38) * k,
        z,
      );
      m.scale.set(w, w, 1);
      m.rotation.y = (0.47 - u) * 0.58;
      m.material.uniforms.phase.value = u;
      m.material.uniforms.sun.value = grade;
      m.renderOrder = z > 130 ? 9 : 1;
    });
    // Both leaves are in camera space. The broad midrib covers the splice at f=.5.
    for (const [i, m] of [leaf, near].entries()) {
      m.visible = !quiet && Math.abs(f - 0.5) < 0.183;
      if (!m.visible) continue;
      const a = ease((f - 0.317) / 0.366);
      const z = 660 + i * 85,
        k = (zCam - z) / D;
      const span = Math.max(filmW, filmH) * k;
      const shift = (0.5 - a) * (i ? 7.8 : 5.9);
      m.position.set(
        cam.position.x + (cx - 836) * k + shift * span * (beat === 1 ? -1 : 1),
        cam.position.y + (470.5 - cy) * k + (shift * 0.34 + (i ? 0.84 : 0)) * span * direction,
        z,
      );
      m.scale.set(span * (i ? 2.1 : 2.58), span * (i ? 1.4 : 1.84), 1);
      m.rotation.z = direction * (a - 0.5) * 0.75 + i * 1.55 + beat * 0.48;
    }
    renderer.render(scene, cam);
  }
  return {
    draw,
    size,
    reduce() {
      if (quality > 0.64) {
        quality *= 0.83;
        size(width, height);
      }
    },
  };
}
