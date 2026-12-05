// Neon's own viewer for a 3D model shown as a mockup (/mockups/<name>.glb; core/server/routes/media.mjs makes the page). It runs with the
// user's sign-in, so it takes nothing from a model but the model: whatever a file asks to load from somewhere else is turned into nothing.
// Drag turns it, the wheel or a pinch zooms, and a model with animations gets controls for them.
import * as THREE from '/vendor/three.module.js';
import { GLTFLoader } from '/vendor/GLTFLoader.js';
import { OrbitControls } from '/vendor/OrbitControls.js';
import { RoomEnvironment } from '/vendor/RoomEnvironment.js';

const $ = (id) => document.getElementById(id);
const name = location.pathname.split('/').pop();
const canvas = $('view'), stage = canvas.parentElement;
const say = (text) => { $('note').textContent = text; $('note').hidden = !text; };

async function read() {
  const r = await fetch(`/mockups/${name}`, { headers: { accept: 'model/gltf-binary' }, cache: 'no-store' });
  if (r.status === 401) throw new Error('Sign in to Neon again, then reload.');
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? (r.status === 404 ? 'The file is gone.' : `Neon answered ${r.status}.`));
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((u) => (/^(blob|data):/i.test(u) ? u : 'data:,'));
  return new GLTFLoader(manager).parseAsync(await r.arrayBuffer(), '');
}

async function show() {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true }); } catch { return say('This browser can’t draw 3D (WebGL is off or not supported).'); }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x15171c);
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture; // without surroundings, metal draws black
  const key = new THREE.DirectionalLight(0xffffff, 1.2); key.position.set(2, 4, 3); scene.add(key);
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000);
  const controls = new OrbitControls(camera, canvas); controls.enableDamping = true; controls.screenSpacePanning = true;

  const { scene: model, animations: clips } = await read();
  scene.add(model);
  const skinned = []; model.traverse((o) => { if (o.isSkinnedMesh) { o.frustumCulled = false; skinned.push(o); } }); // an animation can carry it outside the box it started in

  // ---- Animations
  const mixer = clips.length ? new THREE.AnimationMixer(model) : null;
  let action = null, ended = false;
  const pause = (on) => { if (action) action.paused = on; $('play').textContent = on ? 'Play' : 'Pause'; };
  const looping = () => action.setLoop($('loop').checked ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
  const restart = () => { ended = false; action.reset(); looping(); action.play(); pause(false); };
  const choose = (i) => { mixer.stopAllAction(); action = mixer.clipAction(clips[i]); action.clampWhenFinished = true; restart(); mixer.update(0); };
  if (mixer) {
    $('clip').replaceChildren(...clips.map((c, i) => new Option(c.name || `animation ${i + 1}`, String(i))));
    const idle = Math.max(clips.findIndex((c) => /idle/i.test(c.name)), 0); $('clip').value = String(idle); choose(idle);
    mixer.addEventListener('finished', () => { ended = true; pause(true); });
    $('clip').addEventListener('change', () => choose(Number($('clip').value)));
    $('play').addEventListener('click', () => { if (ended) restart(); else pause(!action.paused); });
    $('restart').addEventListener('click', restart);
    $('loop').addEventListener('change', () => { if (ended) restart(); else looping(); });
    $('speed').addEventListener('input', () => { mixer.timeScale = Number($('speed').value); $('speedval').textContent = `${mixer.timeScale.toFixed(1)}×`; });
    for (const id of ['anim', 'speedbox', 'loopbox']) $(id).hidden = false;
  }

  // ---- Framing: the whole model, from the front (glTF's +Z)
  const frame = () => {
    model.updateMatrixWorld(true);
    for (const o of skinned) o.computeBoundingBox(); // as it is posed now
    const box = new THREE.Box3().setFromObject(model);
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1));
    const size = box.getSize(new THREE.Vector3()), middle = box.getCenter(new THREE.Vector3());
    const up = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2), across = up * camera.aspect;
    const far = (Math.max(size.y / 2 / up, Math.max(size.x, size.z) / 2 / across) + size.z / 2) * 1.25 || 3;
    camera.near = far / 100; camera.far = far * 100; camera.updateProjectionMatrix();
    camera.position.set(middle.x, middle.y + far * 0.1, middle.z + far);
    controls.target.copy(middle); controls.update();
  };
  let framed = false;
  const fit = () => { // a pane that is hidden has no size; the first framing waits for one
    const w = stage.clientWidth, h = stage.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (!framed) { framed = true; frame(); }
  };
  $('bar').hidden = false; $('frame').addEventListener('click', frame);
  new ResizeObserver(fit).observe(stage); fit();

  let last = null;
  renderer.setAnimationLoop((now) => {
    const passed = last === null ? 0 : Math.min((now - last) / 1000, 0.1); last = now;
    mixer?.update(passed); controls.update(); renderer.render(scene, camera);
  });
  say('');
  document.body.dataset.shown = name; // for the browser check
}

show().catch((e) => say(`Couldn’t show ${name}: ${e.message}`));
