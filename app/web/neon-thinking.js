// Reusable, clock-driven playback. The caller freezes update() for pause/reduced motion.
export function createThinkingPlayer({ mixer, clips, loopOnce, loopRepeat, random = Math.random, waitMin = 2, waitMax = 7, fade = 0.22 }) {
  const named = new Map(clips.map((clip) => [clip.name, clip]));
  const names = { search: 'thinking_search', aha: 'thinking_aha', doubt: 'thinking_doubt' };
  if (Object.values(names).some((name) => !named.has(name))) return null;
  if (!(waitMin > 0 && waitMax >= waitMin)) throw new Error('Invalid thinking interval');
  const actions = Object.fromEntries(Object.entries(names).map(([kind, name]) => [kind, mixer.clipAction(named.get(name))]));
  let running = false, current = null, kind = 'search', last = null, remaining = 0, finished = false;
  const retiring = new Map();
  const roll = () => Math.min(1 - Number.EPSILON, Math.max(0, random()));
  const wait = () => waitMin + roll() * (waitMax - waitMin);
  function transition(next, blend = fade) {
    const old = current;
    current = actions[next]; kind = next; finished = false;
    retiring.delete(current);
    current.stop().reset().setEffectiveWeight(1).setEffectiveTimeScale(1);
    current.setLoop(next === 'search' ? loopRepeat : loopOnce, next === 'search' ? Infinity : 1);
    current.clampWhenFinished = true;
    current.play();
    if (old && old !== current) {
      old.crossFadeTo(current, blend, false);
      retiring.set(old, blend);
    }
    if (next === 'search') remaining = wait();
  }
  const onFinished = (event) => { if (running && event.action === current && kind !== 'search') finished = true; };
  mixer.addEventListener('finished', onFinished);
  function stop() {
    running = false;
    for (const action of Object.values(actions)) action.stop();
    retiring.clear(); current = null; finished = false;
  }
  return {
    start() { stop(); running = true; last = null; transition('search', 0); },
    stop,
    dispose() { stop(); mixer.removeEventListener('finished', onFinished); },
    update(delta) {
      if (!running || !(delta > 0) || !Number.isFinite(delta)) return;
      const wasSearch = kind === 'search';
      mixer.update(delta);
      for (const [action, time] of retiring) {
        if (time <= delta) { action.stop(); retiring.delete(action); }
        else retiring.set(action, time - delta);
      }
      if (finished) { transition('search'); return; }
      if (!wasSearch) return;
      remaining -= delta;
      if (remaining > 0) return;
      const options = [['aha', 0.45], ['doubt', 0.35], ['keep', 0.20]].filter(([choice]) => choice !== last);
      let draw = roll() * options.reduce((sum, [, weight]) => sum + weight, 0);
      let choice = options.at(-1)[0];
      for (const [candidate, weight] of options) { draw -= weight; if (draw < 0) { choice = candidate; break; } }
      last = choice;
      if (choice === 'keep') remaining = wait();
      else transition(choice);
    },
    get state() { return { running, kind, lastChoice: last, remaining }; }
  };
}
