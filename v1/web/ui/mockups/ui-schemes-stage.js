// Shared interactive 3D Neon spatial stage for the UI Schemes Preview Gallery.
// Runs a single WebGLRenderer that reparents smoothly across scheme/page/device
// habitats so switching schemes never reloads the GLB or leaks WebGL contexts.

import * as THREE from 'three';
import { GLTFLoader } from '/vendor/loaders/GLTFLoader.js';
import { NeonAnimationTransitions, completeClipTracks, commonRigSpace, attachRuntimeEyes, PORTAL_ENTRANCE } from './neon-animation-transitions.js';

const MODELS = {
  ambientPortal: {
    url: '/neon/Neon_Ambient_Portal_Runtime.glb',
    label: 'Neon Portal & Idle',
    headNames: ['DEF-spine.006'],
    neckNames: ['DEF-spine.005'],
    hipsNames: ['DEF-spine', 'hips'],
  },
  v72: {
    url: '/neon/Neon_Thinking_Runtime_v72.glb',
    label: 'v72 Thinking',
    headNames: ['DEF-spine.006'],
    neckNames: ['DEF-spine.005'],
    hipsNames: ['DEF-spine', 'hips'],
  },
  mixamo65: {
    url: '/neon/Neon_Mixamo65.glb',
    label: 'Mixamo65 Actions',
    headNames: ['mixamorig:Head', 'headfront'],
    neckNames: ['mixamorig:Neck'],
    hipsNames: ['mixamorig:Hips'],
  },
};

// The bench's back panel reclines back by this X rotation; Neon's torso leans the same amount while seated on it.
const BENCH_RECLINE = -0.26;

// Camera framing presets for different spatial habitats (model normalized to height ~1.72, feet at y=0)
const FRAMINGS = {
  full:            { pos: [0, 1.05, 3.05], target: [0, 0.88, 0], fov: 32, plinth: true },
  hero:            { pos: [0.08, 1.08, 2.75], target: [0, 0.94, 0], fov: 32, plinth: true },
  threeQuarter:    { pos: [0.16, 1.24, 2.15], target: [0, 1.12, 0], fov: 31, plinth: true },
  bust:            { pos: [0.06, 1.48, 1.28], target: [0, 1.42, 0], fov: 30, plinth: false },
  vignette:        { pos: [0.12, 1.46, 1.38], target: [0, 1.40, 0], fov: 31, plinth: false },
  mobilePocket:    { pos: [0, 1.36, 1.65], target: [0, 1.26, 0], fov: 32, plinth: true },
  // Borderless mobile director framings (Neon actively guiding each screen)
  directorHero:    { pos: [0, 1.18, 2.48], target: [0, 1.02, 0], fov: 33, plinth: true },
  directorAmbient: { pos: [0, 1.08, 2.86], target: [0, 0.80, 0], fov: 34, plinth: true },
  directorStage:   { pos: [0.04, 1.44, 1.48], target: [0, 1.34, 0], fov: 30, plinth: false },
  directorCompact: { pos: [0.02, 1.54, 0.96], target: [0, 1.50, 0], fov: 28, plinth: false },
  directorOrb:     { pos: [0.02, 1.52, 1.08], target: [0, 1.48, 0], fov: 29, plinth: false },
};

// Mood / state lighting palettes (rim light, accent glow, key tint)
const STATE_LIGHTS = {
  idle:        { rim: 0x8b5cf6, glow: 0x13d9ff, key: 0xe8f1ff, intensity: 2.2, speed: 0.45 },
  listening:   { rim: 0x22d3ee, glow: 0x38bdf8, key: 0xecfeff, intensity: 2.6, speed: 0.65 },
  thinking:    { rim: 0xa855f7, glow: 0x6366f1, key: 0xf0e9ff, intensity: 2.7, speed: 0.95 },
  working:     { rim: 0x34d399, glow: 0x13d9ff, key: 0xe6fff7, intensity: 2.8, speed: 1.15 },
  speaking:    { rim: 0x60a5fa, glow: 0xc084fc, key: 0xf4f7ff, intensity: 2.7, speed: 0.85 },
  'needs-you': { rim: 0xffb020, glow: 0xf43f5e, key: 0xfff3dc, intensity: 3.0, speed: 0.90 },
};

export class NeonSpatialStage {
  constructor({ onStatus = () => {}, onInteract = () => {} } = {}) {
    this.onStatus = onStatus;
    this.onInteract = onInteract;

    this.host = null;
    this.mode = '3d'; // '3d' | '2d'
    this.modelKey = 'ambientPortal';
    this.state = 'idle';
    this.framingKey = 'hero';
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.gazeTarget = { x: 0, y: 0 };
    this.gazeCurrent = { x: 0, y: 0 };
    this.dragYaw = 0;
    this.dragTargetYaw = 0;
    this.isDragging = false;
    this.dragStartX = 0;
    this.dragMoved = false;

    this.pulse = 0;
    this.pulseColor = new THREE.Color(0x13d9ff);
    this.reactionTimer = 0;
    this.thinkingBeatTimer = 3.2;

    this.cache = new Map(); // modelKey -> { root, mixer, clips, actions, head, neck, hips }
    this.activeRig = null;
    this.currentAction = null;
    this.currentClipName = '';
    this.webglReady = false;

    // World-layer mode (Cards-As-Her-World for Scheme D · Ambient Presence)
    this.worldMode = false;
    this.worldCameraZ = 5.0;
    this.worldFov = 34;
    this.worldProvider = null;
    this.worldPose = 'stand'; // 'stand' | 'sit' | 'peek-top' | 'peek-side' | 'peek-side-left' | 'peek-side-right'
    this.worldPerchKind = 'floor'; // 'floor' | 'card-top'
    this.worldClimbEdgeX = null;
    this.worldClimbEdgeSide = 'left';
    this.worldAnchorKey = '';
    this.worldTransitionSeq = -1;
    this.worldPos = new THREE.Vector3(0, -0.5, 0.14);
    this.worldGoalPos = new THREE.Vector3(0, -0.5, 0.14);
    this.worldScale = 1.0;
    this.worldGoalScale = 1.0;
    this.worldYawOffset = 0;
    this.worldGoalYawOffset = 0;
    this.currentBodyYaw = 0;
    this.worldRoll = 0;
    this.worldGoalRoll = 0;
    this.locoRoll = 0;
    this.worldSnapNext = true;
    this.worldHopTimer = 0;
    this.worldHopDuration = 0.44;
    this.worldHopHeight = 0.28;
    this.worldHopBoost = 1.0;

    // Unified foreground locomotion engine: brisk horizontal floor walks, Option C hop-vault edge wrap, and vertical card-edge climbs
    this.locoMode = 'idle';       // 'idle' | 'walk' | 'edge-vault' | 'climb'
    this.walkActive = false;
    this.walkSpeed = 3.25;        // world units/s per unit worldScale (~2.8x faster, synced with 1.07s walk clip)
    this.walkClipTimeScale = 1.38;
    this.walkPhase = 0;
    this.walkClip = null;
    this.walkArriveYaw = 0;
    this.climbSpeed = 2.65;       // brisk vertical climb speed per unit worldScale
    this.climbPhase = 0;
    this.climbWaypoints = [];
    this.climbArriveYaw = 0;
    this.climbArrivePose = 'sit';
    this.climbActiveType = '';
    this.vaultState = null;       // Option C hop-vault edge-wrap state
    this.vaultScaleX = 1.0;
    this.vaultScaleY = 1.0;
    this.idleActivity = null;     // Phase 2 idle activity clip ('gaming', 'drums', 'dance', 'music', etc.)

    this.worldMaskPool = [];
    this.worldHitboxEl = null;
    this.groundShadowGroup = null;
    this.contactShadowMesh = null;
    this.contactShadowMat = null;
    this.contactCoreMesh = null;
    this.contactCoreMat = null;
    this.groundShadowAlpha = 0;
    this.calmFocus = false;
    this._tmpVec3 = new THREE.Vector3();
    this._tmpVec3B = new THREE.Vector3();

    // Framed 3D Tech Sanctuary room mode (active on Desktop/Tablet right-side sanctuary)
    this.sanctuaryMode = false;
    this.sanctuaryRect = null;
    this.sanctuaryLastRect = null;
    this.sanctuaryFog = new THREE.FogExp2(0x050914, 0.068);
    this.sanctuaryGroup = null;
    this.sanctuaryConsoleGroup = null;
    this.sanctuaryBenchGroup = null;
    this.sanctuaryWarmLight = null;
    this.sanctuaryHoloCanvas = null;
    this.sanctuaryHoloCtx = null;
    this.sanctuaryHoloTex = null;
    this.sanctuaryHoloClock = 0;
    this.sanctuaryGameCanvas = null;
    this.sanctuaryGameCtx = null;
    this.sanctuaryGameTex = null;
    this.sanctuaryGameClock = 0;
    this.sanctuaryCamPos = new THREE.Vector3(0, 1.18, 4.05);
    this.sanctuaryCamTarget = new THREE.Vector3(0, 0.80, -0.15);
    this.sanctuaryFov = 36;
    this._sanctuaryClipKey = '';
    this.sanctuaryWaypoints = [];
    this.sanctuaryActiveStep = '';
    this.sanctuaryArriveYaw = -0.06;
    this.sanctuaryArrivePose = 'stand';
    this.sanctuaryArriveActivity = null;
    this.sanctuarySeatedApproach = null;
    this.sanctuaryWalkSpeed = 1.48;
    this.sanctuaryHitTargets = [];
    this.sanctuaryRaycaster = new THREE.Raycaster();
    this._rayNdc = new THREE.Vector2();
    this.hardLightProps = new Map();
    this.hardLightActiveKey = null;
    this.hardLightLight = null;
    // Phone only: the small hard-light bench she sits on. Built the first time an anchor asks for one.
    this.phoneBench = null;
    this.worldBenchWanted = false;
    this.sanctuaryEqBars = [];
    this.sanctuaryEqRings = [];
    this.sanctuaryDrumPads = [];
    this.sanctuaryGamepadGroup = null;
    this.sanctuaryConsoleRings = [];

    // Portal Entrance / Exit choreography state (matches Blender v39 Entrance & v44 Straight Exit)
    this.portalPhase = 'present'; // 'present' | 'entering' | 'exiting' | 'gone'
    this.portalClock = 0;
    this.portalTimeScale = 1.15;
    this.activePortalTimeScale = 1.15;
    this.portalOnDone = null;
    this.portalPendingEnter = false;
    this.portalHandoff = false;
    this._goneCleared = false;

    this._initScene();
    this._bindCanvasInput();
  }

  _initScene() {
    try {
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'neon3d-canvas';
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      // three.js starts with an opaque-black clear colour (alpha 1) until the first render() or setClearColor().
      // The renderer is alpha:true and the canvas sits above the page, so make it transparent from the start.
      // Otherwise the paused 'gone' branch's renderer.clear(), run before any frame was drawn (a refresh on a
      // full-width page), paints the whole canvas opaque black over the page.
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.24;
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.shadowMap.enabled = false;
      this.webglReady = true;
    } catch (err) {
      this.webglReady = false;
      this.onStatus({ phase: 'error', message: `WebGL unavailable: ${err.message}` });
      return;
    }

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.05, 30);

    // Smoothly interpolated camera targets
    this.camPos = new THREE.Vector3(0.08, 1.08, 2.75);
    this.camTarget = new THREE.Vector3(0, 0.94, 0);
    this.camGoalPos = this.camPos.clone();
    this.camGoalTarget = this.camTarget.clone();
    this.camGoalFov = 32;

    // Lighting rig — soft overhead diffuse matching the Ambient UI's top-rim highlights & straight-down shadows
    this.hemi = new THREE.HemisphereLight(0xe6f2ff, 0x1b1e36, 2.05);
    this.scene.add(this.hemi);

    this.keyLight = new THREE.DirectionalLight(0xf2f6ff, 2.45);
    this.keyLight.position.set(0.0, 4.6, 1.65);
    this.keyLight.castShadow = false;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.rimLight = new THREE.DirectionalLight(0x8b5cf6, 1.85);
    this.rimLight.position.set(0.0, 3.4, -2.2);
    this.scene.add(this.rimLight);

    this.fillLight = new THREE.DirectionalLight(0x13d9ff, 1.05);
    this.fillLight.position.set(0.0, 1.15, 2.6);
    this.scene.add(this.fillLight);

    this.plinthBounce = new THREE.PointLight(0x13d9ff, 0.9, 3.4, 1.8);
    this.plinthBounce.position.set(0, 0.16, 0.25);
    this.scene.add(this.plinthBounce);

    // Architectural habitat plinth (concentric luminous floor rings + translucent disc)
    this.habitatGroup = new THREE.Group();
    const discGeo = new THREE.CircleGeometry(0.76, 48);
    this.discMat = new THREE.MeshBasicMaterial({
      color: 0x13d9ff,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
    });
    const disc = new THREE.Mesh(discGeo, this.discMat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0.002;
    this.habitatGroup.add(disc);

    const outerRingGeo = new THREE.RingGeometry(0.68, 0.72, 64);
    this.outerRingMat = new THREE.MeshBasicMaterial({
      color: 0x13d9ff,
      transparent: true,
      opacity: 0.58,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const outerRing = new THREE.Mesh(outerRingGeo, this.outerRingMat);
    outerRing.rotation.x = -Math.PI / 2;
    outerRing.position.y = 0.005;
    this.habitatGroup.add(outerRing);

    const innerRingGeo = new THREE.RingGeometry(0.45, 0.468, 64);
    this.innerRingMat = new THREE.MeshBasicMaterial({
      color: 0x8b5cf6,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.innerRing = new THREE.Mesh(innerRingGeo, this.innerRingMat);
    this.innerRing.rotation.x = -Math.PI / 2;
    this.innerRing.position.y = 0.006;
    this.habitatGroup.add(this.innerRing);

    // Subtle floating ambient dust/motes in her living space
    const count = 34;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.random() * 0.6;
      const r = 0.55 + Math.random() * 0.75;
      positions[i * 3] = Math.cos(a) * r;
      positions[i * 3 + 1] = 0.15 + Math.random() * 1.65;
      positions[i * 3 + 2] = Math.sin(a) * r - 0.15;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.particleMat = new THREE.PointsMaterial({
      color: 0x7dd3fc,
      size: 0.024,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    this.particles = new THREE.Points(pGeo, this.particleMat);
    this.habitatGroup.add(this.particles);

    this.scene.add(this.habitatGroup);

    // Container for the active character rig (for drag orbit & slight procedural breathing)
    this.rigAnchor = new THREE.Group();
    this.scene.add(this.rigAnchor);

    // Digital binary-world portal ring FX synced to Blender v39 Entrance & v44 Straight Exit
    this._initPortalFX();

    // Grounded standing shadows (soft radial contact shadow + real-time directional cast shadow) for worldMode
    this._initGroundShadows();

    // Procedural Minimal Tech Sanctuary 3D room (shown inside framed right-side sanctuary viewport)
    this._initSanctuaryRoom();

    // Invisible depth-mask occlusion planes matched to live DOM cards/deck in World Mode
    this.worldMaskGroup = new THREE.Group();
    this.worldMaskGroup.visible = false;
    this.scene.add(this.worldMaskGroup);
    this.worldMaskMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: true,
      side: THREE.DoubleSide,
    });

    // Dedicated interactive hitbox element used in World Mode so the full-screen canvas stays pointer-events:none
    this.worldHitboxEl = document.createElement('div');
    this.worldHitboxEl.className = 'neon-world-hitbox';
    this.worldHitboxEl.setAttribute('role', 'button');
    this.worldHitboxEl.setAttribute('aria-label', 'Interact with Neon');
    this.worldHitboxEl.style.display = 'none';

    // ResizeObserver for whichever habitat currently holds the canvas
    this.resizeObserver = new ResizeObserver(() => this._resize());

    // Animation loop + hidden-tab / reduced-motion / keyboard pause hygiene
    this._prevTime = performance.now();
    this._loopActive = false;
    this._externalPaused = false;
    this._boundTick = (now) => this._tick(now);
    this._boundVis = () => this._syncLoopState();
    document.addEventListener('visibilitychange', this._boundVis);
    this._syncLoopState();
  }

  _syncLoopState() {
    if (!this.webglReady || !this.renderer) return;
    const shouldRun = !document.hidden && !this._externalPaused && this.mode === '3d';
    if (shouldRun && !this._loopActive) {
      this._prevTime = performance.now();
      this.renderer.setAnimationLoop(this._boundTick);
      this._loopActive = true;
    } else if (!shouldRun && this._loopActive) {
      this.renderer.setAnimationLoop(null);
      this._loopActive = false;
    }
  }

  setPaused(paused) {
    this._externalPaused = Boolean(paused);
    this._syncLoopState();
  }

  setReducedMotion(reduced) {
    this.reducedMotion = Boolean(reduced);
  }

  isLoopActive() {
    return Boolean(this._loopActive);
  }

  _initPortalFX() {
    this.portalGroup = new THREE.Group();
    this.portalGroup.visible = false;

    const texLoader = new THREE.TextureLoader();
    const binaryTex = texLoader.load('/neon/neon-binary-streams-v39.png');
    binaryTex.wrapS = THREE.RepeatWrapping;
    binaryTex.wrapT = THREE.RepeatWrapping;
    binaryTex.colorSpace = THREE.SRGBColorSpace;

    this.portalUniforms = {
      uTime: { value: 0 },
      uTex: { value: binaryTex },
      uOpacity: { value: 1.0 },
    };

    const discMat = new THREE.ShaderMaterial({
      uniforms: this.portalUniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform sampler2D uTex;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          vec2 p = vUv - vec2(0.5);
          float dist = length(p);
          if (dist > 0.5) discard;

          // Port of Blender Neon_Binary_World_v39 concentric tunnel + rays + scrolling 0/1 glyphs
          float depth = 4.8 / (dist + 0.09);
          float phase = depth - uTime * 2.4;
          float ring = pow(max(sin(phase), 0.0), 16.0);
          float angle = atan(p.y, p.x);
          float ray = pow(abs(cos(angle * 12.0)), 48.0);
          float wire = ring * 0.34 + ray * 0.14;

          vec2 glyphUv = vec2(vUv.x, vUv.y + uTime * 0.09);
          float glyph = texture2D(uTex, glyphUv).r * (0.35 + dist * 1.5);

          vec3 baseCol = vec3(0.015, 0.032, 0.095);
          vec3 binaryCol = vec3(0.06, 0.84, 1.0) * glyph;
          vec3 circuitCol = vec3(0.14, 0.44, 0.96) * wire;
          float core = pow(max(1.0 - dist * 2.0, 0.0), 6.0) * 0.48;
          vec3 coreCol = vec3(0.46, 0.14, 0.96) * core;

          // Luminous outer cyan/white double-edge bezel
          float outerRim = smoothstep(0.43, 0.485, dist) * (1.0 - smoothstep(0.485, 0.50, dist));
          float innerRim = smoothstep(0.39, 0.41, dist) * (1.0 - smoothstep(0.41, 0.43, dist));
          vec3 rimCol = vec3(0.52, 0.94, 1.0) * (outerRim * 1.45 + innerRim * 0.65);

          vec3 col = (baseCol + binaryCol + circuitCol + coreCol + rimCol) * 1.35;
          float alpha = (1.0 - smoothstep(0.475, 0.50, dist)) * uOpacity;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.60, 64), discMat);
    disc.renderOrder = 1;
    this.portalGroup.add(disc);

    // Outer rotating holographic arc rings matching v39/v44 portal rim
    this.portalOuterRing = new THREE.Mesh(
      new THREE.RingGeometry(0.60, 0.645, 64),
      new THREE.MeshBasicMaterial({
        color: 0x38e8ff,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.portalOuterRing.position.z = 0.012;
    this.portalGroup.add(this.portalOuterRing);

    this.portalAccentArc = new THREE.Mesh(
      new THREE.RingGeometry(0.655, 0.695, 48, 1, 0, Math.PI * 1.35),
      new THREE.MeshBasicMaterial({
        color: 0xa855f7,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.portalAccentArc.position.z = 0.018;
    this.portalGroup.add(this.portalAccentArc);

    this.rigAnchor.add(this.portalGroup);
  }

  _evalPortalCurve(t, pts) {
    if (t <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const [t0, v0] = pts[i - 1];
      const [t1, v1] = pts[i];
      if (t <= t1) {
        const u = Math.max(0, Math.min(1, (t - t0) / Math.max(0.0001, t1 - t0)));
        const sm = u * u * (3 - 2 * u);
        return v0 + (v1 - v0) * sm;
      }
    }
    return pts[pts.length - 1][1];
  }

  isLocomoting() {
    return this.locoMode !== 'idle';
  }

  getWorldScreenBounds(hostRect = null) {
    if (!this.worldMode || this.portalPhase === 'gone') return null;
    if (this.locoMode === 'edge-vault' && this.vaultState?.phase === 'wrap') return null;
    const rect = hostRect || this.host?.getBoundingClientRect();
    if (!rect || rect.width < 4 || rect.height < 4) return null;
    const W = rect.width;
    const H = rect.height;

    if (this.sanctuaryMode && this.sanctuaryRect && this.sanctuaryRect.width > 8 && this.sanctuaryRect.height > 8) {
      const r = this.sanctuaryRect;
      const feet = this._tmpVec3.set(this.worldPos.x, this.worldPos.y, this.worldPos.z).project(this.camera);
      const head = this._tmpVec3B.set(this.worldPos.x, this.worldPos.y + 1.72 * this.worldScale, this.worldPos.z).project(this.camera);
      const cx = r.left + (feet.x * 0.5 + 0.5) * r.width;
      const feetY = r.top + (0.5 - feet.y * 0.5) * r.height;
      const headY = r.top + (0.5 - head.y * 0.5) * r.height;
      const height = Math.max(96, feetY - headY);
      const width = Math.max(68, height * 0.40);
      const cy = feetY - height * (this.worldPose === 'sit' ? 0.38 : 0.48);
      return {
        cx,
        cy,
        feetY,
        left: cx - width * 0.5,
        right: cx + width * 0.5,
        top: feetY - height,
        bottom: feetY,
        width,
        height,
        locoMode: this.locoMode,
      };
    }

    const curDepth = Math.max(0.5, this.worldCameraZ - this.worldPos.z);
    const curVisH = 2 * Math.tan(THREE.MathUtils.degToRad(this.worldFov * 0.5)) * curDepth;
    const curVisW = curVisH * (W / H);
    const height = Math.max(64, (1.72 * this.worldScale / curVisH) * H);
    const width = Math.max(54, height * 0.42);
    const cx = ((this.worldPos.x / curVisW) + 0.5) * W;
    const feetY = (0.5 - (this.worldPos.y / curVisH)) * H;
    const cy = feetY - height * (this.worldPose === 'sit' ? 0.38 : 0.48);
    return {
      cx,
      cy,
      feetY,
      left: cx - width * 0.5,
      right: cx + width * 0.5,
      top: feetY - height,
      bottom: feetY,
      width,
      height,
      locoMode: this.locoMode,
    };
  }

  _cancelLocomotion() {
    this.locoMode = 'idle';
    this.walkActive = false;
    this.walkClip = null;
    this.climbWaypoints = [];
    this.climbActiveType = '';
    this.sanctuaryWaypoints = [];
    this.sanctuaryActiveStep = '';
    this.vaultState = null;
    this.vaultScaleX = 1.0;
    this.vaultScaleY = 1.0;
    this.locoRoll = 0;
    if (this.activeRig && this.portalPhase === 'present') {
      this.activeRig.wrapper.visible = true;
    }
  }

  _lerpAngle(a, b, t) {
    let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (diff < -Math.PI) diff += Math.PI * 2;
    return a + diff * t;
  }

  _sanctuaryFloorY(x, z) {
    const r = Math.hypot(x, z - 0.22);
    if (r <= 1.38) return 0.028;
    if (r >= 1.54) return 0.0;
    const u = (1.54 - r) / (1.54 - 1.38);
    const s = u * u * (3 - 2 * u);
    return 0.028 * s;
  }

  _tagSanctuaryZone(obj, zone) {
    if (!obj) return;
    obj.traverse((child) => {
      if (child.isMesh) {
        child.userData.sanctuaryZone = zone;
        this.sanctuaryHitTargets.push(child);
      }
    });
  }

  pickSanctuaryTarget(clientX, clientY) {
    if (!this.sanctuaryMode || !this.sanctuaryRect || !this.host || !this.sanctuaryGroup?.visible) return null;
    const hostRect = this.host.getBoundingClientRect();
    const r = this.sanctuaryRect;
    const localX = clientX - (hostRect.left + r.left);
    const localY = clientY - (hostRect.top + r.top);
    if (localX < 0 || localX > r.width || localY < 0 || localY > r.height) return null;
    this._rayNdc.set(
      (localX / Math.max(1, r.width)) * 2 - 1,
      -(localY / Math.max(1, r.height)) * 2 + 1,
    );
    this.sanctuaryRaycaster.setFromCamera(this._rayNdc, this.camera);
    const hits = this.sanctuaryRaycaster.intersectObjects(this.sanctuaryHitTargets, false);
    for (const hit of hits) {
      const zone = hit.object?.userData?.sanctuaryZone;
      if (zone) {
        return {
          zone,
          point: { x: hit.point.x, y: hit.point.y, z: hit.point.z },
        };
      }
    }
    return null;
  }

  getHardLightState() {
    const props = {};
    for (const [k, p] of this.hardLightProps.entries()) {
      props[k] = Number(p.progress.toFixed(3));
    }
    return { active: this.hardLightActiveKey, props };
  }

  isRenderPaused() {
    return Boolean(this.worldMode && this.portalPhase === 'gone' && !this.portalPendingEnter && this._goneCleared);
  }

  playPortalEntrance({ onDone = null, timeScale = null } = {}) {
    this._cancelLocomotion();
    this._goneCleared = false;
    this.activePortalTimeScale = (typeof timeScale === 'number' && timeScale > 0) ? timeScale : this.portalTimeScale;
    if (this.mode !== '3d' || !this.webglReady) {
      this.portalPhase = 'present';
      if (onDone) onDone();
      return;
    }
    if (!this.activeRig) {
      this.portalPendingEnter = true;
      this.portalOnDone = onDone;
      // A page that never showed Neon has not loaded the model yet (for example a refresh on Projects), so load it
      // now; _activateRig() plays the pending entrance when it arrives.
      this.loadModel(this.modelKey);
      return;
    }
    this.portalPendingEnter = false;
    this.portalPhase = 'entering';
    this.portalClock = 0;
    this.portalHandoff = false;
    this.currentBodyYaw = 0;
    this.portalOnDone = onDone;
    this.reactionTimer = 0;
    this.pulse = 1.0;
    this.pulseColor.setHex(0x13d9ff);

    const hasRealClip = this.activeRig.actions.has('portal_entrance');
    if (hasRealClip) {
      this._playClip('portal_entrance', { once: true, fade: 0, timeScale: this.activePortalTimeScale });
      // Sample the source explicitly against portalClock, including the opening delay.
      this.currentAction.paused = true;
      this.activeRig.wrapper.visible = false;
    } else {
      this.activeRig.wrapper.visible = true;
      this.activeRig.wrapper.scale.setScalar(0.01);
      this._applyStateAnimation();
    }
  }

  playPortalExit({ onDone = null, timeScale = null } = {}) {
    this._cancelLocomotion();
    this._goneCleared = false;
    this.activePortalTimeScale = (typeof timeScale === 'number' && timeScale > 0) ? timeScale : this.portalTimeScale;
    if (this.mode !== '3d' || !this.webglReady || !this.activeRig) {
      // If the person leaves before the model arrives, it must not walk in over the new page.
      this.portalPendingEnter = false;
      this.portalOnDone = null;
      this.portalPhase = 'gone';
      if (onDone) onDone();
      return;
    }
    if (this.portalPhase === 'gone') {
      if (onDone) onDone();
      return;
    }
    this.portalPendingEnter = false;
    this.portalPhase = 'exiting';
    this.portalClock = 0;
    this.portalHandoff = false;
    this.portalOnDone = onDone;
    this.reactionTimer = 0;
    this.pulse = 1.0;
    this.pulseColor.setHex(0xa855f7);

    const hasRealClip = this.activeRig.actions.has('portal_exit');
    if (hasRealClip) {
      this.activeRig.wrapper.visible = true;
      this._playClip('portal_exit', { once: true, fade: 0.14, timeScale: this.activePortalTimeScale });
    } else {
      this.activeRig.wrapper.visible = true;
    }
  }

  _updatePortalFX(dt, nowSec) {
    if (!this.portalGroup) return;
    if (this.portalUniforms) this.portalUniforms.uTime.value = nowSec;
    if (this.portalOuterRing) this.portalOuterRing.rotation.z = nowSec * 0.55;
    if (this.portalAccentArc) this.portalAccentArc.rotation.z = -nowSec * 0.92;

    if (this.portalPhase === 'present') {
      this.portalGroup.visible = false;
      if (this.activeRig) {
        const hiddenForWrap = this.locoMode === 'edge-vault' && this.vaultState?.phase === 'wrap';
        this.activeRig.wrapper.visible = !hiddenForWrap;
        this.activeRig.wrapper.scale.setScalar(1);
      }
      return;
    }

    if (this.portalPhase === 'gone') {
      this.portalGroup.visible = false;
      if (this.activeRig) this.activeRig.wrapper.visible = false;
      return;
    }

    const rig = this.activeRig;
    const hasRealEnter = Boolean(rig?.actions.has('portal_entrance'));
    const hasRealExit = Boolean(rig?.actions.has('portal_exit'));
    const normS = rig?.normScale || 1;
    const normOff = rig?.normOffset || { x: 0, y: 0, z: 0 };

    // Advance clip clock in source seconds (matching Blender 30 fps keyframes)
    this.portalClock += dt * (this.activePortalTimeScale || this.portalTimeScale);
    const t = this.portalClock;

    if (this.portalPhase === 'entering') {
      if (hasRealEnter) {
        const sourceTime = Math.max(0, t - PORTAL_ENTRANCE.openSeconds);
        const entrance = rig.actions.get('portal_entrance');
        const duration = entrance.getClip().duration;
        entrance.time = Math.min(sourceTime, duration);
        // Exact Blender v39 Neon_Raised_Portal_v35 location (0.5423, 0.7418, 0.86) -> Three.js Y-up with +0.95 feet origin
        this.portalGroup.position.set(
          0.5423 * normS + normOff.x,
          (0.86 + 0.95) * normS + normOff.y,
          -0.7418 * normS + normOff.z,
        );
        const sVal = this._evalPortalCurve(t, [
          [0.0, 0.0],
          [0.33, 0.50],
          [0.80, 1.0],
          [2.40 + PORTAL_ENTRANCE.openSeconds, 1.0],
          [2.70 + PORTAL_ENTRANCE.openSeconds, 0.83],
          [3.10 + PORTAL_ENTRANCE.openSeconds, 0.20],
          [3.50 + PORTAL_ENTRANCE.openSeconds, 0.0],
        ]);
        this.portalGroup.visible = sVal > 0.01;
        this.portalGroup.scale.set(sVal * normS, sVal * 0.97 * normS, sVal * normS);
        if (this.portalUniforms) this.portalUniforms.uOpacity.value = Math.min(1, sVal * 1.4);

        // Portal first, then source reveal. Settle while the final entrance motion
        // is still playing rather than hard-cutting to a different idle pose.
        if (rig) {
          rig.wrapper.visible = sourceTime >= PORTAL_ENTRANCE.revealSeconds;
          rig.wrapper.scale.setScalar(1);
        }
        if (!this.portalHandoff && sourceTime >= duration - PORTAL_ENTRANCE.settleSeconds) {
          this.portalHandoff = true;
          this._applyStateAnimation({ fade: PORTAL_ENTRANCE.settleSeconds / this.activePortalTimeScale });
        }
        if (sourceTime >= duration) {
          this.portalPhase = 'present';
          this.portalGroup.visible = false;
          if (rig) rig.wrapper.visible = true;
          this._applyStateAnimation();
          const cb = this.portalOnDone;
          this.portalOnDone = null;
          if (cb) cb();
        }
      } else {
        // Fallback portal reveal for Mixamo65 / v72 models
        this.portalGroup.position.set(0, 0.95, -0.35);
        const sVal = this._evalPortalCurve(t, [[0, 0], [0.4, 1.1], [1.1, 1.0], [1.6, 0]]);
        this.portalGroup.visible = sVal > 0.01;
        this.portalGroup.scale.setScalar(sVal * 1.15);
        if (this.portalUniforms) this.portalUniforms.uOpacity.value = Math.min(1, sVal * 1.3);
        if (rig) {
          const rs = this._evalPortalCurve(t, [[0, 0.01], [0.25, 0.01], [0.85, 1.0]]);
          rig.wrapper.visible = t >= 0.2;
          rig.wrapper.scale.setScalar(rs);
        }
        if (t >= 1.65) {
          this.portalPhase = 'present';
          this.portalGroup.visible = false;
          if (rig) { rig.wrapper.visible = true; rig.wrapper.scale.setScalar(1); }
          this._applyStateAnimation();
          const cb = this.portalOnDone;
          this.portalOnDone = null;
          if (cb) cb();
        }
      }
      return;
    }

    if (this.portalPhase === 'exiting') {
      if (hasRealExit) {
        // Exact Blender v44 Neon_Screen_Ripple_v20 location (0.0232, 2.8197, 0.25) -> Three.js Y-up with +0.95 feet origin
        this.portalGroup.position.set(
          0.0232 * normS + normOff.x,
          (0.25 + 0.95) * normS + normOff.y,
          -2.8197 * normS + normOff.z,
        );
        const sVal = this._evalPortalCurve(t, [
          [0.0, 0.0],
          [0.95, 0.10],
          [1.65, 0.73],
          [2.00, 0.92],
          [2.55, 1.00],
          [3.00, 1.04],
          [3.53, 1.28],
          [3.83, 1.06],
          [4.16, 0.46],
          [4.63, 0.0],
        ]);
        this.portalGroup.visible = sVal > 0.01;
        this.portalGroup.scale.setScalar(sVal * normS);
        if (this.portalUniforms) this.portalUniforms.uOpacity.value = Math.min(1, sVal * 1.25);

        // Hide Neon right as dissolve reaches 1.0 inside the portal (Frame 104-106 -> t ~ 3.45s)
        if (rig) {
          rig.wrapper.visible = t < 3.45;
          rig.wrapper.scale.setScalar(1);
        }
        if (t >= 4.65) {
          this.portalPhase = 'gone';
          this.portalGroup.visible = false;
          if (rig) rig.wrapper.visible = false;
          const cb = this.portalOnDone;
          this.portalOnDone = null;
          if (cb) cb();
        }
      } else {
        // Fallback portal vanish for Mixamo65 / v72 models
        this.portalGroup.position.set(0, 0.95, -0.35);
        const sVal = this._evalPortalCurve(t, [[0, 0], [0.45, 1.15], [1.1, 1.0], [1.65, 0]]);
        this.portalGroup.visible = sVal > 0.01;
        this.portalGroup.scale.setScalar(sVal * 1.15);
        if (this.portalUniforms) this.portalUniforms.uOpacity.value = Math.min(1, sVal * 1.3);
        if (rig) {
          const rs = this._evalPortalCurve(t, [[0, 1.0], [0.4, 1.0], [1.05, 0.01]]);
          rig.wrapper.visible = t < 1.05;
          rig.wrapper.scale.setScalar(rs);
        }
        if (t >= 1.65) {
          this.portalPhase = 'gone';
          this.portalGroup.visible = false;
          if (rig) { rig.wrapper.visible = false; rig.wrapper.scale.setScalar(1); }
          const cb = this.portalOnDone;
          this.portalOnDone = null;
          if (cb) cb();
        }
      }
    }
  }

  _initGroundShadows() {
    this.groundShadowGroup = new THREE.Group();
    this.groundShadowGroup.visible = false;

    // 1) Soft overhead ambient-occlusion pool tightly hugging her standing footprint
    const outerCanvas = document.createElement('canvas');
    outerCanvas.width = 128;
    outerCanvas.height = 128;
    const octx = outerCanvas.getContext('2d');
    if (octx) {
      const grad = octx.createRadialGradient(64, 64, 6, 64, 64, 60);
      grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.62)');
      grad.addColorStop(0.38, 'rgba(1, 3, 10, 0.36)');
      grad.addColorStop(0.72, 'rgba(2, 5, 14, 0.10)');
      grad.addColorStop(1.0, 'rgba(2, 5, 14, 0.0)');
      octx.fillStyle = grad;
      octx.fillRect(0, 0, 128, 128);
    }
    const outerTex = new THREE.CanvasTexture(outerCanvas);
    outerTex.needsUpdate = true;

    const outerGeo = new THREE.PlaneGeometry(0.92, 0.54);
    this.contactShadowMat = new THREE.MeshBasicMaterial({
      map: outerTex,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.contactShadowMesh = new THREE.Mesh(outerGeo, this.contactShadowMat);
    this.contactShadowMesh.rotation.x = -Math.PI / 2;
    this.contactShadowMesh.position.set(0, 0.003, 0.01);
    this.contactShadowMesh.renderOrder = -2;
    this.groundShadowGroup.add(this.contactShadowMesh);

    // 2) Crisp inner sole-contact core directly under her boots (zero long cast tail)
    const coreCanvas = document.createElement('canvas');
    coreCanvas.width = 128;
    coreCanvas.height = 128;
    const cctx = coreCanvas.getContext('2d');
    if (cctx) {
      const grad = cctx.createRadialGradient(64, 64, 4, 64, 64, 58);
      grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.94)');
      grad.addColorStop(0.36, 'rgba(0, 2, 8, 0.66)');
      grad.addColorStop(0.72, 'rgba(1, 3, 10, 0.18)');
      grad.addColorStop(1.0, 'rgba(1, 3, 10, 0.0)');
      cctx.fillStyle = grad;
      cctx.fillRect(0, 0, 128, 128);
    }
    const coreTex = new THREE.CanvasTexture(coreCanvas);
    coreTex.needsUpdate = true;

    const coreGeo = new THREE.PlaneGeometry(0.58, 0.30);
    this.contactCoreMat = new THREE.MeshBasicMaterial({
      map: coreTex,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.contactCoreMesh = new THREE.Mesh(coreGeo, this.contactCoreMat);
    this.contactCoreMesh.rotation.x = -Math.PI / 2;
    this.contactCoreMesh.position.set(0, 0.005, 0.01);
    this.contactCoreMesh.renderOrder = -1;
    this.groundShadowGroup.add(this.contactCoreMesh);

    this.scene.add(this.groundShadowGroup);
  }

  _initSanctuaryRoom() {
    this.sanctuaryGroup = new THREE.Group();
    this.sanctuaryGroup.visible = false;

    // 1) Procedural Honed Basalt Architectural Floor Texture (matte stone slabs + fine expansion seams)
    const floorCanvas = document.createElement('canvas');
    floorCanvas.width = 512;
    floorCanvas.height = 512;
    const fctx = floorCanvas.getContext('2d');
    if (fctx) {
      fctx.fillStyle = '#0c1220';
      fctx.fillRect(0, 0, 512, 512);
      const tile = 128;
      for (let ty = 0; ty < 4; ty++) {
        for (let tx = 0; tx < 4; tx++) {
          const shade = 12 + ((tx * 7 + ty * 13) % 5);
          fctx.fillStyle = `rgb(${shade}, ${shade + 6}, ${shade + 18})`;
          fctx.fillRect(tx * tile + 2, ty * tile + 2, tile - 4, tile - 4);
        }
      }
      // Subtle mineral grain
      for (let i = 0; i < 2400; i++) {
        const px = (i * 197) % 512;
        const py = (i * 353) % 512;
        const a = ((i % 7) * 0.008) + 0.012;
        fctx.fillStyle = i % 2 === 0 ? `rgba(180,210,255,${a})` : `rgba(2,5,12,${a * 1.4})`;
        fctx.fillRect(px, py, 2, 2);
      }
      // Architectural tile seams
      fctx.strokeStyle = 'rgba(2, 5, 14, 0.85)';
      fctx.lineWidth = 2;
      for (let p = 0; p <= 512; p += tile) {
        fctx.beginPath(); fctx.moveTo(p, 0); fctx.lineTo(p, 512); fctx.stroke();
        fctx.beginPath(); fctx.moveTo(0, p); fctx.lineTo(512, p); fctx.stroke();
      }
      fctx.strokeStyle = 'rgba(120, 170, 235, 0.08)';
      fctx.lineWidth = 1;
      for (let p = 2; p < 512; p += tile) {
        fctx.beginPath(); fctx.moveTo(p, 0); fctx.lineTo(p, 512); fctx.stroke();
        fctx.beginPath(); fctx.moveTo(0, p); fctx.lineTo(512, p); fctx.stroke();
      }
    }
    const floorTex = new THREE.CanvasTexture(floorCanvas);
    floorTex.wrapS = THREE.RepeatWrapping;
    floorTex.wrapT = THREE.RepeatWrapping;
    floorTex.repeat.set(3.8, 3.2);
    floorTex.colorSpace = THREE.SRGBColorSpace;

    const floorGeo = new THREE.PlaneGeometry(14, 12);
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.42,
      metalness: 0.28,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.set(0, 0, -0.4);
    this.sanctuaryGroup.add(floorMesh);

    // 2) Central Circular Sanctuary Dais (low matte-graphite platform + mood-reactive glowing rings)
    const daisMat = new THREE.MeshStandardMaterial({
      color: 0x101829,
      roughness: 0.64,
      metalness: 0.22,
    });
    const daisMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.42, 1.50, 0.028, 64), daisMat);
    daisMesh.position.set(0, 0.014, 0.22);
    this.sanctuaryGroup.add(daisMesh);
    this._tagSanctuaryZone(daisMesh, 'room:center');

    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x2a3750,
      roughness: 0.28,
      metalness: 0.72,
    });
    const daisTrim = new THREE.Mesh(new THREE.RingGeometry(1.41, 1.49, 64), trimMat);
    daisTrim.rotation.x = -Math.PI / 2;
    daisTrim.position.set(0, 0.029, 0.22);
    this.sanctuaryGroup.add(daisTrim);

    this.sanctuaryDaisRingMat = new THREE.MeshBasicMaterial({
      color: 0x13d9ff,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const daisGlowRing = new THREE.Mesh(new THREE.RingGeometry(1.33, 1.375, 64), this.sanctuaryDaisRingMat);
    daisGlowRing.rotation.x = -Math.PI / 2;
    daisGlowRing.position.set(0, 0.030, 0.22);
    this.sanctuaryGroup.add(daisGlowRing);

    this.sanctuaryInnerRingMat = new THREE.MeshBasicMaterial({
      color: 0x8b5cf6,
      transparent: true,
      opacity: 0.44,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.sanctuaryInnerRing = new THREE.Mesh(new THREE.RingGeometry(0.84, 0.865, 64), this.sanctuaryInnerRingMat);
    this.sanctuaryInnerRing.rotation.x = -Math.PI / 2;
    this.sanctuaryInnerRing.position.set(0, 0.030, 0.22);
    this.sanctuaryGroup.add(this.sanctuaryInnerRing);

    // Subtle radial architectural inlay floor strips
    this.sanctuaryAccentMat = new THREE.MeshBasicMaterial({
      color: 0x13d9ff,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    const barOffsets = [
      { x: -2.05, z: 0.22, w: 0.92, d: 0.018 },
      { x: 2.05, z: 0.22, w: 0.92, d: 0.018 },
      { x: 0, z: -1.72, w: 0.022, d: 0.85 },
    ];
    for (const b of barOffsets) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(b.w, 0.004, b.d), this.sanctuaryAccentMat);
      bar.position.set(b.x, 0.003, b.z);
      this.sanctuaryGroup.add(bar);
    }

    // 3) Deep Twilight Horizon & Minimalist Distant Skyline Backdrop (seen through observatory window)
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 1024;
    skyCanvas.height = 512;
    const sctx = skyCanvas.getContext('2d');
    if (sctx) {
      const grad = sctx.createLinearGradient(0, 0, 0, 512);
      grad.addColorStop(0.0, '#030712');
      grad.addColorStop(0.40, '#091229');
      grad.addColorStop(0.68, '#102246');
      grad.addColorStop(0.84, '#183760');
      grad.addColorStop(1.0, '#0b162d');
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, 1024, 512);

      // Soft horizon atmospheric glow bands
      const hGlow = sctx.createRadialGradient(512, 390, 20, 512, 390, 420);
      hGlow.addColorStop(0.0, 'rgba(34, 211, 238, 0.22)');
      hGlow.addColorStop(0.45, 'rgba(139, 92, 246, 0.14)');
      hGlow.addColorStop(1.0, 'rgba(6, 12, 28, 0)');
      sctx.fillStyle = hGlow;
      sctx.fillRect(0, 0, 1024, 512);

      // Subtle upper stars
      for (let i = 0; i < 110; i++) {
        const sx = (i * 193 + 47) % 1024;
        const sy = (i * 89 + 19) % 245;
        const r = (i % 5 === 0) ? 1.5 : 0.9;
        const a = 0.18 + ((i * 29) % 55) * 0.01;
        sctx.fillStyle = i % 7 === 0 ? `rgba(186,230,253,${a})` : `rgba(241,245,249,${a})`;
        sctx.beginPath();
        sctx.arc(sx, sy, r, 0, Math.PI * 2);
        sctx.fill();
      }

      // Distant layered minimalist architectural skyline silhouette
      const drawLayer = (count, minH, maxH, color, seedOffset, litChance) => {
        const step = 1024 / count;
        for (let i = 0; i < count; i++) {
          const bw = step * (0.62 + ((i * 17 + seedOffset) % 5) * 0.11);
          const bh = minH + (((i * 53 + seedOffset * 11) % 100) / 100) * (maxH - minH);
          const bx = i * step + ((i * 13) % 7) - 3;
          const by = 512 - bh;
          sctx.fillStyle = color;
          sctx.fillRect(bx, by, bw, bh);
          if (litChance > 0 && ((i + seedOffset) % litChance === 0)) {
            const cols = Math.max(1, Math.floor(bw / 9));
            const rows = Math.max(2, Math.floor((bh - 18) / 14));
            for (let r = 0; r < rows; r++) {
              for (let c = 0; c < cols; c++) {
                if (((r * 7 + c * 11 + i) % 5) !== 0) continue;
                const warm = (r + c + i) % 3 !== 0;
                sctx.fillStyle = warm ? 'rgba(255, 210, 140, 0.34)' : 'rgba(103, 232, 249, 0.32)';
                sctx.fillRect(bx + 4 + c * 8, by + 8 + r * 13, 3, 2);
              }
            }
          }
        }
      };
      drawLayer(34, 95, 195, 'rgba(7, 14, 30, 0.72)', 3, 0);
      drawLayer(26, 65, 155, 'rgba(5, 10, 22, 0.92)', 9, 2);
    }
    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    const skyMat = new THREE.MeshBasicMaterial({ map: skyTex, fog: false });
    const skyBackdrop = new THREE.Mesh(new THREE.PlaneGeometry(11.6, 5.2), skyMat);
    skyBackdrop.position.set(0, 2.0, -5.0);
    this.sanctuaryGroup.add(skyBackdrop);

    // 4) Architectural Alcove Wall & Panoramic Observatory Window Frame (z = -2.42)
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x0b1120,
      roughness: 0.74,
      metalness: 0.24,
    });
    const mullionMat = new THREE.MeshStandardMaterial({
      color: 0x162033,
      roughness: 0.34,
      metalness: 0.68,
    });
    const backWallParts = [
      { pos: [-3.85, 2.1, -2.42], size: [2.6, 4.4, 0.28] },  // left pier
      { pos: [3.85, 2.1, -2.42], size: [2.6, 4.4, 0.28] },   // right pier
      { pos: [0, 0.32, -2.42], size: [5.4, 0.64, 0.30] },    // bottom wainscot sill
      { pos: [0, 3.26, -2.42], size: [5.4, 0.96, 0.30] },    // upper lintel header
    ];
    for (const p of backWallParts) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(p.size[0], p.size[1], p.size[2]), wallMat);
      m.position.set(p.pos[0], p.pos[1], p.pos[2]);
      this.sanctuaryGroup.add(m);
    }
    // Wide 3-bay observatory mullions (clear wide center bay behind Neon!)
    for (const mx of [-1.46, 1.46]) {
      const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.055, 2.22, 0.14), mullionMat);
      mullion.position.set(mx, 1.72, -2.42);
      this.sanctuaryGroup.add(mullion);
    }
    // Recessed mood-reactive architectural cove light strips along window sill & lintel
    this.sanctuaryCoveMat = new THREE.MeshBasicMaterial({
      color: 0x13d9ff,
      transparent: true,
      opacity: 0.68,
    });
    const lowerCove = new THREE.Mesh(new THREE.BoxGeometry(5.16, 0.018, 0.024), this.sanctuaryCoveMat);
    lowerCove.position.set(0, 0.65, -2.27);
    this.sanctuaryGroup.add(lowerCove);
    const upperCove = new THREE.Mesh(new THREE.BoxGeometry(5.16, 0.018, 0.024), this.sanctuaryCoveMat);
    upperCove.position.set(0, 2.77, -2.27);
    this.sanctuaryGroup.add(upperCove);

    // Subtle tinted panoramic glass sheen
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.05,
      roughness: 0.12,
      metalness: 0.1,
      depthWrite: false,
    });
    const glassPane = new THREE.Mesh(new THREE.PlaneGeometry(5.15, 2.15), glassMat);
    glassPane.position.set(0, 1.72, -2.48);
    this.sanctuaryGroup.add(glassPane);
    this._tagSanctuaryZone(glassPane, 'room:window');

    // 5) Angled Side Architectural Cove Fins / Rib Pilasters (depth framing)
    const finSpecs = [
      { x: -2.52, z: -1.52, ry: 0.24 },
      { x: 2.52, z: -1.52, ry: -0.24 },
      { x: -2.92, z: -0.18, ry: 0.18 },
      { x: 2.92, z: -0.18, ry: -0.18 },
    ];
    for (const f of finSpecs) {
      const finGroup = new THREE.Group();
      finGroup.position.set(f.x, 1.65, f.z);
      finGroup.rotation.y = f.ry;
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.24, 3.35, 0.44), wallMat);
      finGroup.add(body);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.016, 2.65, 0.022), this.sanctuaryCoveMat);
      strip.position.set(f.x < 0 ? 0.125 : -0.125, -0.05, 0.19);
      finGroup.add(strip);
      this.sanctuaryGroup.add(finGroup);
    }

    // 6) Right-Rear Sleek Architectural Console Plinth (holographic workstation materializes as hard-light on use!)
    const consoleGroup = new THREE.Group();
    consoleGroup.position.set(1.68, 0, -1.04);
    consoleGroup.rotation.y = -0.46;
    this.sanctuaryConsoleGroup = consoleGroup;

    const pedestal = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.74, 0.22), mullionMat);
    pedestal.position.set(0, 0.37, -0.05);
    consoleGroup.add(pedestal);
    const deskSlab = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.05, 0.48), daisMat);
    deskSlab.position.set(0, 0.77, 0);
    consoleGroup.add(deskSlab);
    const deskEdge = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.012, 0.014), this.sanctuaryCoveMat);
    deskEdge.position.set(0, 0.742, 0.24);
    consoleGroup.add(deskEdge);

    // Subtle standby emitter bar inlaid along the desk top
    const consoleEmitter = new THREE.Mesh(
      new THREE.BoxGeometry(0.76, 0.008, 0.04),
      new THREE.MeshBasicMaterial({ color: 0x13d9ff, transparent: true, opacity: 0.42 }),
    );
    consoleEmitter.position.set(0, 0.798, -0.04);
    consoleGroup.add(consoleEmitter);

    // Subtle hovering crystalline telemetry prism on the desk corner (brightens when workstation wakes)
    this.sanctuaryPrismMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x13d9ff,
      emissiveIntensity: 0.52,
      roughness: 0.15,
      metalness: 0.3,
      transparent: true,
      opacity: 0.78,
    });
    this.sanctuaryPrism = new THREE.Mesh(new THREE.OctahedronGeometry(0.058, 0), this.sanctuaryPrismMat);
    this.sanctuaryPrism.position.set(0.42, 0.94, 0.05);
    consoleGroup.add(this.sanctuaryPrism);

    // Invisible generous click target covering desk + holographic screen space
    const consoleHitBox = new THREE.Mesh(
      new THREE.BoxGeometry(1.36, 1.48, 0.72),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
    );
    consoleHitBox.position.set(0, 0.78, 0.02);
    consoleGroup.add(consoleHitBox);
    this.sanctuaryGroup.add(consoleGroup);
    this._tagSanctuaryZone(consoleGroup, 'room:console');

    // 7) Left-Rear Minimal Architectural Lounge Bench (real 3D sitting perch!)
    const benchGroup = new THREE.Group();
    benchGroup.position.set(-1.60, 0, -0.96);
    benchGroup.rotation.y = 0.44;
    this.sanctuaryBenchGroup = benchGroup;
    const benchBase = new THREE.Mesh(new THREE.BoxGeometry(1.20, 0.26, 0.46), mullionMat);
    benchBase.position.set(0, 0.13, 0);
    benchGroup.add(benchBase);
    const cushionMat = new THREE.MeshStandardMaterial({
      color: 0x222e46,
      roughness: 0.76,
      metalness: 0.08,
    });
    const benchSeat = new THREE.Mesh(new THREE.BoxGeometry(1.28, 0.14, 0.54), cushionMat);
    benchSeat.position.set(0, 0.34, 0.02);
    benchGroup.add(benchSeat);
    const benchBack = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.24, 0.10), cushionMat);
    benchBack.position.set(0, 0.54, -0.20);
    benchGroup.add(benchBack);
    const benchGlow = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.012, 0.016), this.sanctuaryInnerRingMat);
    benchGlow.position.set(0, 0.025, 0.24);
    benchGroup.add(benchGlow);
    this.sanctuaryGroup.add(benchGroup);
    this._tagSanctuaryZone(benchGroup, 'room:bench');

    // 8) Left-Far Sculptural Tech Planter + Subtle Warm Accent Light (warm-vs-cool contrast)
    const planterGroup = new THREE.Group();
    planterGroup.position.set(-2.24, 0, -1.82);
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.20, 0.52, 24), mullionMat);
    pot.position.y = 0.26;
    planterGroup.add(pot);
    const potRim = new THREE.Mesh(
      new THREE.TorusGeometry(0.235, 0.012, 10, 32),
      new THREE.MeshStandardMaterial({ color: 0xd99b52, roughness: 0.3, metalness: 0.75 }),
    );
    potRim.rotation.x = Math.PI / 2;
    potRim.position.y = 0.52;
    planterGroup.add(potRim);
    const leafMat = new THREE.MeshStandardMaterial({
      color: 0x154a45,
      emissive: 0x072422,
      roughness: 0.55,
      metalness: 0.15,
    });
    for (let i = 0; i < 7; i++) {
      const ang = (i / 7) * Math.PI * 2;
      const bladeH = 0.56 + (i % 3) * 0.18;
      const blade = new THREE.Mesh(new THREE.ConeGeometry(0.055, bladeH, 5), leafMat);
      blade.position.set(Math.cos(ang) * 0.09, 0.52 + bladeH * 0.42, Math.sin(ang) * 0.09);
      blade.rotation.z = -Math.cos(ang) * 0.26;
      blade.rotation.x = Math.sin(ang) * 0.26;
      planterGroup.add(blade);
    }
    this.sanctuaryGroup.add(planterGroup);

    // Warm practical accent lamp bounce near lounge/planter for tasteful warm-vs-cool depth
    this.sanctuaryWarmLight = new THREE.PointLight(0xffc382, 2.2, 5.4, 1.5);
    this.sanctuaryWarmLight.position.set(-1.95, 1.28, -1.25);
    this.sanctuaryGroup.add(this.sanctuaryWarmLight);

    // 9) Overhead Architectural Halo Light Canopy
    const canopyRing = new THREE.Mesh(new THREE.TorusGeometry(1.36, 0.042, 12, 56), mullionMat);
    canopyRing.rotation.x = Math.PI / 2;
    canopyRing.position.set(0, 2.98, 0.12);
    this.sanctuaryGroup.add(canopyRing);
    this.sanctuaryCanopyGlowMat = new THREE.MeshBasicMaterial({
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.62,
      side: THREE.DoubleSide,
    });
    const canopyLightRing = new THREE.Mesh(new THREE.RingGeometry(1.24, 1.32, 56), this.sanctuaryCanopyGlowMat);
    canopyLightRing.rotation.x = Math.PI / 2;
    canopyLightRing.position.set(0, 2.94, 0.12);
    this.sanctuaryGroup.add(canopyLightRing);

    // 10) Gently Drifting Sanctuary Atmospheric Motes
    const mCount = 68;
    const mPos = new Float32Array(mCount * 3);
    for (let i = 0; i < mCount; i++) {
      mPos[i * 3] = (((i * 73) % 100) / 100 - 0.5) * 4.8;
      mPos[i * 3 + 1] = 0.22 + (((i * 41) % 100) / 100) * 2.45;
      mPos[i * 3 + 2] = -2.0 + (((i * 59) % 100) / 100) * 3.1;
    }
    const mGeo = new THREE.BufferGeometry();
    mGeo.setAttribute('position', new THREE.BufferAttribute(mPos, 3));
    this.sanctuaryMotesMat = new THREE.PointsMaterial({
      color: 0x7dd3fc,
      size: 0.022,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.sanctuaryMotes = new THREE.Points(mGeo, this.sanctuaryMotesMat);
    this.sanctuaryGroup.add(this.sanctuaryMotes);

    // 11) Reusable Hard-Light Prop Summon / Dissolve Constructs (appear on use, dissolve cleanly when done)
    this._initHardLightProps();

    this.scene.add(this.sanctuaryGroup);
  }

  _makeHardLightPart(geo, {
    color = 0x13d9ff,
    edgeColor = 0x93f5ff,
    opacity = 0.24,
    edgeOpacity = 0.90,
    edgesOnly = false,
  } = {}) {
    const group = new THREE.Group();
    const mats = [];
    const edgeMats = [];
    if (!edgesOnly) {
      const fillMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      fillMat.userData.baseOpacity = opacity;
      group.add(new THREE.Mesh(geo, fillMat));
      mats.push(fillMat);
    }
    const edgeMat = new THREE.LineBasicMaterial({
      color: edgeColor,
      transparent: true,
      opacity: edgeOpacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    edgeMat.userData.baseOpacity = edgeOpacity;
    group.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat));
    edgeMats.push(edgeMat);
    return { group, mats, edgeMats };
  }

  // A small hard-light bench for the phone's message box. Local units are Neon's own (1.72 tall), origin on the
  // floor under the middle of the seat, front toward +Z, so it scales and turns with her.
  _initPhoneBench() {
    const SEAT = 0.50;
    const root = new THREE.Group();
    root.visible = false;
    const body = new THREE.Group();
    root.add(body);
    const fillMats = [];
    const edgeMats = [];
    // Edges a touch more saturated than the shared prop default, so they stay cyan and not white on a dark deck,
    // but kept clearly dimmer than her other props so the glow reads as seating, not a spotlight on her.
    const add = (geo, opts, pos, rot = [0, 0, 0]) => {
      const part = this._makeHardLightPart(geo, { color: 0x1ad0ff, edgeColor: 0x8ff0ff, ...opts });
      part.group.position.set(pos[0], pos[1], pos[2]);
      part.group.rotation.set(rot[0], rot[1], rot[2]);
      body.add(part.group);
      fillMats.push(...part.mats);
      edgeMats.push(...part.edgeMats);
    };

    // Floating seat slab, and a dimmer plate hovering under it so the seat reads as held up by light.
    add(new THREE.BoxGeometry(0.84, 0.05, 0.36), { opacity: 0.08, edgeOpacity: 0.38 }, [0, SEAT - 0.025, 0]);
    add(new THREE.BoxGeometry(0.60, 0.008, 0.25), { opacity: 0.06, edgeOpacity: 0.24 }, [0, SEAT - 0.10, 0]);

    // Two tapered blade legs, a trapezoid in side view pushed out to a thin slab.
    const leg = new THREE.Shape();
    leg.moveTo(-0.17, 0);
    leg.lineTo(0.17, 0);
    leg.lineTo(0.09, SEAT - 0.05);
    leg.lineTo(-0.09, SEAT - 0.05);
    leg.closePath();
    const legGeo = new THREE.ExtrudeGeometry(leg, { depth: 0.04, bevelEnabled: false });
    legGeo.translate(0, 0, -0.02);
    for (const x of [-0.34, 0.34]) add(legGeo, { opacity: 0.07, edgeOpacity: 0.35 }, [x, 0, 0], [0, -Math.PI / 2, 0]);

    // A slim reclined back panel on two thin posts.
    const lean = BENCH_RECLINE;
    add(new THREE.BoxGeometry(0.78, 0.17, 0.025), { opacity: 0.07, edgeOpacity: 0.35 }, [0, SEAT + 0.24, -0.19], [lean, 0, 0]);
    for (const x of [-0.37, 0.37]) {
      add(new THREE.BoxGeometry(0.022, 0.34, 0.022), { opacity: 0.13, edgeOpacity: 0.35 }, [x, SEAT + 0.15, -0.175], [lean, 0, 0]);
    }

    // Emitter line on the floor in front, so the whole thing looks projected.
    add(new THREE.BoxGeometry(0.98, 0.008, 0.014), { edgesOnly: true, edgeOpacity: 0.35 }, [0, 0.006, 0.24]);

    const scanMat = new THREE.MeshBasicMaterial({
      color: 0xa5f3fc,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const scanRing = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.50, 48), scanMat);
    scanRing.rotation.x = -Math.PI / 2;
    scanRing.scale.set(1.0, 0.55, 1.0);
    root.add(scanRing);

    this.scene.add(root);
    this.phoneBench = { root, body, fillMats, edgeMats, scanRing, scanMat, progress: 0, seat: SEAT };
  }

  _updatePhoneBench(dt, t) {
    if (!this.phoneBench && !this.worldBenchWanted) return;
    // Only while she is settled on the phone's box: not mid-entrance, mid-hop, walking, or hidden.
    const want = Boolean(
      this.worldBenchWanted
      && this.worldMode
      && !this.sanctuaryMode
      && this.worldPose === 'sit'
      && this.locoMode === 'idle'
      && this.worldHopTimer <= 0
      && this.portalPhase === 'present',
    );
    if (!this.phoneBench) {
      if (!want) return;
      this._initPhoneBench();
    }
    const b = this.phoneBench;
    const target = want ? 1 : 0;
    if (this.reducedMotion) {
      b.progress = target;
    } else {
      const rate = target > b.progress ? 1.65 : 2.25;
      if (b.progress < target) b.progress = Math.min(target, b.progress + dt * rate);
      else if (b.progress > target) b.progress = Math.max(target, b.progress - dt * rate);
    }
    const p = b.progress;
    b.root.visible = p > 0.004;
    if (!b.root.visible) { b.lean = 0; return; }

    const s = p * p * (3 - 2 * p);
    const shimmer = (p > 0.02 && p < 0.98 && !this.reducedMotion) ? (0.90 + 0.10 * Math.sin(t * 34 + p * 12)) : 1.0;
    b.root.position.copy(this.worldPos);
    b.root.scale.setScalar(Math.max(0.01, this.worldScale));
    b.root.rotation.y = this.dragYaw + this.worldYawOffset;

    // Her torso leans back with the bench's recline, so she reads as sitting in it rather than on top of it.
    b.lean = BENCH_RECLINE * s;

    // Materialize upward from the floor, as her other props do.
    const sy = Math.max(0.02, s);
    const sxz = 0.72 + 0.28 * s;
    b.body.scale.set(sxz, sy, sxz);
    for (const m of b.fillMats) m.opacity = (m.userData.baseOpacity ?? 0.24) * s * shimmer;
    for (const m of b.edgeMats) m.opacity = (m.userData.baseOpacity ?? 0.9) * Math.min(1, s * 1.15) * shimmer;

    const sweep = Math.sin(p * Math.PI);
    b.scanRing.visible = sweep > 0.02;
    if (b.scanRing.visible) {
      b.scanRing.position.y = THREE.MathUtils.lerp(0.02, b.seat, s);
      b.scanRing.scale.set(0.85 + 0.22 * sweep, 0.55 * (0.85 + 0.22 * sweep), 1.0);
      b.scanMat.opacity = 0.88 * sweep;
    }
  }

  _initHardLightProps() {
    this.hardLightProps.clear();
    this.sanctuaryEqBars = [];
    this.sanctuaryEqRings = [];
    this.sanctuaryDrumPads = [];
    this.sanctuaryConsoleRings = [];

    // Dynamic local hard-light point light casting soft cyan/violet bounce when any construct is materialized
    this.hardLightLight = new THREE.PointLight(0x22d3ee, 0, 3.8, 1.6);
    this.hardLightLight.position.set(0, 1.1, 0);
    this.sanctuaryGroup.add(this.hardLightLight);

    const registerProp = (key, parent, {
      scanRadius = 0.55,
      scanY0 = 0.04,
      scanY1 = 1.25,
      scanPos = [0, 0, 0],
      lightOffset = [0, 1.0, 0],
      scalePivotY = 0,
    } = {}) => {
      const root = new THREE.Group();
      root.visible = false;
      const body = new THREE.Group();
      root.add(body);
      const scanMat = new THREE.MeshBasicMaterial({
        color: 0xa5f3fc,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const scanRing = new THREE.Mesh(
        new THREE.RingGeometry(Math.max(0.08, scanRadius * 0.84), scanRadius, 40),
        scanMat,
      );
      scanRing.rotation.x = -Math.PI / 2;
      scanRing.position.set(scanPos[0], scanY0, scanPos[2]);
      root.add(scanRing);
      parent.add(root);

      const entry = {
        key,
        root,
        body,
        parent,
        progress: 0,
        scanRing,
        scanMat,
        scanY0,
        scanY1,
        scanPos,
        lightOffset,
        scalePivotY,
        fillMats: [],
        edgeMats: [],
        screenMats: [],
      };
      this.hardLightProps.set(key, entry);
      return entry;
    };

    const addPart = (entry, geo, opts, pos = [0, 0, 0], rot = [0, 0, 0]) => {
      const part = this._makeHardLightPart(geo, opts);
      part.group.position.set(pos[0], pos[1], pos[2]);
      part.group.rotation.set(rot[0], rot[1], rot[2]);
      entry.body.add(part.group);
      entry.fillMats.push(...part.mats);
      entry.edgeMats.push(...part.edgeMats);
      return part.group;
    };

    // --- 1) HARD-LIGHT HOLO-CONSOLE WORKSTATION (materializes on thinking/working at console) ---
    if (this.sanctuaryConsoleGroup) {
      const cProp = registerProp('console', this.sanctuaryConsoleGroup, {
        scanRadius: 0.68,
        scanY0: 0.80,
        scanY1: 1.56,
        scanPos: [0, 0.80, 0.02],
        lightOffset: [0, 1.24, 0.34],
        scalePivotY: 0.80,
      });

      this.sanctuaryHoloCanvas = document.createElement('canvas');
      this.sanctuaryHoloCanvas.width = 256;
      this.sanctuaryHoloCanvas.height = 144;
      this.sanctuaryHoloCtx = this.sanctuaryHoloCanvas.getContext('2d');
      this.sanctuaryHoloTex = new THREE.CanvasTexture(this.sanctuaryHoloCanvas);
      this.sanctuaryHoloTex.colorSpace = THREE.SRGBColorSpace;
      this._updateSanctuaryHoloCanvas(0, '#13d9ff', '#8b5cf6');
      const holoMat = new THREE.MeshBasicMaterial({
        map: this.sanctuaryHoloTex,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      holoMat.userData.baseOpacity = 0.92;
      this.sanctuaryHoloScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.86, 0.48), holoMat);
      this.sanctuaryHoloScreen.position.set(-0.02, 1.24, -0.04);
      this.sanctuaryHoloScreen.rotation.x = -0.10;
      cProp.body.add(this.sanctuaryHoloScreen);
      cProp.screenMats.push(holoMat);

      // Wireframe bezel around central screen + two angled telemetry wings
      addPart(cProp, new THREE.BoxGeometry(0.88, 0.50, 0.012), { edgesOnly: true, edgeColor: 0x67e8f9, edgeOpacity: 0.92 }, [-0.02, 1.24, -0.04], [-0.10, 0, 0]);
      addPart(cProp, new THREE.BoxGeometry(0.40, 0.34, 0.010), { color: 0x13d9ff, edgeColor: 0x7dd3fc, opacity: 0.16, edgeOpacity: 0.82 }, [-0.60, 1.22, 0.06], [-0.08, 0.34, 0]);
      addPart(cProp, new THREE.BoxGeometry(0.40, 0.34, 0.010), { color: 0x8b5cf6, edgeColor: 0xc4b5fd, opacity: 0.16, edgeOpacity: 0.82 }, [0.56, 1.22, 0.06], [-0.08, -0.34, 0]);

      // Floating hard-light keyboard / input deck hovering over the desk slab
      addPart(cProp, new THREE.BoxGeometry(0.56, 0.016, 0.20), { color: 0x22d3ee, edgeColor: 0xa5f3fc, opacity: 0.22, edgeOpacity: 0.90 }, [-0.04, 0.85, 0.14], [0.16, 0, 0]);
      for (let row = 0; row < 3; row++) {
        addPart(
          cProp,
          new THREE.BoxGeometry(0.48, 0.005, 0.018),
          { color: 0x7dd3fc, edgeColor: 0xe0f2fe, opacity: 0.32, edgeOpacity: 0.70 },
          [-0.04, 0.864 + (row - 1) * 0.009, 0.14 + (row - 1) * 0.052],
          [0.16, 0, 0],
        );
      }

      // Orbiting hard-light telemetry rings around the desk prism
      for (let i = 0; i < 2; i++) {
        const ring = addPart(
          cProp,
          new THREE.TorusGeometry(0.11 + i * 0.036, 0.005, 8, 28),
          { color: i === 0 ? 0x13d9ff : 0xa855f7, edgeColor: 0xa5f3fc, opacity: 0.40, edgeOpacity: 0.85 },
          [0.42, 0.95, 0.05],
          [Math.PI * 0.35 * (i === 0 ? 1 : -1), 0, 0],
        );
        this.sanctuaryConsoleRings.push(ring);
      }
    }

    // --- 2) HARD-LIGHT GAMING RIG (controller + floating arcade display on lounge bench) ---
    if (this.sanctuaryBenchGroup) {
      const gProp = registerProp('gaming', this.sanctuaryBenchGroup, {
        scanRadius: 0.62,
        scanY0: 0.42,
        scanY1: 1.48,
        scanPos: [0, 0.42, 0.68],
        lightOffset: [0, 1.05, 0.72],
        scalePivotY: 0.60,
      });

      // Ergonomic hard-light handheld gamepad hovering right in front of her seated hands
      const padGroup = new THREE.Group();
      padGroup.position.set(0.0, 0.70, 0.38);
      padGroup.rotation.set(-0.34, 0, 0);
      const addPadPart = (geo, opts, pos, rot = [0, 0, 0]) => {
        const p = this._makeHardLightPart(geo, opts);
        p.group.position.set(pos[0], pos[1], pos[2]);
        p.group.rotation.set(rot[0], rot[1], rot[2]);
        padGroup.add(p.group);
        gProp.fillMats.push(...p.mats);
        gProp.edgeMats.push(...p.edgeMats);
      };
      addPadPart(new THREE.BoxGeometry(0.24, 0.042, 0.11), { color: 0x22d3ee, edgeColor: 0xa5f3fc, opacity: 0.32, edgeOpacity: 0.96 }, [0, 0, 0]);
      addPadPart(new THREE.BoxGeometry(0.056, 0.036, 0.092), { color: 0x8b5cf6, edgeColor: 0xd8b4fe, opacity: 0.28, edgeOpacity: 0.90 }, [-0.11, -0.015, 0.03], [0, 0.24, 0]);
      addPadPart(new THREE.BoxGeometry(0.056, 0.036, 0.092), { color: 0x8b5cf6, edgeColor: 0xd8b4fe, opacity: 0.28, edgeOpacity: 0.90 }, [0.11, -0.015, 0.03], [0, -0.24, 0]);
      addPadPart(new THREE.CylinderGeometry(0.020, 0.020, 0.018, 12), { color: 0x38bdf8, edgeColor: 0xe0f2fe, opacity: 0.50, edgeOpacity: 0.95 }, [-0.065, 0.028, 0.008]);
      addPadPart(new THREE.CylinderGeometry(0.020, 0.020, 0.018, 12), { color: 0x38bdf8, edgeColor: 0xe0f2fe, opacity: 0.50, edgeOpacity: 0.95 }, [0.065, 0.028, 0.008]);
      gProp.body.add(padGroup);
      this.sanctuaryGamepadGroup = padGroup;

      // Floating curved-feel hard-light game display angled cleanly to her right-front so her face stays 100% unobstructed from camera!
      this.sanctuaryGameCanvas = document.createElement('canvas');
      this.sanctuaryGameCanvas.width = 256;
      this.sanctuaryGameCanvas.height = 144;
      this.sanctuaryGameCtx = this.sanctuaryGameCanvas.getContext('2d');
      this.sanctuaryGameTex = new THREE.CanvasTexture(this.sanctuaryGameCanvas);
      this.sanctuaryGameTex.colorSpace = THREE.SRGBColorSpace;
      this._updateSanctuaryGameCanvas(0, '#13d9ff', '#a855f7');
      const gameScreenMat = new THREE.MeshBasicMaterial({
        map: this.sanctuaryGameTex,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      gameScreenMat.userData.baseOpacity = 0.78;
      const gameDisplayGroup = new THREE.Group();
      gameDisplayGroup.position.set(0.68, 1.24, 0.86);
      gameDisplayGroup.rotation.set(0.06, -0.58, 0);
      const gameScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.46), gameScreenMat);
      gameDisplayGroup.add(gameScreen);
      gProp.screenMats.push(gameScreenMat);
      const addDisplayPart = (geo, opts, pos, rot = [0, 0, 0]) => {
        const p = this._makeHardLightPart(geo, opts);
        p.group.position.set(pos[0], pos[1], pos[2]);
        p.group.rotation.set(rot[0], rot[1], rot[2]);
        gameDisplayGroup.add(p.group);
        gProp.fillMats.push(...p.mats);
        gProp.edgeMats.push(...p.edgeMats);
      };
      addDisplayPart(new THREE.BoxGeometry(0.85, 0.49, 0.012), { edgesOnly: true, edgeColor: 0x67e8f9, edgeOpacity: 0.92 }, [0, 0, 0]);
      addDisplayPart(new THREE.BoxGeometry(0.16, 0.30, 0.010), { color: 0xa855f7, edgeColor: 0xe9d5ff, opacity: 0.16, edgeOpacity: 0.78 }, [-0.52, -0.01, 0.07], [0, 0.34, 0]);
      addDisplayPart(new THREE.BoxGeometry(0.16, 0.30, 0.010), { color: 0x13d9ff, edgeColor: 0xa5f3fc, opacity: 0.16, edgeOpacity: 0.78 }, [0.52, -0.01, 0.07], [0, -0.34, 0]);
      gProp.body.add(gameDisplayGroup);

      // --- 3) HARD-LIGHT PERCUSSION / DRUM KIT (materializes in front of bench on drums) ---
      const dProp = registerProp('drums', this.sanctuaryBenchGroup, {
        scanRadius: 0.66,
        scanY0: 0.06,
        scanY1: 1.08,
        scanPos: [0, 0.06, 0.68],
        lightOffset: [0, 0.85, 0.68],
        scalePivotY: 0.06,
      });
      const padSpecs = [
        { x: -0.18, y: 0.64, z: 0.60, r: 0.15, rx: 0.16, col: 0x13d9ff, phase: 0.0 },
        { x: -0.06, y: 0.78, z: 0.75, r: 0.13, rx: 0.28, col: 0x38bdf8, phase: 1.1 },
        { x: 0.17, y: 0.78, z: 0.75, r: 0.13, rx: 0.28, col: 0x8b5cf6, phase: 2.2 },
        { x: 0.34, y: 0.61, z: 0.60, r: 0.16, rx: 0.12, col: 0xa855f7, phase: 3.1 },
      ];
      for (const ps of padSpecs) {
        const pad = addPart(
          dProp,
          new THREE.CylinderGeometry(ps.r, ps.r * 0.94, 0.036, 24),
          { color: ps.col, edgeColor: 0xa5f3fc, opacity: 0.30, edgeOpacity: 0.94 },
          [ps.x, ps.y, ps.z],
          [ps.rx, 0, 0],
        );
        // Slender hard-light emitter pillar down to floor
        addPart(
          dProp,
          new THREE.CylinderGeometry(0.010, 0.016, ps.y, 8),
          { color: ps.col, edgeColor: 0x7dd3fc, opacity: 0.22, edgeOpacity: 0.65 },
          [ps.x, ps.y * 0.5, ps.z],
        );
        this.sanctuaryDrumPads.push({ mesh: pad, baseY: ps.y, phase: ps.phase });
      }
      // Twin floating hard-light cymbals
      const cymL = addPart(dProp, new THREE.CylinderGeometry(0.17, 0.17, 0.010, 24), { color: 0x67e8f9, edgeColor: 0xe0f2fe, opacity: 0.26, edgeOpacity: 0.92 }, [-0.40, 0.90, 0.58], [0.18, 0, -0.14]);
      const cymR = addPart(dProp, new THREE.CylinderGeometry(0.19, 0.19, 0.010, 24), { color: 0xc084fc, edgeColor: 0xf3e8ff, opacity: 0.26, edgeOpacity: 0.92 }, [0.40, 0.98, 0.70], [0.22, 0, 0.16]);
      this.sanctuaryDrumPads.push({ mesh: cymL, baseY: 0.90, phase: 0.55 });
      this.sanctuaryDrumPads.push({ mesh: cymR, baseY: 0.98, phase: 2.65 });
    }

    // --- 4) HARD-LIGHT AUDIO STAGE & EQUALIZER HALO (materializes around dais on music/dance) ---
    const mProp = registerProp('music', this.sanctuaryGroup, {
      scanRadius: 1.32,
      scanY0: 0.04,
      scanY1: 1.72,
      scanPos: [0, 0.04, 0.22],
      lightOffset: [0, 1.15, 0.22],
      scalePivotY: 0.03,
    });
    const eqCount = 16;
    for (let i = 0; i < eqCount; i++) {
      // Arrange in a 220-degree semi-circular arc behind/flanking Neon so her face stays unobstructed
      const frac = i / (eqCount - 1);
      const ang = Math.PI + (frac - 0.5) * (Math.PI * 1.18);
      const rx = Math.sin(ang) * 1.18;
      const rz = 0.22 + Math.cos(ang) * 1.18;
      const col = i % 2 === 0 ? 0x13d9ff : 0xa855f7;
      const bar = addPart(
        mProp,
        new THREE.BoxGeometry(0.068, 0.62, 0.026),
        { color: col, edgeColor: i % 2 === 0 ? 0xa5f3fc : 0xe9d5ff, opacity: 0.30, edgeOpacity: 0.88 },
        [rx, 0.36, rz],
        [0, ang, 0],
      );
      this.sanctuaryEqBars.push({ mesh: bar, idx: i });
    }
    for (let rIdx = 0; rIdx < 2; rIdx++) {
      const ring = addPart(
        mProp,
        new THREE.TorusGeometry(1.16 + rIdx * 0.14, 0.008, 8, 56),
        { color: rIdx === 0 ? 0x22d3ee : 0xc084fc, edgeColor: 0xe0f2fe, opacity: 0.36, edgeOpacity: 0.85 },
        [0, 0.92 + rIdx * 0.24, 0.22],
        [Math.PI * 0.44 + rIdx * 0.16, 0, rIdx === 0 ? 0.14 : -0.18],
      );
      this.sanctuaryEqRings.push(ring);
    }
  }

  _updateSanctuaryGameCanvas(t, glowHex, rimHex) {
    const ctx = this.sanctuaryGameCtx;
    if (!ctx || !this.sanctuaryGameTex) return;
    const W = 256;
    const H = 144;
    ctx.clearRect(0, 0, W, H);
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, 'rgba(9, 10, 32, 0.52)');
    bg.addColorStop(0.58, 'rgba(26, 14, 56, 0.46)');
    bg.addColorStop(1, 'rgba(6, 22, 46, 0.54)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Horizon synthwave perspective grid
    const hy = 86;
    ctx.strokeStyle = glowHex;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 6; i++) {
      const p = ((t * 0.9 + i / 6) % 1);
      const y = hy + p * p * (H - hy);
      ctx.beginPath();
      ctx.moveTo(6, y);
      ctx.lineTo(W - 6, y);
      ctx.stroke();
    }
    for (let v = -4; v <= 4; v++) {
      ctx.beginPath();
      ctx.moveTo(W * 0.5 + v * 12, hy);
      ctx.lineTo(W * 0.5 + v * 46, H);
      ctx.stroke();
    }

    // Glowing holographic sun + drifting arcade target rings
    ctx.globalAlpha = 0.78;
    ctx.fillStyle = rimHex;
    ctx.beginPath();
    ctx.arc(W * 0.5, hy - 20, 18, 0, Math.PI * 2);
    ctx.fill();

    const shipX = W * 0.5 + Math.sin(t * 2.1) * 44;
    ctx.strokeStyle = '#ffffff';
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(shipX, 114);
    ctx.lineTo(shipX - 11, 130);
    ctx.lineTo(shipX + 11, 130);
    ctx.closePath();
    ctx.stroke();

    // Minimal HUD score bar
    ctx.fillStyle = glowHex;
    ctx.globalAlpha = 0.9;
    ctx.font = 'bold 9px monospace';
    ctx.fillText(`NEON // ARCADE`, 12, 18);
    ctx.fillText(`SCORE ${String(Math.floor(t * 140) % 9999).padStart(4, '0')}`, 176, 18);
    ctx.strokeStyle = glowHex;
    ctx.globalAlpha = 0.62;
    ctx.strokeRect(3, 3, W - 6, H - 6);
    ctx.globalAlpha = 1;
    this.sanctuaryGameTex.needsUpdate = true;
  }

  _resolveActiveHardLightKey() {
    if (!this.sanctuaryMode || !this.sanctuaryGroup?.visible) return null;
    if (this.portalPhase === 'exiting' || this.portalPhase === 'gone') return null;
    if (this.locoMode !== 'idle') return null;
    if (this.worldPose === 'sit' && this.idleActivity === 'gaming') return 'gaming';
    if (this.worldPose === 'sit' && this.idleActivity === 'drums') return 'drums';
    if (this.idleActivity === 'music' || this.idleActivity === 'dance') return 'music';
    if (this.worldAnchorKey === 'room:console') return 'console';
    return null;
  }

  _updateHardLightProps(dt, t, targetGlow, targetRim, damp) {
    if (!this.hardLightProps || this.hardLightProps.size === 0) return;
    const desired = this._resolveActiveHardLightKey();
    this.hardLightActiveKey = desired;

    const glowHex = `#${targetGlow.getHexString()}`;
    const rimHex = `#${targetRim.getHexString()}`;
    let activeLightEntry = null;
    let activeLightStrength = 0;

    for (const [key, entry] of this.hardLightProps.entries()) {
      const target = key === desired ? 1 : 0;
      if (this.reducedMotion) {
        entry.progress = target;
      } else {
        const rate = target > entry.progress ? 1.65 : 2.25;
        if (entry.progress < target) entry.progress = Math.min(target, entry.progress + dt * rate);
        else if (entry.progress > target) entry.progress = Math.max(target, entry.progress - dt * rate);
      }

      const p = entry.progress;
      const visible = p > 0.004;
      entry.root.visible = visible;
      if (!visible) continue;

      const s = p * p * (3 - 2 * p);
      const shimmer = (p > 0.02 && p < 0.98 && !this.reducedMotion)
        ? (0.90 + 0.10 * Math.sin(t * 34 + p * 12))
        : 1.0;

      // Materialize upward from the emitter plane with slight horizontal crispness
      const sy = Math.max(0.02, s);
      const sxz = 0.72 + 0.28 * s;
      entry.body.scale.set(sxz, sy, sxz);
      entry.body.position.y = entry.scalePivotY * (1 - sy);

      for (const m of entry.fillMats) {
        m.opacity = (m.userData.baseOpacity ?? 0.25) * s * shimmer;
      }
      for (const m of entry.edgeMats) {
        m.opacity = (m.userData.baseOpacity ?? 0.90) * Math.min(1, s * 1.15) * shimmer;
      }
      for (const m of entry.screenMats) {
        m.opacity = (m.userData.baseOpacity ?? 0.90) * s * shimmer;
      }

      // Vertical hard-light emitter scan ring sweeps brightly while summoning or dissolving
      const transitionGlow = Math.sin(p * Math.PI);
      entry.scanRing.visible = transitionGlow > 0.02;
      if (entry.scanRing.visible) {
        entry.scanRing.position.set(
          entry.scanPos[0],
          THREE.MathUtils.lerp(entry.scanY0, entry.scanY1, s),
          entry.scanPos[2],
        );
        const rScale = 0.85 + 0.22 * transitionGlow;
        entry.scanRing.scale.setScalar(rScale);
        entry.scanMat.color.lerp(targetGlow, damp);
        entry.scanMat.opacity = 0.88 * transitionGlow;
      }

      // Per-prop live motion while materialized
      if (!this.reducedMotion) {
        if (key === 'console') {
          this.sanctuaryHoloClock += dt;
          if (this.sanctuaryHoloClock >= 0.12) {
            this.sanctuaryHoloClock = 0;
            this._updateSanctuaryHoloCanvas(t, glowHex, rimHex);
          }
          for (let i = 0; i < this.sanctuaryConsoleRings.length; i++) {
            const cr = this.sanctuaryConsoleRings[i];
            cr.rotation.z = t * (i === 0 ? 1.4 : -1.05);
            cr.rotation.y = t * (i === 0 ? 0.6 : -0.8);
          }
        } else if (key === 'gaming') {
          this.sanctuaryGameClock += dt;
          if (this.sanctuaryGameClock >= 0.10) {
            this.sanctuaryGameClock = 0;
            this._updateSanctuaryGameCanvas(t, glowHex, rimHex);
          }
          if (this.sanctuaryGamepadGroup) {
            this.sanctuaryGamepadGroup.position.y = 0.70 + Math.sin(t * 4.2) * 0.012;
            this.sanctuaryGamepadGroup.rotation.z = Math.sin(t * 3.1) * 0.07;
          }
        } else if (key === 'drums') {
          for (const dp of this.sanctuaryDrumPads) {
            const beat = Math.pow(Math.max(0, Math.sin(t * 6.4 + dp.phase)), 6);
            dp.mesh.position.y = dp.baseY - beat * 0.016;
            const pulseS = 1 + beat * 0.09;
            dp.mesh.scale.set(pulseS, 1, pulseS);
          }
        } else if (key === 'music') {
          for (const b of this.sanctuaryEqBars) {
            const wave = 0.35 + 0.65 * Math.abs(Math.sin(t * 4.4 + b.idx * 0.48) * Math.cos(t * 1.9 - b.idx * 0.22));
            b.mesh.scale.y = wave;
            b.mesh.position.y = 0.05 + wave * 0.31;
          }
          for (let i = 0; i < this.sanctuaryEqRings.length; i++) {
            const ring = this.sanctuaryEqRings[i];
            ring.rotation.z = t * (i === 0 ? 0.65 : -0.48);
          }
        }
      }

      if (s > activeLightStrength) {
        activeLightStrength = s;
        activeLightEntry = entry;
      }
    }

    if (this.hardLightLight) {
      if (activeLightEntry && activeLightStrength > 0.02) {
        this._tmpVec3.set(
          activeLightEntry.lightOffset[0],
          activeLightEntry.lightOffset[1],
          activeLightEntry.lightOffset[2],
        );
        activeLightEntry.parent.localToWorld(this._tmpVec3);
        this.sanctuaryGroup.worldToLocal(this._tmpVec3);
        this.hardLightLight.position.lerp(this._tmpVec3, 1 - Math.exp(-9 * dt));
        this.hardLightLight.color.lerp(targetGlow, damp);
        this.hardLightLight.intensity = THREE.MathUtils.lerp(this.hardLightLight.intensity, 1.95 * activeLightStrength, damp);
      } else {
        this.hardLightLight.intensity = THREE.MathUtils.lerp(this.hardLightLight.intensity, 0, damp);
      }
    }
  }

  _updateSanctuaryHoloCanvas(t, glowHex, rimHex) {
    const ctx = this.sanctuaryHoloCtx;
    if (!ctx || !this.sanctuaryHoloTex) return;
    const W = 256;
    const H = 144;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(7, 14, 28, 0.72)';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = glowHex;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2;
    ctx.strokeRect(3, 3, W - 6, H - 6);

    // Top telemetry status header
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = glowHex;
    ctx.font = 'bold 10px monospace';
    ctx.fillText(`NEON // ${(this.state || 'IDLE').toUpperCase()}`, 12, 20);

    // Orbital ring gauge on left
    ctx.save();
    ctx.translate(48, 78);
    ctx.strokeStyle = rimHex;
    ctx.globalAlpha = 0.4;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, 24, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = glowHex;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.arc(0, 0, 24, t * 0.9, t * 0.9 + Math.PI * 1.15);
    ctx.stroke();
    ctx.restore();

    // Animated telemetry waveform bars on right
    const bars = 14;
    for (let i = 0; i < bars; i++) {
      const h = 10 + Math.abs(Math.sin(t * 2.2 + i * 0.55)) * 38;
      ctx.fillStyle = i % 3 === 0 ? rimHex : glowHex;
      ctx.globalAlpha = 0.72;
      ctx.fillRect(92 + i * 10.5, 108 - h, 6, h);
    }

    // Subtle bottom data line
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(14, 124, 96, 3);
    ctx.fillStyle = glowHex;
    ctx.fillRect(118, 124, 48 + Math.sin(t * 1.4) * 18, 3);
    ctx.globalAlpha = 1;
    this.sanctuaryHoloTex.needsUpdate = true;
  }

  _updateSanctuaryRoom(dt, t, targetGlow, targetRim, damp) {
    if (!this.sanctuaryGroup || !this.sanctuaryMode) return;
    if (this.sanctuaryDaisRingMat) this.sanctuaryDaisRingMat.color.lerp(targetGlow, damp);
    if (this.sanctuaryInnerRingMat) this.sanctuaryInnerRingMat.color.lerp(targetRim, damp);
    if (this.sanctuaryAccentMat) this.sanctuaryAccentMat.color.lerp(targetGlow, damp);
    if (this.sanctuaryCoveMat) this.sanctuaryCoveMat.color.lerp(targetGlow, damp);
    if (this.sanctuaryMotesMat) this.sanctuaryMotesMat.color.lerp(targetGlow, damp);
    if (this.sanctuaryPrismMat) {
      this.sanctuaryPrismMat.emissive.lerp(targetGlow, damp);
      this.sanctuaryPrismMat.color.lerp(targetGlow, damp);
      const consoleOn = this.hardLightActiveKey === 'console' ? 1.15 : 0.45;
      this.sanctuaryPrismMat.emissiveIntensity = THREE.MathUtils.lerp(this.sanctuaryPrismMat.emissiveIntensity, consoleOn, damp);
    }
    if (!this.reducedMotion) {
      if (this.sanctuaryInnerRing) this.sanctuaryInnerRing.rotation.z = t * 0.24;
      if (this.sanctuaryPrism) {
        const spin = this.hardLightActiveKey === 'console' ? 1.55 : 0.62;
        this.sanctuaryPrism.rotation.y += dt * spin;
        this.sanctuaryPrism.rotation.x = Math.sin(t * 0.9) * 0.25;
        this.sanctuaryPrism.position.y = 0.94 + Math.sin(t * 1.8) * 0.032;
      }
      if (this.sanctuaryMotes) {
        this.sanctuaryMotes.rotation.y = t * 0.035;
        this.sanctuaryMotes.position.y = Math.sin(t * 0.45) * 0.05;
      }
    }
    this._updateHardLightProps(dt, t, targetGlow, targetRim, damp);
  }

  _clearSanctuaryClip() {
    if (this.canvas && this._sanctuaryClipKey !== '') {
      this.canvas.style.clipPath = '';
      this._sanctuaryClipKey = '';
    }
  }

  _updateGroundShadows(dt) {
    if (!this.groundShadowGroup || !this.keyLight) return;

    if (!this.worldMode) {
      this.groundShadowGroup.visible = false;
      this.groundShadowAlpha = 0;
      return;
    }

    const s = Math.max(0.08, this.worldScale);
    const rx = this.worldPos.x;
    const ry = this.worldPos.y;
    const rz = this.worldPos.z;

    // Keep soft overhead diffuse key light & subtle floor bounce tracking Neon cleanly
    this.keyLight.target.position.set(rx, ry + 0.85 * s, rz);
    this.keyLight.position.set(rx, ry + 4.4 * s, rz + 1.55 * s);
    this.keyLight.target.updateMatrixWorld();
    if (this.plinthBounce) {
      this.plinthBounce.position.set(rx, ry + 0.16 * s, rz + 0.28 * s);
    }

    let targetAlpha = 0;
    const vaultPhase = this.vaultState?.phase || '';
    const isClimbingVert = (this.locoMode === 'climb' && this.climbActiveType === 'climb-v')
      || (this.locoMode === 'edge-vault' && vaultPhase === 'climb-down' && this.vaultState?.downActiveType === 'climb-v');
    const isAirborneVault = this.locoMode === 'edge-vault'
      && (vaultPhase === 'hop-out' || vaultPhase === 'wrap' || vaultPhase === 'hop-in');
    const isGroundedPose = this.mode === '3d' && Boolean(this.activeRig)
      && (this.worldPose === 'stand' || this.worldPose === 'sit')
      && !isClimbingVert && !isAirborneVault;
    if (isGroundedPose) {
      const poseWeight = this.worldPose === 'sit' ? 0.58 : 1.0;
      if (this.portalPhase === 'present') {
        targetAlpha = poseWeight;
      } else if (this.portalPhase === 'entering') {
        const hasRealEnter = Boolean(this.activeRig?.actions.has('portal_entrance'));
        const t = this.portalClock;
        const t0 = hasRealEnter ? 1.05 + PORTAL_ENTRANCE.openSeconds : 0.35;
        const t1 = hasRealEnter ? 2.35 + PORTAL_ENTRANCE.openSeconds : 1.05;
        targetAlpha = THREE.MathUtils.clamp((t - t0) / (t1 - t0), 0, 1) * poseWeight;
      } else if (this.portalPhase === 'exiting') {
        const hasRealExit = Boolean(this.activeRig?.actions.has('portal_exit'));
        const t = this.portalClock;
        const t0 = hasRealExit ? 1.70 : 0.25;
        const t1 = hasRealExit ? 3.25 : 0.95;
        targetAlpha = (1 - THREE.MathUtils.clamp((t - t0) / (t1 - t0), 0, 1)) * poseWeight;
      }
    }

    const hopLift = Math.max(0, (this.rigAnchor.position.y - this.worldPos.y) / s);
    if (hopLift > 0.005) {
      targetAlpha *= Math.max(0.32, 1 - hopLift * 1.45);
    }

    if (this.reducedMotion) {
      this.groundShadowAlpha = targetAlpha;
    } else {
      const rate = 1 - Math.exp(-10.0 * dt);
      this.groundShadowAlpha = THREE.MathUtils.lerp(this.groundShadowAlpha, targetAlpha, rate);
    }

    const showShadow = this.groundShadowAlpha > 0.005;
    this.groundShadowGroup.visible = showShadow;
    if (!showShadow) return;

    this.groundShadowGroup.position.set(rx, ry, rz);
    this.groundShadowGroup.rotation.y = this.currentBodyYaw;
    this.groundShadowGroup.scale.setScalar(s);

    const hopScale = Math.max(0.68, 1 - hopLift * 0.52);
    this.contactShadowMesh.scale.set(hopScale, hopScale, 1);
    this.contactCoreMesh.scale.set(hopScale, hopScale, 1);
    this.contactShadowMat.opacity = 0.82 * this.groundShadowAlpha;
    this.contactCoreMat.opacity = 0.90 * this.groundShadowAlpha;
  }

  _bindCanvasInput() {
    if (!this.canvas) return;
    this._bindPointerElement(this.canvas);
    if (this.worldHitboxEl) {
      this._bindPointerElement(this.worldHitboxEl);
    }
  }

  _bindPointerElement(targetEl) {
    targetEl.style.touchAction = 'pan-y';
    targetEl.style.cursor = 'grab';

    targetEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.isDragging = true;
      this.dragMoved = false;
      this.dragStartX = e.clientX;
      targetEl.style.cursor = 'grabbing';
      try { targetEl.setPointerCapture(e.pointerId); } catch {}
    });

    targetEl.addEventListener('pointermove', (e) => {
      if (!this.isDragging) return;
      const dx = e.clientX - this.dragStartX;
      if (Math.abs(dx) > 5) this.dragMoved = true;
      this.dragTargetYaw = THREE.MathUtils.clamp(dx * 0.008, -0.95, 0.95);
    });

    const endDrag = (e) => {
      if (!this.isDragging) return;
      e?.stopPropagation?.();
      this.isDragging = false;
      targetEl.style.cursor = 'grab';
      if (!this.dragMoved) {
        this.triggerReaction('poke', { x: 0, y: 0.05 });
        this.onInteract('tap-neon');
      }
      this.dragTargetYaw = 0;
    };
    targetEl.addEventListener('pointerup', endDrag);
    targetEl.addEventListener('pointercancel', endDrag);
  }

  mount(hostEl, framingKey = 'hero', { worldMode = false, worldProvider = null } = {}) {
    if (!hostEl) return;
    this._goneCleared = false;
    const prevWorldMode = this.worldMode;
    this.worldMode = Boolean(worldMode);
    this.worldProvider = this.worldMode ? worldProvider : null;

    if (this.worldMode) {
      if (!prevWorldMode) this.worldSnapNext = true;
      if (this.habitatGroup) this.habitatGroup.visible = false;
      if (this.worldMaskGroup) this.worldMaskGroup.visible = true;
      if (this.canvas) {
        this.canvas.style.pointerEvents = 'none';
        this.canvas.style.cursor = 'default';
      }
    } else {
      this.sanctuaryMode = false;
      this.sanctuaryRect = null;
      this.sanctuaryLastRect = null;
      if (this.sanctuaryGroup) this.sanctuaryGroup.visible = false;
      if (this.scene) this.scene.fog = null;
      this._clearSanctuaryClip();
      if (this.worldMaskGroup) this.worldMaskGroup.visible = false;
      if (this.groundShadowGroup) this.groundShadowGroup.visible = false;
      this.groundShadowAlpha = 0;
      if (this.keyLight) {
        this.keyLight.castShadow = false;
        this.keyLight.position.set(-1.4, 3.2, 3.1);
        this.keyLight.target.position.set(0, 0.85, 0);
      }
      this.rigAnchor.position.set(0, 0, 0);
      this.rigAnchor.scale.setScalar(1);
      this.worldBenchWanted = false;
      if (this.phoneBench) { this.phoneBench.root.visible = false; this.phoneBench.progress = 0; this.phoneBench.lean = 0; }
      this.worldPose = 'stand';
      this.worldYawOffset = 0;
      this.worldGoalYawOffset = 0;
      if (this.canvas) {
        this.canvas.style.pointerEvents = 'auto';
        this.canvas.style.cursor = 'grab';
      }
      if (this.worldHitboxEl) {
        this.worldHitboxEl.style.display = 'none';
        if (this.worldHitboxEl.parentNode) this.worldHitboxEl.remove();
      }
      this.setFraming(framingKey);
      if (prevWorldMode) this._applyStateAnimation();
    }

    if (this.host === hostEl) {
      if (this.worldMode && this.worldHitboxEl && this.worldHitboxEl.parentNode !== hostEl) {
        hostEl.appendChild(this.worldHitboxEl);
      }
      this._resize();
      requestAnimationFrame(() => this._resize());
      return;
    }
    if (this.host) {
      this.resizeObserver?.unobserve(this.host);
    }
    this.host = hostEl;
    if (this.webglReady && this.canvas) {
      hostEl.appendChild(this.canvas);
      if (this.worldMode && this.worldHitboxEl) {
        hostEl.appendChild(this.worldHitboxEl);
      }
      this.canvas.style.display = this.mode === '3d' ? 'block' : 'none';
      this.resizeObserver.observe(hostEl);
      this._resize();
      requestAnimationFrame(() => this._resize());
    }
  }

  setMode(mode) {
    this.mode = mode === '2d' ? '2d' : '3d';
    if (this.canvas) {
      this.canvas.style.display = this.mode === '3d' ? 'block' : 'none';
    }
    if (this.mode === '3d') {
      this._resize();
      if (!this.activeRig) this.loadModel(this.modelKey);
      else this.onStatus({ phase: 'ready', model: this.modelKey, clip: this.currentClipName });
    } else {
      this.onStatus({ phase: '2d', model: this.modelKey });
    }
    this._syncLoopState();
  }

  setFraming(framingKey) {
    if (this.worldMode) return;
    const f = FRAMINGS[framingKey] || FRAMINGS.hero;
    this.framingKey = framingKey;
    this.camGoalPos.set(f.pos[0], f.pos[1], f.pos[2]);
    this.camGoalTarget.set(f.target[0], f.target[1], f.target[2]);
    this.camGoalFov = f.fov;
    if (this.habitatGroup) {
      this.habitatGroup.visible = Boolean(f.plinth);
    }
  }

  _makeRoundedPlaneGeo(w, h, r = 0, topOnly = false) {
    const hw = Math.max(0.002, w * 0.5);
    const hh = Math.max(0.002, h * 0.5);
    const cr = Math.min(Math.max(0, r), hw * 0.95, hh * 0.95);
    const br = topOnly ? 0 : cr;
    const s = new THREE.Shape();
    s.moveTo(-hw + br, -hh);
    s.lineTo(hw - br, -hh);
    if (br > 0.001) s.quadraticCurveTo(hw, -hh, hw, -hh + br);
    s.lineTo(hw, hh - cr);
    if (cr > 0.001) s.quadraticCurveTo(hw, hh, hw - cr, hh);
    s.lineTo(-hw + cr, hh);
    if (cr > 0.001) s.quadraticCurveTo(-hw, hh, -hw, hh - cr);
    s.lineTo(-hw, -hh + br);
    if (br > 0.001) s.quadraticCurveTo(-hw, -hh, -hw + br, -hh);
    return new THREE.ShapeGeometry(s, 6);
  }

  _syncWorldSurfaces(surfaces, hostRect, visW, visH) {
    const W = Math.max(1, hostRect.width);
    const H = Math.max(1, hostRect.height);
    const list = surfaces || [];

    // Grow pool as needed
    while (this.worldMaskPool.length < list.length) {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.worldMaskMat);
      mesh.renderOrder = -10;
      mesh.frustumCulled = false;
      mesh.userData.geoKey = '';
      this.worldMaskGroup.add(mesh);
      this.worldMaskPool.push(mesh);
    }

    for (let i = 0; i < this.worldMaskPool.length; i++) {
      const mesh = this.worldMaskPool[i];
      if (i >= list.length) {
        mesh.visible = false;
        continue;
      }
      const surf = list[i];
      const r = surf.rect;
      if (!r || r.width < 4 || r.height < 4) {
        mesh.visible = false;
        continue;
      }
      const relLeft = r.left - hostRect.left;
      const relTop = r.top - hostRect.top;
      const w3 = (r.width / W) * visW;
      const h3 = (r.height / H) * visH;
      const x3 = (((relLeft + r.width * 0.5) / W) - 0.5) * visW;
      const y3 = (0.5 - ((relTop + r.height * 0.5) / H)) * visH;
      const rad3 = ((surf.radius || 0) / H) * visH;
      const topOnly = Boolean(surf.topOnly);
      const geoKey = `${w3.toFixed(3)}_${h3.toFixed(3)}_${rad3.toFixed(3)}_${topOnly ? 1 : 0}`;
      if (mesh.userData.geoKey !== geoKey) {
        mesh.geometry?.dispose?.();
        mesh.geometry = this._makeRoundedPlaneGeo(w3, h3, rad3, topOnly);
        mesh.userData.geoKey = geoKey;
      }
      mesh.position.set(x3, y3, surf.z ?? 0);
      mesh.visible = true;
    }
  }

  _measureRigSeatY() {
    if (!this.activeRig || !this.activeRig.hips) return 0.52;
    this.activeRig.wrapper.updateMatrixWorld(true);
    this.activeRig.hips.getWorldPosition(this._tmpVec3);
    this.rigAnchor.worldToLocal(this._tmpVec3);
    return THREE.MathUtils.clamp(this._tmpVec3.y, 0.34, 0.82);
  }

  _syncWorldLayout(dt) {
    if (!this.host || !this.worldProvider) return;
    const hostRect = this.host.getBoundingClientRect();
    const W = hostRect.width;
    const H = hostRect.height;
    if (W < 4 || H < 4) return;

    const visH = 2 * Math.tan(THREE.MathUtils.degToRad(this.worldFov * 0.5)) * this.worldCameraZ;
    const visW = visH * (W / H);

    const layout = this.worldProvider(hostRect);
    if (!layout) return;

    const hasLiveRoom = Boolean(layout.roomRect && layout.roomRect.width > 120 && layout.roomRect.height > 120);
    const activeRoomRect = hasLiveRoom
      ? layout.roomRect
      : ((this.portalPhase === 'exiting' && this.sanctuaryLastRect) ? this.sanctuaryLastRect : null);
    const useSanctuary = Boolean(activeRoomRect && activeRoomRect.width > 120 && activeRoomRect.height > 120);
    if (useSanctuary) {
      this.sanctuaryMode = true;
      this.sanctuaryRect = activeRoomRect;
      if (hasLiveRoom) this.sanctuaryLastRect = layout.roomRect;
      // Show the opaque 3D sanctuary set ONLY when the room panel is actually on screen;
      // during non-blocking v44 exits onto full-width Neon-hidden pages, keep the background transparent
      // so Projects/Workbench/Settings stay 100% visible while Neon portals out cleanly!
      if (this.sanctuaryGroup) this.sanctuaryGroup.visible = hasLiveRoom;
      if (this.habitatGroup) this.habitatGroup.visible = false;
      this.worldMaskGroup.visible = false;
    } else {
      if (this.sanctuaryMode) {
        this.sanctuaryMode = false;
        this.sanctuaryRect = null;
        if (this.sanctuaryGroup) this.sanctuaryGroup.visible = false;
        if (this.scene) this.scene.fog = null;
        this._clearSanctuaryClip();
      }
      this._syncWorldSurfaces(layout.surfaces, hostRect, visW, visH);
    }

    const a = layout.anchor;
    // Only an anchor that asks for it (the phone's seat on the message box) gets the bench.
    this.worldBenchWanted = Boolean(a && a.bench);
    if (!a) return;

    const nextPose = a.pose || 'stand';
    const isSidePeek = nextPose === 'peek-side' || nextPose === 'peek-side-left' || nextPose === 'peek-side-right';
    const nextKey = a.key || `${nextPose}:${Math.round(a.xPx / 24)}:${Math.round(a.yPx / 24)}`;
    const inPortal = this.portalPhase === 'entering' || this.portalPhase === 'exiting';

    let goalX;
    let goalY;
    let goalZ;
    let targetScale;
    let floorY3;
    let climbEdgeX3 = null;
    let goalYaw;
    let rollGoal = a.rollOffset ?? 0;
    let depthDist;
    let visWAtZ;

    if (useSanctuary) {
      const r = activeRoomRect;
      const aspect = Math.max(0.45, r.width / Math.max(1, r.height));
      const narrowBoost = aspect < 0.96 ? (0.96 - aspect) * 1.25 : 0;
      const sp = a.sanctuaryPos || { x: 0, y: 0.028, z: 0.22, scale: 1.0 };
      const followX = this.worldSnapNext ? sp.x : this.worldPos.x;
      const followZ = this.worldSnapNext ? sp.z : this.worldPos.z;
      // Gentle clamped camera follow: keeps the center dais hero composition untouched while keeping Neon well-framed at the bench, console, or window!
      const depthShift = THREE.MathUtils.clamp((0.22 - followZ) * 0.34, 0, 0.56);
      const baseZ = (r.hasDock ? 4.22 : 4.08) + narrowBoost - depthShift;
      const camDamp = 1 - Math.exp(-4.2 * dt);
      const gx = this.reducedMotion ? 0 : this.gazeCurrent.x * 0.12;
      const gy = this.reducedMotion ? 0 : this.gazeCurrent.y * 0.04;
      const trackCamX = THREE.MathUtils.clamp(followX * 0.24, -0.44, 0.44);
      const trackTargetX = THREE.MathUtils.clamp(followX * 0.42, -0.68, 0.68);
      const trackTargetZ = -0.15 - THREE.MathUtils.clamp((0.22 - followZ) * 0.36, 0, 0.58);
      const goalCamX = trackCamX + gx;
      const goalCamY = (r.hasDock ? 1.18 : 1.16) + gy;
      const goalTargetY = (r.hasDock ? 0.80 : 0.89) + (this.worldPose === 'sit' ? -0.06 : 0);
      if (this.worldSnapNext) {
        this.sanctuaryCamPos.set(goalCamX, goalCamY, baseZ);
        this.sanctuaryCamTarget.set(trackTargetX, goalTargetY, trackTargetZ);
      } else {
        this.sanctuaryCamPos.x = THREE.MathUtils.lerp(this.sanctuaryCamPos.x, goalCamX, camDamp);
        this.sanctuaryCamPos.y = THREE.MathUtils.lerp(this.sanctuaryCamPos.y, goalCamY, camDamp);
        this.sanctuaryCamPos.z = THREE.MathUtils.lerp(this.sanctuaryCamPos.z, baseZ, camDamp);
        this.sanctuaryCamTarget.x = THREE.MathUtils.lerp(this.sanctuaryCamTarget.x, trackTargetX, camDamp);
        this.sanctuaryCamTarget.y = THREE.MathUtils.lerp(this.sanctuaryCamTarget.y, goalTargetY, camDamp);
        this.sanctuaryCamTarget.z = THREE.MathUtils.lerp(this.sanctuaryCamTarget.z, trackTargetZ, camDamp);
      }
      this.camera.fov = this.sanctuaryFov;
      this.camera.aspect = r.width / Math.max(1, r.height);
      this.camera.updateProjectionMatrix();
      this.camera.position.copy(this.sanctuaryCamPos);
      this.camera.lookAt(this.sanctuaryCamTarget);
      this.camera.updateMatrixWorld(true);

      goalX = sp.x;
      goalY = sp.y;
      goalZ = sp.z;
      targetScale = sp.scale ?? 1.0;
      floorY3 = sp.floorY ?? sp.y;
      goalYaw = a.yawOffset ?? -0.06;
      depthDist = Math.max(0.8, this.sanctuaryCamPos.z - goalZ);
      visWAtZ = 2 * Math.tan(THREE.MathUtils.degToRad(this.sanctuaryFov * 0.5)) * depthDist * this.camera.aspect;
    } else {
      goalZ = a.z ?? ((nextPose === 'peek-top' || isSidePeek) ? -0.44 : 0.16);
      // Only enable z=0 depth occlusion planes when explicitly peeking behind a card — never during front standing or portal entrance/exit!
      this.worldMaskGroup.visible = Boolean(this.worldMode && !inPortal && goalZ < 0);

      // Perspective-exact mapping at the character's true Z depth so peeking behind z=0 stays pixel-accurate!
      depthDist = Math.max(0.5, this.worldCameraZ - goalZ);
      const visHAtZ = 2 * Math.tan(THREE.MathUtils.degToRad(this.worldFov * 0.5)) * depthDist;
      visWAtZ = visHAtZ * (W / H);

      const targetHeight3 = (Math.max(88, a.heightPx || 240) / H) * visHAtZ;
      targetScale = targetHeight3 / 1.72;

      const anchorX3 = ((a.xPx / W) - 0.5) * visWAtZ;
      const anchorY3 = (0.5 - (a.yPx / H)) * visHAtZ;

      let yOffset = 0;
      if (nextPose === 'sit') {
        const hasSitClip = Boolean(this._sitClipName());
        if (hasSitClip) {
          const seatLocalY = this.modelKey === 'mixamo65' ? this._measureRigSeatY() : 0.44;
          // On a card top rim, lower hips onto the rim; on the floor, stay grounded on the baseline
          yOffset = a.kind === 'floor' ? 0 : -Math.max(0.28, seatLocalY - 0.08) * targetScale;
        } else {
          yOffset = 0;
        }
      } else if (nextPose === 'peek-top') {
        const duckExtra = Number(a.peekDuck || 0);
        yOffset = -(0.96 + duckExtra) * targetScale;
      } else if (isSidePeek) {
        yOffset = -0.58 * targetScale;
        if (a.rollOffset === undefined) {
          rollGoal = nextPose === 'peek-side-left' ? 0.14 : -0.14;
        }
      } else {
        yOffset = 0;
      }

      goalX = anchorX3;
      goalY = anchorY3 + yOffset;
      floorY3 = typeof a.floorYPx === 'number'
        ? (0.5 - (a.floorYPx / H)) * visHAtZ
        : goalY;
      climbEdgeX3 = typeof a.climbEdgeXPx === 'number'
        ? ((a.climbEdgeXPx / W) - 0.5) * visWAtZ
        : null;

      // Compensate for off-axis perspective camera yaw so a given inward yawOffset looks genuinely turned toward center
      const perspCompYaw = Math.atan2(-anchorX3, depthDist);
      goalYaw = perspCompYaw + (a.yawOffset ?? 0);
    }

    const poseChanged = nextPose !== this.worldPose;
    const nextActivity = a.activity || null;
    const activityChanged = nextActivity !== this.idleActivity;
    const seqChanged = a.transitionSeq !== undefined && a.transitionSeq !== this.worldTransitionSeq;
    const anchorChanged = nextKey !== this.worldAnchorKey || seqChanged;
    const dist = Math.hypot(goalX - this.worldPos.x, goalY - this.worldPos.y);

    if (this.worldSnapNext) {
      this._cancelLocomotion();
      this.worldPos.set(goalX, goalY, goalZ);
      this.worldScale = targetScale;
      this.worldYawOffset = goalYaw;
      if (!inPortal) this.currentBodyYaw = this.dragYaw + goalYaw;
      this.worldRoll = rollGoal;
      this.worldSnapNext = false;
      this.worldPose = nextPose;
      this.idleActivity = nextActivity;
      this.worldPerchKind = a.kind || 'floor';
      this.worldClimbEdgeX = climbEdgeX3;
      this.worldClimbEdgeSide = a.climbEdgeSide || 'left';
      this.worldAnchorKey = nextKey;
      this.sanctuarySeatedApproach = (useSanctuary && nextPose === 'sit' && a.sanctuaryPos?.approach)
        ? { ...a.sanctuaryPos.approach }
        : null;
      if (a.transitionSeq !== undefined) this.worldTransitionSeq = a.transitionSeq;
      this._applyStateAnimation();
    } else {
      if (anchorChanged) {
        const sp = useSanctuary ? (a.sanctuaryPos || null) : null;
        const xzDist = Math.hypot(goalX - this.worldPos.x, goalZ - this.worldPos.z);
        const sameDepth = Math.abs(goalZ - this.worldPos.z) < 0.08;
        const transition = a.transition || '';
        const verticalDiff = Math.abs(goalY - this.worldPos.y);

        if (this.reducedMotion) {
          this._cancelLocomotion();
          this.worldPos.set(goalX, goalY, goalZ);
          this.worldPose = nextPose;
          this.idleActivity = nextActivity;
          this.sanctuarySeatedApproach = (useSanctuary && nextPose === 'sit' && sp?.approach)
            ? { ...sp.approach }
            : null;
          this._applyStateAnimation({ fade: 0.22 });
        } else if (useSanctuary && !inPortal && (transition === 'sanctuary-walk' || transition === 'walk' || xzDist > 0.08)) {
          // True 3D XZ Tech Sanctuary locomotion: stand cleanly off bench -> walk across floor depth -> turn & sit on arrival!
          const wasSeated = this.worldPose === 'sit';
          const leaveApproach = wasSeated ? this.sanctuarySeatedApproach : null;
          this._cancelLocomotion();

          const waypoints = [];
          let curX = this.worldPos.x;
          let curZ = this.worldPos.z;

          if (leaveApproach && Math.hypot(leaveApproach.x - curX, leaveApproach.z - curZ) > 0.05) {
            waypoints.push({
              type: 'stand-up',
              startX: curX,
              startY: this.worldPos.y,
              startZ: curZ,
              x: leaveApproach.x,
              y: this._sanctuaryFloorY(leaveApproach.x, leaveApproach.z),
              z: leaveApproach.z,
              clock: 0,
              dur: 0.34,
            });
            curX = leaveApproach.x;
            curZ = leaveApproach.z;
          }

          const destApproach = (nextPose === 'sit' && sp?.approach) ? sp.approach : null;
          const walkTargetX = destApproach ? destApproach.x : goalX;
          const walkTargetZ = destApproach ? destApproach.z : goalZ;

          if (Math.hypot(walkTargetX - curX, walkTargetZ - curZ) > 0.05) {
            waypoints.push({
              type: 'walk-xz',
              x: walkTargetX,
              z: walkTargetZ,
            });
            curX = walkTargetX;
            curZ = walkTargetZ;
          }

          if (destApproach) {
            waypoints.push({
              type: 'turn-and-sit',
              startX: curX,
              startY: this._sanctuaryFloorY(curX, curZ),
              startZ: curZ,
              x: goalX,
              y: goalY,
              z: goalZ,
              yaw: goalYaw,
              clock: 0,
              dur: 0.52,
            });
          }

          this.sanctuarySeatedApproach = destApproach ? { ...destApproach } : null;

          if (waypoints.length > 0) {
            this.locoMode = 'sanctuary-walk';
            this.sanctuaryWaypoints = waypoints;
            this.sanctuaryActiveStep = '';
            this.sanctuaryArriveYaw = goalYaw;
            this.sanctuaryArrivePose = nextPose;
            this.sanctuaryArriveActivity = nextActivity;
            this.worldPose = 'stand';
            this.idleActivity = null;
          } else {
            this.worldPose = nextPose;
            this.idleActivity = nextActivity;
            this.worldGoalYawOffset = goalYaw;
            this._applyStateAnimation({ fade: 0.32 });
          }
        } else if (!inPortal && transition === 'edge-vault') {
          // Walk to the nearest screen edge -> short little hop over the edge -> wrap -> short little hop back in -> walk to destination
          // If currently elevated on a card top, climb cleanly down the card edge first (zero diagonal Y gliding)
          const wasElevated = this.worldPerchKind === 'card-top' || Math.abs(this.worldPos.y - floorY3) > 0.06;
          const downEdgeX = this.worldClimbEdgeX ?? this.worldPos.x;
          const downEdgeSide = this.worldClimbEdgeSide || 'left';
          this._cancelLocomotion();
          const edgeDir = a.edgeDir || (this.worldPos.x < 0 ? -1 : 1);
          const halfVisW = visWAtZ * 0.5;
          const margin = Math.max(0.16, 0.44 * targetScale);
          const edgeInset = Math.min(halfVisW * 0.12, Math.max(0.05, (24 / Math.max(320, W)) * visWAtZ));
          const takeoffX = edgeDir * (halfVisW - edgeInset);
          const rawLandX = -edgeDir * (halfVisW - edgeInset);
          const needsWalkIn = (goalX - rawLandX) * edgeDir > 0.025;
          const landX = needsWalkIn ? rawLandX : goalX;

          const downWaypoints = [];
          if (wasElevated) {
            if (Math.abs(downEdgeX - this.worldPos.x) > 0.025) {
              downWaypoints.push({ type: 'rim-step', x: downEdgeX, y: this.worldPos.y, z: goalZ, edgeSide: downEdgeSide });
            }
            downWaypoints.push({ type: 'climb-v', x: downEdgeX, y: floorY3, z: goalZ, edgeSide: downEdgeSide, dir: -1 });
          }

          let initPhase = 'walk-out';
          if (downWaypoints.length > 0) {
            initPhase = 'climb-down';
          } else if ((takeoffX - this.worldPos.x) * edgeDir <= 0.025) {
            initPhase = 'hop-out';
          }

          this.locoMode = 'edge-vault';
          this.worldPose = nextPose;
          this.vaultState = {
            phase: initPhase,
            clock: 0,
            hopOutDur: 0.24,
            wrapDur: 0.08,
            hopInDur: 0.26,
            edgeDir,
            edgeInset,
            margin,
            floorY: floorY3,
            downWaypoints,
            downActiveType: '',
            takeoffX,
            hopStartX: this.worldPos.x,
            exitX: edgeDir * (halfVisW + margin),
            enterX: -edgeDir * (halfVisW + margin),
            landX,
            goalX,
            goalY,
            goalZ,
            arriveYaw: goalYaw,
          };
          if (initPhase === 'walk-out') {
            this.walkActive = true;
            this._startWalk();
          } else if (initPhase === 'hop-out') {
            this.pulse = 0.55;
            this.pulseColor.setHex(0x13d9ff);
            this._startVault();
          }
        } else if (
          !inPortal && sameDepth
          && (transition === 'climb' || (verticalDiff > 0.08 && (a.kind === 'card-top' || this.worldPerchKind === 'card-top')))
        ) {
          // Orthogonal card-edge climb path: horizontal floor walk -> straight vertical climb -> card top rim sit (zero diagonal gliding!)
          this._cancelLocomotion();
          const waypoints = [];
          let curX = this.worldPos.x;
          let curY = this.worldPos.y;
          const currentlyElevated = this.worldPerchKind === 'card-top' || Math.abs(curY - floorY3) > 0.06;

          if (currentlyElevated) {
            const downEdgeX = this.worldClimbEdgeX ?? curX;
            const downEdgeSide = this.worldClimbEdgeSide || 'left';
            if (Math.abs(downEdgeX - curX) > 0.025) {
              waypoints.push({ type: 'rim-step', x: downEdgeX, y: curY, z: goalZ, edgeSide: downEdgeSide });
            }
            waypoints.push({ type: 'climb-v', x: downEdgeX, y: floorY3, z: goalZ, edgeSide: downEdgeSide, dir: -1 });
            curX = downEdgeX;
            curY = floorY3;
          }

          const destElevated = a.kind === 'card-top' || Math.abs(goalY - floorY3) > 0.06;
          if (destElevated) {
            const upEdgeX = climbEdgeX3 ?? goalX;
            const upEdgeSide = a.climbEdgeSide || 'left';
            if (Math.abs(upEdgeX - curX) > 0.03) {
              waypoints.push({ type: 'walk-h', x: upEdgeX, y: floorY3, z: goalZ });
            }
            waypoints.push({ type: 'climb-v', x: upEdgeX, y: goalY, z: goalZ, edgeSide: upEdgeSide, dir: 1 });
            if (Math.abs(goalX - upEdgeX) > 0.02) {
              waypoints.push({ type: 'rim-step', x: goalX, y: goalY, z: goalZ, edgeSide: upEdgeSide });
            }
          } else if (Math.abs(goalX - curX) > 0.03) {
            waypoints.push({ type: 'walk-h', x: goalX, y: floorY3, z: goalZ });
          }

          if (waypoints.length > 0) {
            this.locoMode = 'climb';
            this.climbWaypoints = waypoints;
            this.climbArriveYaw = goalYaw;
            this.climbArrivePose = nextPose;
            this.climbActiveType = '';
            this.climbPhase = 0;
            this.worldPose = 'stand';
          } else {
            this.worldPose = nextPose;
            this._applyStateAnimation();
          }
        } else if (!inPortal && (sameDepth || useSanctuary) && transition === 'pose') {
          // Sit right where Neon is / stand back up / switch idle activity in place
          this._cancelLocomotion();
          this.worldPose = nextPose;
          this.idleActivity = nextActivity;
          if (!this._sitClipName()) {
            this.worldHopTimer = 0.24;
            this.worldHopBoost = 0.26;
          }
          this._applyStateAnimation({ fade: 0.34 });
        } else if (!inPortal && sameDepth && nextPose === 'stand' && Math.abs(goalX - this.worldPos.x) > 0.04) {
          // Strictly horizontal full-profile (~90 deg) brisk floor walk
          this._cancelLocomotion();
          this.idleActivity = nextActivity;
          this.locoMode = 'walk';
          this.walkActive = true;
          this.walkArriveYaw = goalYaw;
          this.worldPose = 'stand';
          this._startWalk();
        } else if (dist > 0.28 && !this.reducedMotion) {
          // Depth / peek transitions (e.g. mobile behind-card peeks) keep the short hop arc
          this._cancelLocomotion();
          this.idleActivity = nextActivity;
          this.worldHopTimer = this.worldHopDuration;
          this.worldHopBoost = 1.0;
          this.worldPose = nextPose;
        } else {
          this.idleActivity = nextActivity;
        }
      }

      this.worldAnchorKey = nextKey;
      if (a.transitionSeq !== undefined) this.worldTransitionSeq = a.transitionSeq;
      this.worldPerchKind = a.kind || this.worldPerchKind;
      if (climbEdgeX3 !== null) {
        this.worldClimbEdgeX = climbEdgeX3;
        this.worldClimbEdgeSide = a.climbEdgeSide || this.worldClimbEdgeSide;
      }
      if ((poseChanged || activityChanged) && this.locoMode === 'idle') {
        this.worldPose = nextPose;
        this.idleActivity = nextActivity;
        if (this.reactionTimer <= 0) this._applyStateAnimation({ fade: 0.34 });
      }
    }

    this.worldGoalScale = targetScale;
    this.worldGoalRoll = rollGoal;

    const damp = 1 - Math.exp(-10.5 * dt);
    let locoArcY = 0;
    this.locoRoll = 0;
    this.vaultScaleX = THREE.MathUtils.lerp(this.vaultScaleX, 1.0, damp);
    this.vaultScaleY = THREE.MathUtils.lerp(this.vaultScaleY, 1.0, damp);

    if (this.locoMode === 'edge-vault' && this.vaultState) {
      const vs = this.vaultState;
      vs.goalX = goalX;
      vs.goalY = goalY;
      vs.goalZ = goalZ;
      vs.floorY = floorY3;
      vs.arriveYaw = goalYaw;
      vs.clock += dt;

      if (vs.phase === 'climb-down') {
        const wp = vs.downWaypoints[0];
        if (!wp) {
          this.worldPos.y = vs.floorY;
          vs.downActiveType = '';
          if ((vs.takeoffX - this.worldPos.x) * vs.edgeDir > 0.025) {
            vs.phase = 'walk-out';
            vs.clock = 0;
            this.walkActive = true;
            this._startWalk();
          } else {
            vs.phase = 'hop-out';
            vs.clock = 0;
            vs.hopStartX = this.worldPos.x;
            this.walkActive = false;
            this.pulse = 0.55;
            this.pulseColor.setHex(0x13d9ff);
            this._startVault();
          }
        } else {
          if (wp.type !== vs.downActiveType) {
            vs.downActiveType = wp.type;
            if (wp.type === 'climb-v') {
              this.walkActive = false;
              this._startClimb();
            } else {
              this.walkActive = false;
              this._startWalk(1.1);
            }
          }
          if (wp.type === 'rim-step') {
            if (wp.startX === undefined) wp.startX = this.worldPos.x;
            const totalDist = Math.max(0.02, Math.abs(wp.x - wp.startX));
            const dx = wp.x - this.worldPos.x;
            const speed = this.walkSpeed * 0.78 * Math.max(0.32, this.worldScale);
            if (Math.abs(dx) < 0.02) {
              this.worldPos.x = wp.x;
              this.worldPos.y = wp.y;
              vs.downWaypoints.shift();
            } else {
              const step = Math.min(Math.abs(dx), speed * dt);
              this.worldPos.x += Math.sign(dx) * step;
              this.worldPos.y = wp.y;
              const prog = THREE.MathUtils.clamp(1 - Math.abs(wp.x - this.worldPos.x) / totalDist, 0, 1);
              locoArcY = Math.sin(prog * Math.PI) * 0.09 * this.worldScale;
              this.worldGoalYawOffset = Math.sign(dx) * (Math.PI * 0.42);
            }
          } else if (wp.type === 'climb-v') {
            const dy = wp.y - this.worldPos.y;
            const speed = this.climbSpeed * Math.max(0.32, this.worldScale);
            this.worldPos.x = wp.x;
            if (Math.abs(dy) < 0.02) {
              this.worldPos.y = wp.y;
              vs.downWaypoints.shift();
            } else {
              const step = Math.min(Math.abs(dy), speed * dt);
              this.worldPos.y += Math.sign(dy) * step;
              this.worldPos.z = THREE.MathUtils.lerp(this.worldPos.z, wp.z, damp);
              this.climbPhase += dt * 2.8;
              const curPerspYaw = Math.atan2(-this.worldPos.x, depthDist);
              this.worldGoalYawOffset = curPerspYaw + (wp.edgeSide === 'left' ? 1.25 : -1.25);
              if (!this._climbClipName()) {
                this.locoRoll = Math.sin(this.climbPhase * Math.PI * 2) * 0.085;
                locoArcY = Math.abs(Math.sin(this.climbPhase * Math.PI)) * 0.016 * this.worldScale;
              }
            }
          }
        }
      } else if (vs.phase === 'walk-out') {
        const dx = vs.takeoffX - this.worldPos.x;
        const speed = this.walkSpeed * 1.08 * Math.max(0.32, this.worldScale);
        this.worldPos.y = vs.floorY;
        this.worldPos.z = THREE.MathUtils.lerp(this.worldPos.z, vs.goalZ, damp);
        if (dx * vs.edgeDir <= 0.02) {
          this.worldPos.x = vs.takeoffX;
          vs.hopStartX = this.worldPos.x;
          vs.phase = 'hop-out';
          vs.clock = 0;
          this.walkActive = false;
          this.pulse = 0.55;
          this.pulseColor.setHex(0x13d9ff);
          this._startVault();
        } else {
          const step = Math.min(Math.abs(dx), speed * dt);
          this.worldPos.x += vs.edgeDir * step;
          this.walkPhase += dt * (speed / Math.max(0.2, this.worldScale)) * 0.9;
          const curPerspYaw = Math.atan2(-this.worldPos.x, depthDist);
          this.worldGoalYawOffset = curPerspYaw + vs.edgeDir * (Math.PI * 0.48);
        }
      } else if (vs.phase === 'hop-out') {
        const u = THREE.MathUtils.clamp(vs.clock / vs.hopOutDur, 0, 1);
        const e = Math.pow(u, 1.12);
        this.worldPos.x = THREE.MathUtils.lerp(vs.hopStartX, vs.exitX, e);
        this.worldPos.y = vs.floorY;
        this.worldPos.z = THREE.MathUtils.lerp(this.worldPos.z, vs.goalZ, damp);
        locoArcY = Math.sin(u * Math.PI) * 0.22 * this.worldScale;
        const curPerspYaw = Math.atan2(-this.worldPos.x, depthDist);
        this.worldGoalYawOffset = curPerspYaw + vs.edgeDir * (Math.PI * 0.48);
        this.locoRoll = -vs.edgeDir * 0.15 * Math.sin(u * Math.PI);
        if (u < 0.18) {
          const sq = Math.sin((u / 0.18) * Math.PI);
          this.vaultScaleX = 1 + sq * 0.06;
          this.vaultScaleY = 1 - sq * 0.07;
        } else {
          const st = Math.sin(u * Math.PI);
          this.vaultScaleX = 1 - st * 0.04;
          this.vaultScaleY = 1 + st * 0.05;
        }
        if (u >= 1) {
          vs.phase = 'wrap';
          vs.clock = 0;
          this.worldPos.set(vs.enterX, vs.goalY, vs.goalZ);
          if (this.activeRig) this.activeRig.wrapper.visible = false;
        }
      } else if (vs.phase === 'wrap') {
        this.worldPos.set(vs.enterX, vs.goalY, vs.goalZ);
        this.worldGoalYawOffset = vs.edgeDir * (Math.PI * 0.48);
        if (this.activeRig) this.activeRig.wrapper.visible = false;
        if (vs.clock >= vs.wrapDur) {
          const rawLandX = -vs.edgeDir * (visWAtZ * 0.5 - vs.edgeInset);
          vs.landX = (vs.goalX - rawLandX) * vs.edgeDir > 0.025 ? rawLandX : vs.goalX;
          vs.phase = 'hop-in';
          vs.clock = 0;
          if (this.activeRig) this.activeRig.wrapper.visible = true;
          this.pulse = 0.48;
          this.pulseColor.setHex(0xa855f7);
          this._startVault();
        }
      } else if (vs.phase === 'hop-in') {
        const u = THREE.MathUtils.clamp(vs.clock / vs.hopInDur, 0, 1);
        const e = 1 - Math.pow(1 - u, 2.4);
        this.worldPos.x = THREE.MathUtils.lerp(vs.enterX, vs.landX, e);
        this.worldPos.y = vs.goalY;
        this.worldPos.z = THREE.MathUtils.lerp(this.worldPos.z, vs.goalZ, damp);
        locoArcY = Math.sin(u * Math.PI) * 0.20 * this.worldScale;
        const curPerspYaw = Math.atan2(-this.worldPos.x, depthDist);
        const travelYaw = curPerspYaw + vs.edgeDir * (Math.PI * 0.48);
        const willWalkIn = Math.abs(vs.goalX - vs.landX) > 0.025;
        this.worldGoalYawOffset = (willWalkIn || u < 0.76)
          ? travelYaw
          : THREE.MathUtils.lerp(travelYaw, vs.arriveYaw, (u - 0.76) / 0.24);
        this.locoRoll = -vs.edgeDir * 0.13 * Math.sin(u * Math.PI);
        if (u > 0.80) {
          const sq = Math.sin(((u - 0.80) / 0.20) * Math.PI);
          this.vaultScaleX = 1 + sq * 0.05;
          this.vaultScaleY = 1 - sq * 0.06;
        }
        if (u >= 1) {
          this.worldPos.set(vs.landX, vs.goalY, vs.goalZ);
          if (Math.abs(vs.goalX - this.worldPos.x) > 0.025) {
            vs.phase = 'walk-in';
            vs.clock = 0;
            this.walkActive = true;
            this._startWalk();
          } else {
            this.worldPos.set(vs.goalX, vs.goalY, vs.goalZ);
            this.worldGoalPos.set(vs.goalX, vs.goalY, vs.goalZ);
            this.worldGoalYawOffset = vs.arriveYaw;
            this._endLocomotion();
          }
        }
      } else if (vs.phase === 'walk-in') {
        const dx = vs.goalX - this.worldPos.x;
        const speed = this.walkSpeed * Math.max(0.32, this.worldScale);
        this.worldPos.y = vs.goalY;
        this.worldPos.z = THREE.MathUtils.lerp(this.worldPos.z, vs.goalZ, damp);
        if (Math.abs(dx) < 0.02) {
          this.worldPos.x = vs.goalX;
          this.worldGoalPos.set(vs.goalX, vs.goalY, vs.goalZ);
          this.worldGoalYawOffset = vs.arriveYaw;
          this._endLocomotion();
        } else {
          const step = Math.min(Math.abs(dx), speed * dt);
          this.worldPos.x += Math.sign(dx) * step;
          this.walkPhase += dt * (speed / Math.max(0.2, this.worldScale)) * 0.9;
          const curPerspYaw = Math.atan2(-this.worldPos.x, depthDist);
          this.worldGoalYawOffset = curPerspYaw + Math.sign(dx) * (Math.PI * 0.48);
        }
      }
      this.worldGoalPos.set(vs.goalX, vs.goalY, vs.goalZ);
    } else if (this.locoMode === 'climb') {
      const wp = this.climbWaypoints[0];
      if (!wp) {
        this.worldPose = this.climbArrivePose || nextPose;
        this.worldGoalPos.set(goalX, goalY, goalZ);
        this.worldGoalYawOffset = this.climbArriveYaw;
        this._endLocomotion();
      } else {
        if (wp.type !== this.climbActiveType) {
          this.climbActiveType = wp.type;
          if (wp.type === 'walk-h') {
            this.walkActive = true;
            this._startWalk();
          } else if (wp.type === 'climb-v') {
            this.walkActive = false;
            this._startClimb();
          } else {
            this.walkActive = false;
            this._startWalk(1.1);
          }
        }

        if (wp.type === 'walk-h') {
          // Strictly horizontal floor segment to the card's vertical edge
          const dx = wp.x - this.worldPos.x;
          const speed = this.walkSpeed * Math.max(0.32, this.worldScale);
          if (Math.abs(dx) < 0.02) {
            this.worldPos.x = wp.x;
            this.worldPos.y = wp.y;
            this.climbWaypoints.shift();
          } else {
            const step = Math.min(Math.abs(dx), speed * dt);
            this.worldPos.x += Math.sign(dx) * step;
            this.worldPos.y = wp.y;
            this.worldPos.z = THREE.MathUtils.lerp(this.worldPos.z, wp.z, damp);
            this.walkPhase += dt * (speed / Math.max(0.2, this.worldScale)) * 0.9;
            const curPerspYaw = Math.atan2(-this.worldPos.x, depthDist);
            this.worldGoalYawOffset = curPerspYaw + Math.sign(dx) * (Math.PI * 0.48);
          }
        } else if (wp.type === 'climb-v') {
          // Strictly vertical edge climb (x locked to card border, zero diagonal air-gliding!)
          const dy = wp.y - this.worldPos.y;
          const speed = this.climbSpeed * Math.max(0.32, this.worldScale);
          this.worldPos.x = wp.x;
          if (Math.abs(dy) < 0.02) {
            this.worldPos.y = wp.y;
            this.climbWaypoints.shift();
          } else {
            const step = Math.min(Math.abs(dy), speed * dt);
            this.worldPos.y += Math.sign(dy) * step;
            this.worldPos.z = THREE.MathUtils.lerp(this.worldPos.z, wp.z, damp);
            this.climbPhase += dt * 2.8;
            // Face inward toward the card edge while scaling it (perspective-compensated ~72 deg profile)
            const curPerspYaw = Math.atan2(-this.worldPos.x, depthDist);
            const edgeYaw = curPerspYaw + (wp.edgeSide === 'left' ? 1.25 : -1.25);
            this.worldGoalYawOffset = edgeYaw;
            if (!this._climbClipName()) {
              this.locoRoll = Math.sin(this.climbPhase * Math.PI * 2) * 0.085;
              locoArcY = Math.abs(Math.sin(this.climbPhase * Math.PI)) * 0.016 * this.worldScale;
            }
          }
        } else if (wp.type === 'rim-step') {
          // Short hop-step onto or off the card top rim
          if (wp.startX === undefined) wp.startX = this.worldPos.x;
          const totalDist = Math.max(0.02, Math.abs(wp.x - wp.startX));
          const dx = wp.x - this.worldPos.x;
          const speed = this.walkSpeed * 0.72 * Math.max(0.32, this.worldScale);
          if (Math.abs(dx) < 0.02) {
            this.worldPos.x = wp.x;
            this.worldPos.y = wp.y;
            this.climbWaypoints.shift();
          } else {
            const step = Math.min(Math.abs(dx), speed * dt);
            this.worldPos.x += Math.sign(dx) * step;
            this.worldPos.y = wp.y;
            const prog = THREE.MathUtils.clamp(1 - Math.abs(wp.x - this.worldPos.x) / totalDist, 0, 1);
            locoArcY = Math.sin(prog * Math.PI) * 0.09 * this.worldScale;
            this.worldGoalYawOffset = Math.sign(dx) * (Math.PI * 0.42);
          }
        }
      }
      this.worldGoalPos.set(goalX, goalY, goalZ);
    } else if (this.locoMode === 'sanctuary-walk') {
      const wp = this.sanctuaryWaypoints[0];
      if (!wp) {
        this.worldPose = this.sanctuaryArrivePose || nextPose;
        this.idleActivity = this.sanctuaryArriveActivity ?? nextActivity;
        this.worldPos.set(goalX, goalY, goalZ);
        this.worldGoalPos.set(goalX, goalY, goalZ);
        this.worldGoalYawOffset = this.sanctuaryArriveYaw;
        this._endLocomotion();
      } else {
        if (wp.type !== this.sanctuaryActiveStep) {
          this.sanctuaryActiveStep = wp.type;
          if (wp.type === 'stand-up') {
            this.walkActive = false;
            this.worldPose = 'stand';
            this._playClip(this._findClipName(['idle', 'idle_mixamo']) || 'idle', { fade: 0.26, timeScale: 1.0 });
          } else if (wp.type === 'walk-xz') {
            this.walkActive = true;
            this.worldPose = 'stand';
            this._startWalk(1.08);
          } else if (wp.type === 'turn-and-sit') {
            this.walkActive = false;
            this.worldPose = 'sit';
            const sitClip = this._sitClipName();
            if (sitClip) this._playClip(sitClip, { fade: 0.36, timeScale: 1.0 });
          }
        }

        if (wp.type === 'stand-up') {
          wp.clock += dt;
          const u = THREE.MathUtils.clamp(wp.clock / wp.dur, 0, 1);
          const s = u * u * (3 - 2 * u);
          this.worldPos.x = THREE.MathUtils.lerp(wp.startX, wp.x, s);
          this.worldPos.y = THREE.MathUtils.lerp(wp.startY, wp.y, s);
          this.worldPos.z = THREE.MathUtils.lerp(wp.startZ, wp.z, s);
          this.worldGoalYawOffset = Math.atan2(wp.x - wp.startX, wp.z - wp.startZ);
          if (u >= 1) this.sanctuaryWaypoints.shift();
        } else if (wp.type === 'walk-xz') {
          const dx = wp.x - this.worldPos.x;
          const dz = wp.z - this.worldPos.z;
          const rem = Math.hypot(dx, dz);
          if (rem < 0.03) {
            this.worldPos.x = wp.x;
            this.worldPos.z = wp.z;
            this.worldPos.y = this._sanctuaryFloorY(wp.x, wp.z);
            this.sanctuaryWaypoints.shift();
          } else {
            const speed = this.sanctuaryWalkSpeed * Math.max(0.5, this.worldScale);
            const step = Math.min(rem, speed * dt);
            this.worldPos.x += (dx / rem) * step;
            this.worldPos.z += (dz / rem) * step;
            this.worldPos.y = this._sanctuaryFloorY(this.worldPos.x, this.worldPos.z);
            this.walkPhase += dt * (speed / Math.max(0.4, this.worldScale)) * 0.9;
            this.worldGoalYawOffset = Math.atan2(dx, dz);
          }
        } else if (wp.type === 'turn-and-sit') {
          wp.clock += dt;
          const u = THREE.MathUtils.clamp(wp.clock / wp.dur, 0, 1);
          const s = u * u * (3 - 2 * u);
          this.worldPos.x = THREE.MathUtils.lerp(wp.startX, wp.x, s);
          this.worldPos.y = THREE.MathUtils.lerp(wp.startY, wp.y, s);
          this.worldPos.z = THREE.MathUtils.lerp(wp.startZ, wp.z, s);
          this.worldGoalYawOffset = wp.yaw;
          if (u >= 1) this.sanctuaryWaypoints.shift();
        }
      }
      this.worldGoalPos.set(goalX, goalY, goalZ);
    } else if (this.locoMode === 'walk') {
      // Strictly horizontal full-profile (~90 deg) brisk floor walk
      const dx = goalX - this.worldPos.x;
      this.worldPos.y = THREE.MathUtils.lerp(this.worldPos.y, goalY, damp);
      this.worldPos.z = THREE.MathUtils.lerp(this.worldPos.z, goalZ, damp);
      if (Math.abs(dx) < 0.02) {
        this.worldPos.x = goalX;
        this.worldGoalPos.set(goalX, goalY, goalZ);
        this.worldGoalYawOffset = this.walkArriveYaw;
        this._endLocomotion();
      } else {
        const speed = this.walkSpeed * Math.max(0.32, this.worldScale);
        const step = Math.min(Math.abs(dx), speed * dt);
        this.worldPos.x += Math.sign(dx) * step;
        this.worldGoalPos.set(goalX, goalY, goalZ);
        this.walkPhase += dt * (speed / Math.max(0.2, this.worldScale)) * 0.9;
        // Full ~90 deg horizontal profile facing travel direction (perspective-compensated)
        const curPerspYaw = Math.atan2(-this.worldPos.x, depthDist);
        this.worldGoalYawOffset = curPerspYaw + Math.sign(dx) * (Math.PI * 0.48);
      }
    } else {
      this.worldGoalPos.set(goalX, goalY, goalZ);
      this.worldGoalYawOffset = goalYaw;
      this.worldPos.lerp(this.worldGoalPos, damp);
    }

    this.worldScale = THREE.MathUtils.lerp(this.worldScale, this.worldGoalScale, damp);
    this.worldYawOffset = this._lerpAngle(this.worldYawOffset, this.worldGoalYawOffset, damp);
    this.worldRoll = THREE.MathUtils.lerp(this.worldRoll, this.worldGoalRoll, damp);

    let hopArc = 0;
    if (this.worldHopTimer > 0) {
      this.worldHopTimer = Math.max(0, this.worldHopTimer - dt);
      const u = 1 - (this.worldHopTimer / this.worldHopDuration);
      hopArc = Math.sin(u * Math.PI) * this.worldHopHeight * this.worldHopBoost * this.worldScale;
    }

    // Gentle stride bob while walking with no baked clip yet (a real walk clip overrides it)
    const walkBob = (this.walkActive && !this.walkClip)
      ? Math.sin(this.walkPhase * Math.PI * 2) * 0.016 * this.worldScale
      : 0;

    this.rigAnchor.position.set(this.worldPos.x, this.worldPos.y + hopArc + locoArcY + walkBob, this.worldPos.z);
    this.rigAnchor.scale.set(
      this.worldScale * this.vaultScaleX,
      this.worldScale * this.vaultScaleY,
      this.worldScale * this.vaultScaleX,
    );

    // Sync lightweight interactive hitbox over Neon's projected screen silhouette
    if (this.worldHitboxEl) {
      const hiddenForWrap = this.locoMode === 'edge-vault' && this.vaultState?.phase === 'wrap';
      if (this.mode !== '3d' || this.portalPhase === 'gone' || this.portalPhase === 'exiting' || hiddenForWrap) {
        this.worldHitboxEl.style.display = 'none';
      } else if (this.sanctuaryMode && this.sanctuaryRect) {
        const bounds = this.getWorldScreenBounds(hostRect);
        if (bounds) {
          const r = this.sanctuaryRect;
          const minL = r.left + 6;
          const maxL = Math.max(minL, r.left + r.width - bounds.width - 6);
          const minT = r.top + 6;
          const maxT = Math.max(minT, r.top + r.height - bounds.height - 6);
          this.worldHitboxEl.style.display = 'block';
          this.worldHitboxEl.style.left = `${Math.round(THREE.MathUtils.clamp(bounds.left, minL, maxL))}px`;
          this.worldHitboxEl.style.top = `${Math.round(THREE.MathUtils.clamp(bounds.top, minT, maxT))}px`;
          this.worldHitboxEl.style.width = `${Math.round(bounds.width)}px`;
          this.worldHitboxEl.style.height = `${Math.round(bounds.height)}px`;
        }
      } else {
        const curDepth = Math.max(0.5, this.worldCameraZ - this.worldPos.z);
        const curVisH = 2 * Math.tan(THREE.MathUtils.degToRad(this.worldFov * 0.5)) * curDepth;
        const curVisW = curVisH * (W / H);
        const charPxH = Math.max(64, (1.72 * this.worldScale / curVisH) * H);
        const charPxW = Math.max(54, charPxH * 0.42);
        const cx = ((this.worldPos.x / curVisW) + 0.5) * W;
        const feetY = (0.5 - (this.worldPos.y / curVisH)) * H;
        let boxTop = feetY - charPxH;
        let boxH = charPxH;
        let boxLeft = cx - charPxW * 0.5;
        if (this.worldPose === 'peek-top') {
          boxH = Math.max(52, charPxH * 0.34);
          boxTop = feetY - charPxH;
        } else if (this.worldPose === 'peek-side' || this.worldPose === 'peek-side-left' || this.worldPose === 'peek-side-right') {
          boxH = Math.max(64, charPxH * 0.54);
          boxTop = feetY - charPxH;
          boxLeft = cx - charPxW * 0.5 + (this.worldPose === 'peek-side-left' ? -8 : 8);
        } else if (this.worldPose === 'sit') {
          boxH = Math.max(72, charPxH * 0.72);
          boxTop = feetY - charPxH;
        }
        const left = THREE.MathUtils.clamp(boxLeft, 4, Math.max(4, W - charPxW - 4));
        const top = THREE.MathUtils.clamp(boxTop, 4, Math.max(4, H - boxH - 4));
        this.worldHitboxEl.style.display = 'block';
        this.worldHitboxEl.style.left = `${Math.round(left)}px`;
        this.worldHitboxEl.style.top = `${Math.round(top)}px`;
        this.worldHitboxEl.style.width = `${Math.round(charPxW)}px`;
        this.worldHitboxEl.style.height = `${Math.round(boxH)}px`;
      }
    }
  }

  setGaze(nx, ny) {
    if (this.calmFocus) {
      this.gazeTarget.x = THREE.MathUtils.clamp(nx * 0.25, -0.3, 0.3);
      this.gazeTarget.y = THREE.MathUtils.clamp(ny * 0.25, -0.2, 0.2);
      return;
    }
    this.gazeTarget.x = THREE.MathUtils.clamp(nx, -1, 1);
    this.gazeTarget.y = THREE.MathUtils.clamp(ny, -0.7, 0.7);
  }

  setCalmFocus(focused) {
    this.calmFocus = Boolean(focused);
    if (this.calmFocus) {
      this.gazeTarget.x = 0;
      this.gazeTarget.y = 0.04;
      if (this.idleActivity) {
        this.idleActivity = null;
        this._applyStateAnimation({ fade: 0.28 });
      }
    }
  }

  setState(state) {
    this.state = STATE_LIGHTS[state] ? state : 'idle';
    if (this.state !== 'idle' && this.idleActivity) {
      this.idleActivity = null;
    }
    this._applyStateAnimation();
  }

  setIdleActivity(name = null, { fade = 0.34 } = {}) {
    const acts = this.activeRig?.actions;
    const valid = name && acts && acts.has(name) ? name : null;
    this.idleActivity = valid;
    this._applyStateAnimation({ fade });
    return valid;
  }

  getIdleActivity() {
    return this.idleActivity;
  }

  triggerReaction(kind = 'inspect', targetVec = null) {
    if (targetVec) {
      this.setGaze(targetVec.x ?? 0, targetVec.y ?? 0);
    }
    this.pulse = 1.0;
    const colors = {
      approve: 0x34d399,
      alert: 0xffb020,
      poke: 0x13d9ff,
      work: 0x38bdf8,
      inspect: 0xa855f7,
      present: 0x22d3ee,
      guide: 0x8b5cf6,
    };
    this.pulseColor.setHex(colors[kind] || 0x13d9ff);

    if (!this.activeRig) return;
    if (this.portalPhase === 'entering' || this.portalPhase === 'exiting' || this.portalPhase === 'gone') return;
    if (this.modelKey === 'ambientPortal') {
      const clipMap = {
        approve: 'listening',
        poke: 'listening',
        present: 'idle',
        guide: 'listening',
        alert: 'thinking_search',
        inspect: 'thinking_search',
        work: 'thinking_search',
      };
      this._playClip(clipMap[kind] || 'listening', { once: false, fade: 0.25 });
    } else if (this.modelKey === 'v72') {
      const clipMap = {
        approve: 'thinking_aha',
        poke: 'thinking_aha',
        present: 'thinking_aha',
        guide: 'thinking_search',
        alert: 'thinking_doubt',
        inspect: 'thinking_search',
        work: 'thinking_search',
      };
      this._playClip(clipMap[kind] || 'thinking_aha', { once: kind !== 'work' && kind !== 'inspect' });
    } else if (this.worldMode && this.worldPose === 'sit') {
      // Stay seated on the card/deck edge during quick reactions so legs don't stand up through the card
      const sitReact = kind === 'work' || kind === 'inspect' ? 'texting_mixamo' : 'seated_mixamo';
      this._playClip(sitReact, { once: false, fade: 0.22, timeScale: kind === 'approve' ? 1.15 : 1.0 });
    } else {
      const clipMap = {
        approve: 'thankful_mixamo',
        poke: 'greet_mixamo',
        present: 'greet_mixamo',
        guide: 'looking_mixamo',
        alert: 'button_push_mixamo',
        inspect: 'looking_mixamo',
        work: 'working_mixamo',
      };
      this._playClip(clipMap[kind] || 'greet_mixamo', { once: kind !== 'work' });
    }
    this.reactionTimer = 2.6;
  }

  triggerHop(boost = 1.0) {
    if (!this.worldMode || this.reducedMotion) return;
    this.worldHopTimer = this.worldHopDuration;
    this.worldHopBoost = boost;
  }

  directTo(nx = 0, ny = 0.28, kind = 'present') {
    this.triggerReaction(kind, { x: nx, y: ny });
  }

  async loadModel(modelKey = 'ambientPortal') {
    if (!MODELS[modelKey]) modelKey = 'ambientPortal';
    this.modelKey = modelKey;
    if (!this.webglReady) return;

    if (this.cache.has(modelKey)) {
      this._activateRig(this.cache.get(modelKey));
      this.onStatus({ phase: 'ready', model: modelKey, clip: this.currentClipName });
      return;
    }

    // Two calls for the same key while one is still downloading: do not download and build it twice.
    this._loadingModels ??= new Set();
    if (this._loadingModels.has(modelKey)) return;
    this._loadingModels.add(modelKey);

    const spec = MODELS[modelKey];
    this.onStatus({ phase: 'loading', model: modelKey, progress: 0.05 });

    try {
      const loader = new GLTFLoader();
      const gltf = await new Promise((resolve, reject) => {
        loader.load(
          spec.url,
          resolve,
          (xhr) => {
            if (xhr.lengthComputable && xhr.total > 0) {
              this.onStatus({
                phase: 'loading',
                model: modelKey,
                progress: Math.min(0.98, xhr.loaded / xhr.total),
              });
            }
          },
          reject,
        );
      });

      const root = gltf.scene;
      root.traverse((obj) => {
        if (obj.isSkinnedMesh) obj.frustumCulled = false;
        if (obj.isMesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
        }
        if (obj.isMesh && obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if ('envMapIntensity' in m) m.envMapIntensity = 0.85;
          }
        }
      });

      // Normalize height to ~1.72 units and ground feet cleanly at y=0
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const targetHeight = 1.72;
      const scale = size.y > 0.01 ? targetHeight / size.y : 1;
      root.scale.setScalar(scale);
      root.updateMatrixWorld(true);
      const scaledBox = new THREE.Box3().setFromObject(root);
      const scaledCenter = scaledBox.getCenter(new THREE.Vector3());
      root.position.set(-scaledCenter.x, -scaledBox.min.y, -scaledCenter.z);

      const wrapper = new THREE.Group();
      wrapper.add(root);

      let head = null;
      let neck = null;
      let hips = null;
      const matches = (names, object) => names?.some(name => name === object.name || THREE.PropertyBinding.sanitizeNodeName(name) === object.name);
      root.traverse((obj) => {
        if (!head && matches(spec.headNames, obj)) head = obj;
        if (!neck && matches(spec.neckNames, obj)) neck = obj;
        if (!hips && matches(spec.hipsNames, obj)) hips = obj;
      });

      const mixer = new THREE.AnimationMixer(root);
      const actions = new Map();
      const clips = attachRuntimeEyes(root, commonRigSpace(root, completeClipTracks(root, gltf.animations || [])), head);
      for (const clip of clips) actions.set(clip.name, mixer.clipAction(clip));

      const rig = {
        key: modelKey,
        wrapper,
        root,
        mixer,
        actions,
        transitions: new NeonAnimationTransitions(actions),
        head,
        neck,
        hips,
        normScale: scale,
        normOffset: { x: -scaledCenter.x, y: -scaledBox.min.y, z: -scaledCenter.z },
      };
      this.cache.set(modelKey, rig);

      // Only activate if user didn't switch models mid-download
      if (this.modelKey === modelKey) {
        this._activateRig(rig);
        this.onStatus({ phase: 'ready', model: modelKey, clip: this.currentClipName });
      }
    } catch (err) {
      console.error('Neon 3D load error:', err);
      this.onStatus({ phase: 'error', model: modelKey, message: err.message });
    } finally {
      // A failed load may be retried, so drop the in-flight marker either way.
      this._loadingModels.delete(modelKey);
    }
  }

  // Shaders are compiled the first time they are drawn in a given scene state, and drawing is synchronous. Going from
  // a page with the room (fog on, room lights on) to one without it (fog off, room lights off) recompiled every
  // avatar and portal program inside one frame and froze the page for about 0.4 s. Ask the driver to build both
  // variants ahead of time, in parallel, while the page is idle.
  _warmPrograms(rig) {
    if (!rig || !this.webglReady || !this.renderer || !this.scene || !this.rigAnchor || !this.camera) return;
    if (typeof this.renderer.compileAsync !== 'function') return;
    if (!this._warmedRigs) this._warmedRigs = new WeakSet();
    if (this._warmedRigs.has(rig)) return;
    this._warmedRigs.add(rig);
    const room = this.sanctuaryGroup;
    const prevFog = this.scene.fog;
    const prevRoomVisible = room ? room.visible : false;
    // The avatar and portal live under rigAnchor, its contact shadow beside it; the scene supplies the fog and the
    // visible lights.
    const trees = [this.rigAnchor, this.groundShadowGroup].filter(Boolean);
    const jobs = [];
    try {
      for (const [withRoom, fog] of [[true, this.sanctuaryFog || null], [false, null]]) {
        if (room) room.visible = withRoom;
        this.scene.fog = fog;
        for (const tree of trees) jobs.push(this.renderer.compileAsync(tree, this.camera, this.scene));
      }
    } catch (err) {
      console.warn('Neon 3D shader warm-up skipped:', err);
      return;
    } finally {
      this.scene.fog = prevFog;
      if (room) room.visible = prevRoomVisible;
    }
    Promise.all(jobs).then(() => this._warmProgramUniforms(trees)).catch(() => {});
  }

  // A linked program still does its first-use work on the first draw: reading the link log and listing every uniform
  // and attribute, one driver call each, about 50 ms for the avatar's materials. Do it now, a few programs per idle
  // slice, instead of inside the frame that first needs them.
  _warmProgramUniforms(trees) {
    const queue = [];
    const seen = new Set();
    for (const tree of trees) {
      tree.traverse((obj) => {
        const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
        for (const mat of mats) {
          const programs = this.renderer.properties.get(mat).programs;
          if (programs) for (const p of programs.values()) if (!seen.has(p)) { seen.add(p); queue.push(p); }
        }
      });
    }
    const idle = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 500 }) : setTimeout(fn, 50));
    let retries = 0;
    const slice = () => {
      const t0 = performance.now();
      while (queue.length && performance.now() - t0 < 6) {
        const p = queue[queue.length - 1];
        if (typeof p.isReady === 'function' && !p.isReady()) {
          if (++retries > 40) return;
          break;
        }
        queue.pop();
        try { p.getUniforms(); } catch (err) { /* the first real draw reports it */ }
      }
      if (queue.length) idle(slice);
    };
    idle(slice);
  }

  _activateRig(rig) {
    if (this.activeRig && this.activeRig.wrapper.parent === this.rigAnchor) {
      this.rigAnchor.remove(this.activeRig.wrapper);
    }
    this.activeRig = rig;
    this.currentAction = null;
    this.currentClipName = '';
    this.rigAnchor.add(rig.wrapper);
    if (this.portalPendingEnter) {
      this.playPortalEntrance({ onDone: this.portalOnDone, timeScale: this.activePortalTimeScale });
    } else if (this.portalPhase === 'gone') {
      rig.wrapper.visible = false;
    } else {
      rig.wrapper.visible = true;
      this._applyStateAnimation();
    }
    const warm = () => this._warmPrograms(rig);
    if (typeof requestIdleCallback === 'function') requestIdleCallback(warm, { timeout: 1500 });
    else setTimeout(warm, 600);
  }

  // Baked locomotion & idle activity clip lookups (auto-discover Phase 2 Blender clips once baked into the GLB)
  _findClipName(candidates) {
    const acts = this.activeRig?.actions;
    if (!acts) return null;
    for (const n of candidates) {
      if (acts.has(n)) return n;
    }
    return null;
  }

  _walkClipName() {
    return this._findClipName(['walk', 'walk_mixamo', 'walk_fwd', 'walk_fwd_mixamo', 'walking_mixamo', 'catwalk_mixamo']);
  }

  _climbClipName() {
    return this._findClipName(['climb', 'climb_mixamo', 'climbing', 'climbing_mixamo', 'climb_up', 'ladder_climb']);
  }

  _sitClipName() {
    return this._findClipName(['sit', 'seated', 'sit_idle', 'seated_mixamo', 'sitting', 'sitting_mixamo']);
  }

  _vaultClipName() {
    return this._findClipName(['vault', 'hop_vault', 'jump', 'dash', 'jump_mixamo']);
  }

  _activityClipNames() {
    const acts = this.activeRig?.actions;
    if (!acts) return [];
    const core = new Set([
      'idle', 'listening', 'thinking_search', 'thinking_aha', 'thinking_doubt',
      'portal_entrance', 'portal_exit', 'walk', 'climb', 'sit', 'seated', 'vault', 'jump', 'dash',
    ]);
    return [...acts.keys()].filter((name) => !core.has(name) && !name.endsWith('_mixamo'));
  }

  _seatedActivityNames() {
    const seatedSet = new Set(['gaming', 'drums', 'piano', 'sit_gaming', 'sit_drums', 'sit_piano']);
    return this._activityClipNames().filter((name) => seatedSet.has(name));
  }

  _standingActivityNames() {
    const seatedSet = new Set(['gaming', 'drums', 'piano', 'sit_gaming', 'sit_drums', 'sit_piano']);
    return this._activityClipNames().filter((name) => !seatedSet.has(name));
  }

  _startWalk(timeScale = this.walkClipTimeScale) {
    const clip = this._walkClipName();
    if (!clip) return;
    this.walkClip = clip;
    this._playClip(clip, { fade: 0.22, timeScale });
  }

  _startClimb() {
    const climbClip = this._climbClipName();
    if (climbClip) {
      this.walkClip = climbClip;
      this._playClip(climbClip, { fade: 0.20, timeScale: 1.15 });
      return;
    }
    // Phase 1 fallback: brisk walk cycle limbs provide natural alternating climb motion until Phase 2 bakes `climb`
    const walkClip = this._walkClipName();
    if (walkClip) {
      this.walkClip = walkClip;
      this._playClip(walkClip, { fade: 0.18, timeScale: 1.25 });
    }
  }

  _startVault() {
    const vaultClip = this._vaultClipName();
    if (vaultClip) {
      this.walkClip = vaultClip;
      this._playClip(vaultClip, { once: true, fade: 0.10, timeScale: 1.35 });
      return;
    }
    const walkClip = this._walkClipName();
    if (walkClip) {
      this.walkClip = walkClip;
      this._playClip(walkClip, { fade: 0.12, timeScale: 1.65 });
    }
  }

  _endLocomotion() {
    this.locoMode = 'idle';
    this.walkActive = false;
    this.walkClip = null;
    this.climbWaypoints = [];
    this.climbActiveType = '';
    this.sanctuaryWaypoints = [];
    this.sanctuaryActiveStep = '';
    this.vaultState = null;
    this.locoRoll = 0;
    if (this.activeRig && this.portalPhase === 'present') {
      this.activeRig.wrapper.visible = true;
    }
    this._applyStateAnimation({ fade: 0.30 });
  }

  _endWalk() {
    this._endLocomotion();
  }

  _playClip(name, { once = false, fade = 0.28, timeScale = 1 } = {}) {
    if (!this.activeRig) return;
    const next = this.activeRig.actions.get(name) || [...this.activeRig.actions.values()][0];
    if (!next) return;

    const prev = this.currentAction;
    if (prev === next && !once) {
      next.setEffectiveTimeScale(timeScale);
      return;
    }

    this.activeRig.transitions.play(next, { once, fade, timeScale });
    this.currentAction = next;
    this.currentClipName = name;
  }

  _applyStateAnimation({ fade = null } = {}) {
    if (!this.activeRig) return;
    if ((this.portalPhase === 'entering' && !this.portalHandoff) || this.portalPhase === 'exiting' || this.portalPhase === 'gone') return;
    // Mid-locomotion she keeps her active walk/climb/vault clip (crossfade back happens on arrival)
    if (this.worldMode && this.locoMode !== 'idle') {
      if (this.locoMode === 'edge-vault') {
        const vp = this.vaultState?.phase;
        if (vp === 'hop-out' || vp === 'wrap' || vp === 'hop-in') {
          this._startVault();
        } else if (vp === 'climb-down' && this.vaultState?.downActiveType === 'climb-v') {
          this._startClimb();
        } else {
          this._startWalk();
        }
        return;
      }
      if (this.locoMode === 'sanctuary-walk') {
        if (this.sanctuaryActiveStep === 'walk-xz') {
          this._startWalk(1.08);
        } else if (this.sanctuaryActiveStep === 'turn-and-sit') {
          const sitClip = this._sitClipName();
          if (sitClip) this._playClip(sitClip, { fade: 0.32, timeScale: 1.0 });
        }
        return;
      }
      if (this.locoMode === 'climb' && this.climbActiveType === 'climb-v') {
        this._startClimb();
        return;
      }
      const wClip = this.walkClip || this._walkClipName();
      if (wClip) {
        this.walkClip = wClip;
        this._playClip(wClip, { fade: fade ?? 0.24, timeScale: this.walkClipTimeScale });
        return;
      }
    }
    const cfg = STATE_LIGHTS[this.state] || STATE_LIGHTS.idle;

    if (this.modelKey === 'ambientPortal') {
      if (this.worldMode && this.worldPose === 'sit') {
        if (this.state === 'idle' && this.idleActivity && this._seatedActivityNames().includes(this.idleActivity)) {
          this._playClip(this.idleActivity, { fade: fade ?? 0.34, timeScale: 1.0 });
          return;
        }
        const sitClip = this._sitClipName();
        if (sitClip) {
          this._playClip(sitClip, { fade: fade ?? 0.32, timeScale: 1.0 });
          return;
        }
      }
      if (this.worldMode && this.state === 'idle' && this.idleActivity && this._standingActivityNames().includes(this.idleActivity)) {
        this._playClip(this.idleActivity, { fade: fade ?? 0.34, timeScale: 1.0 });
        return;
      }
      const map = {
        idle: 'idle',
        listening: 'listening',
        thinking: 'thinking_search',
        working: 'thinking_search',
        speaking: 'listening',
        'needs-you': 'listening',
      };
      this._playClip(map[this.state] || 'idle', { fade: fade ?? 0.28, timeScale: 1.0 });
    } else if (this.modelKey === 'v72') {
      const map = {
        idle: 'thinking_search',
        listening: 'thinking_search',
        thinking: 'thinking_search',
        working: 'thinking_search',
        speaking: 'thinking_aha',
        'needs-you': 'thinking_doubt',
      };
      this._playClip(map[this.state] || 'thinking_search', { timeScale: cfg.speed });
    } else if (this.worldMode && this.worldPose === 'sit') {
      const sitClip = this.state === 'thinking' ? 'texting_mixamo' : 'seated_mixamo';
      this._playClip(sitClip, { fade: 0.34, timeScale: 0.95 });
    } else if (this.worldMode && this.worldPose === 'peek-top') {
      const peekTopMap = {
        idle: 'idle_mixamo',
        listening: 'idle_mixamo',
        thinking: 'idle_mixamo',
        working: 'idle_mixamo',
        speaking: 'greet_mixamo',
        'needs-you': 'idle_mixamo',
      };
      this._playClip(peekTopMap[this.state] || 'idle_mixamo', { fade: 0.3, timeScale: 0.85 });
    } else if (this.worldMode && (this.worldPose === 'peek-side' || this.worldPose === 'peek-side-left' || this.worldPose === 'peek-side-right')) {
      const peekMap = {
        idle: 'looking_mixamo',
        listening: 'looking_mixamo',
        thinking: 'looking_mixamo',
        working: 'looking_mixamo',
        speaking: 'greet_mixamo',
        'needs-you': 'looking_mixamo',
      };
      this._playClip(peekMap[this.state] || 'looking_mixamo', { fade: 0.3, timeScale: 0.9 });
    } else {
      const map = {
        idle: 'idle_mixamo',
        listening: 'looking_mixamo',
        thinking: 'texting_stand_mixamo',
        working: 'working_mixamo',
        speaking: 'greet_mixamo',
        'needs-you': 'button_push_mixamo',
      };
      this._playClip(map[this.state] || 'idle_mixamo', { timeScale: 1 });
    }
  }

  _resize() {
    if (!this.webglReady || !this.host) return;
    const rect = this.host.getBoundingClientRect();
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (w < 1 || h < 1) return;
    const maxDpr = (this.worldMode && w <= 640) ? 1.5 : 2;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    // Assigning a canvas its width or height wipes the picture even when the number is the same, and the page is
    // rebuilt around this canvas on every redraw (a reply streaming in, a poll). Resizing it each time left the
    // avatar blank until the next frame was drawn, which read as a flicker. Only touch it when the size changed.
    if (w !== this._sizedW || h !== this._sizedH || dpr !== this._sizedDpr) {
      this._sizedW = w;
      this._sizedH = h;
      this._sizedDpr = dpr;
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    if (this.worldMode && this.portalPhase === 'gone' && !this.portalPendingEnter) {
      this.renderer.clear();
      this._goneCleared = true;
    } else {
      this._goneCleared = false;
    }
  }

  _tick(now) {
    if (!this.webglReady || this.mode !== '3d' || document.hidden || !this.host) {
      this._prevTime = now;
      return;
    }
    // Pause WebGL rendering while Neon is portaled out (hidden) — zero idle GPU spin
    if (this.worldMode && this.portalPhase === 'gone' && !this.portalPendingEnter) {
      this._prevTime = now;
      if (!this._goneCleared) {
        if (this.portalGroup) this.portalGroup.visible = false;
        if (this.activeRig) this.activeRig.wrapper.visible = false;
        if (this.groundShadowGroup) this.groundShadowGroup.visible = false;
        if (this.phoneBench) { this.phoneBench.root.visible = false; this.phoneBench.progress = 0; this.phoneBench.lean = 0; }
        if (this.sanctuaryGroup) this.sanctuaryGroup.visible = false;
        this.sanctuaryMode = false;
        this.sanctuaryRect = null;
        this.scene.fog = null;
        this._clearSanctuaryClip();
        this.groundShadowAlpha = 0;
        if (this.worldHitboxEl) this.worldHitboxEl.style.display = 'none';
        this.renderer.setScissorTest(false);
        this.renderer.clear();
        this._goneCleared = true;
      }
      return;
    }
    this._goneCleared = false;
    const dt = Math.min((now - this._prevTime) / 1000, 0.08);
    this._prevTime = now;
    const t = now * 0.001;

    // Smooth camera framing transition (fixed screen-aligned perspective plane in World Mode)
    const damp = 1 - Math.exp(-6.5 * dt);
    if (this.worldMode) {
      if (Math.abs(this.camera.fov - this.worldFov) > 0.05) {
        this.camera.fov = this.worldFov;
        this.camera.updateProjectionMatrix();
      }
      this.camera.position.set(0, 0, this.worldCameraZ);
      this.camera.lookAt(0, 0, 0);
      this._syncWorldLayout(dt);
    } else {
      this.camPos.lerp(this.camGoalPos, damp);
      this.camTarget.lerp(this.camGoalTarget, damp);
      if (Math.abs(this.camera.fov - this.camGoalFov) > 0.05) {
        this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, this.camGoalFov, damp);
        this.camera.updateProjectionMatrix();
      }

      // Subtle idle camera float (disabled under reduced-motion)
      const breathe = this.reducedMotion ? 0 : Math.sin(t * 1.1) * 0.014;
      this.camera.position.set(this.camPos.x, this.camPos.y + breathe, this.camPos.z);
      this.camera.lookAt(this.camTarget);
    }

    // Smooth mood lighting + reaction pulse
    const palette = STATE_LIGHTS[this.state] || STATE_LIGHTS.idle;
    const targetRim = new THREE.Color(palette.rim);
    const targetGlow = new THREE.Color(palette.glow);
    const targetKey = new THREE.Color(palette.key);
    if (this.pulse > 0.01) {
      targetRim.lerp(this.pulseColor, this.pulse * 0.65);
      targetGlow.lerp(this.pulseColor, this.pulse * 0.75);
      this.pulse = Math.max(0, this.pulse - dt * 1.4);
    }

    this.rimLight.color.lerp(targetRim, damp);
    this.rimLight.intensity = THREE.MathUtils.lerp(
      this.rimLight.intensity,
      (this.worldMode ? palette.intensity * 0.78 : palette.intensity) + this.pulse * 1.4,
      damp,
    );
    this.fillLight.color.lerp(targetGlow, damp);
    this.keyLight.color.lerp(targetKey, damp);
    this.plinthBounce.color.lerp(targetGlow, damp);
    const bounceBase = this.sanctuaryMode ? 0.34 : (this.worldMode ? 0.52 : 1.15);
    this.plinthBounce.intensity = bounceBase + Math.sin(t * 2.2) * 0.10 + this.pulse * 1.1;

    this.discMat.color.lerp(targetGlow, damp);
    this.outerRingMat.color.lerp(targetGlow, damp);
    this.innerRingMat.color.lerp(targetRim, damp);
    this.particleMat.color.lerp(targetGlow, damp);

    if (!this.reducedMotion) {
      this.innerRing.rotation.z = t * 0.35;
      this.particles.rotation.y = t * 0.14;
      this.particles.position.y = Math.sin(t * 0.8) * 0.04;
    }

    // Calm, delayed gaze in worldMode (no twitchy "security camera" tracking)
    const gazeRate = this.worldMode ? 2.8 : 7.0;
    const gazeDamp = 1 - Math.exp(-gazeRate * dt);
    this.gazeCurrent.x = THREE.MathUtils.lerp(this.gazeCurrent.x, this.gazeTarget.x, gazeDamp);
    this.gazeCurrent.y = THREE.MathUtils.lerp(this.gazeCurrent.y, this.gazeTarget.y, gazeDamp);
    this.dragYaw = THREE.MathUtils.lerp(this.dragYaw, this.dragTargetYaw, 1 - Math.exp(-8 * dt));

    // Gentle body orientation toward hovered/clicked UI region + drag orbit + playful side-peek lean
    const inPortal = this.portalPhase === 'entering' || this.portalPhase === 'exiting';
    const isMoving = this.worldMode && this.locoMode !== 'idle';
    const gazeBodyScale = isMoving ? 0 : (this.worldMode ? 0.14 : 0.26);
    const standingYaw = this.dragYaw + this.worldYawOffset + this.gazeCurrent.x * gazeBodyScale;
    let targetBodyYaw = standingYaw;
    if (this.portalPhase === 'entering') {
      const hasRealEnter = Boolean(this.activeRig?.actions.has('portal_entrance'));
      const turnStart = hasRealEnter ? 3.55 + PORTAL_ENTRANCE.openSeconds : 1.05;
      targetBodyYaw = this.portalClock >= turnStart ? standingYaw : 0;
    } else if (this.portalPhase === 'exiting') {
      targetBodyYaw = 0;
    }
    const yawRate = inPortal ? 5.5 : (isMoving ? 10.5 : (this.worldMode ? 6.5 : 12.0));
    if (this.reducedMotion) {
      this.currentBodyYaw = targetBodyYaw;
    } else {
      this.currentBodyYaw = this._lerpAngle(this.currentBodyYaw, targetBodyYaw, 1 - Math.exp(-yawRate * dt));
    }
    this.rigAnchor.rotation.y = this.currentBodyYaw;
    this.rigAnchor.rotation.z = (this.worldMode && !inPortal) ? (this.worldRoll + this.locoRoll) : 0;

    // Update procedural Tech Sanctuary mood lights, holo telemetry, and drifting motes
    if (this.sanctuaryMode) {
      this._updateSanctuaryRoom(dt, t, targetGlow, targetRim, damp);
    }

    // Update Portal Entrance / Exit choreography & binary-world portal ring
    this._updatePortalFX(dt, t);

    // Update grounded standing shadows (contact + real-time cast shadow) in worldMode
    this._updateGroundShadows(dt);
    this._updatePhoneBench(dt, t);

    // Update animation mixer
    if (this.activeRig) {
      this.activeRig.transitions.update(dt);
      this.activeRig.mixer.update(this.reducedMotion ? 0 : dt);

      // Lean her torso back to the phone bench's reclined back angle while she is seated on it.
      // Additive after the mixer, like the gaze offsets above; fades in and out with the bench.
      if (this.phoneBench?.root.visible && this.phoneBench.lean && this.activeRig.hips) {
        this.activeRig.hips.rotation.x += this.phoneBench.lean;
      }

      // Return from one-shot reaction back to current state
      if (this.reactionTimer > 0 && !inPortal && this.portalPhase !== 'gone') {
        this.reactionTimer -= dt;
        if (this.reactionTimer <= 0) {
          this._applyStateAnimation();
        }
      } else if (this.modelKey === 'v72' && this.state === 'thinking' && !inPortal && this.portalPhase !== 'gone') {
        // Periodic spontaneous "aha" / "doubt" beats during Thinking state
        this.thinkingBeatTimer -= dt;
        if (this.thinkingBeatTimer <= 0) {
          this.thinkingBeatTimer = 4.5 + Math.random() * 4.5;
          const beat = Math.random() < 0.58 ? 'thinking_aha' : 'thinking_doubt';
          this._playClip(beat, { once: true });
          this.reactionTimer = 2.2;
        }
      }

      // Subtle additive bone-level head/neck gaze tracking only on skinned-eye rigs (Mixamo65).
      // Runtime-baked models (ambientPortal / v72) retain their authored gaze;
      // their eye tracks are converted to head space on load for safe blending.
      if (!this.reducedMotion && !inPortal && this.modelKey === 'mixamo65') {
        if (this.activeRig.neck) {
          this.activeRig.neck.rotation.y += this.gazeCurrent.x * 0.18;
          this.activeRig.neck.rotation.x += this.gazeCurrent.y * 0.10;
        }
        if (this.activeRig.head) {
          this.activeRig.head.rotation.y += this.gazeCurrent.x * 0.24;
          this.activeRig.head.rotation.x += this.gazeCurrent.y * 0.14;
        }
      }
    }

    if (this.worldMode && this.sanctuaryMode && this.sanctuaryRect && this.host) {
      const hRect = this.host.getBoundingClientRect();
      const canvasW = Math.max(1, Math.floor(hRect.width));
      const canvasH = Math.max(1, Math.floor(hRect.height));
      const r = this.sanctuaryRect;
      const vx = Math.max(0, Math.round(r.left));
      const vw = Math.max(1, Math.min(canvasW - vx, Math.round(r.width)));
      const topPx = Math.max(0, Math.round(r.top));
      const vh = Math.max(1, Math.min(canvasH - topPx, Math.round(r.height)));
      const vy = Math.max(0, canvasH - (topPx + vh));
      const rightInset = Math.max(0, canvasW - (vx + vw));
      const bottomInset = Math.max(0, canvasH - (topPx + vh));
      const rad = r.radius ?? 22;
      const clipKey = `${topPx}:${rightInset}:${bottomInset}:${vx}:${rad}`;
      if (this.canvas && this._sanctuaryClipKey !== clipKey) {
        this._sanctuaryClipKey = clipKey;
        this.canvas.style.clipPath = `inset(${topPx}px ${rightInset}px ${bottomInset}px ${vx}px round ${rad}px)`;
      }
      this.renderer.setScissorTest(false);
      this.renderer.setViewport(0, 0, canvasW, canvasH);
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.clear();

      this.renderer.setScissorTest(true);
      this.renderer.setViewport(vx, vy, vw, vh);
      this.renderer.setScissor(vx, vy, vw, vh);
      this.scene.fog = (this.sanctuaryGroup && this.sanctuaryGroup.visible) ? this.sanctuaryFog : null;
      this.camera.aspect = vw / vh;
      this.camera.fov = this.sanctuaryFov;
      this.camera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.camera);
      this.renderer.setScissorTest(false);
    } else {
      this._clearSanctuaryClip();
      this.scene.fog = null;
      this.renderer.setScissorTest(false);
      if (this.host) {
        const hRect = this.host.getBoundingClientRect();
        const canvasW = Math.max(1, Math.floor(hRect.width));
        const canvasH = Math.max(1, Math.floor(hRect.height));
        this.renderer.setViewport(0, 0, canvasW, canvasH);
      }
      this.renderer.render(this.scene, this.camera);
    }
  }
}
