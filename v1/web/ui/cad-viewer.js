import * as THREE from '/vendor/three.module.js';
import { STLLoader } from '/vendor/STLLoader.js';
import { OrbitControls } from '/vendor/OrbitControls.js';

// The Stage may replace this element while an STL request is in flight.
export function mount(host) {
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x111827);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100000); camera.position.set(2, 2, 2);
  const renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); host.replaceChildren(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true; controls.screenSpacePanning = true;
  const hemi = new THREE.HemisphereLight(0xffffff, 0x334155, 2); const light = new THREE.DirectionalLight(0xffffff, 2); light.position.set(2, 3, 4); scene.add(hemi, light);
  let mesh = null, wire = false, visible = true, disposed = false, request = 0, raf = 0;
  const resize = () => { if (disposed) return; const r = host.getBoundingClientRect(); renderer.setSize(Math.max(1, r.width), Math.max(1, r.height), false); camera.aspect = r.width / Math.max(1, r.height); camera.updateProjectionMatrix(); };
  const observer = new ResizeObserver(resize); observer.observe(host); resize();
  const frame = () => { if (!mesh || disposed) return; const box = new THREE.Box3().setFromObject(mesh), size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3()), radius = Math.max(size.x, size.y, size.z) / 2 || 1; camera.position.copy(center).add(new THREE.Vector3(radius * 1.8, radius * 1.4, radius * 1.8)); camera.near = radius / 100; camera.far = radius * 100; camera.updateProjectionMatrix(); controls.target.copy(center); controls.update(); };
  const animate = () => { raf = 0; if (disposed || !visible) return; controls.update(); renderer.render(scene, camera); raf = requestAnimationFrame(animate); };
  const start = () => { if (visible && !disposed && !raf) raf = requestAnimationFrame(animate); }; start();
  const disposeGeometry = (geometry) => geometry?.dispose();
  const disposeMesh = () => { if (!mesh) return; scene.remove(mesh); disposeGeometry(mesh.geometry); mesh.material.dispose(); mesh = null; };
  return {
    load: async (url) => { const mine = ++request; const geometry = await new STLLoader().loadAsync(url); if (disposed || mine !== request) { disposeGeometry(geometry); return false; } geometry.computeVertexNormals(); disposeMesh(); mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x7d9bff, metalness: 0.12, roughness: 0.62, wireframe: wire })); scene.add(mesh); frame(); start(); return true; },
    reset: frame,
    toggleWireframe: () => { wire = !wire; if (mesh) mesh.material.wireframe = wire; },
    setVisible: (value) => { visible = !!value; if (visible) { resize(); start(); } else if (raf) { cancelAnimationFrame(raf); raf = 0; } },
    dispose: () => { if (disposed) return; disposed = true; ++request; if (raf) cancelAnimationFrame(raf); observer.disconnect(); controls.dispose(); disposeMesh(); scene.remove(hemi, light); renderer.dispose(); renderer.forceContextLoss?.(); host.replaceChildren(); }
  };
}
