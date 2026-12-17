import * as THREE from '/vendor/three.module.js';
import { GLTFLoader } from '/vendor/GLTFLoader.js';
import { createThinkingPlayer } from '/neon-thinking.js';
const status = document.querySelector('#status');
try {
  const gltf = await new GLTFLoader().loadAsync(new URLSearchParams(location.search).get('quality') === 'source' ? '/neon/Neon_Thinking_Runtime_v70.glb' : (new URLSearchParams(location.search).get('quality') === 'previous' ? '/neon/Neon_Thinking_Runtime_v71.glb' : '/neon/Neon_Thinking_Runtime_v72.glb'));
  const scene = new THREE.Scene(); scene.add(gltf.scene);
  scene.add(new THREE.HemisphereLight(0xcdeeff, 0x252035, 2));
  const key = new THREE.DirectionalLight(0xe5edff, 3); key.position.set(-1, 3, 3); scene.add(key);
  const rim = new THREE.DirectionalLight(0xb384ff, 2); rim.position.set(2, 2, -2); scene.add(rim);
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(600, 620); renderer.setPixelRatio(1); renderer.setClearColor(0x0b1021);
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.2;
  document.querySelector('#view').append(renderer.domElement);
  const camera = new THREE.PerspectiveCamera(34, 600/620, 0.01, 20);
  let face = false;
  function frameCamera() { camera.position.set(0, face ? 1.62 : 1.0, face ? 1.25 : 3.2); camera.lookAt(0, face ? 1.6 : 0.95, 0); }
  frameCamera();
  const mixer = new THREE.AnimationMixer(gltf.scene);
  const player = createThinkingPlayer({ mixer, clips: gltf.animations, loopOnce: THREE.LoopOnce, loopRepeat: THREE.LoopRepeat });
  let mode = 'random', paused = matchMedia('(prefers-reduced-motion: reduce)').matches, action;
  const pause = document.querySelector('#pause');
  function restart() {
    player.stop(); action?.stop(); mixer.stopAllAction();
    if (mode === 'random') player.start();
    else { action = mixer.clipAction(gltf.animations.find((clip) => clip.name === `thinking_${mode}`)); action.reset().setLoop(THREE.LoopRepeat, Infinity).setEffectiveWeight(1).play(); }
    mixer.update(0); render();
  }
  function render() { renderer.render(scene, camera); status.textContent = ({ search: 'Thinking…', aha: 'Aha!', doubt: 'Maybe not…' })[mode === 'random' ? player.state.kind : mode]; }
  function update(delta) { if (mode === 'random') player.update(delta); else mixer.update(delta); }
  pause.textContent = paused ? 'Play' : 'Pause';
  pause.onclick = () => { paused = !paused; pause.textContent = paused ? 'Play' : 'Pause'; };
  document.querySelector('#mode').onchange = (event) => { mode = event.target.value; restart(); };
  document.querySelector('#restart').onclick = restart;
  document.querySelector('#camera').onclick = (event) => { face = !face; frameCamera(); event.target.textContent = face ? 'Full view' : 'Face view'; render(); };
  restart(); let previous = performance.now();
  renderer.setAnimationLoop((now) => { const delta = Math.min((now-previous)/1000, 0.1); previous = now; if (!paused && !document.hidden) update(delta); render(); });
  window.neonThinkingReview = { gltf, mixer, player, renderer, setPaused(value) { paused = value; }, step(delta) { update(delta); render(); } };
} catch (error) { status.textContent = `Unable to load preview: ${error.message}`; console.error(error); }
