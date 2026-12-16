// 3D star builds for the Mechatronics + AI Quest Book.
// One shared WebGL canvas draws every little 3D "stage" on the page
// (browsers only allow a handful of 3D canvases, so we share one).
// Each model is made of named parts that fly in one by one, like a build guide.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const PI = Math.PI;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- tiny helpers for making shapes ---------- */
const matCache = new Map();
function M(color, o = {}) {
  const key = color + JSON.stringify(o);
  if (!matCache.has(key)) {
    const plastic = !o.w && (o.m ?? 0.15) < 0.5;
    matCache.set(key, new THREE.MeshPhysicalMaterial({
      color, roughness: o.r ?? 0.42, metalness: o.m ?? 0.1,
      clearcoat: plastic ? (o.cc ?? 0.6) : 0, clearcoatRoughness: 0.3,
      emissive: o.e ? color : 0x000000, emissiveIntensity: o.e >= 1 ? o.e * 2.2 : (o.e || 0),
      transparent: o.o != null, opacity: o.o ?? 1, wireframe: !!o.w,
    }));
  }
  return matCache.get(key);
}
const COL = { dark: '#2b2740', darker: '#1b1826', metal: '#aeb2c8', rubber: '#17151d', black: '#141318',
  white: '#ece8f5', pcb: '#1d7a52', teal: '#0f8a8f', yellow: '#ffc845', red: '#ef5f45', blue: '#4aa8ff' };
const metal = () => M(COL.metal, { m: 1, r: 0.26 });
const glow = (c, i = 1.4) => M(c, { e: i });

// boxes get softly rounded edges instead of sharp corners
const box = (w, h, d, m) => new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(0.07, Math.min(w, h, d) * 0.3)), m);
// round cylinders are spun from a profile with rounded rims (a "lathe"), so their edges catch the light
function cyl(rt, rb, h, m, s = 40) {
  if (s < 12 || m.wireframe) return new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, s), m);
  const r = Math.min(0.06, Math.min(rt, rb, h) * 0.28), pts = [new THREE.Vector2(0, -h / 2)];
  const arc = (cx, cy, a0, a1) => { for (let i = 0; i <= 5; i++) { const a = a0 + (a1 - a0) * i / 5; pts.push(new THREE.Vector2(cx + Math.cos(a) * r, cy + Math.sin(a) * r)); } };
  arc(rb - r, -h / 2 + r, -PI / 2, 0); arc(rt - r, h / 2 - r, 0, PI / 2); pts.push(new THREE.Vector2(0, h / 2));
  return new THREE.Mesh(new THREE.LatheGeometry(pts, s), m);
}
const ball = (r, m) => new THREE.Mesh(new THREE.SphereGeometry(r, 36, 24), m);
const group = (...kids) => { const g = new THREE.Group(); kids.forEach(k => g.add(k)); return g; };
function at(o, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) { o.position.set(x, y, z); o.rotation.set(rx, ry, rz); return o; }
// a rod between two points
function rod(a, b, r, m) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
  const mesh = cyl(r, r, A.distanceTo(B), m, 14);
  mesh.position.copy(A).add(B).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
  return mesh;
}
// a bendy wire through some points
function wire(pts, color) {
  const curve = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p)));
  return new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.025, 6), M(color, { r: 0.4 }));
}
// a wheel whose axle points along z, so spinning it means changing rotation.z
function wheel(r, w, hub) {
  const g = group(new THREE.Mesh(new THREE.TorusGeometry(r - w * 0.45, w * 0.5, 20, 48), M(COL.rubber, { r: 0.75 })),
    at(cyl(r * 0.62, r * 0.62, w * 0.8, M(hub, { m: 0.6, r: 0.3 })), 0, 0, 0, PI / 2),
    at(cyl(r * 0.18, r * 0.18, w * 1.1, metal()), 0, 0, 0, PI / 2));
  for (let i = 0; i < 5; i++) { const a = i / 5 * PI * 2; g.add(at(ball(r * 0.07, metal()), Math.cos(a) * r * 0.4, Math.sin(a) * r * 0.4, w * 0.42)); }
  return g;
}
// a little printed circuit board with a chip on it
function board(w, d, color, chip = COL.black) {
  const g = group(box(w, 0.04, d, M(color, { r: 0.5 })), at(box(w * 0.35, 0.05, d * 0.35, M(chip, { r: 0.35 })), 0, 0.04, 0));
  [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([a, b]) => g.add(at(cyl(0.025, 0.025, 0.02, metal(), 16), a * (w / 2 - 0.05), 0.03, b * (d / 2 - 0.05))));
  return g;
}

/* ---------- the models, one per chapter star ---------- */
// k.part(name, object, options) adds a part that flies in during the build.
// k.pivot(x,y,z,parent) adds an invisible joint that animations can turn.
const MODELS = {
  py(k, c) { // 2-link robot arm
    k.part('Base plate', at(cyl(0.85, 0.95, 0.25, M(COL.dark)), 0, 0.125, 0));
    k.part('Turntable', at(cyl(0.55, 0.6, 0.3, M(c, { m: 0.3 })), 0, 0.4, 0));
    const A = k.pivot(0, 0.75, 0); A.rotation.z = -0.35;
    k.part('Shoulder servo', at(cyl(0.28, 0.28, 0.62, metal()), 0, 0, 0, PI / 2), { parent: A });
    k.part('Upper arm', at(box(0.26, 1.4, 0.26, M(c, { m: 0.3 })), 0, 0.7, 0), { parent: A });
    const B = k.pivot(0, 1.4, 0, A); B.rotation.z = -1.3;
    k.part('Elbow servo', at(cyl(0.22, 0.22, 0.5, metal()), 0, 0, 0, PI / 2), { parent: B });
    k.part('Forearm', at(box(0.2, 1.1, 0.2, M(COL.white)), 0, 0.55, 0), { parent: B });
    k.part('Gripper', group(at(cyl(0.13, 0.13, 0.36, metal()), 0, 0, 0, PI / 2),
      at(box(0.06, 0.3, 0.08, M(COL.dark)), 0.1, 0.18, 0), at(box(0.06, 0.3, 0.08, M(COL.dark)), -0.1, 0.18, 0)), { parent: B, at: [0, 1.12, 0] });
    const tgt = k.part('Click target', at(ball(0.16, glow(c, 2)), 1.6, 0.16, 0.9));
    return { target: [0.4, 1.35, 0], dist: 1.08, anim(t) {
      A.rotation.z = -0.35 + Math.sin(t * 0.8) * 0.3;
      B.rotation.z = -1.3 + Math.sin(t * 1.1 + 1) * 0.35;
      tgt.scale.setScalar(1 + Math.sin(t * 4) * 0.15);
    } };
  },

  sh(k, c) { // laptop running build.sh, with a git history floating above
    k.part('Laptop base', at(box(2.1, 0.1, 1.35, M(COL.dark, { m: 0.4 })), 0, 0.05, 0.25));
    const keys = group();
    for (let r = 0; r < 4; r++) for (let i = 0; i < 11; i++) keys.add(at(box(0.13, 0.04, 0.13, M(COL.darker)), -0.8 + i * 0.16, 0, -0.25 + r * 0.16));
    k.part('Keyboard', keys, { at: [0, 0.12, 0.25] });
    const S = k.pivot(0, 0.1, -0.42); S.rotation.x = -0.22;
    k.part('Screen', at(box(2.1, 1.3, 0.06, M(COL.dark, { m: 0.4 })), 0, 0.65, 0), { parent: S });
    k.part('Display', at(box(1.92, 1.1, 0.01, M('#0d1716', { r: 0.2 })), 0, 0.65, 0.035), { parent: S });
    const lines = [];
    const term = group();
    [0.8, 0.5, 0.65, 0.3, 0.75, 0.45, 0.6].forEach((w, i) => {
      const l = at(box(w, 0.05, 0.01, glow(i === 6 ? COL.yellow : c, 1.6)), -0.85 + w / 2, 1.08 - i * 0.13, 0.045);
      l.userData.w = w; lines.push(l); term.add(l);
    });
    k.part('Terminal output', term, { parent: S });
    const gm = glow(c, 0.9), gm2 = glow(COL.yellow, 1);
    const commits = [[-1, 2.3, 0], [-0.4, 2.3, 0], [0.2, 2.3, 0], [0.8, 2.3, 0], [-0.1, 2.75, 0], [0.5, 2.75, 0]];
    k.part('Main branch', group(rod(commits[0], commits[3], 0.035, gm)));
    commits.slice(0, 4).forEach((p, i) => k.part('Commit ' + (i + 1), at(ball(0.11, gm), ...p)));
    k.part('Feature branch', group(rod(commits[1], commits[4], 0.035, gm2), rod(commits[4], commits[5], 0.035, gm2), rod(commits[5], commits[3], 0.035, gm2),
      at(ball(0.1, gm2), ...commits[4]), at(ball(0.1, gm2), ...commits[5])));
    return { target: [0, 1.2, 0], dist: 1.05, anim(t) {
      const n = Math.floor(t * 3) % (lines.length + 4);
      lines.forEach((l, i) => { const on = i < n; l.scale.x = on ? 1 : 0.001; l.position.x = -0.85 + l.userData.w / 2 * (on ? 1 : 0); });
    } };
  },

  c(k, c) { // obstacle-avoiding robot car
    k.part('Left motor', at(box(0.5, 0.22, 0.22, M(COL.yellow)), -0.35, 0.3, 0.33));
    k.part('Right motor', at(box(0.5, 0.22, 0.22, M(COL.yellow)), -0.35, 0.3, -0.33));
    k.part('Chassis plate', at(box(1.9, 0.07, 1.1, M(c, { o: 0.85, r: 0.2 })), 0, 0.45, 0));
    const wl = k.part('Left wheel', at(wheel(0.38, 0.16, c), -0.35, 0.38, 0.66));
    const wr = k.part('Right wheel', at(wheel(0.38, 0.16, c), -0.35, 0.38, -0.66));
    k.part('Caster ball', group(at(ball(0.1, metal()), 0.72, 0.1, 0), at(cyl(0.05, 0.05, 0.3, metal()), 0.72, 0.28, 0)));
    k.part('Battery pack', at(box(0.5, 0.2, 0.5, M('#30303a')), -0.62, 0.59, 0));
    k.part('Arduino Uno', at(board(0.7, 0.52, COL.teal), 0.02, 0.51, -0.05));
    k.part('Motor driver', at(board(0.26, 0.26, COL.red), -0.12, 0.51, 0.4));
    k.part('Scan servo', at(box(0.24, 0.2, 0.13, M(COL.blue)), 0.75, 0.58, 0));
    const us = k.part('Ultrasonic sensor', group(box(0.06, 0.22, 0.48, M('#1e5fbf')),
      at(cyl(0.085, 0.085, 0.12, metal(), 20), 0.08, 0, 0.13, 0, 0, PI / 2), at(cyl(0.085, 0.085, 0.12, metal(), 20), 0.08, 0, -0.13, 0, 0, PI / 2)), { at: [0.8, 0.8, 0] });
    k.part('Wires', group(wire([[0.2, 0.55, 0.15], [0.4, 0.75, 0.1], [0.75, 0.7, 0.05]], COL.red), wire([[-0.1, 0.55, 0.3], [-0.4, 0.75, 0.2], [-0.55, 0.7, 0.1]], '#222')));
    return { target: [0, 0.5, 0], dist: 0.8, anim(t) {
      wl.rotation.z = wr.rotation.z = -t * 5;
      us.rotation.y = Math.sin(t * 1.6) * 0.7;
    } };
  },

  cpp(k, c) { // PID line follower on a ring track
    k.part('White test mat', at(cyl(2.05, 2.05, 0.03, M('#d9d4e6', { r: 0.9 }), 64), 0, 0.015, 0));
    k.part('Black line track', at(new THREE.Mesh(new THREE.RingGeometry(1.3, 1.46, 72), M('#08070c', { r: 0.9 })), 0, 0.035, 0, -PI / 2));
    const carrier = k.pivot(0, 0, 0);
    const R = k.pivot(1.38, 0.03, 0, carrier); R.rotation.y = PI / 2; R.scale.setScalar(1.45);
    k.part('Round chassis', at(cyl(0.55, 0.55, 0.05, M(c, { r: 0.3 }), 40), 0, 0.3, 0), { parent: R });
    const wl = k.part('Left encoder wheel', at(wheel(0.24, 0.1, COL.dark), -0.05, 0.24, 0.6), { parent: R });
    const wr = k.part('Right encoder wheel', at(wheel(0.24, 0.1, COL.dark), -0.05, 0.24, -0.6), { parent: R });
    k.part('Caster', at(ball(0.06, metal()), 0.4, 0.06, 0), { parent: R });
    k.part('Battery', at(box(0.28, 0.12, 0.42, M('#30303a')), -0.3, 0.39, 0), { parent: R });
    k.part('ESP32 board', group(box(0.5, 0.04, 0.26, M(COL.black)), at(box(0.2, 0.04, 0.16, metal()), 0.05, 0.035, 0)), { parent: R, at: [0.1, 0.35, 0] });
    const ir = group(box(0.12, 0.04, 0.72, M('#1e2a6b')));
    for (let i = 0; i < 5; i++) ir.add(at(box(0.05, 0.03, 0.05, glow('#ff3030', 2)), 0, -0.03, -0.28 + i * 0.14));
    k.part('IR sensor array', ir, { parent: R, at: [0.6, 0.12, 0] });
    k.part('Wi-Fi tuning link', at(new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.025, 8, 24, PI / 2), glow(c, 1.6)), 0.05, 0.6, 0, 0, PI / 2, PI / 4), { parent: R });
    return { target: [0, 0.3, 0], dist: 0.9, anim(t) {
      carrier.rotation.y = t * 0.55;
      wl.rotation.z = -t * 4; wr.rotation.z = -t * 3.2;
    } };
  },

  ai(k, c) { // AI vision station over a conveyor
    k.part('Base plate', at(box(3.2, 0.1, 1.7, M(COL.dark)), 0, 0.05, 0));
    k.part('Conveyor belt', at(box(2.8, 0.12, 0.6, M('#121018', { r: 0.9 })), 0, 0.2, 0.15));
    k.part('Rollers', group(at(cyl(0.08, 0.08, 0.66, metal()), -1.4, 0.2, 0.15, PI / 2), at(cyl(0.08, 0.08, 0.66, metal()), 1.4, 0.2, 0.15, PI / 2)));
    const objs = group();
    const shapes = [box(0.28, 0.28, 0.28, M(COL.yellow)), cyl(0.12, 0.12, 0.34, metal(), 6), box(0.28, 0.2, 0.28, M(COL.red)), ball(0.15, M(COL.white))];
    shapes.forEach((s, i) => { s.position.set(-1.2 + i * 0.7, 0.42, 0.15); s.userData.x0 = -1.2 + i * 0.7; objs.add(s); });
    k.part('Parts to inspect', objs);
    k.part('Camera pole', at(cyl(0.05, 0.05, 2, metal()), -0.1, 1.05, -0.65));
    k.part('Camera arm', at(box(0.08, 0.08, 0.85, metal()), -0.1, 2.0, -0.25));
    k.part('Webcam', group(box(0.4, 0.22, 0.24, M(COL.dark)), at(cyl(0.08, 0.08, 0.06, M('#0a0a0e')), 0, -0.13, 0), at(new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.02, 8, 24), glow(c, 2)), 0, -0.14, 0, PI / 2)), { at: [-0.1, 1.86, 0.15] });
    const det = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.5, 0.5, 0.5)), new THREE.LineBasicMaterial({ color: c }));
    k.part('AI detection box', at(det, -0.1, 0.45, 0.15));
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.3, 32, 1, true), M(c, { o: 0.12, e: 0.5 }));
    k.part('Camera view', at(cone, -0.1, 1.08, 0.15));
    k.part('Reject servo', group(box(0.22, 0.22, 0.14, M(COL.blue)), at(box(0.06, 0.06, 0.5, M(COL.white)), 0, 0.12, -0.2)), { at: [1.0, 0.4, 0.62] });
    const led = k.part('Status LED', at(ball(0.08, glow('#3ce06a', 2)), 1.3, 0.16, -0.6));
    return { target: [0, 0.8, 0], dist: 1.05, anim(t) {
      let under = null;
      objs.children.forEach(o => { const x = ((o.userData.x0 + 1.3 + t * 0.35) % 2.6 + 2.6) % 2.6 - 1.3; o.position.x = x; o.visible = Math.abs(x) < 1.32; if (Math.abs(x + 0.1) < 0.22) under = o; });
      det.visible = !!under; if (under) det.position.x = under.position.x;
      det.material.color.set(under === shapes[2] ? '#ff4040' : c);
      led.material = glow(under === shapes[2] ? '#ff4040' : '#3ce06a', 2);
    } };
  },

  mat(k, c) { // digital twin: a real motor and its simulated copy
    k.part('Base plate', at(box(3, 0.1, 2, M(COL.dark)), 0, 0.05, 0));
    const ghost = M(c, { w: true, e: 1.2 });
    const discs = [];
    [[0.55, metal(), 'Real'], [-0.55, ghost, 'Twin']].forEach(([z, m, who]) => {
      k.part(who + ' motor mount', at(box(0.14, 0.7, 0.7, who === 'Real' ? M(COL.dark) : ghost), -0.55, 0.45, z));
      k.part(who + ' motor', at(cyl(0.3, 0.3, 0.9, m), -1.05, 0.55, z, 0, 0, PI / 2));
      const d = k.part(who + ' encoder disc', group(cyl(0.42, 0.42, 0.04, who === 'Real' ? M(COL.white) : ghost, 40), at(box(0.06, 0.05, 0.36, who === 'Real' ? glow(COL.red, 1.5) : ghost), 0, 0, 0.18)), { at: [-0.2, 0.55, z], rot: [0, 0, PI / 2] });
      discs.push(d);
    });
    // response chart floating behind
    const chart = group(box(2.1, 1.1, 0.04, M(COL.darker)));
    const curve = (lag) => { const p = []; for (let i = 0; i <= 60; i++) { const x = i / 60, tt = x * 6 - lag; const y = tt < 0 ? 0 : 1 - Math.exp(-tt * 1.4) * Math.cos(tt * 3); p.push(new THREE.Vector3(-0.95 + x * 1.9, -0.42 + y * 0.6, 0.03)); } return new THREE.BufferGeometry().setFromPoints(p); };
    chart.add(new THREE.Line(curve(0.6), new THREE.LineBasicMaterial({ color: COL.white })));
    chart.add(new THREE.Line(curve(0.55), new THREE.LineBasicMaterial({ color: c })));
    chart.add(at(box(1.9, 0.01, 0.01, M('#57507a')), 0, -0.42, 0.03));
    k.part('Step response chart', chart, { at: [0.8, 1.45, -0.3], rot: [0, -0.35, 0] });
    return { target: [0, 0.8, 0], anim(t) {
      const tt = t % 5, a = (q) => (q < 0 ? 0 : 1 - Math.exp(-q * 1.6) * Math.cos(q * 3.5)) * PI * 1.5 * (Math.floor(t / 5) % 2 ? -1 : 1);
      discs[0].rotation.y = a(tt - 0.3); discs[1].rotation.y = a(tt - 0.25);
    } };
  },

  plc(k, c) { // PLC conveyor sorting station
    const legs = group(); [[-1.3, 0.3], [-1.3, -0.3], [1.3, 0.3], [1.3, -0.3]].forEach(([x, z]) => legs.add(at(cyl(0.05, 0.05, 0.65, metal()), x, 0.33, z)));
    k.part('Frame legs', legs);
    k.part('Side rails', group(at(box(3, 0.12, 0.05, metal()), 0, 0.7, 0.35), at(box(3, 0.12, 0.05, metal()), 0, 0.7, -0.35)));
    k.part('Belt', at(box(2.9, 0.06, 0.62, M('#141218', { r: 0.95 })), 0, 0.7, 0));
    k.part('Drive motor', at(cyl(0.16, 0.16, 0.35, M(COL.dark, { m: 0.5 })), -1.45, 0.7, 0.55, PI / 2));
    k.part('Sensor gate', group(at(box(0.06, 0.4, 0.06, M(COL.dark)), 0, 0.9, 0.38), at(box(0.06, 0.4, 0.06, M(COL.dark)), 0, 0.9, -0.38), at(cyl(0.012, 0.012, 0.72, glow('#ff3030', 3)), 0, 0.85, 0, PI / 2)), { at: [0.1, 0, 0] });
    const pusher = k.pivot(0.75, 0.82, -0.42);
    k.part('Reject pusher', group(box(0.12, 0.12, 0.12, M(COL.blue)), at(box(0.06, 0.08, 0.6, M(COL.white)), 0, 0, 0.3)), { parent: pusher });
    const bin = group(box(0.6, 0.04, 0.5, M(c)), at(box(0.6, 0.3, 0.04, M(c)), 0, 0.15, 0.25), at(box(0.6, 0.3, 0.04, M(c)), 0, 0.15, -0.25), at(box(0.04, 0.3, 0.5, M(c)), 0.3, 0.15, 0), at(box(0.04, 0.3, 0.5, M(c)), -0.3, 0.15, 0));
    k.part('Reject bin', bin, { at: [0.75, 0.02, 0.95] });
    const lamps = [glow('#ff4040', 0.2), glow(COL.yellow, 0.2), glow('#3ce06a', 1.8)];
    const stack = group(at(cyl(0.03, 0.03, 0.6, metal()), 0, 0.3, 0));
    const lampMeshes = lamps.map((m, i) => { const l = at(cyl(0.09, 0.09, 0.14, m), 0, 0.68 + i * 0.15, 0); stack.add(l); return l; });
    k.part('Stack lamp', stack, { at: [-1.2, 0.76, -0.55] });
    k.part('Control box + E-stop', group(box(0.55, 0.6, 0.28, M('#cfcbd8')), at(cyl(0.11, 0.13, 0.08, glow('#e02020', 0.4)), 0, 0.1, 0.17, PI / 2), at(box(0.3, 0.12, 0.02, glow(c, 1)), 0, -0.12, 0.15)), { at: [-1.1, 0.3, 0.95] });
    const items = group(); for (let i = 0; i < 3; i++) { const b = box(0.24, 0.2, 0.24, M(i === 1 ? COL.red : COL.yellow)); b.userData.i = i; items.add(b); }
    k.part('Parts on the belt', items);
    return { target: [0, 0.6, 0], dist: 1.0, anim(t) {
      let push = 0;
      items.children.forEach(b => { const u = (t * 0.3 + b.userData.i / 3) % 1; const reject = b.userData.i === 1; let x = -1.3 + u * 2.6, z = 0, y = 0.83;
        if (reject && x > 0.75) { const s = Math.min(1, (x - 0.75) / 0.25); z = s * 0.9; y = 0.83 - s * 0.55; x = 0.75; push = Math.max(push, 1 - Math.abs(s - 0.5) * 2); }
        b.position.set(x, y, z); });
      pusher.rotation.y = -push * 0.5;
      lampMeshes[1].material = glow(COL.yellow, push > 0.1 ? 2 : 0.2);
    } };
  },

  gc(k, c) { // pen plotter drawing generated art
    k.part('Baseboard', at(box(2.9, 0.08, 2.3, M(COL.dark)), 0, 0.04, 0));
    k.part('Paper', at(box(2.1, 0.01, 1.6, M('#f4f1e8', { r: 0.9 })), 0, 0.085, 0));
    k.part('Left rail', at(box(0.1, 0.12, 2.2, metal()), -1.3, 0.24, 0));
    k.part('Right rail', at(box(0.1, 0.12, 2.2, metal()), 1.3, 0.24, 0));
    k.part('Stepper motors', group(at(box(0.25, 0.25, 0.25, M(COL.black)), -1.3, 0.2, -1.1), at(box(0.25, 0.25, 0.25, M(COL.black)), 0, 0.55, 0)), { at: [0, 0, 0] });
    const beamG = k.pivot(0, 0, 0);
    k.part('Gantry beam', at(box(2.7, 0.1, 0.14, M(c, { m: 0.3 })), 0, 0.38, 0), { parent: beamG });
    const car = k.pivot(0, 0.38, 0, beamG);
    k.part('Pen carriage', at(box(0.26, 0.22, 0.24, M(COL.dark)), 0, 0, 0), { parent: car });
    k.part('Pen', at(cyl(0.035, 0.02, 0.45, glow(c, 0.8)), 0, -0.12, 0), { parent: car });
    const N = 600, pts = [];
    for (let i = 0; i < N; i++) { const u = i / (N - 1) * PI * 2; pts.push(new THREE.Vector3(Math.sin(3 * u) * 0.9, 0.095, Math.sin(4 * u + 0.6) * 0.65)); }
    const art = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#3a2a8a' }));
    art.geometry.setDrawRange(0, 0);
    k.deco(art);
    return { target: [0, 0.2, 0], dist: 0.95, anim(t, built) {
      const u = built ? (t * 0.08) % 1 : 0, i = Math.floor(u * (N - 1));
      art.geometry.setDrawRange(0, built ? i : 0);
      beamG.position.z = pts[i].z; car.position.x = pts[i].x;
    } };
  },

  ed(k, c) { // robot car with its own AI brain
    k.part('Chassis', at(box(1.8, 0.1, 1.05, M(COL.dark, { m: 0.4 })), 0, 0.45, 0));
    const ws = [[0.55, 0.62], [0.55, -0.62], [-0.55, 0.62], [-0.55, -0.62]].map(([x, z], i) => k.part(['Front left', 'Front right', 'Rear left', 'Rear right'][i] + ' wheel', at(wheel(0.32, 0.18, c), x, 0.32, z)));
    k.part('Battery', at(box(0.6, 0.14, 0.5, M('#30303a')), -0.45, 0.57, 0));
    k.part('Raspberry Pi 5', group(board(0.85, 0.56, COL.pcb, '#c7c7cf'), at(cyl(0.12, 0.12, 0.05, M(COL.black), 20), -0.2, 0.06, 0.12)), { at: [0.15, 0.53, 0] });
    k.part('Camera mast', at(cyl(0.04, 0.04, 0.6, metal()), 0.72, 0.8, 0));
    const cam = k.part('Camera', group(box(0.16, 0.18, 0.28, M(COL.black)), at(cyl(0.06, 0.06, 0.06, glow(c, 1.6)), 0.1, 0, 0, 0, 0, PI / 2)), { at: [0.74, 1.15, 0] });
    const brain = k.part('AI brain', group(new THREE.Mesh(new THREE.IcosahedronGeometry(0.4, 1), M(c, { w: true, e: 1.5 })), ball(0.17, glow(c, 2.2))), { at: [0.05, 1.45, 0] });
    return { target: [0, 0.75, 0], dist: 0.9, anim(t) {
      ws.forEach(w => w.rotation.z = -t * 5);
      brain.rotation.y = t * 0.8; brain.rotation.x = t * 0.3; brain.position.y = 1.45 + Math.sin(t * 2) * 0.06;
      cam.rotation.y = Math.sin(t * 0.9) * 0.4;
    } };
  },

  asm(k, c) { // reaction-time game board
    k.part('Circuit board', at(box(2.8, 0.08, 1.7, M(COL.pcb, { r: 0.6 })), 0, 0.14, 0));
    k.part('Standoffs', group(...[[-1.3, -0.75], [1.3, -0.75], [-1.3, 0.75], [1.3, 0.75]].map(([x, z]) => at(cyl(0.05, 0.05, 0.1, metal()), x, 0.05, z))));
    const chip = group(box(1.0, 0.12, 0.3, M(COL.black, { r: 0.4 })));
    for (let i = 0; i < 14; i++) { chip.add(at(box(0.03, 0.06, 0.08, metal()), -0.45 + i * 0.07, -0.03, 0.18)); chip.add(at(box(0.03, 0.06, 0.08, metal()), -0.45 + i * 0.07, -0.03, -0.18)); }
    k.part('ATmega chip', chip, { at: [-0.6, 0.24, 0.35] });
    k.part('Crystal', at(cyl(0.06, 0.06, 0.22, metal(), 16), 0.1, 0.24, 0.35, 0, 0, PI / 2));
    // four-digit seven-segment display
    const disp = group(box(1.25, 0.12, 0.5, M('#111014')));
    const ON = glow('#ff3b30', 2.2), OFF = M('#3a1513');
    const SEG = [[0, -0.12, 1], [0.065, -0.06, 0], [0.065, 0.06, 0], [0, 0.12, 1], [-0.065, 0.06, 0], [-0.065, -0.06, 0], [0, 0, 1]];
    const digits = [];
    for (let d = 0; d < 4; d++) { const segs = SEG.map(([x, z, h]) => { const s = at(box(h ? 0.11 : 0.025, 0.02, h ? 0.025 : 0.11, OFF), -0.45 + d * 0.3 + x, 0.07, z); disp.add(s); return s; }); digits.push(segs); }
    k.part('7-segment display', disp, { at: [0.55, 0.24, -0.35] });
    const btn = (col) => group(cyl(0.26, 0.28, 0.12, M(COL.dark)), at(cyl(0.2, 0.2, 0.1, glow(col, 0.6)), 0, 0.09, 0));
    const b1 = k.part('Player 1 button', btn('#ff4f6a'), { at: [-1.0, 0.24, -0.4] });
    const b2 = k.part('Player 2 button', btn(COL.blue), { at: [-0.35, 0.24, -0.4] });
    const led = k.part('Ready LED', at(ball(0.08, glow(COL.yellow, 2)), 1.15, 0.26, 0.4));
    const F = ['1111110', '0110000', '1101101', '1111001', '0110011', '1011011', '1011111', '1110000', '1111111', '1111011'];
    return { target: [0, 0.2, 0], dist: 0.75, anim(t) {
      const cyc = t % 4, n = cyc < 1.5 ? 0 : Math.min(9999, Math.floor((cyc - 1.5) * 287));
      const s = String(n).padStart(4, '0');
      digits.forEach((segs, d) => { const f = F[+s[d]]; segs.forEach((sg, i) => sg.material = f[i] === '1' ? ON : OFF); });
      led.visible = cyc > 1.5 && cyc < 2.5;
      b1.position.y = 0.24 - (cyc > 2.1 && cyc < 2.25 ? 0.05 : 0);
      b2.position.y = 0.24 - (cyc > 2.3 && cyc < 2.45 ? 0.05 : 0);
    } };
  },

  hdl(k, c) { // FPGA motor co-processor
    k.part('Standoffs', group(...[[-1.05, -0.7], [1.05, -0.7], [-1.05, 0.7], [1.05, 0.7]].map(([x, z]) => at(cyl(0.05, 0.05, 0.12, metal()), x, 0.06, z))));
    k.part('FPGA board', at(box(2.3, 0.07, 1.55, M('#4a2c7a', { r: 0.6 })), -0.3, 0.15, 0));
    const fab = group(box(0.75, 0.1, 0.75, M('#1a1a1f', { r: 0.35 }))); const cells = [];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) { const q = at(box(0.08, 0.02, 0.08, M(c, { e: 0.2 })), -0.27 + i * 0.108, 0.06, -0.27 + j * 0.108); q.material = M(c, { e: 0.2 }); cells.push(q); fab.add(q); }
    k.part('FPGA chip', fab, { at: [-0.5, 0.24, 0] });
    const hdr = group(); for (let i = 0; i < 16; i++) { hdr.add(at(box(0.06, 0.14, 0.06, M(COL.black)), -1.2 + i * 0.12, 0, 0)); }
    k.part('Pin headers', hdr, { at: [-0.2, 0.25, 0.65] });
    const leds = []; const lg = group(); for (let i = 0; i < 8; i++) { const l = at(box(0.07, 0.05, 0.05, M('#3ce06a', { e: 0.2 })), -0.25 + i * 0.1, 0, 0); leds.push(l); lg.add(l); }
    k.part('LED row', lg, { at: [0.3, 0.21, -0.55] });
    k.part('Clock crystal', at(box(0.18, 0.06, 0.1, metal()), 0.25, 0.21, 0.15));
    k.part('Motor', at(cyl(0.3, 0.3, 0.6, metal()), 1.45, 0.32, -0.2, 0, 0, PI / 2));
    const disc = k.part('Encoder disc', group(cyl(0.3, 0.3, 0.03, M(COL.white), 32), at(box(0.05, 0.04, 0.24, glow(c, 1.5)), 0, 0, 0.13)), { at: [1.8, 0.32, -0.2], rot: [0, 0, PI / 2] });
    k.part('Wires', group(wire([[0.5, 0.25, 0.5], [1.0, 0.45, 0.5], [1.4, 0.45, 0.0]], c), wire([[0.55, 0.25, 0.4], [1.1, 0.3, 0.35], [1.35, 0.35, -0.05]], COL.yellow)));
    return { target: [0, 0.3, 0], dist: 0.8, anim(t) {
      const f = Math.floor(t * 6);
      cells.forEach((q, i) => q.material = M(c, { e: ((i * 7 + f * 3) % 5 === 0) ? 2.2 : 0.15 }));
      leds.forEach((l, i) => l.material = M('#3ce06a', { e: (f >> i) & 1 ? 2.2 : 0.1 }));
      disc.rotation.y = t * 6;
    } };
  },

  rs(k, c) { // Pico sensor logger and safety watchdog
    k.part('Breadboard', at(box(2.5, 0.12, 0.95, M('#ebe7dc', { r: 0.8 })), 0, 0.06, 0));
    k.part('Power rails', group(at(box(2.4, 0.005, 0.02, M('#e02020')), 0, 0.125, 0.42), at(box(2.4, 0.005, 0.02, M('#2050e0')), 0, 0.125, -0.42)));
    k.part('Raspberry Pi Pico', group(board(1.0, 0.4, COL.pcb), at(box(0.12, 0.08, 0.14, metal()), -0.5, 0.04, 0)), { at: [-0.5, 0.15, 0] });
    k.part('IMU sensor', at(board(0.34, 0.3, '#5b3fa8'), 0.5, 0.15, 0.2));
    k.part('SD card logger', group(board(0.4, 0.34, '#1e5fbf'), at(box(0.2, 0.04, 0.22, metal()), 0, 0.05, 0)), { at: [0.55, 0.15, -0.22] });
    const led = k.part('Heartbeat LED', at(ball(0.07, glow('#ff3030', 2)), 1.05, 0.2, 0));
    k.part('Jumper wires', group(wire([[0, 0.17, 0.1], [0.2, 0.35, 0.15], [0.35, 0.17, 0.2]], COL.yellow), wire([[0, 0.17, -0.1], [0.2, 0.35, -0.15], [0.35, 0.17, -0.2]], '#3ce06a')));
    const gear = group(); gear.add(at(new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.07, 10, 40), glow(c, 1.1)), 0, 0, 0));
    for (let i = 0; i < 12; i++) { const a = i / 12 * PI * 2; gear.add(at(box(0.12, 0.1, 0.1, glow(c, 1.1)), Math.cos(a) * 0.52, Math.sin(a) * 0.52, 0, 0, 0, a)); }
    k.part('Watchdog gear', gear, { at: [0, 1.35, 0] });
    const shield = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 0.5, 6, 1, true), M(c, { w: true, e: 0.8 }));
    k.part('Safety shield', at(shield, 0, 1.35, 0));
    return { target: [0, 0.6, 0], dist: 0.9, anim(t) {
      const hb = (t % 1.2); led.visible = hb < 0.12 || (hb > 0.22 && hb < 0.34);
      gear.rotation.z = -t * 0.8; shield.rotation.y = t * 0.4;
    } };
  },

  jl(k, c) { // inverted pendulum on a cart
    k.part('Rail posts', group(at(box(0.12, 0.6, 0.3, M(COL.dark)), -1.7, 0.3, 0), at(box(0.12, 0.6, 0.3, M(COL.dark)), 1.7, 0.3, 0)));
    k.part('Track rail', at(box(3.4, 0.08, 0.14, metal()), 0, 0.62, 0));
    k.part('Belt motor', at(cyl(0.14, 0.14, 0.3, M(COL.black)), 1.7, 0.75, 0.2, PI / 2));
    const cart = k.pivot(0, 0, 0);
    k.part('Cart', at(box(0.6, 0.26, 0.42, M(c, { m: 0.3 })), 0, 0.82, 0), { parent: cart });
    k.part('Cart wheels', group(...[[-0.2, 0.15], [0.2, 0.15], [-0.2, -0.15], [0.2, -0.15]].map(([x, z]) => at(cyl(0.06, 0.06, 0.05, M(COL.black)), x, 0.68, z, PI / 2))), { parent: cart });
    k.part('Pivot bearing', at(cyl(0.07, 0.07, 0.5, metal()), 0, 1.0, 0, PI / 2), { parent: cart });
    const P = k.pivot(0, 1.0, 0.22, cart);
    k.part('Pendulum rod', at(cyl(0.03, 0.03, 1.4, M(COL.white)), 0, 0.7, 0), { parent: P });
    k.part('Bob', at(ball(0.14, glow(c, 1.2)), 0, 1.42, 0), { parent: P });
    return { target: [0, 1.0, 0], dist: 1.05, anim(t) {
      cart.position.x = Math.sin(t * 0.9) * 0.9;
      P.rotation.z = Math.sin(t * 0.9 + 0.6) * 0.18 + Math.sin(t * 3.1) * 0.03;
    } };
  },

  lv(k, c) { // motor test bench with dashboard
    k.part('Bench plate', at(box(3, 0.12, 1.3, M('#3b3552', { m: 0.5 })), 0, 0.06, 0.2));
    k.part('Motor mount', at(box(0.14, 0.62, 0.6, M(COL.dark)), -0.6, 0.4, 0.2));
    k.part('Motor', at(cyl(0.32, 0.32, 0.8, M(c, { m: 0.4 })), -1.05, 0.62, 0.2, 0, 0, PI / 2));
    k.part('Shaft', at(cyl(0.05, 0.05, 1.5, metal()), 0.1, 0.62, 0.2, 0, 0, PI / 2));
    k.part('Coupling', at(cyl(0.12, 0.12, 0.22, metal()), -0.38, 0.62, 0.2, 0, 0, PI / 2));
    k.part('Torque sensor', at(box(0.34, 0.32, 0.32, M(COL.blue)), -0.05, 0.62, 0.2));
    const fly = k.part('Flywheel load', group(cyl(0.48, 0.48, 0.14, metal(), 40), at(box(0.15, 0.06, 0.36, glow(COL.yellow, 1)), 0, 0.06, 0.2)), { at: [0.55, 0.62, 0.2], rot: [0, 0, PI / 2] });
    const dash = group(box(1.8, 1.0, 0.06, M(COL.darker)));
    dash.add(at(new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.03, 8, 40, PI * 1.5), glow(c, 1.5)), -0.45, 0.02, 0.04, 0, 0, -PI * 0.25));
    const needle = at(box(0.03, 0.26, 0.02, glow(COL.white, 1)), -0.45, 0.02, 0.06); needle.geometry.translate(0, 0.12, 0); dash.add(needle);
    const bars = [0, 1, 2, 3, 4].map(i => { const b = at(box(0.12, 0.6, 0.02, glow(i % 2 ? COL.blue : c, 1.2)), 0.15 + i * 0.17, -0.3, 0.05); b.geometry.translate(0, 0.3, 0); dash.add(b); return b; });
    k.part('LabVIEW dashboard', dash, { at: [0.2, 1.55, -0.45], rot: [-0.1, 0, 0] });
    k.part('Dashboard stand', at(cyl(0.04, 0.04, 1.1, metal()), 0.2, 0.62, -0.45));
    return { target: [0, 0.85, 0], dist: 0.95, anim(t) {
      fly.rotation.y = t * 7;
      needle.rotation.z = 0.9 - (Math.sin(t * 0.7) * 0.5 + 0.5) * 2.4;
      bars.forEach((b, i) => b.scale.y = 0.3 + 0.7 * Math.abs(Math.sin(t * 1.3 + i)));
    } };
  },

  mega(k, c) { // Telepresence Centaur: hexapod legs, humanoid top
    const body = k.pivot(0, 0, 0);
    k.part('Hexapod body', at(cyl(0.85, 0.85, 0.28, M(COL.dark, { m: 0.4 }), 6), 0, 0.95, 0), { parent: body });
    const legs = [];
    for (let i = 0; i < 6; i++) {
      const a = i / 6 * PI * 2 + PI / 6, L = k.pivot(Math.cos(a) * 0.8, 0.95, Math.sin(a) * 0.8, body); L.rotation.y = -a; L.userData.a = a;
      const lm = M('#a6e05a', { m: 0.3 });
      k.part('Leg ' + (i + 1), group(at(ball(0.1, metal()), 0, 0, 0), rod([0, 0, 0], [0.55, 0.3, 0], 0.07, lm), at(ball(0.09, metal()), 0.55, 0.3, 0), rod([0.55, 0.3, 0], [0.8, -0.92, 0], 0.06, lm), at(ball(0.06, M(COL.black)), 0.8, -0.92, 0)), { parent: L });
      legs.push(L);
    }
    k.part('Torso', at(box(0.5, 0.75, 0.6, M(COL.dark, { m: 0.3 })), 0.2, 1.48, 0), { parent: body });
    k.part('Chest light', at(cyl(0.12, 0.12, 0.04, glow(c, 2), 20), 0.46, 1.55, 0, 0, 0, PI / 2), { parent: body });
    k.part('Neck', at(cyl(0.06, 0.06, 0.2, metal()), 0.2, 1.95, 0), { parent: body });
    const head = k.part('Stereo head', group(box(0.36, 0.3, 0.5, M(COL.dark)), at(cyl(0.07, 0.07, 0.06, glow('#6c8cff', 2)), 0.19, 0.02, 0.11, 0, 0, PI / 2), at(cyl(0.07, 0.07, 0.06, glow('#6c8cff', 2)), 0.19, 0.02, -0.11, 0, 0, PI / 2)), { parent: body, at: [0.22, 2.17, 0] });
    const arms = [1, -1].map(s => { const A = k.pivot(0.2, 1.75, s * 0.38, body);
      k.part((s > 0 ? 'Left' : 'Right') + ' arm', group(at(ball(0.09, metal()), 0, 0, 0), rod([0, 0, 0], [0.25, -0.45, s * 0.1], 0.06, M(COL.yellow)), at(ball(0.08, metal()), 0.25, -0.45, s * 0.1), rod([0.25, -0.45, s * 0.1], [0.62, -0.3, s * 0.12], 0.05, M(COL.yellow)), at(ball(0.08, M(COL.yellow)), 0.66, -0.29, s * 0.12)), { parent: A });
      return A; });
    return { target: [0, 1.1, 0], dist: 1.05, anim(t) {
      const ph = t * 3.2;
      legs.forEach((L, i) => { const s = Math.sin(ph + (i % 2) * PI); L.rotation.z = Math.max(0, s) * 0.22; L.rotation.y = -L.userData.a + Math.cos(ph + (i % 2) * PI) * 0.15; });
      body.position.y = Math.abs(Math.sin(ph)) * 0.04;
      head.rotation.y = Math.sin(t * 0.7) * 0.5;
      arms[0].rotation.z = Math.sin(t * 1.4) * 0.3; arms[1].rotation.z = Math.sin(t * 1.4 + 2) * 0.3;
    } };
  },

  ult(k, c) { // the Pro Build: an industrial robot cell
    k.part('Cell floor', at(box(3.3, 0.06, 2.6, M(COL.dark)), 0, 0.03, 0));
    k.part('Safety stripes', group(at(box(3.3, 0.01, 0.08, M(COL.yellow)), 0, 0.065, 1.26), at(box(3.3, 0.01, 0.08, M(COL.yellow)), 0, 0.065, -1.26)));
    k.part('Safety fence', group(...[-1.6, -0.55, 0.55, 1.6].map(x => at(box(0.06, 1.3, 0.06, M(COL.yellow)), x, 0.65, -1.25)), at(box(3.2, 1.1, 0.02, M('#9fd0ff', { o: 0.18, r: 0.1 })), 0, 0.7, -1.25)));
    k.part('Control cabinet', group(box(0.7, 1.3, 0.45, M('#d8d6e0', { m: 0.3 })), at(box(0.3, 0.2, 0.02, glow(c, 1.4)), 0, 0.3, 0.23), at(cyl(0.05, 0.05, 0.03, glow('#3ce06a', 2)), -0.15, 0, 0.23, PI / 2), at(cyl(0.05, 0.05, 0.03, glow(COL.yellow, 2)), 0, 0, 0.23, PI / 2), at(cyl(0.05, 0.05, 0.03, M('#ff4040', { e: 0.3 })), 0.15, 0, 0.23, PI / 2)), { at: [-1.15, 0.68, -0.85] });
    k.part('Robot base', at(cyl(0.42, 0.52, 0.3, M(c, { m: 0.4 })), 0, 0.2, 0));
    const J1 = k.pivot(0, 0.35, 0);
    k.part('Turret', at(cyl(0.34, 0.38, 0.35, M(c, { m: 0.4 })), 0, 0.17, 0), { parent: J1 });
    const J2 = k.pivot(0, 0.45, 0, J1);
    k.part('Shoulder motor', at(cyl(0.2, 0.2, 0.5, metal()), 0, 0, 0, PI / 2), { parent: J2 });
    k.part('Lower arm', at(box(0.26, 1.1, 0.3, M(c, { m: 0.4 })), 0, 0.55, 0), { parent: J2 });
    const J3 = k.pivot(0, 1.1, 0, J2);
    k.part('Elbow motor', at(cyl(0.17, 0.17, 0.42, metal()), 0, 0, 0, PI / 2), { parent: J3 });
    k.part('Upper arm', at(box(0.95, 0.2, 0.22, M(COL.white)), 0.45, 0, 0), { parent: J3 });
    const J5 = k.pivot(0.95, 0, 0, J3);
    k.part('Wrist', at(cyl(0.11, 0.11, 0.3, metal()), 0, 0, 0, PI / 2), { parent: J5 });
    k.part('Gripper tool', group(at(box(0.12, 0.25, 0.12, M(COL.dark)), 0, -0.15, 0), at(box(0.05, 0.18, 0.05, glow(c, 1)), 0.05, -0.33, 0), at(box(0.05, 0.18, 0.05, glow(c, 1)), -0.05, -0.33, 0)), { parent: J5 });
    k.part('Fixture table', at(box(0.6, 0.45, 0.6, M('#3b3552')), 1.1, 0.25, 0.65));
    k.part('Workpiece', at(box(0.25, 0.18, 0.25, M(COL.yellow)), 1.1, 0.56, 0.65));
    J2.rotation.z = -0.35; J3.rotation.z = -0.9; J5.rotation.z = 0.6;
    return { target: [0, 0.85, 0], dist: 1.05, anim(t) {
      J1.rotation.y = Math.sin(t * 0.6) * 0.7 - 0.4;
      J2.rotation.z = -0.35 + Math.sin(t * 0.9) * 0.15;
      J3.rotation.z = -0.9 + Math.sin(t * 0.9 + 1) * 0.25;
      J5.rotation.z = 0.6 - (J2.rotation.z + J3.rotation.z + 1.25);
    } };
  },
};

/* ---------- one shared renderer for every stage ---------- */
const canvas = document.createElement('canvas');
canvas.id = 'gl';
canvas.setAttribute('aria-hidden', 'true');
document.body.appendChild(canvas);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// a soft "photo studio" room that metal and glossy plastic reflect
const envMap = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
function backdrop(color) { // dark gradient backdrop with a glow in the chapter colour
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const g = c.getContext('2d');
  const lin = g.createLinearGradient(0, 0, 0, 256); lin.addColorStop(0, '#1c1929'); lin.addColorStop(1, '#0d0b14');
  g.fillStyle = lin; g.fillRect(0, 0, 256, 256);
  const rad = g.createRadialGradient(128, 170, 4, 128, 170, 150); rad.addColorStop(0, color + '30'); rad.addColorStop(1, color + '00');
  g.fillStyle = rad; g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

const ease = { out: u => 1 - Math.pow(1 - u, 3), back: u => { const s = 1.7; return 1 + (s + 1) * Math.pow(u - 1, 3) + s * Math.pow(u - 1, 2); } };
const views = [];

function makeView(el) {
  const key = el.dataset.model, build = MODELS[key];
  if (!build) return;
  const color = getComputedStyle(el).getPropertyValue('--m').trim() || '#ff9ecb';
  const scene = new THREE.Scene();
  scene.background = backdrop(color);
  scene.environment = envMap; scene.environmentIntensity = 0.3;
  scene.add(new THREE.HemisphereLight(0xd8e4ff, 0x2a2438, 0.5));
  // key light: casts the soft shadows
  if (new URLSearchParams(location.search).has('nobloom')) window.__nb = 1;
  const sun = new THREE.DirectionalLight(0xfff4e8, 1.8); sun.position.set(3.5, 7, 4.5);
  sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024); sun.shadow.radius = 5; sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
  Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 1, far: 18 });
  scene.add(sun);
  // rim light from behind in the chapter colour: outlines every part with a coloured edge
  const rim = new THREE.DirectionalLight(color, 1.4); rim.position.set(-4, 3, -5); scene.add(rim);

  // the glowing platform every build sits on
  const plat = at(cyl(2.35, 2.45, 0.16, M('#1a1726', { r: 0.85, m: 0.05, cc: 0 }), 72), 0, -0.08, 0); plat.receiveShadow = true; scene.add(plat);
  scene.add(at(new THREE.Mesh(new THREE.TorusGeometry(2.36, 0.022, 12, 120), glow(color, 1.15)), 0, 0, 0, PI / 2));
  scene.add(at(new THREE.Mesh(new THREE.RingGeometry(1.7, 1.72, 96), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35 })), 0, 0.002, 0, -PI / 2));

  const root = new THREE.Group(); scene.add(root);
  const view = { el, key, scene, root, parts: [], sparks: [], color, t0: null, builtAt: null, label: '' };
  const kit = {
    part(name, obj, o = {}) {
      if (o.at) obj.position.set(...o.at);
      if (o.rot) obj.rotation.set(...o.rot);
      (o.parent || root).add(obj);
      view.parts.push({ name, obj, home: obj.position.clone(), rot: obj.rotation.clone(), scale: obj.scale.clone(),
        from: new THREE.Vector3(...(o.from || [0, 2.4, 0])), spin: o.spin ?? 0.9, done: false });
      obj.visible = false;
      return obj;
    },
    pivot(x, y, z, parent) { const g = new THREE.Group(); g.position.set(x, y, z); (parent || root).add(g); return g; },
    deco(obj, parent) { (parent || root).add(obj); return obj; },
  };
  const info = build(kit, color) || {};
  view.anim = info.anim || (() => {});
  root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  view.step = Math.min(0.3, Math.max(0.13, 2.6 / view.parts.length));

  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
  const d = info.dist || 1;
  camera.position.set(4.6 * d, 3.4 * d, 5.6 * d);
  const controls = new OrbitControls(camera, el);
  controls.target.set(...(info.target || [0, 0.8, 0]));
  controls.enableDamping = true; controls.enablePan = false; controls.enableZoom = false;
  controls.minPolarAngle = 0.25; controls.maxPolarAngle = 1.48;
  controls.autoRotateSpeed = 1.4;
  controls.addEventListener('start', () => { view.userHold = true; clearTimeout(view.idle); });
  controls.addEventListener('end', () => { view.idle = setTimeout(() => view.userHold = false, 3500); });
  controls.update();
  Object.assign(view, { camera, controls });

  // buttons on the stage
  el.querySelectorAll('button').forEach(b => b.addEventListener('pointerdown', e => e.stopPropagation()));
  el.querySelector('[data-rebuild]')?.addEventListener('click', () => startBuild(view));
  el.querySelectorAll('[data-zoom]').forEach(b => b.addEventListener('click', () => {
    const f = b.dataset.zoom === 'in' ? 0.82 : 1.22;
    const off = camera.position.clone().sub(controls.target).multiplyScalar(f);
    const len = THREE.MathUtils.clamp(off.length(), 3.2, 14);
    camera.position.copy(controls.target).add(off.setLength(len));
  }));
  view.stepEl = el.querySelector('.stage-step');
  views.push(view);
  return view;
}

function startBuild(view) {
  view.t0 = performance.now() / 1000;
  view.builtAt = null;
  view.parts.forEach(p => { p.done = false; p.obj.visible = false; });
  if (reduceMotion) view.t0 -= 999;
}

function spark(view, p) {
  const pos = new THREE.Vector3(); p.obj.getWorldPosition(pos);
  const m = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.24, 40), new THREE.MeshBasicMaterial({ color: view.color, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
  m.position.copy(pos); m.rotation.x = -PI / 2; m.userData.born = performance.now() / 1000;
  view.scene.add(m); view.sparks.push(m);
}

function setLabel(view, text) {
  if (view.label !== text && view.stepEl) { view.label = text; view.stepEl.textContent = text; }
}

function tickView(view, now) {
  const n = view.parts.length;
  if (view.t0 === null) { setLabel(view, 'Scroll here to build'); return; }
  const e = now - view.t0;
  let current = -1;
  view.parts.forEach((p, i) => {
    if (p.done) return;
    let u = (e - i * view.step) / 0.7;
    if (u <= 0) { p.obj.visible = false; return; }
    current = i;
    p.obj.visible = true;
    if (u >= 1) { u = 1; p.done = true; if (!reduceMotion) spark(view, p); }
    const a = ease.out(u), b = ease.back(u);
    p.obj.position.copy(p.home).addScaledVector(p.from, 1 - a);
    p.obj.scale.copy(p.scale).multiplyScalar(Math.max(0.001, 0.3 + 0.7 * b));
    p.obj.rotation.set(p.rot.x, p.rot.y + p.spin * (1 - a), p.rot.z);
  });
  const allDone = view.parts.every(p => p.done);
  if (allDone && view.builtAt === null) view.builtAt = now;
  if (allDone) setLabel(view, `Built! ${n} parts · drag to spin`);
  else if (current >= 0) setLabel(view, `Step ${current + 1} of ${n} · ${view.parts[current].name}`);
  view.anim(view.builtAt === null ? 0 : now - view.builtAt, view.builtAt !== null);
  view.controls.autoRotate = allDone && !view.userHold && !reduceMotion;
  // fade out landing sparks
  view.sparks = view.sparks.filter(s => {
    const age = now - s.userData.born;
    if (age > 0.6) { view.scene.remove(s); s.geometry.dispose(); s.material.dispose(); return false; }
    s.scale.setScalar(1 + age * 5); s.material.opacity = 1 - age / 0.6; return true;
  });
}

function frame() {
  requestAnimationFrame(frame);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.floor(w * renderer.getPixelRatio()) || canvas.height !== Math.floor(h * renderer.getPixelRatio())) renderer.setSize(w, h, false);
  renderer.setScissorTest(false); renderer.clear();
  renderer.setScissorTest(true);
  const now = performance.now() / 1000;
  for (const v of views) {
    const r = v.el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > h || r.right < 0 || r.left > w || r.width < 2) continue;
    tickView(v, now);
    v.controls.update();
    v.camera.aspect = r.width / r.height; v.camera.updateProjectionMatrix();
    const b = 2; // keep inside the stage's border
    const x = r.left + b, y = h - r.bottom + b, vw = r.width - b * 2, vh = r.height - b * 2;
    renderer.setViewport(x, y, vw, vh);
    renderer.setScissor(x, y, vw, vh);
    composerFor(v, vw, vh).render();
  }
}

// each stage gets its own little post-processing chain: render, then bloom (the neon glow), then colour output
function composerFor(v, w, h) {
  const pr = renderer.getPixelRatio();
  if (!v.composer) {
    const rt = new THREE.WebGLRenderTarget(w * pr, h * pr, { type: THREE.HalfFloatType, samples: 4 });
    v.composer = new EffectComposer(renderer, rt);
    v.composer.addPass(new RenderPass(v.scene, v.camera));
    if (!window.__nb) v.composer.addPass(new UnrealBloomPass(new THREE.Vector2(w, h), 0.45, 0.35, 2.0));
    v.composer.addPass(new OutputPass());
  }
  if (v.cw !== w || v.ch !== h) { v.cw = w; v.ch = h; v.composer.setSize(w, h); }
  return v.composer;
}

// start each build the first time its stage scrolls into view
const io = new IntersectionObserver(entries => entries.forEach(en => {
  if (!en.isIntersecting) return;
  const v = views.find(v => v.el === en.target);
  if (v && v.t0 === null) startBuild(v);
}), { threshold: 0.45 });

document.querySelectorAll('.stage[data-model]').forEach(el => { const v = makeView(el); if (v) io.observe(el); });
document.documentElement.classList.add('gl-ready');
// replay the build every time you open a chapter page
window.addEventListener('pagechange', () => views.forEach(v => { if (v.el.offsetParent) startBuild(v); else v.t0 = null; }));
requestAnimationFrame(frame);

// handy for testing in the console: window.questBuilds.views
window.questBuilds = { views, startBuild };
