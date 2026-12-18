import * as THREE from 'three';

// A property omitted by one clip must still participate in its blend. Otherwise
// Three mixes that property against an old captured value, which can change when
// actions are activated/stopped (especially facial morphs during interruptions).
export function completeClipTracks(root, clips) {
  const channels = new Map();
  for (const clip of clips) for (const track of clip.tracks) {
    if (channels.has(track.name)) continue;
    const binding = THREE.PropertyBinding.create(root, track.name);
    binding.bind();
    const width = track.name.endsWith('.morphTargetInfluences')
      ? binding.resolvedProperty.length : track.getValueSize();
    const rest = new Float32Array(width);
    binding.getValue(rest, 0);
    channels.set(track.name, { template: track, rest });
  }
  return clips.map(clip => {
    const repairs = [];
    const tracks = clip.tracks.map(track => {
      if (!track.name.endsWith('.morphTargetInfluences')) return track;
      const { rest } = channels.get(track.name);
      const factor = track.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline ? 3 : 1;
      const sourceWidth = track.getValueSize() / factor;
      if (sourceWidth === rest.length) return track;
      // Older merged clips append shape channels that this mesh does not have.
      // Keep the shared prefix; those extra shapes cannot deform this mesh.
      const fixed = track.clone();
      fixed.values = new Float32Array(track.times.length * rest.length * factor);
      for (let frame = 0; frame < track.times.length; frame++) for (let part = 0; part < factor; part++) {
        const valuePart = factor === 1 || part === 1;
        for (let j = 0; j < rest.length; j++) {
          fixed.values[(frame * factor + part) * rest.length + j] = j < sourceWidth
            ? track.values[(frame * factor + part) * sourceWidth + j] : valuePart ? rest[j] : 0;
        }
      }
      repairs.push({ channel: track.name, sourceWidth, meshWidth: rest.length });
      return fixed;
    });
    const present = new Set(tracks.map(track => track.name));
    for (const [name, { template, rest }] of channels) {
      if (present.has(name)) continue;
      const values = new Float32Array(rest.length * 2);
      values.set(rest); values.set(rest, rest.length);
      const track = new template.constructor(name, [0, clip.duration], values);
      tracks.push(track);
    }
    const prepared = new THREE.AnimationClip(clip.name, clip.duration, tracks, clip.blendMode);
    prepared.userData = { morphRepairs: repairs };
    return prepared;
  });
}

// Entrance moves the armature object and counter-transforms its bones; idle
// keeps that object at rest. Blending both levels independently produces a large
// arc even when their evaluated poses are close. Bake the object's motion into
// its direct children so every clip uses the same armature coordinate space.
export function commonRigSpace(root, clips) {
  const rig = root.getObjectByName('Neon_Rig');
  if (!rig) return clips;
  rig.updateMatrix();
  const canonical = rig.matrix.clone(), inverse = canonical.clone().invert();
  const rest = { p: rig.position.toArray(), q: rig.quaternion.toArray(), s: rig.scale.toArray() };
  const children = [...rig.children];
  const replaced = new Set([rig.name, ...children.map(o => o.name)]);
  const matrix = new THREE.Matrix4(), basis = new THREE.Matrix4();
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), scale = new THREE.Vector3();
  return clips.map(clip => {
    const mixer = new THREE.AnimationMixer(root), action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true; action.play();
    const times = [];
    for (let i = 0; i / 30 < clip.duration - 1e-6; i++) times.push(i / 30);
    times.push(clip.duration);
    const samples = children.map(() => ({ p: [], q: [], s: [] }));
    for (const t of times) {
      mixer.setTime(t); root.updateMatrixWorld(true);
      basis.multiplyMatrices(inverse, rig.matrix);
      children.forEach((child, i) => {
        matrix.multiplyMatrices(basis, child.matrix).decompose(p, q, scale);
        samples[i].p.push(...p); samples[i].q.push(...q); samples[i].s.push(...scale);
      });
    }
    mixer.stopAllAction(); mixer.uncacheRoot(root);
    const tracks = clip.tracks.filter(track => {
      const binding = THREE.PropertyBinding.parseTrackName(track.name);
      return !replaced.has(binding.nodeName) || !['position', 'quaternion', 'scale'].includes(binding.propertyName);
    });
    const add = (name, times, values) => {
      tracks.push(new THREE.VectorKeyframeTrack(name + '.position', times, values.p));
      tracks.push(new THREE.QuaternionKeyframeTrack(name + '.quaternion', times, values.q));
      tracks.push(new THREE.VectorKeyframeTrack(name + '.scale', times, values.s));
    };
    add(rig.name, [0, clip.duration], { p: [...rest.p, ...rest.p], q: [...rest.q, ...rest.q], s: [...rest.s, ...rest.s] });
    children.forEach((child, i) => add(child.name, times, samples[i]));
    const next = new THREE.AnimationClip(clip.name, clip.duration, tracks, clip.blendMode);
    next.userData = { ...clip.userData, commonRigSpace: true };
    return next;
  });
}

// Legacy runtime eyes were baked in world space. Interpolating those tracks
// independently from a rotating head makes them leave the sockets during blends.
// Re-express the existing samples in head space before creating playback actions.
export function attachRuntimeEyes(root, clips, head) {
  if (!head) return clips;
  const eyes = [];
  root.traverse(o => { if (o.name.startsWith('Neon_Runtime_Neon_Eyeball_')) eyes.push(o); });
  if (!eyes.length) return clips;
  const converted = [];
  const local = new THREE.Matrix4(), inverse = new THREE.Matrix4();
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), scale = new THREE.Vector3();
  for (const clip of clips) {
    const mixer = new THREE.AnimationMixer(root);
    const action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true; action.play();
    const times = [];
    for (let i = 0; i / 30 < clip.duration - 1e-6; i++) times.push(i / 30);
    times.push(clip.duration);
    const samples = eyes.map(() => ({ p: [], q: [], s: [] }));
    for (const t of times) {
      mixer.setTime(t); root.updateMatrixWorld(true);
      inverse.copy(head.matrixWorld).invert();
      eyes.forEach((eye, i) => {
        local.multiplyMatrices(inverse, eye.matrixWorld).decompose(p, q, scale);
        samples[i].p.push(...p); samples[i].q.push(...q); samples[i].s.push(...scale);
      });
    }
    mixer.stopAllAction(); mixer.uncacheRoot(root);
    const eyeNames = new Set(eyes.map(eye => eye.name));
    const tracks = clip.tracks.filter(track => !eyeNames.has(THREE.PropertyBinding.parseTrackName(track.name).nodeName));
    eyes.forEach((eye, i) => {
      tracks.push(new THREE.VectorKeyframeTrack(eye.name + '.position', times, samples[i].p));
      tracks.push(new THREE.QuaternionKeyframeTrack(eye.name + '.quaternion', times, samples[i].q));
      tracks.push(new THREE.VectorKeyframeTrack(eye.name + '.scale', times, samples[i].s));
    });
    const next = new THREE.AnimationClip(clip.name, clip.duration, tracks, clip.blendMode);
    next.userData = { ...clip.userData, headLocalEyes: eyes.map(eye => eye.name) };
    converted.push(next);
  }
  root.updateMatrixWorld(true);
  for (const eye of eyes) head.attach(eye);
  return converted;
}

// All clips on a rig share one blend controller. An interrupted transition starts
// from the currently displayed mixture, including every still-active action.
export class NeonAnimationTransitions {
  constructor(actions) {
    this.actions = actions;
    this.blend = null;
  }

  play(next, { once = false, fade = 0.28, timeScale = 1 } = {}) {
    const weights = new Map();
    let total = 0;
    for (const action of this.actions.values()) {
      const weight = action.enabled && action.isScheduled() ? action.getEffectiveWeight() : 0;
      weights.set(action, weight);
      total += weight;
      action.stopFading();
      action.stopWarping();
    }
    // Returning to a still-weighted loop must keep its phase. Resetting its
    // clock would change that part of the displayed pose before the fade starts.
    const resume = !once && next.isScheduled() && (weights.get(next) || 0) > 0;
    if (!resume) next.reset();
    next.setEffectiveTimeScale(timeScale);
    next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
    next.clampWhenFinished = once;
    next.play();
    if (fade <= 0.001 || total < 1e-8) {
      for (const action of this.actions.values()) if (action !== next) action.stop();
      next.setEffectiveWeight(1);
      this.blend = null;
      return;
    }
    for (const [action, weight] of weights) {
      weights.set(action, weight / total);
      action.setEffectiveWeight(weight / total);
    }
    this.blend = { next, weights, elapsed: 0, duration: fade };
  }

  update(dt) {
    const b = this.blend;
    if (!b) return;
    b.elapsed += dt;
    const t = Math.min(1, b.elapsed / b.duration);
    const w = t * t * (3 - 2 * t);
    for (const [action, initial] of b.weights) {
      action.setEffectiveWeight(initial * (1 - w) + (action === b.next ? w : 0));
    }
    if (t >= 1) {
      for (const action of this.actions.values()) if (action !== b.next) action.stop();
      b.next.setEffectiveWeight(1);
      this.blend = null;
    }
  }
}

// Source seconds at 30 fps: the portal opens before the character clip starts.
export const PORTAL_ENTRANCE = Object.freeze({ openSeconds: 0.8, revealSeconds: 0.22, settleSeconds: 0.45 });
