import { journey } from './journey';

const stage = document.querySelector('.world');
const canvas = stage.querySelector('canvas');
const sections = [...document.querySelectorAll('section')];
const panels = sections.map((section) => section.querySelector('.copy'));
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const bar = document.querySelector('.progress i');
const number = document.querySelector('#number');
const playhead = { position: 0 };
const stills = ['river', 'roof', 'gate', 'river'];
let flow,
  previous = -1,
  changed = true,
  frame,
  last = 0,
  slow = 0,
  px = 0,
  py = 0,
  x = 0,
  y = 0;
let timeline, scene;
canvas.hidden = true;
try {
  scene = journey(canvas, () => schedule());
} catch (err) {
  console.warn('Static illustrations enabled', err);
}
gsap.registerPlugin(ScrollTrigger);
ScrollTrigger.config({ ignoreMobileResize: true });
function render(time) {
  frame = 0;
  if (document.hidden) return;
  if (motion.matches && !flow) {
    setup();
    return;
  }
  const quiet = flow || motion.matches;
  const p = quiet
    ? sections.reduce((n, s, i) => (s.getBoundingClientRect().top < innerHeight * 0.5 ? i : n), 0)
    : playhead.position;
  const nearest = Math.round(p);
  if (previous !== nearest) {
    stage.dataset.scene = nearest;
    number.textContent = '0' + (nearest + 1);
    if (!scene || canvas.hidden) stage.style.backgroundImage = 'url(art/' + stills[nearest] + '.webp)';
    previous = nearest;
    changed = true;
  }
  if (changed || !quiet) {
    bar.style.transform = 'scaleX(' + (p + 1) / 4 + ')';
    if (!flow)
      panels.forEach((el, i) => {
        const dist = Math.abs(i - p);
        const v = gsap.utils.clamp(0, 1, (0.345 - dist) / 0.21);
        const opacity = v * v * (3 - 2 * v);
        el.style.opacity = opacity;
        el.style.visibility = v ? 'visible' : 'hidden';
        el.inert = opacity < 0.42;
        el.style.translate = '0 ' + Math.sign(i - p) * (1 - opacity) * 7 + 'px';
      });
    const dt = time - last;
    if (!quiet && dt > 42 && dt < 250 && ++slow === 12) {
      scene?.reduce();
      slow = 0;
    }
    const follow = 1 - Math.exp(-Math.min(dt, 64) / 105);
    x += (px - x) * follow;
    y += (py - y) * follow;
    scene?.draw(p, quiet ? 0 : time / 1000, quiet ? 0 : x, quiet ? 0 : y, quiet);
    changed = false;
    last = time;
  }
  if (!quiet) frame = requestAnimationFrame(render);
}
function schedule() {
  changed = true;
  if (!frame) frame = requestAnimationFrame(render);
}
function setup() {
  timeline?.scrollTrigger?.kill();
  timeline?.kill();
  document.documentElement.classList.remove('flow');
  panels.forEach((el) => {
    el.removeAttribute('style');
    el.inert = false;
  });
  const h = stage.clientHeight;
  const top = document.querySelector('header').getBoundingClientRect().bottom;
  const bottom = document.querySelector('footer').getBoundingClientRect().top;
  flow =
    motion.matches ||
    !scene ||
    panels.some((el) => {
      const box = el.getBoundingClientRect();
      return box.top < top + 10 || box.bottom > bottom - 10;
    });
  document.documentElement.classList.toggle('flow', flow);
  scene?.size(innerWidth, h);
  if (!flow) {
    timeline = gsap.timeline({
      scrollTrigger: {
        trigger: document.body,
        start: 'top top',
        end: () => '+=' + 3 * stage.clientHeight,
        pin: stage,
        pinSpacing: false,
        scrub: 0.14,
        invalidateOnRefresh: true,
      },
    });
    timeline.to(playhead, { position: 3, duration: 3, ease: 'none' });
    ScrollTrigger.refresh();
  }
  previous = -1;
  schedule();
}
let resize;
addEventListener('resize', () => {
  clearTimeout(resize);
  resize = setTimeout(setup, 100);
});
addEventListener(
  'scroll',
  () => {
    if (flow) schedule();
  },
  { passive: true },
);
motion.onchange = () => setup();
document.addEventListener('visibilitychange', schedule);
addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') {
    px = (e.clientX / innerWidth) * 2 - 1;
    py = 1 - (e.clientY / innerHeight) * 2;
  }
});
document.addEventListener('mouseleave', () => {
  px = py = 0;
});
setup();
