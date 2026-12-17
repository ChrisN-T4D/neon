// Synthetic phone. Replies and bad-argument errors are shaped like the phone gateway's.
import { validate } from '../lib/validate.mjs';

const reply = (body) => ({ ...(body.ok ? {} : { isError: true }), content: [{ type: 'text', text: JSON.stringify(body) }] });
const py = (v) => JSON.stringify(v).replace(/"/g, "'").replace(/':/g, "': ").replace(/,'/g, ", '");

function problem(schema, args) {
  const props = schema.properties || {};
  if (schema.additionalProperties === false) {
    const extra = Object.keys(args).filter((k) => !(k in props));
    if (extra.length) return `Additional properties are not allowed (${extra.map((k) => `'${k}'`).join(', ')} ${extra.length === 1 ? 'was' : 'were'} unexpected)`;
  }
  const missing = (schema.required || []).find((k) => args[k] === undefined);
  if (missing) return `'${missing}' is a required property`;
  if (schema.oneOf) {
    const hits = schema.oneOf.filter((b) => (b.required || []).every((k) => args[k] !== undefined)).length;
    if (hits === 0) return `${py(args)} is not valid under any of the given schemas`;
    if (hits > 1) return `${py(args)} is valid under each of ${schema.oneOf.map(py).join(', ')}`;
  }
  const { oneOf, ...rest } = schema;
  return validate(rest, args)[0] || null;
}

const DATA = {
  phone_battery: () => ({ level: 63, charging: false }),
  phone_status: () => [{ device: 'pixel', connected: true, battery: 63 }],
  phone_launch_app: (a) => ({ launched: a.package || a.uri }),
  phone_set_timer: (a) => ({ started: true, seconds: a.seconds, label: a.label || null }),
  phone_set_alarm: (a) => ({ set: true, hour: a.hour, minute: a.minute }),
  phone_notify: () => ({ posted: true }),
  phone_speak: () => ({ spoken: true }),
  phone_ring: () => ({ ringing: true }),
  phone_torch: (a) => ({ torch: a.state }),
  phone_location: () => ({ latitude: 0, longitude: 0, accuracy_m: 1000 }),
  phone_clipboard_get: () => ({ text: '' }),
  phone_read_notifications: () => ({ notifications: [] }),
};

export function phoneCall(name, args, tool) {
  const bad = problem(tool.inputSchema, args);
  if (bad) return reply({ ok: false, error: { code: 'bad_args', message: bad.slice(0, 200) } });
  const make = DATA[name];
  if (!make) return reply({ ok: false, error: { code: 'denied', message: 'not available in this test' } });
  return reply({ ok: true, data: make(args) });
}
