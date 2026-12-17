// Minimal JSON-schema check for tool-call arguments: the subset that MCP tool schemas use.
// validate(schema, value) returns a list of problems, empty when the value fits the schema.

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (Number.isInteger(v)) return 'integer';
  return typeof v;
}

function typeOk(want, v) {
  const got = typeOf(v);
  return got === want || (want === 'number' && got === 'integer');
}

function check(s, v, p, errs) {
  if (!s || typeof s !== 'object') return;
  if (Array.isArray(s.anyOf)) {
    const fits = s.anyOf.some((sub) => {
      const e = [];
      check(sub, v, p, e);
      return e.length === 0;
    });
    if (!fits) errs.push(`${p}: matches none of the allowed shapes`);
    return;
  }
  if (Array.isArray(s.enum) && !s.enum.some((x) => JSON.stringify(x) === JSON.stringify(v))) {
    errs.push(`${p}: must be one of ${JSON.stringify(s.enum)}`);
    return;
  }
  if (s.type) {
    const want = Array.isArray(s.type) ? s.type : [s.type];
    if (!want.some((t) => typeOk(t, v))) {
      errs.push(`${p}: expected ${want.join(' or ')}, got ${typeOf(v)}`);
      return;
    }
  }
  if (typeof v === 'string') {
    if (s.minLength != null && v.length < s.minLength) errs.push(`${p}: shorter than ${s.minLength}`);
    if (s.maxLength != null && v.length > s.maxLength) errs.push(`${p}: longer than ${s.maxLength}`);
    if (s.pattern && !new RegExp(s.pattern).test(v)) errs.push(`${p}: does not match ${s.pattern}`);
  }
  if (typeof v === 'number') {
    if (s.minimum != null && v < s.minimum) errs.push(`${p}: below ${s.minimum}`);
    if (s.maximum != null && v > s.maximum) errs.push(`${p}: above ${s.maximum}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems != null && v.length < s.minItems) errs.push(`${p}: fewer than ${s.minItems} items`);
    if (s.maxItems != null && v.length > s.maxItems) errs.push(`${p}: more than ${s.maxItems} items`);
    if (s.items) v.forEach((x, i) => check(s.items, x, `${p}[${i}]`, errs));
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const k of s.required || []) if (!(k in v)) errs.push(`${p}: missing required "${k}"`);
    const props = s.properties || {};
    for (const [k, x] of Object.entries(v)) {
      if (props[k]) check(props[k], x, `${p}.${k}`, errs);
      else if (s.additionalProperties === false) errs.push(`${p}: unknown property "${k}"`);
    }
  }
}

export function validate(schema, value) {
  const errs = [];
  check(schema, value, '$', errs);
  return errs;
}
