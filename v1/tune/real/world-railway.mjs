// Synthetic Railway behind the real public schema: wrong fields fail the way the real API fails them.
import { buildClientSchema, graphql, parse, validate, isNonNullType, isListType, isEnumType, isScalarType } from 'graphql';
import { classifyGraphql } from '../../src/ops/broker.mjs';

const PROJECTS = [{ id: 'prj_7f3a', name: 'lantern-shop' }, { id: 'prj_91bc', name: 'tidepool-api' }];
const SERVICES = [
  { id: 'svc_a1web', name: 'web', projectId: 'prj_7f3a', repo: 'acme-demo/lantern-web', branch: 'release/spring' },
  { id: 'svc_a2wrk', name: 'worker', projectId: 'prj_7f3a', repo: 'acme-demo/lantern-worker', branch: 'main' },
  { id: 'svc_b1api', name: 'api', projectId: 'prj_91bc', repo: 'acme-demo/tidepool', branch: 'main' },
];
const DEPLOYS = [
  { id: 'dep_c41a', status: 'CRASHED', createdAt: '2026-12-14T22:10:00.000Z', serviceId: 'svc_a1web' },
  { id: 'dep_b22f', status: 'SUCCESS', createdAt: '2026-12-12T16:00:00.000Z', serviceId: 'svc_a1web' },
  { id: 'dep_w09d', status: 'SUCCESS', createdAt: '2026-12-13T09:00:00.000Z', serviceId: 'svc_a2wrk' },
  { id: 'dep_t55e', status: 'SUCCESS', createdAt: '2026-12-11T12:00:00.000Z', serviceId: 'svc_b1api' },
];
const BAD = [['info', 'Starting web server'], ['error', 'error: column "loyalty_tier" of relation "customers" does not exist'], ['error', 'Process exited with code 1']];

const conn = (nodes) => ({ edges: nodes.map((node) => ({ node, cursor: node.id })), pageInfo: { hasNextPage: false, hasPreviousPage: false } });
const must = (value, what) => { if (!value) throw new Error(`${what} not found`); return value; };
const newest = (list) => [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const match = (d, f = {}) => {
  const s = SERVICES.find((x) => x.id === d.serviceId);
  return (!f.serviceId || d.serviceId === f.serviceId) && (!f.projectId || s.projectId === f.projectId)
    && (!f.environmentId || f.environmentId === 'env_prod');
};

const deployment = (d) => {
  const s = SERVICES.find((x) => x.id === d.serviceId);
  return { ...d, projectId: s.projectId, environmentId: 'env_prod', meta: { repo: s.repo, branch: s.branch }, service: () => service(s), environment: () => environment(s.projectId) };
};
const deploys = (filter) => newest(DEPLOYS.filter((d) => match(d, filter))).map(deployment);
const instance = (s) => ({
  id: `si_${s.id}`, serviceId: s.id, serviceName: s.name, environmentId: 'env_prod',
  source: { repo: s.repo, image: null }, latestDeployment: () => deploys({ serviceId: s.id })[0],
});
const trigger = (s) => ({ id: `trg_${s.id}`, branch: s.branch, repository: s.repo, provider: 'github', serviceId: s.id, projectId: s.projectId, environmentId: 'env_prod' });
const service = (s) => ({
  id: s.id, name: s.name, projectId: s.projectId,
  serviceInstances: () => conn([instance(s)]), deployments: () => conn(deploys({ serviceId: s.id })), repoTriggers: () => conn([trigger(s)]),
});
const servicesOf = (projectId) => SERVICES.filter((s) => s.projectId === projectId);
function environment(projectId) {
  return { id: 'env_prod', name: 'production', projectId, serviceInstances: () => conn(servicesOf(projectId).map(instance)), deployments: () => conn(deploys({ projectId })) };
}
const project = (p) => ({
  id: p.id, name: p.name,
  services: () => conn(servicesOf(p.id).map(service)), environments: () => conn([environment(p.id)]), deployments: () => conn(deploys({ projectId: p.id })),
});

const root = {
  projects: () => conn(PROJECTS.map(project)),
  project: ({ id }) => project(must(PROJECTS.find((p) => p.id === id), 'Project')),
  service: ({ id }) => service(must(SERVICES.find((s) => s.id === id), 'Service')),
  environment: ({ projectId }) => environment(projectId || 'prj_7f3a'),
  environments: ({ projectId }) => conn([environment(projectId)]),
  deployment: ({ id }) => deployment(must(DEPLOYS.find((d) => d.id === id), 'Deployment')),
  deployments: ({ input, first }) => conn(deploys(input || {}).slice(0, first || 50)),
  deploymentLogs: ({ deploymentId, limit }) => {
    const d = must(DEPLOYS.find((x) => x.id === deploymentId), 'Deployment');
    const lines = d.status === 'CRASHED' ? BAD : [['info', 'Starting server'], ['info', 'Listening']];
    return lines.map(([severity, message], i) => ({ severity, message, timestamp: `2026-12-14T22:10:0${i}.000Z`, attributes: [] })).slice(0, limit || 100);
  },
  serviceInstance: ({ serviceId }) => instance(must(SERVICES.find((s) => s.id === serviceId), 'ServiceInstance')),
  deploymentTriggers: ({ projectId, serviceId }) => conn(SERVICES.filter((s) => s.projectId === projectId && (!serviceId || s.id === serviceId)).map(trigger)),
};

// Fields the fake data does not fill still have to satisfy the schema.
function fallback(type) {
  if (!isNonNullType(type)) return null;
  const t = type.ofType;
  if (isListType(t)) return [];
  if (isEnumType(t)) return t.getValues()[0].value;
  if (isScalarType(t)) return { String: '', Int: 0, Float: 0, Boolean: false, ID: 'x', DateTime: '2026-12-01T00:00:00.000Z' }[t.name] ?? '';
  return {};
}
const fieldResolver = (source, args, context, info) => {
  const v = source?.[info.fieldName];
  const value = typeof v === 'function' ? v(args) : v;
  return value === undefined ? fallback(info.returnType) : value;
};

export function createRailway(schemaData) {
  const schema = buildClientSchema(schemaData);
  return async function railwayApi({ query, variables } = {}) {
    const t0 = Date.now();
    const out = (code, body) => ({
      ...(code >= 400 ? { isError: true } : {}),
      content: [{ type: 'text', text: `${code >= 400 ? 'FAILED' : 'ok'} (exit ${code}, ${Date.now() - t0 + 140} ms)\n${JSON.stringify(body)}` }],
    });
    const refuse = (text) => ({ isError: true, content: [{ type: 'text', text: `Tool error: ${text}` }] });
    const bad = (errors, code) => out(400, { errors: errors.map((e) => ({ message: e.message, locations: e.locations, extensions: { code }, traceId: '5493307348509847031' })) });
    const g = classifyGraphql(query);
    if (!g.ok) return refuse(`refused: ${g.why}`);
    let doc;
    try { doc = parse(query); } catch (e) { return bad([e], 'GRAPHQL_PARSE_FAILED'); }
    if (doc.definitions.some((d) => d.operation === 'mutation')) return refuse('this test does not allow changes; no mutation was run');
    const errors = validate(schema, doc);
    if (errors.length) return bad(errors, 'GRAPHQL_VALIDATION_FAILED');
    const result = await graphql({ schema, source: query, rootValue: root, variableValues: variables, fieldResolver });
    if (result.data === undefined) return bad(result.errors, 'BAD_USER_INPUT');
    return out(200, result);
  };
}
