// Robot arm: a 7-joint arm with a two-finger gripper, standing on the footer
// rule. It stacks a red, a green and a blue cube, then unstacks them again.
//
// The model (models/panda.glb) is the Franka Emika Panda from MuJoCo Menagerie;
// see models/LICENSE-franka-panda.txt. Nothing is pre-animated: the script
// plans where the gripper should be at each moment and solves the shoulder,
// elbow and wrist angles that put it there, pointing straight down.

import { THREE, createStage, smooth, mix } from './stage.js';

const host = document.getElementById('arm');
if (host) init().catch(function (err) { console.warn('Robot arm unavailable:', err); });

async function init() {
  const VIEW_H = 1.0;
  const stage = await createStage(host, { viewH: VIEW_H, model: 'models/panda.glb', shadow: [0.5, 0.26], debug: 'armt' });
  const { setJoint } = stage;

  // The arm faces left, toward the open part of the rule.
  const arm = new THREE.Group();
  arm.rotation.y = Math.PI;
  arm.add(stage.model);
  stage.scene.add(arm);

  // The three cubes it works with.
  const SIZE = 0.05;
  const COLORS = [[0xc4382f, 0xf0655c], [0x2c8a48, 0x58c47c], [0x1f5fbf, 0x5d9df0]];   // [light page, dark page]
  const cubes = COLORS.map(function () {
    const cube = new THREE.Mesh(
      new THREE.BoxGeometry(SIZE, SIZE, SIZE),
      new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.1 })
    );
    stage.scene.add(cube);
    return cube;
  });

  stage.onTheme(function (dark) {
    const paint = function (name, color, metalness, roughness) {
      for (const m of stage.materials[name] || []) { m.color.set(color); m.metalness = metalness; m.roughness = roughness; }
    };
    // White shell: toned down on the light page so it doesn't wash out.
    paint('white', dark ? 0xeef0f3 : 0xc3c8cf, 0.15, 0.4);
    paint('off_white', dark ? 0xdfe3e8 : 0xb4bac2, 0.15, 0.45);
    paint('black', dark ? 0x5d6470 : 0x1e2024, 0.3, 0.5);
    cubes.forEach(function (cube, c) { cube.material.color.set(COLORS[c][dark ? 1 : 0]); });
  });

  // ---------- reaching ----------
  // With its twisting joints held still, the arm bends in one vertical plane:
  // shoulder (joint2), elbow (joint4) and wrist (joint6). Those three angles are
  // solved numerically each frame so the fingertips land on the target with the
  // hand pointing straight down.
  const hand = stage.model.getObjectByName('hand');
  const tip = new THREE.Object3D();
  tip.position.set(0, 0.1034, 0);     // between the fingertips
  hand.add(tip);
  const q = [-0.6, -2.3, 1.7];        // start near the arm's usual ready pose
  const LIMIT = [[-1.76, 1.76], [-3.07, -0.07], [-0.01, 3.75]];
  const p = new THREE.Vector3(), dir = new THREE.Vector3(), rot = new THREE.Quaternion();

  function setArm(a) {
    setJoint('joint2', a[0]); setJoint('joint4', a[1]); setJoint('joint6', a[2]);
    arm.updateMatrixWorld(true);
  }
  // How far off the hand is: fingertip position error, and any tilt away from straight down.
  function miss(a, x, y) {
    setArm(a);
    tip.getWorldPosition(p);
    dir.set(0, 1, 0).applyQuaternion(hand.getWorldQuaternion(rot));
    return [p.x - x, p.y - y, dir.x * 0.3];
  }
  function reach(x, y) {
    for (let it = 0; it < 8; it++) {
      const r = miss(q, x, y);
      if (Math.abs(r[0]) + Math.abs(r[1]) + Math.abs(r[2]) < 2e-4) break;
      // How each angle moves the hand (finite differences), then a Newton step.
      const J = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (let j = 0; j < 3; j++) {
        const b = q.slice(); b[j] += 1e-3;
        const rj = miss(b, x, y);
        for (let i = 0; i < 3; i++) J[i][j] = (rj[i] - r[i]) / 1e-3;
      }
      const det = function (m) {
        return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
               m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
      };
      const D = det(J);
      if (Math.abs(D) < 1e-9) break;
      for (let j = 0; j < 3; j++) {
        const Mj = J.map(function (row, i) { const c = row.slice(); c[j] = -r[i]; return c; });
        const step = Math.max(-0.25, Math.min(0.25, det(Mj) / D));
        q[j] = Math.max(LIMIT[j][0], Math.min(LIMIT[j][1], q[j] + step));
      }
    }
    setArm(q);
  }

  // ---------- the job ----------
  // Positions are in metres; x is measured from the arm's base, to its left.
  const HOVER = 0.24, GRAB = SIZE / 2, OPEN = 0.04, SHUT = SIZE / 2;
  const HOME = { x: 0.40, y: 0.46 };
  const SPOTS = [0.47, 0.555, 0.64];   // where the red, green and blue cubes start
  const STACK = 0.38;                  // where the stack is built
  const levelY = function (level) { return GRAB + level * SIZE; };

  // The timeline: a list of steps, each { t seconds, x, y, g finger opening }.
  // `carry` names the cube riding in the gripper during a step; `drop` records
  // where a cube has been left once the step is over.
  const STEPS = [];
  function move(c, fromX, fromLevel, toX, toLevel) {
    const a = levelY(fromLevel), b = levelY(toLevel);
    STEPS.push(
      { t: 0.8, x: fromX, y: HOVER, g: OPEN }, { t: 0.6, x: fromX, y: a, g: OPEN }, { t: 0.35, x: fromX, y: a, g: SHUT },
      { t: 0.6, x: fromX, y: HOVER, g: SHUT, carry: c }, { t: 0.9, x: toX, y: HOVER, g: SHUT, carry: c },
      { t: 0.6, x: toX, y: b, g: SHUT, carry: c, drop: { c: c, x: toX, level: toLevel } },
      { t: 0.35, x: toX, y: b, g: OPEN }, { t: 0.6, x: toX, y: HOVER, g: OPEN }
    );
  }
  function pause() {
    STEPS.push({ t: 0.9, x: HOME.x, y: HOME.y, g: OPEN }, { t: 1.6, x: HOME.x, y: HOME.y, g: OPEN });
  }
  for (let c = 0; c < 3; c++) move(c, SPOTS[c], 0, STACK, c);      // stack: red, green, blue
  pause();
  for (let c = 2; c >= 0; c--) move(c, STACK, c, SPOTS[c], 0);     // unstack: blue, green, red
  pause();
  const LOOP = STEPS.reduce(function (sum, s) { return sum + s.t; }, 0);

  let baseX = 0;                     // where the base stands, from the canvas size
  function measure() {
    const s = stage.size();
    baseX = (s.w / 2 - 64) * s.mPerPx;
  }
  measure();
  new ResizeObserver(function () { measure(); stage.schedule(); }).observe(host);

  stage.run(function (t) {
    let x = stage.reduceMotion ? LOOP - 0.01 : t % LOOP;
    // Find the current step and how far through it we are, noting where each
    // cube has been left along the way.
    const rest = SPOTS.map(function (spot) { return { x: spot, level: 0 }; });
    let prev = STEPS[STEPS.length - 1], step = STEPS[0], k = 1;
    for (let i = 0; i < STEPS.length; i++) {
      step = STEPS[i];
      if (x < step.t) { k = smooth(x / step.t); break; }
      x -= step.t; prev = step;
      if (step.drop) rest[step.drop.c] = step.drop;
    }
    const tx = mix(prev.x, step.x, k), ty = mix(prev.y, step.y, k), grip = mix(prev.g, step.g, k);

    arm.position.x = baseX;
    stage.shadow.position.x = baseX;
    setJoint('joint1', 0); setJoint('joint3', 0); setJoint('joint5', 0); setJoint('joint7', Math.PI * 0.75);   // fingers open left-right, in view
    setJoint('finger_joint1', grip); setJoint('finger_joint2', grip);
    reach(baseX - tx, ty);

    // A cube rides with the fingertips while carried, and otherwise sits where it was left.
    tip.getWorldPosition(p);
    cubes.forEach(function (cube, c) {
      if (step.carry === c) cube.position.set(p.x, Math.max(GRAB, p.y), 0);
      else cube.position.set(baseX - rest[c].x, levelY(rest[c].level), 0);
    });
  });
}
