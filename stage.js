// Shared 3D plumbing for the page's robots (robot.js, dog.js, arm.js).
//
// Each robot draws into its own transparent canvas. A stage gives it a
// renderer, studio lighting, a camera framed in metres with the floor along
// the bottom edge, its model with posable joints, and a draw loop that only
// runs while the robot is on screen.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export { THREE };

export const smooth = function (x) { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
export const mix = function (a, b, k) { return a + (b - a) * k; };

// options: viewH   — height of the visible frame in metres
//          model   — path of the .glb to load
//          shadow  — [width, depth] in metres of the soft shadow under the robot
//          lookAt  — height the camera aims at, as a fraction of viewH (default: middle)
export async function createStage(host, options) {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const params = new URLSearchParams(location.search);

  // ---------- renderer, camera, lights ----------
  // Add e.g. ?g1t=3.2 to the page address to freeze a robot's animation at that
  // second (the name is the stage's `debug` option) — handy when tuning a pose.
  const frozen = options.debug && params.has(options.debug) ? parseFloat(params.get(options.debug)) : null;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  // A neutral studio environment: this is what the metal parts reflect.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const key = new THREE.DirectionalLight(0xffffff, 1.3);
  key.position.set(1.5, 3, 2.5);
  scene.add(key);
  // Cool rim light from behind so dark parts separate from a dark page.
  const rim = new THREE.DirectionalLight(0x9fc4ff, 1.6);
  rim.position.set(-2, 2.2, -2.5);
  scene.add(rim);

  const viewH = options.viewH, FOV = 22;
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 40);
  const camDist = viewH / 2 / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
  const aim = viewH * (options.lookAt === undefined ? 0.5 : options.lookAt);
  camera.position.set(0, aim + viewH * 0.145, camDist);
  camera.lookAt(0, aim - viewH * 0.012, 0);

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  // Canvas size, and how many metres one CSS pixel covers at the robot's depth.
  function size() {
    const w = host.clientWidth, h = host.clientHeight;
    return { w: w, h: h, mPerPx: h ? viewH / h : 0 };
  }

  // ---------- model ----------
  const draco = new DRACOLoader();
  draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  const model = (await loader.loadAsync(options.model)).scene;
  draco.dispose();

  // Every link node carries its joint name and axis (in the model's Z-up frame).
  const joints = {};
  model.traverse(function (node) {
    const d = node.userData;
    if (!d || !d.joint || !d.axis) return;
    joints[d.joint] = {
      node: node,
      rest: node.quaternion.clone(),
      home: node.position.clone(),
      slide: !!d.slide,
      // Z-up (x, y, z) -> three's Y-up (x, z, -y)
      axis: new THREE.Vector3(d.axis[0], d.axis[2], -d.axis[1]).normalize()
    };
  });
  const turn = new THREE.Quaternion();
  function setJoint(name, angle) {
    const j = joints[name];
    if (!j) return;
    if (j.slide) {     // a sliding joint: `angle` is a distance in metres along its axis
      j.node.position.copy(j.axis).applyQuaternion(j.rest).multiplyScalar(angle).add(j.home);
    } else {
      j.node.quaternion.copy(j.rest).multiply(turn.setFromAxisAngle(j.axis, angle));
    }
  }
  // The model's materials, grouped by name, for theme-dependent finishes.
  const materials = {};
  model.traverse(function (node) {
    if (!node.isMesh) return;
    (materials[node.material.name] = materials[node.material.name] || []).push(node.material);
  });

  // ---------- soft shadow on the floor ----------
  const blob = document.createElement('canvas');
  blob.width = blob.height = 128;
  const g = blob.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,.42)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(options.shadow[0], options.shadow[1]),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(blob), transparent: true, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.002;
  scene.add(shadow);

  // ---------- theme ----------
  function isDark() {
    const set = document.documentElement.getAttribute('data-theme');
    return set ? set === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  // Calls fn(dark) now and again whenever the theme toggle flips.
  function onTheme(fn) {
    const go = function () {
      const dark = isDark();
      scene.environmentIntensity = dark ? 1.0 : 0.7;
      key.intensity = dark ? 1.7 : 1.3;
      rim.intensity = dark ? 2.6 : 1.6;
      shadow.material.opacity = dark ? 0.6 : 1;
      fn(dark);
      schedule();
    };
    go();
    new MutationObserver(go).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  // ---------- draw loop ----------
  const clock = new THREE.Clock();
  let draw = null, visible = true, queued = false;

  function frame() {
    queued = false;
    if (!draw) return;
    draw(frozen !== null ? frozen : clock.getElapsedTime());
    renderer.render(scene, camera);
    if (frozen === null && !reduceMotion && visible && !document.hidden) schedule();
  }
  function schedule() {
    if (queued || !draw) return;
    queued = true;
    requestAnimationFrame(frame);
  }
  // Start drawing: fn(t) poses the robot for time t (seconds since it loaded).
  function run(fn) {
    draw = fn;
    frame();
    host.classList.add('is-ready');
    new ResizeObserver(function () { resize(); schedule(); }).observe(host);
    // Stop drawing while the robot is scrolled off screen or the tab is hidden.
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible) schedule();
    }).observe(host);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) schedule(); });
  }

  return {
    scene: scene, camera: camera, model: model, shadow: shadow, materials: materials,
    setJoint: setJoint, size: size, onTheme: onTheme, run: run, schedule: schedule,
    clock: clock, reduceMotion: reduceMotion, viewH: viewH
  };
}
