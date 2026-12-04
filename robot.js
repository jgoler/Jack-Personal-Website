// Greeter robot: a humanoid that stands up and waves when you land on the page,
// then moonwalks across the gap beside it and back.
//
// The model (models/g1.glb) is the Unitree G1 from MuJoCo Menagerie, decimated
// and packed into one file with a node per robot link; see
// models/LICENSE-unitree-g1.txt. There is no baked animation: each frame this
// script sets the robot's joint angles directly, the way a controller would.

import { THREE, createStage, smooth, mix } from './stage.js';

const host = document.getElementById('bot');
if (host) init().catch(function (err) { console.warn('Greeter robot unavailable:', err); });

async function init() {
  // The frame is VIEW_H metres tall with the floor at its bottom edge.
  const VIEW_H = 1.72;
  const stage = await createStage(host, { viewH: VIEW_H, model: 'models/g1.glb', shadow: [0.75, 0.42], debug: 'g1t' });
  const { setJoint, shadow, clock, reduceMotion } = stage;

  // The model faces +X; turn it to face the camera.
  const robot = new THREE.Group();
  const facing = new THREE.Group();
  facing.rotation.y = -Math.PI / 2;
  facing.add(stage.model);
  robot.add(facing);
  stage.scene.add(robot);

  // Two finishes, picked to stand out against the page: brushed aluminium with
  // near-black joints on the light theme, pale silver with mid-grey joints on
  // the dark one (near-black parts would vanish into a dark page).
  stage.onTheme(function (dark) {
    for (const m of stage.materials.metal) {
      m.color.set(dark ? 0xcdd2d9 : 0x8f949c); m.metalness = dark ? 0.5 : 0.7; m.roughness = 0.42;
    }
    for (const m of stage.materials.black) {
      m.color.set(dark ? 0x6f7682 : 0x17181b); m.metalness = 0.25; m.roughness = 0.5;
    }
  });

  // Feet, with a marker at each toe: the points that touch the floor.
  // (Foot frame: x forward, y up; the sole is 3cm under the ankle joint.)
  const feet = {};
  for (const side of ['left', 'right']) {
    const ankle = stage.model.getObjectByName(side + '_ankle_roll_link');
    const toe = new THREE.Object3D();
    toe.position.set(0.12, -0.03, 0);
    ankle.add(toe);
    feet[side] = { ankle: ankle, toe: toe };
  }
  const SOLE = 0.03;
  const pelvis = stage.model.getObjectByName('pelvis');
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3(), vD = new THREE.Vector3(), vE = new THREE.Vector3();

  // ---------- poses (radians, G1 joint names without the _joint suffix) ----------
  const STAND = {
    left_hip_pitch: -0.14, left_knee: 0.30, left_ankle_pitch: -0.16,
    right_hip_pitch: -0.14, right_knee: 0.30, right_ankle_pitch: -0.16,
    left_hip_roll: 0.03, left_ankle_roll: -0.03, right_hip_roll: -0.03, right_ankle_roll: 0.03,
    left_shoulder_pitch: 0.22, left_shoulder_roll: 0.20, left_elbow: 0.75,
    right_shoulder_pitch: 0.22, right_shoulder_roll: -0.20, right_elbow: 0.75
  };
  // Powered-down slump the robot starts from.
  const SLUMP = {
    left_hip_pitch: -0.62, left_knee: 1.08, left_ankle_pitch: -0.46,
    right_hip_pitch: -0.62, right_knee: 1.08, right_ankle_pitch: -0.46,
    waist_pitch: 0.34,
    left_shoulder_pitch: 0.32, left_shoulder_roll: 0.10, left_elbow: 1.05,
    right_shoulder_pitch: 0.32, right_shoulder_roll: -0.10, right_elbow: 1.05
  };
  // Right arm up to wave; the left side and waist shift a little in sympathy.
  const WAVE = {
    // Upper arm out to the side, twisted so the forearm points up, palm forward.
    right_shoulder_pitch: 0.0, right_shoulder_roll: -1.25, right_shoulder_yaw: -1.57,
    right_elbow: 0.22, right_wrist_roll: 0.0,
    waist_roll: -0.05, waist_yaw: 0.10, left_shoulder_roll: 0.26
  };
  const NAMES = Object.keys(Object.assign({}, STAND, SLUMP, WAVE, {
    waist_yaw: 0, waist_roll: 0, waist_pitch: 0, right_shoulder_yaw: 0, right_wrist_pitch: 0
  }));

  // ---------- stage ----------
  // The robot's home spot is under the photo; the rest of the canvas, to the
  // left, is its dance floor. Both are worked out from the canvas size.
  const narrow = window.matchMedia('(max-width: 640px)');
  let homeX = 0, floor = 0;         // metres: home position, and room to its left
  function measureStage() {
    const { w, h, mPerPx } = stage.size();
    if (!w || !h) return;
    const homeFromRight = narrow.matches ? w / 2 : 110;
    homeX = (w / 2 - homeFromRight) * mPerPx;
    floor = Math.max(0, Math.min(1.24, (w - homeFromRight - 45) * mPerPx));
  }
  measureStage();

  // ---------- timeline ----------
  const WAKE = 1.5;                 // seconds to stand up from the slump
  const WAVE_LEN = 3.4;             // one full wave, raise to lower
  let waveStart = WAKE + 0.25;      // first wave follows the stand-up
  let danceStart = waveStart + WAVE_LEN + 0.1;   // ...and the moonwalk follows the wave
  let look = 0, lookTarget = 0;     // waist turn toward the cursor

  // ---------- the moonwalk ----------
  // After the wave: turn side-on, moonwalk backwards across the floor, spin,
  // moonwalk back, and turn to face front again.
  //
  // In each step one foot stays put on its toe, heel up, while the other slides
  // back flat. The hips travel backwards at a steady speed the whole time — no
  // pause between steps — and each leg is then solved to keep its toe exactly
  // where it belongs on the floor.
  const TURN = 0.8, STEP = 0.6, STEPS = 6, SPIN = 1.5;
  const GLIDE = STEP * STEPS;
  const DANCE_LEN = TURN + GLIDE + SPIN + GLIDE + TURN;
  const KNEE = 0.10;                // near-straight knee at full stride
  const HEEL = 0.55;                // how far the planted foot's heel lifts
  const TOGETHER = { hip: -0.08, knee: 0.20, pitch: 0 };
  let reach = 0.2;                  // hip swing per step, fitted to the floor below
  // Measured from the model at full stride, facing +x with the hips at x = 0:
  let toeBack = 0, ankleMid = 0;    // x of the back toe, and of the point between the ankles
  let stride = 0, hipH = 0;         // toe-to-toe distance, and the height the hips ride at
  let travel = 0;                   // how far the whole glide carries it

  // Stance at the boundary between steps: right leg back, left leg forward, feet flat.
  function splitStance() {
    return { right: { hip: reach, knee: KNEE, pitch: 0 }, left: { hip: -reach, knee: KNEE, pitch: 0 } };
  }
  function setLeg(side, leg) {
    setJoint(side + '_hip_pitch_joint', leg.hip);
    setJoint(side + '_knee_joint', leg.knee);
    setJoint(side + '_ankle_pitch_joint', leg.pitch - leg.hip - leg.knee);   // keeps the foot at `pitch`
    setJoint(side + '_hip_roll_joint', 0);
    setJoint(side + '_ankle_roll_joint', 0);
  }
  // Fit the step size to the floor, then measure the stance it gives.
  function planDance() {
    measureStage();
    const measure = function () {
      const s = splitStance();
      setLeg('left', s.left); setLeg('right', s.right);
      robot.rotation.y = Math.PI / 2;
      robot.position.set(0, 0, 0);
      robot.updateMatrixWorld(true);
      const back = feet.right.toe.getWorldPosition(vA), front = feet.left.toe.getWorldPosition(vB);
      toeBack = back.x; stride = front.x - back.x; hipH = -back.y;
      ankleMid = (feet.right.ankle.getWorldPosition(vC).x + feet.left.ankle.getWorldPosition(vD).x) / 2;
    };
    reach = 0.2;
    measure();
    reach = Math.asin(Math.min(Math.sin(0.3), Math.sin(0.2) * floor / (STEPS * stride)));
    measure();
    travel = STEPS * stride;
  }
  planDance();

  // Where the routine is at `td` seconds in:
  //   w      how strongly it overrides the idle pose
  //   yaw    which way the robot faces
  //   legs   leg angles (during a glide, a starting guess for the solver)
  //   glide  during a moonwalk: where the hips and each toe should be
  //   baseX  otherwise, where the point between its ankles should be
  function dance(td) {
    const idle = { w: 0, yaw: 0, baseX: homeX, glide: null };
    if (reduceMotion || !(td > 0 && td < DANCE_LEN) || floor < 0.3) return idle;
    const far = homeX - travel;                  // the far end of the floor
    const d = { w: 1, yaw: 0, baseX: homeX, glide: null, legs: splitStance(), tuck: 0 };
    const SIDE = Math.PI / 2;                    // facing right, back to the floor
    let x = td;
    if (x < TURN) {                              // turn side-on
      const k = smooth(x / TURN);
      d.w = k; d.yaw = k * SIDE;
      return d;
    }
    if ((x -= TURN) < GLIDE) {                   // glide out
      d.yaw = SIDE; glide(d, x, homeX, 1);
      return d;
    }
    if ((x -= GLIDE) < SPIN) {                   // spin one and a half turns, feet together
      const k = x / SPIN;
      d.yaw = SIDE + 3 * Math.PI * smooth(k); d.baseX = far; d.tuck = Math.sin(Math.PI * k);
      for (const side of ['left', 'right']) for (const f of ['hip', 'knee', 'pitch'])
        d.legs[side][f] = mix(d.legs[side][f], TOGETHER[f], d.tuck);
      return d;
    }
    if ((x -= SPIN) < GLIDE) {                   // glide home
      d.yaw = -SIDE; glide(d, x, far, -1);
      return d;
    }
    const k = smooth((x - GLIDE) / TURN);        // face front again
    d.w = 1 - k; d.yaw = -SIDE * (1 - k);
    return d;
  }
  // One glide of STEPS steps, starting with the ankles centred on fromX and
  // facing `f` (+1 right, -1 left); it travels the other way.
  function glide(d, x, fromX, f) {
    const s = x / GLIDE, at = STEPS * mix(s, smooth(s), 0.25);   // eases in and out a little overall
    const n = Math.min(STEPS - 1, Math.floor(at)), raw = at - n;
    const planted = n % 2 === 0 ? 'right' : 'left', sliding = n % 2 === 0 ? 'left' : 'right';
    const slide = mix(raw, smooth(raw), 0.6);                    // the sliding foot settles at each end
    const lift = HEEL * smooth(raw / 0.3) * smooth((1 - raw) / 0.3);
    d.legs[planted] = { hip: mix(reach, -reach, raw), knee: KNEE + 0.6 * lift, pitch: lift };
    d.legs[sliding] = { hip: mix(-reach, reach, slide), knee: KNEE, pitch: 0 };
    const start = fromX - f * ankleMid;                          // hips at the start of the glide
    const toe = start + f * toeBack - f * stride * n;            // the planted toe
    d.glide = { hips: start - f * stride * at, toes: {} };
    d.glide.toes[planted] = toe;
    d.glide.toes[sliding] = toe + f * stride * (1 - 2 * slide);  // from a stride ahead to a stride behind
  }
  // Bend one leg at hip and knee so that its toe lands on the floor at toeX
  // (Newton's method on the two angles; the ankle keeps the foot at its pitch).
  function solveLeg(side, leg, toeX) {
    const toe = feet[side].toe, H = 1e-3;
    const miss = function (hip, knee) {
      leg.hip = hip; leg.knee = knee;
      setLeg(side, leg);
      robot.updateMatrixWorld(true);
      toe.getWorldPosition(vE);
      return [vE.x - toeX, vE.y];
    };
    const clamp = THREE.MathUtils.clamp;
    let hip = leg.hip, knee = Math.max(leg.knee, 0.3);
    for (let i = 0; i < 10; i++) {
      const r = miss(hip, knee);
      if (Math.abs(r[0]) + Math.abs(r[1]) < 1e-5) break;
      const a = miss(hip + H, knee), b = miss(hip, knee + H);
      const j00 = (a[0] - r[0]) / H, j10 = (a[1] - r[1]) / H, j01 = (b[0] - r[0]) / H, j11 = (b[1] - r[1]) / H;
      const det = j00 * j11 - j01 * j10;
      if (Math.abs(det) < 1e-9) break;
      hip += clamp(-(j11 * r[0] - j01 * r[1]) / det, -0.3, 0.3);
      knee = clamp(knee + clamp(-(j00 * r[1] - j10 * r[0]) / det, -0.3, 0.3), 0.02, 2.0);
    }
    miss(hip, knee);
  }

  function pose(t, d) {
    const up = reduceMotion ? 1 : smooth(t / WAKE);
    const wt = t - waveStart;
    const waving = wt > 0 && wt < WAVE_LEN;
    // Raise over 0.55s, hold, lower over 0.7s.
    const w = waving ? smooth(wt / 0.55) * smooth((WAVE_LEN - wt) / 0.7) : 0;
    const q = {};
    for (const n of NAMES) {
      const base = mix(SLUMP[n] || 0, STAND[n] || 0, up);
      q[n] = mix(base, n in WAVE ? WAVE[n] : base, w);
    }
    // The wave itself: the forearm swings side to side from the elbow, and the
    // hand lags a little behind it.
    const swing = Math.sin((wt - 0.4) * 9.5) * smooth((wt - 0.4) / 0.3);
    q.right_elbow += w * 0.40 * swing;
    q.right_wrist_pitch += w * 0.18 * Math.sin((wt - 0.4) * 9.5 - 0.9);

    if (!reduceMotion) {
      // Idle life: breathing and a slow shift of weight from foot to foot.
      const calm = 1 - d.w;
      const breath = Math.sin(t * 1.7) * up;
      q.waist_pitch += 0.012 * breath;
      q.left_shoulder_pitch += 0.02 * breath;
      q.right_shoulder_pitch += 0.02 * breath * (1 - w);
      q.left_elbow += 0.02 * breath;
      const sway = Math.sin(t * 0.6) * 0.035 * up * calm;
      q.left_hip_roll += sway; q.right_hip_roll += sway;
      q.left_ankle_roll -= sway; q.right_ankle_roll -= sway;
      q.waist_roll -= sway * 0.5;
      look += (lookTarget - look) * 0.06;
      q.waist_yaw += look * up * calm;
    }

    if (d.w > 0) {
      // Dancing: lean in a touch, arms swinging against the legs, and tucked
      // to the chest for the spin.
      const armSwing = 0.3 * d.legs.left.hip / reach;
      const upper = {
        waist_pitch: 0.10, waist_roll: 0, waist_yaw: 0,
        left_shoulder_pitch: mix(0.1 - armSwing, -0.35, d.tuck),
        right_shoulder_pitch: mix(0.1 + armSwing, -0.35, d.tuck),
        left_shoulder_roll: mix(0.25, 0.12, d.tuck), right_shoulder_roll: mix(-0.25, -0.12, d.tuck),
        left_elbow: mix(0.5, 0.05, d.tuck), right_elbow: mix(0.5, 0.05, d.tuck),
        right_shoulder_yaw: 0, right_wrist_pitch: 0
      };
      for (const n in upper) q[n] = mix(q[n], upper[n], d.w);
      for (const side of ['left', 'right']) {
        const leg = d.legs[side];
        q[side + '_hip_pitch'] = mix(q[side + '_hip_pitch'], leg.hip, d.w);
        q[side + '_knee'] = mix(q[side + '_knee'], leg.knee, d.w);
        q[side + '_ankle_pitch'] = mix(q[side + '_ankle_pitch'], leg.pitch - leg.hip - leg.knee, d.w);
        q[side + '_hip_roll'] = mix(q[side + '_hip_roll'], 0, d.w);
        q[side + '_ankle_roll'] = mix(q[side + '_ankle_roll'], 0, d.w);
      }
    }
    return q;
  }

  function apply(q, d) {
    for (const n in q) setJoint(n + '_joint', q[n]);
    robot.rotation.y = d.yaw;

    if (d.glide) {
      // Moonwalking: the hips go where the glide says, and the legs follow.
      robot.position.set(d.glide.hips, hipH, 0);
      solveLeg('left', d.legs.left, d.glide.toes.left);
      solveLeg('right', d.legs.right, d.glide.toes.right);
      robot.updateMatrixWorld(true);
      robot.position.z = -(feet.left.ankle.getWorldPosition(vA).z + feet.right.ankle.getWorldPosition(vB).z) / 2;
      shadow.position.x = pelvis.getWorldPosition(vE).x;
      return;
    }

    // Otherwise stand it on the floor: lower it until the lowest toe or heel
    // touches, with the point between its ankles at baseX.
    robot.position.set(0, 0, 0);
    robot.updateMatrixWorld(true);
    const aL = feet.left.ankle.getWorldPosition(vA), aR = feet.right.ankle.getWorldPosition(vB);
    const tL = feet.left.toe.getWorldPosition(vC), tR = feet.right.toe.getWorldPosition(vD);
    const lowest = Math.min(aL.y - SOLE, aR.y - SOLE, tL.y, tR.y);
    const x = d.baseX - (aL.x + aR.x) / 2;
    shadow.position.x = x + pelvis.getWorldPosition(vE).x;
    robot.position.set(x, -lowest, -(aL.z + aR.z) / 2);
  }

  // ---------- run ----------
  stage.run(function (t) {
    const d = dance(t - danceStart);
    apply(pose(t, d), d);
  });
  new ResizeObserver(measureStage).observe(host);

  if (reduceMotion) return;

  // Hover: wave. Click: wave, then moonwalk. Ignored while it is already busy.
  const hit = host.querySelector('.bot__hit') || host;
  function busy(t) {
    return t < WAKE || (t > waveStart - 0.3 && t < waveStart + WAVE_LEN) ||
           (t > danceStart - 0.3 && t < danceStart + DANCE_LEN);
  }
  hit.addEventListener('pointerenter', function () {
    const t = clock.getElapsedTime();
    if (!busy(t)) waveStart = t;
  });
  hit.addEventListener('click', function () {
    const t = clock.getElapsedTime();
    if (busy(t) && t > waveStart + 0.6) return;   // a click right after hovering still counts
    if (!busy(t)) waveStart = t;
    planDance();
    danceStart = waveStart + WAVE_LEN + 0.1;
  });

  // Turn the waist a little toward the cursor.
  window.addEventListener('pointermove', function (e) {
    const r = host.getBoundingClientRect();
    const dx = (e.clientX - (r.left + r.width / 2)) / window.innerWidth;
    lookTarget = THREE.MathUtils.clamp(dx * 1.1, -0.38, 0.38);
  }, { passive: true });
}
