import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { completeClipTracks, commonRigSpace, attachRuntimeEyes, NeonAnimationTransitions } from '../web/ui/mockups/neon-animation-transitions.js';

test('opposing armature and bone transforms do not make a stationary joint lurch during a blend', () => {
  const root = new THREE.Group(), rig = new THREE.Group(), bone = new THREE.Bone();
  rig.name = 'Neon_Rig'; bone.name = 'hips'; root.add(rig); rig.add(bone);
  const turned = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  const clips = [0, 1].map(i => new THREE.AnimationClip(String(i), 1, [
    new THREE.QuaternionKeyframeTrack('Neon_Rig.quaternion', [0, 1], i ? [...turned, ...turned] : [0, 0, 0, 1, 0, 0, 0, 1]),
    new THREE.VectorKeyframeTrack('hips.position', [0, 1], i ? [0, 0, 1, 0, 0, 1] : [1, 0, 0, 1, 0, 0]),
  ]));
  const prepared = commonRigSpace(root, completeClipTracks(root, clips));
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map(prepared.map(c => [c.name, mixer.clipAction(c)]));
  const transitions = new NeonAnimationTransitions(actions);
  transitions.play(actions.get('0'), { fade: 0 }); mixer.update(0);
  transitions.play(actions.get('1'), { fade: 0.5 });
  for (let i = 0; i < 30; i++) {
    transitions.update(1 / 60); mixer.update(1 / 60);
    assert.ok(bone.getWorldPosition(new THREE.Vector3()).distanceTo(new THREE.Vector3(1, 0, 0)) < 1e-6);
  }
});

test('returning to a loop during an interrupted blend preserves the displayed pose and phase', () => {
  const root = new THREE.Group();
  const bone = new THREE.Object3D(); bone.name = 'bone'; root.add(bone);
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map([0, 10, 20].map((offset, i) => [String(i), mixer.clipAction(new THREE.AnimationClip(String(i), 2, [
    new THREE.VectorKeyframeTrack('bone.position', [0, 2], [offset, 0, 0, offset + 2, 0, 0]),
  ]))]));
  const transitions = new NeonAnimationTransitions(actions);
  transitions.play(actions.get('0'), { fade: 0 }); mixer.update(0.5);
  for (const name of ['1', '2', '0', '1', '0']) {
    const before = bone.position.clone();
    const phase = actions.get(name).time;
    const active = actions.get(name).isScheduled() && actions.get(name).getEffectiveWeight() > 0;
    transitions.play(actions.get(name), { fade: 0.3 }); mixer.update(0);
    assert.ok(bone.position.distanceTo(before) < 1e-6);
    if (active) assert.equal(actions.get(name).time, phase);
    transitions.update(0.04); mixer.update(0.04);
  }
  transitions.update(0.3); mixer.update(0.3);
  assert.equal([...actions.values()].filter(a => a.isScheduled()).length, 1);
  assert.equal(actions.get('0').getEffectiveWeight(), 1);
});

test('legacy morph strides match the target mesh without corrupting a blend', () => {
  const root = new THREE.Group(), face = new THREE.Object3D();
  face.name = 'face'; face.morphTargetInfluences = [0, 0]; root.add(face);
  const clips = [2, 3].map((width, i) => new THREE.AnimationClip(String(i), 1, [
    new THREE.NumberKeyframeTrack('face.morphTargetInfluences', [0, 1], Array.from({ length: width * 2 }, (_, j) => j % width === 0 ? i : 0)),
  ]));
  const prepared = completeClipTracks(root, clips);
  assert.equal(prepared[1].tracks[0].getValueSize(), 2);
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map(prepared.map(c => [c.name, mixer.clipAction(c)]));
  const transitions = new NeonAnimationTransitions(actions);
  transitions.play(actions.get('0'), { fade: 0 }); mixer.update(0.2);
  transitions.play(actions.get('1'), { fade: 0.3 }); mixer.update(0);
  assert.deepEqual(face.morphTargetInfluences, [0, 0]);
  transitions.update(0.15); mixer.update(0.15);
  assert.ok(Math.abs(face.morphTargetInfluences[0] - 0.5) < 1e-6);
  assert.equal(face.morphTargetInfluences[1], 0);
});

test('world-baked eyes keep their original poses and follow the head during blends', () => {
  const root = new THREE.Group(), head = new THREE.Object3D(), eye = new THREE.Object3D();
  head.name = 'head'; eye.name = 'Neon_Runtime_Neon_Eyeball_L'; root.add(head, eye);
  const clips = [0, Math.PI / 2].map((angle, i) => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), angle);
    const p = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    return new THREE.AnimationClip(String(i), 1, [
      new THREE.QuaternionKeyframeTrack('head.quaternion', [0, 1], [...q, ...q]),
      new THREE.VectorKeyframeTrack(eye.name + '.position', [0, 1], [...p, ...p]),
    ]);
  });
  const prepared = attachRuntimeEyes(root, completeClipTracks(root, clips), head);
  assert.equal(eye.parent, head);
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map(prepared.map(c => [c.name, mixer.clipAction(c)]));
  const transitions = new NeonAnimationTransitions(actions);
  transitions.play(actions.get('0'), { fade: 0 }); mixer.update(0);
  assert.ok(eye.getWorldPosition(new THREE.Vector3()).distanceTo(new THREE.Vector3(0, 0, 1)) < 1e-6);
  transitions.play(actions.get('1'), { fade: 0.4 });
  transitions.update(0.2); mixer.update(0.2);
  assert.ok(eye.getWorldPosition(new THREE.Vector3()).distanceTo(new THREE.Vector3(Math.SQRT1_2, 0, Math.SQRT1_2)) < 1e-6);
  transitions.update(0.2); mixer.update(0.2);
  assert.ok(eye.getWorldPosition(new THREE.Vector3()).distanceTo(new THREE.Vector3(1, 0, 0)) < 1e-6);
});
