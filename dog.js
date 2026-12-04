// Robot dog: a quadruped that patrols the divider above Publications — trots
// across, sits, turns round, trots back, takes a bow, and so on.
//
// The model (models/go2.glb) is the Unitree Go2 from MuJoCo Menagerie; see
// models/LICENSE-unitree-go2.txt. Nothing is pre-animated: every frame this
// script decides where the body and the four feet should be, then solves each
// leg's joint angles to reach its foot (inverse kinematics).
//
// The dog stays centred in a small canvas; the canvas itself slides along the
// divider. The legs are driven by distance travelled, not by time, so the feet
// stay planted however fast or slow the body is moving.

import { THREE, createStage, smooth, mix } from './stage.js';

const host = document.getElementById('dog');
if (host) init().catch(function (err) { console.warn('Robot dog unavailable:', err); });

async function init() {
  const stage = await createStage(host, { viewH: 0.66, model: 'models/go2.glb', shadow: [0.95, 0.3], debug: 'dogt' });
  const { setJoint } = stage;

  const dog = new THREE.Group();          // turns the whole dog round
  dog.add(stage.model);
  stage.scene.add(dog);
  const body = stage.model.getObjectByName('base');

  // The model name is embossed on both flanks; a thin plate over each hides it.
  const plates = [-1, 1].map(function (side) {
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.052, 0.004), new THREE.MeshStandardMaterial());
    plate.position.set(0.003, 0.036, side * 0.0955);
    body.add(plate);
    return plate.material;
  });

  // White shell and black frame on the light theme; on the dark one the black
  // parts lift to grey so the outline doesn't vanish.
  stage.onTheme(function (dark) {
    const paint = function (name, color, metalness, roughness) {
      for (const m of stage.materials[name] || []) { m.color.set(color); m.metalness = metalness; m.roughness = roughness; }
    };
    paint('white', dark ? 0xf1f3f6 : 0xd9dde3, 0.1, 0.45);
    paint('gray', dark ? 0xc2c8d2 : 0x8b93a1, 0.4, 0.45);
    for (const m of plates) { m.color.set(dark ? 0xc2c8d2 : 0x8b93a1); m.metalness = 0.4; m.roughness = 0.45; }
    paint('metal', dark ? 0xd5dae1 : 0xa4aab3, 0.7, 0.4);
    paint('black', dark ? 0x5d6470 : 0x1b1d21, 0.2, 0.55);
  });

  // ---------- the dog's proportions (metres) ----------
  const L = 0.213;                  // thigh and shin are the same length
  const FOOT = 0.022;               // foot radius
  const HIP_X = 0.1934;             // hips sit this far ahead of / behind the body centre
  const STAND = 0.29;               // body height when standing
  const LEGS = [
    { name: 'FL', hx: HIP_X, phase: 0 }, { name: 'RR', hx: -HIP_X, phase: 0 },
    { name: 'FR', hx: HIP_X, phase: 0.5 }, { name: 'RL', hx: -HIP_X, phase: 0.5 }
  ];

  // Put the body at height bz, shifted bx, pitched by `pitch` (positive = nose
  // down), and bend each leg so its foot reaches (x, z) on the ground plane.
  function place(bx, bz, pitch, feet) {
    body.position.set(bx, bz, 0);
    body.rotation.set(0, 0, -pitch);
    const c = Math.cos(pitch), s = Math.sin(pitch);
    LEGS.forEach(function (leg, i) {
      // foot relative to the hip, first in the world, then in the body's frame
      const wx = feet[i].x - (bx + leg.hx * c), wz = feet[i].z + FOOT - (bz - leg.hx * s);
      const x = wx * c - wz * s, z = wx * s + wz * c;
      const d = Math.min(2 * L - 0.006, Math.max(0.09, Math.hypot(x, z)));
      const bend = Math.PI - Math.acos((2 * L * L - d * d) / (2 * L * L));   // knee deflection
      setJoint(leg.name + '_hip_joint', 0);
      setJoint(leg.name + '_thigh_joint', Math.atan2(-x, -z) + bend / 2);
      setJoint(leg.name + '_calf_joint', -bend);
    });
  }

  // ---------- gait ----------
  // Trot: diagonal pairs move together. `dist` is how far the dog has travelled;
  // one full leg cycle covers 2 * STRIDE of it. `amount` fades the gait in and out.
  const STRIDE = 0.16, LIFT = 0.05;
  function trotFeet(dist, amount, reach) {
    return LEGS.map(function (leg) {
      const p = (((dist / (2 * STRIDE) + leg.phase) % 1) + 1) % 1;
      let x, z = 0;
      if (p < 0.5) {                               // on the ground, sweeping back
        x = STRIDE / 2 - STRIDE * (p / 0.5);
      } else {                                     // in the air, swinging forward
        const u = (p - 0.5) / 0.5;
        x = -STRIDE / 2 + STRIDE * smooth(u);
        z = LIFT * Math.sin(Math.PI * u);
      }
      return { x: leg.hx + x * amount * reach, z: z * amount };
    });
  }

  // ---------- the patrol ----------
  const SPEED = 0.62;               // metres per second at a trot
  const SIT = 5.0, BOW = 4.2, TURN = 1.5;
  let track = 0;                    // metres of divider the dog can cover
  function measureTrack() {
    const span = host.parentNode.clientWidth - host.clientWidth;
    // whole number of leg cycles, so the dog always arrives with its feet square
    track = Math.max(0, Math.floor(span * stage.size().mPerPx / (2 * STRIDE)) * 2 * STRIDE);
  }
  measureTrack();
  new ResizeObserver(function () { measureTrack(); stage.schedule(); }).observe(host.parentNode);

  // Up into a pose and back down again over a pause of `len` seconds.
  const hold = function (x, len) { return smooth(x / 0.7) * smooth((len - x) / 0.7); };

  stage.run(function (t) {
    const go = track / SPEED + 0.8;
    const loop = go + SIT + TURN + go + BOW + TURN;
    let x = stage.reduceMotion ? go + 0.01 : t % loop;

    let pos = 0, yaw = 0, dist = 0, amount = 0, reach = 1;
    let bx = 0, bz = STAND, pitch = 0;
    const breath = Math.sin(t * 2.2) * 0.003;

    const trot = function (k, from, to) {          // k: 0..1 through a crossing
      const e = smooth(k);
      pos = mix(from, to, e);
      dist = track * e;
      amount = Math.min(1, track * Math.min(e, 1 - e) / 0.12);   // ease the gait in and out
      bz = STAND + 0.006 * amount * Math.sin(dist / STRIDE * Math.PI * 2);
    };
    const turn = function (k, from, to) {          // stepping round on the spot
      yaw = mix(from, to, smooth(k));
      dist = k * 1.6 * STRIDE * 2;
      amount = Math.sin(Math.PI * k);
      reach = 0.25;
    };

    if (x < go) {
      trot(x / go, 0, track);
    } else if ((x -= go) < SIT) {                  // sit: haunches down, chest up
      const k = hold(x, SIT);
      pos = track; bx = -0.03 * k; bz = mix(STAND, 0.238, k) + breath; pitch = -0.36 * k;
    } else if ((x -= SIT) < TURN) {
      pos = track; turn(x / TURN, 0, -Math.PI);
    } else if ((x -= TURN) < go) {
      yaw = -Math.PI; trot(x / go, track, 0);
    } else if ((x -= go) < BOW) {                  // play bow: chest down, tail end up
      const k = hold(x, BOW);
      yaw = -Math.PI; bx = 0.03 * k; bz = mix(STAND, 0.235, k) + breath; pitch = 0.42 * k;
    } else {
      turn((x - BOW) / TURN, -Math.PI, -2 * Math.PI);
    }

    place(bx, bz, pitch, trotFeet(dist, amount, reach));
    dog.rotation.y = yaw;
    host.style.transform = 'translateX(' + (pos / stage.size().mPerPx).toFixed(2) + 'px)';
  });
}
