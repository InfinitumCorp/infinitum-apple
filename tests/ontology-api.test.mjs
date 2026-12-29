import { test } from 'node:test';
import assert from 'node:assert';
import { Registry, OntologyError } from '../Packages/InfinitumKit/ontology.ts';
import { ObjectStore } from '../Packages/InfinitumKit/ontology-store.ts';
import { ActionRegistry, AuditLog, PolicyEngine } from '../Packages/InfinitumKit/ontology-actions.ts';
import { LineageGraph, lineageId } from '../Packages/InfinitumKit/ontology-lineage.ts';
import { QueryEngine } from '../Packages/InfinitumKit/ontology-query.ts';
import {
  createOntologyApi,
  createOntologyHttpServer,
  listenOntologyServer,
  errorStatus,
  ACTION_TOOL_PREFIX,
} from '../Packages/InfinitumKit/ontology-api.ts';

let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 21, 12, 0, tick++));

const alice = { id: 'alice', roles: ['operator'], attributes: { team: 'core' } };
const bob = { id: 'bob', roles: ['operator'], attributes: { team: 'labs' } };
const admin = { id: 'root', roles: ['admin'] };
const agent = { id: 'agent:architect', roles: ['agent'], attributes: { team: 'core' } };

// Deterministic fixture: sessions on devices, sessions requesting approvals, devices paired.
function setup(options = {}) {
  const r = new Registry({ now: clock });
  r.registerObjectType({
    id: 'session', primaryKey: 'sessionId', version: '1.0.0',
    properties: {
      sessionId: { type: 'string' },
      status: { type: 'enum', values: ['running', 'done', 'failed', 'cancelled'], required: true },
      team: { type: 'string', required: true },
      costUsd: { type: 'number' },
      goal: { type: 'string', tags: ['pii'] },
      apiToken: { type: 'string', tags: ['secret'] },
    },
  });
  r.registerObjectType({ id: 'approval', primaryKey: 'approvalId', version: '1.0.0', properties: { approvalId: { type: 'string' }, state: { type: 'enum', values: ['pending', 'approved', 'denied'], required: true } } });
  r.registerObjectType({ id: 'device', primaryKey: 'deviceId', version: '1.0.0', properties: { deviceId: { type: 'string' }, platform: { type: 'enum', values: ['mac', 'iphone', 'ipad'], required: true } } });
  r.registerObjectType({ id: 'ticket', primaryKey: 'ticketId', version: '1.0.0', properties: { ticketId: { type: 'integer' }, title: { type: 'string', required: true } } });
  r.registerLinkType({ id: 'requests', sourceType: 'session', targetType: 'approval', cardinality: 'one-to-many' });
  r.registerLinkType({ id: 'runsOn', sourceType: 'session', targetType: 'device', cardinality: 'many-to-one' });
  r.registerLinkType({ id: 'pairedWith', sourceType: 'device', targetType: 'device', cardinality: 'many-to-many', directional: false });
  r.registerMetric({ id: 'sessionCount', kind: 'aggregate', objectType: 'session', aggregation: 'count', version: '1.0.0' });
  r.registerMetric({ id: 'failedSessions', kind: 'aggregate', objectType: 'session', aggregation: 'count', filters: [{ property: 'status', op: 'eq', value: 'failed' }], version: '1.0.0' });
  r.registerMetric({ id: 'failureRate', kind: 'derived', op: 'ratio', inputs: ['failedSessions', 'sessionCount'], version: '1.0.0' });
  r.registerMetric({ id: 'totalCost', kind: 'aggregate', objectType: 'session', aggregation: 'sum', property: 'costUsd', unit: 'USD', version: '1.0.0' });

  const store = new ObjectStore(r, { now: clock });
  const sessions = [
    { sessionId: 's1', status: 'done', team: 'core', costUsd: 1.5, goal: 'fix login', apiToken: 'tok-1' },
    { sessionId: 's2', status: 'failed', team: 'core', costUsd: 0.5, goal: 'ship csi' },
    { sessionId: 's6', status: 'running', team: 'core', costUsd: 0, goal: 'wire ontology' },
    { sessionId: 's3', status: 'running', team: 'labs', costUsd: 2.0, goal: 'ue5 scene' },
    { sessionId: 's4', status: 'failed', team: 'labs', costUsd: 1.0, goal: 'ue5 scene' },
    { sessionId: 's5', status: 'failed', team: 'labs', costUsd: 0.25, goal: 'csi sweep' },
  ];
  for (const s of sessions) store.put('session', s);
  for (const [approvalId, state] of [['a1', 'pending'], ['a2', 'approved']]) store.put('approval', { approvalId, state });
  for (const [deviceId, platform] of [['mac1', 'mac'], ['phone1', 'iphone'], ['pad1', 'ipad']]) store.put('device', { deviceId, platform });
  store.put('ticket', { ticketId: 7, title: 'integer key' });
  store.link('requests', 's1', 'a1');
  store.link('requests', 's1', 'a2');
  store.link('runsOn', 's1', 'mac1');
  store.link('runsOn', 's6', 'mac1');
  store.link('runsOn', 's3', 'phone1');
  store.link('pairedWith', 'mac1', 'phone1');
  store.link('pairedWith', 'phone1', 'pad1');

  const policies = new PolicyEngine(r, [
    { id: 'adminAll', effect: 'allow', roles: ['admin'], operations: ['*'] },
    {
      id: 'operatorOwnTeam', effect: 'allow', roles: ['operator', 'agent'], operations: ['read', 'action:*'], objectTypes: ['session'],
      where: [{ property: 'team', op: 'eq', value: '$principal.team' }], hideTags: ['secret'],
    },
    { id: 'agentsNoPii', effect: 'deny', roles: ['agent'], operations: ['read'], objectTypes: ['session'], where: [{ property: 'status', op: 'eq', value: 'failed' }], hideTags: ['pii'] },
    { id: 'operatorReferenceData', effect: 'allow', roles: ['operator', 'agent'], operations: ['read'], objectTypes: ['approval', 'device'] },
    { id: 'noTouchingDone', effect: 'deny', roles: ['operator', 'agent'], operations: ['action:*'], objectTypes: ['session'], where: [{ property: 'status', op: 'eq', value: 'done' }] },
  ]);
  const audit = new AuditLog({ now: clock });
  const actions = new ActionRegistry(store, policies, audit);
  actions.register({
    id: 'startSession', objectType: 'session', kind: 'create', description: 'Start an Architect session',
    parameters: { sessionId: { type: 'string', required: true }, team: { type: 'string', required: true }, goal: { type: 'string', tags: ['pii'] } },
    edits: { sessionId: { param: 'sessionId' }, team: { param: 'team' }, goal: { param: 'goal' }, status: { value: 'running' } },
  });
  actions.register({
    id: 'cancelSession', objectType: 'session', kind: 'modify', description: 'Cancel a running session',
    parameters: { reason: { type: 'string' } },
    edits: { status: { value: 'cancelled' } },
    preconditions: [{ property: 'status', op: 'eq', value: 'running' }],
  });
  actions.register({ id: 'recordCost', objectType: 'session', kind: 'modify', parameters: { costUsd: { type: 'number', required: true } } });
  actions.register({ id: 'rotateToken', objectType: 'session', kind: 'modify', parameters: { apiToken: { type: 'string', required: true } } });
  actions.register({ id: 'setToken', objectType: 'session', kind: 'modify', parameters: { apiToken: { type: 'string', required: true } }, agentCallable: false });
  actions.register({ id: 'purgeSession', objectType: 'session', kind: 'delete', parameters: {} });

  const lineage = new LineageGraph({ registry: r, now: clock });
  lineage.syncFromRegistry();
  lineage.addNode(lineageId.of('source', 'architect-sessions'), { description: 'Architect session log' });
  lineage.addEdge(lineageId.of('source', 'architect-sessions'), lineageId.object('session'), 'feeds');
  lineage.addNode(lineageId.of('consumer', 'architect-app'));
  lineage.addNode(lineageId.of('agent', 'architect'));
  lineage.addEdge(lineageId.object('session'), lineageId.of('consumer', 'architect-app'), 'reads');
  lineage.addEdge(lineageId.object('session'), lineageId.of('agent', 'architect'), 'reads');

  const query = new QueryEngine(store, { policies });
  const api = createOntologyApi(options.lineage === false ? { query, actions } : { query, actions, lineage });
  return { r, store, policies, audit, actions, lineage, query, api };
}

const get = (api, path, opts = {}) => api.handle({ method: 'GET', path, ...opts });
const post = (api, path, body, opts = {}) => api.handle({ method: 'POST', path, body, ...opts });
const keysOf = (objects) => objects.map((o) => o.key);
const errorOf = (res) => res.body.error?.code;

test('ontology API: discovery routes describe types, links, metrics, actions and tools', () => {
  const { api } = setup();
  assert.strictEqual(api.basePath, '/ontology');
  let res = get(api, '/ontology/schema');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.ok, true);
  assert.deepStrictEqual(res.body.data.objectTypes.map((t) => t.id).sort(), ['approval', 'device', 'session', 'ticket']);
  assert.deepStrictEqual(res.body.data.linkTypes.map((t) => t.id).sort(), ['pairedWith', 'requests', 'runsOn']);
  assert.deepStrictEqual(res.body.data.metrics.map((m) => m.id).sort(), ['failedSessions', 'failureRate', 'sessionCount', 'totalCost']);
  assert.deepStrictEqual(res.body.data.actions.map((a) => a.id).sort(), ['cancelSession', 'purgeSession', 'recordCost', 'rotateToken', 'setToken', 'startSession']);
  const toolNames = res.body.data.tools.map((t) => t.name);
  for (const name of ['ontology_list_types', 'ontology_describe_type', 'ontology_search', 'ontology_get', 'ontology_neighbours', 'ontology_traverse', 'ontology_paths', 'ontology_aggregate', 'ontology_impact', `${ACTION_TOOL_PREFIX}startSession`]) {
    assert.ok(toolNames.includes(name), `missing tool ${name}`);
  }
  assert.ok(!toolNames.includes(`${ACTION_TOOL_PREFIX}setToken`), 'agentCallable:false actions are not offered to agents');
  const searchTool = res.body.data.tools.find((t) => t.name === 'ontology_search');
  assert.strictEqual(searchTool.inputSchema.required[0], 'type');
  assert.strictEqual(searchTool.inputSchema.additionalProperties, false);

  res = get(api, '/ontology/types');
  assert.deepStrictEqual(res.body.data.objectTypes.map((t) => t.id).sort(), ['approval', 'device', 'session', 'ticket']);
  res = get(api, '/ontology/types/session');
  assert.strictEqual(res.body.data.objectType.primaryKey, 'sessionId');
  assert.strictEqual(res.body.data.objectType.properties.apiToken.tags[0], 'secret');
  res = get(api, '/ontology/types/nope');
  assert.strictEqual(res.status, 404);
  assert.strictEqual(errorOf(res), 'unknown_type');
  assert.strictEqual(get(api, '/ontology/links').body.data.linkTypes.length, 3);
  assert.strictEqual(get(api, '/ontology/metrics').body.data.metrics.length, 4);
  assert.strictEqual(get(api, '/ontology/actions').body.data.actions.length, 6);

  // Wrong method, unknown route, outside the base path.
  res = post(api, '/ontology/types', {});
  assert.strictEqual(res.status, 405);
  assert.strictEqual(errorOf(res), 'method_not_allowed');
  res = get(api, '/ontology/nope');
  assert.strictEqual(res.status, 404);
  assert.strictEqual(errorOf(res), 'route_not_found');
  res = get(api, '/elsewhere/schema');
  assert.strictEqual(res.status, 404);
  assert.strictEqual(errorOf(res), 'route_not_found');
  assert.strictEqual(errorStatus('forbidden'), 403);
  assert.strictEqual(errorStatus('invalid_query'), 400);
  assert.strictEqual(errorStatus('something_new'), 400);
  assert.strictEqual(errorStatus('rejected'), 422);
});

test('ontology API: search and get routes enforce row and column policies from the transport principal', () => {
  const { api } = setup();
  let res = post(api, '/ontology/query/search', { type: 'session', orderBy: [{ property: 'sessionId' }] }, { principal: alice });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(keysOf(res.body.data.objects), ['s1', 's2', 's6']);
  assert.strictEqual(res.body.data.total, 3);
  assert.ok(res.body.data.objects.every((o) => !('apiToken' in o.properties)), 'secret column is hidden from operators');
  assert.ok(res.body.data.objects.every((o) => 'goal' in o.properties), 'pii is visible to operators in their team');

  res = post(api, '/ontology/query/search', { type: 'session', orderBy: [{ property: 'sessionId' }] }, { principal: bob });
  assert.deepStrictEqual(keysOf(res.body.data.objects), ['s3', 's4', 's5']);

  res = post(api, '/ontology/query/search', { type: 'session', orderBy: [{ property: 'sessionId' }] }, { principal: agent });
  assert.deepStrictEqual(keysOf(res.body.data.objects), ['s1', 's6'], 'agents do not see failed sessions');
  assert.ok(res.body.data.objects.every((o) => !('goal' in o.properties) && !('apiToken' in o.properties)), 'pii and secret columns hidden from agents');

  res = post(api, '/ontology/query/search', { type: 'session' }, { principal: admin });
  assert.strictEqual(res.body.data.total, 6);
  assert.ok(res.body.data.objects.some((o) => o.properties.apiToken === 'tok-1'), 'admins see every column');

  // Anonymous callers are refused when policies are attached.
  res = post(api, '/ontology/query/search', { type: 'session' });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(errorOf(res), 'forbidden');

  // Hidden columns cannot be filtered, sorted or selected on.
  res = post(api, '/ontology/query/search', { type: 'session', where: [{ property: 'goal', op: 'eq', value: 'ue5 scene' }] }, { principal: agent });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(errorOf(res), 'forbidden_column');
  res = post(api, '/ontology/query/search', { type: 'session', select: ['goal'] }, { principal: agent });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(errorOf(res), 'forbidden_column');

  // Body and query validation.
  res = post(api, '/ontology/query/search', ['session'], { principal: alice });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = post(api, '/ontology/query/search', { type: 'nope' }, { principal: alice });
  assert.strictEqual(res.status, 404);
  assert.strictEqual(errorOf(res), 'unknown_type');
  res = post(api, '/ontology/query/search', { type: 'session', limit: 5000 }, { principal: alice });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');

  // Single object fetch.
  res = get(api, '/ontology/objects/session/s1', { principal: alice });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.object.key, 's1');
  assert.ok(!('apiToken' in res.body.data.object.properties));
  res = get(api, '/ontology/objects/session/s1', { principal: bob });
  assert.strictEqual(res.status, 404, 'unreadable objects look missing');
  assert.strictEqual(errorOf(res), 'not_found');
  res = get(api, '/ontology/objects/session/s1');
  assert.strictEqual(res.status, 403);
  res = get(api, '/ontology/objects/session/nope', { principal: alice });
  assert.strictEqual(res.status, 404);
  // Integer primary keys in URL paths are coerced back to numbers.
  res = get(api, '/ontology/objects/ticket/7', { principal: admin });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.object.key, 7);
});

test('ontology API: neighbour, traversal and path routes use query-string options', () => {
  const { api } = setup();
  let res = get(api, '/ontology/objects/session/s1/neighbours?linkTypes=requests', { principal: alice });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body.data.neighbours.map((n) => n.object.key).sort(), ['a1', 'a2']);
  assert.ok(res.body.data.neighbours.every((n) => n.linkType === 'requests' && n.direction === 'out'));

  res = get(api, '/ontology/objects/session/s1/neighbours?linkTypes=requests,runsOn&direction=out', { principal: alice });
  assert.deepStrictEqual(res.body.data.neighbours.map((n) => n.object.key).sort(), ['a1', 'a2', 'mac1']);
  res = get(api, '/ontology/objects/session/s1/neighbours?direction=in', { principal: alice });
  assert.deepStrictEqual(res.body.data.neighbours, []);
  res = get(api, '/ontology/objects/session/s1/neighbours?linkTypes=nope', { principal: alice });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = get(api, '/ontology/objects/session/s3/neighbours', { principal: alice });
  assert.strictEqual(res.status, 404, 'cannot start traversal from an unreadable object');

  res = get(api, '/ontology/objects/session/s1/traverse?maxDepth=2&direction=out', { principal: alice });
  assert.strictEqual(res.status, 200);
  const reached = Object.fromEntries(res.body.data.results.map((r) => [r.object.key, r.depth]));
  assert.deepStrictEqual(reached, { a1: 1, a2: 1, mac1: 1, phone1: 2 });
  assert.ok(!('pad1' in reached), 'depth limit is honoured');

  res = get(api, '/ontology/objects/session/s1/traverse?maxDepth=9', { principal: alice });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = get(api, '/ontology/objects/session/s1/traverse?maxDepth=two', { principal: alice });
  assert.strictEqual(res.status, 400);
  res = get(api, '/ontology/objects/session/s1/traverse?maxDepth=2&limit=2', { principal: alice });
  assert.strictEqual(res.body.data.results.length, 2);

  res = post(api, '/ontology/paths', { from: { type: 'session', key: 's1' }, to: { type: 'device', key: 'pad1' }, maxDepth: 3 }, { principal: alice });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.truncated, false);
  assert.strictEqual(res.body.data.paths.length, 1);
  assert.strictEqual(res.body.data.paths[0].length, 3);
  assert.deepStrictEqual(res.body.data.paths[0].nodes.map((n) => n.key), ['s1', 'mac1', 'phone1', 'pad1']);
  assert.deepStrictEqual(res.body.data.paths[0].steps.map((s) => s.linkType), ['runsOn', 'pairedWith', 'pairedWith']);

  res = post(api, '/ontology/paths', { from: { type: 'session', key: 's1' } }, { principal: alice });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = post(api, '/ontology/paths', { from: { type: 'session', key: 's1' }, to: { type: 'device', key: 'pad1' }, maxDepth: 1 }, { principal: alice });
  assert.strictEqual(res.body.data.paths.length, 0);
  assert.strictEqual(res.body.data.truncated, false);
});

test('ontology API: aggregate route computes governed metrics with policy filtering', () => {
  const { api } = setup();
  let res = post(api, '/ontology/metrics/sessionCount/aggregate', {}, { principal: admin });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body.data.rows, [{ group: {}, value: 6, count: 6 }]);
  assert.strictEqual(res.body.data.metric, 'sessionCount');

  res = post(api, '/ontology/metrics/sessionCount/aggregate', { groupBy: ['team'] }, { principal: admin });
  assert.deepStrictEqual(res.body.data.rows.map((r) => [r.group.team, r.value]), [['core', 3], ['labs', 3]]);

  res = post(api, '/ontology/metrics/failureRate/aggregate', { groupBy: ['team'] }, { principal: admin });
  const rates = Object.fromEntries(res.body.data.rows.map((r) => [r.group.team, r.value]));
  assert.ok(Math.abs(rates.core - 1 / 3) < 1e-12);
  assert.ok(Math.abs(rates.labs - 2 / 3) < 1e-12);

  res = post(api, '/ontology/metrics/totalCost/aggregate', { groupBy: ['team'] }, { principal: admin });
  assert.deepStrictEqual(res.body.data.rows.map((r) => [r.group.team, r.value]), [['core', 2], ['labs', 3.25]]);
  assert.strictEqual(res.body.data.unit, 'USD');

  // Operators only count rows in their own team.
  res = post(api, '/ontology/metrics/sessionCount/aggregate', {}, { principal: alice });
  assert.deepStrictEqual(res.body.data.rows, [{ group: {}, value: 3, count: 3 }]);
  // Agents also lose the failed rows they may not read.
  res = post(api, '/ontology/metrics/sessionCount/aggregate', {}, { principal: agent });
  assert.deepStrictEqual(res.body.data.rows, [{ group: {}, value: 2, count: 2 }]);

  res = post(api, '/ontology/metrics/sessionCount/aggregate', { groupBy: ['goal'] }, { principal: agent });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(errorOf(res), 'forbidden_column');
  res = post(api, '/ontology/metrics/sessionCount/aggregate', { where: [{ property: 'apiToken', op: 'exists' }] }, { principal: alice });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(errorOf(res), 'forbidden_column');

  res = post(api, '/ontology/metrics/nope/aggregate', {}, { principal: admin });
  assert.strictEqual(res.status, 404);
  assert.strictEqual(errorOf(res), 'unknown_metric');
  res = post(api, '/ontology/metrics/sessionCount/aggregate', { groupBy: 'team' }, { principal: admin });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = post(api, '/ontology/metrics/sessionCount/aggregate', [], { principal: admin });
  assert.strictEqual(res.status, 400);
});

test('ontology API: action runs validate, dry-run, commit, deny and audit through the route', () => {
  const { api, store, audit } = setup();
  const before = audit.length;

  // Dry run plans the change without writing.
  let res = post(api, '/ontology/actions/cancelSession/run', { params: { sessionId: 's6' }, dryRun: true }, { principal: alice });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.outcome, 'dry_run');
  assert.strictEqual(res.body.data.plan.after.status, 'cancelled');
  assert.strictEqual(res.body.data.plan.before.status, 'running');
  assert.deepStrictEqual(res.body.data.plan.changes, { status: { before: 'running', after: 'cancelled' } });
  assert.strictEqual(store.get('session', 's6').properties.status, 'running');
  assert.strictEqual(audit.length, before + 1);
  assert.strictEqual(audit.list()[before].outcome, 'dry_run');

  // Commit.
  res = post(api, '/ontology/actions/cancelSession/run', { params: { sessionId: 's6' } }, { principal: alice });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.outcome, 'committed');
  assert.strictEqual(res.body.data.object.version, 2);
  assert.strictEqual(store.get('session', 's6').properties.status, 'cancelled');
  assert.strictEqual(audit.list()[before + 1].outcome, 'committed');

  // Precondition now fails -> rejected.
  res = post(api, '/ontology/actions/cancelSession/run', { params: { sessionId: 's6' } }, { principal: alice });
  assert.strictEqual(res.status, 422);
  assert.strictEqual(errorOf(res), 'rejected');
  assert.match(res.body.error.message, /precondition failed/);
  assert.strictEqual(res.body.data.audit.outcome, 'rejected');

  // Failed precondition on a failed session too.
  res = post(api, '/ontology/actions/cancelSession/run', { params: { sessionId: 's2' } }, { principal: alice });
  assert.strictEqual(res.status, 422);
  assert.match(res.body.error.message, /precondition failed/);

  // Row policy denial: bob may not touch core sessions.
  res = post(api, '/ontology/actions/recordCost/run', { params: { sessionId: 's1', costUsd: 3 } }, { principal: bob });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(errorOf(res), 'denied');
  assert.strictEqual(res.body.data.audit.outcome, 'denied');
  assert.strictEqual(store.get('session', 's1').properties.costUsd, 1.5);

  // Deny rule wins even for the owning team (done sessions are read-only).
  res = post(api, '/ontology/actions/recordCost/run', { params: { sessionId: 's1', costUsd: 3 } }, { principal: alice });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(errorOf(res), 'denied');
  assert.ok(res.body.data.audit.policyRules.includes('noTouchingDone'));

  // Column policy: operators cannot write the hidden secret column (s2 is failed, so no deny rule applies).
  res = post(api, '/ontology/actions/rotateToken/run', { params: { sessionId: 's2', apiToken: 'x' } }, { principal: alice });
  assert.strictEqual(res.status, 403);
  assert.match(res.body.error.message, /column policy/);
  assert.strictEqual(store.get('session', 's2').properties.apiToken, undefined);

  // agentCallable:false is denied on this agent surface.
  res = post(api, '/ontology/actions/setToken/run', { params: { sessionId: 's6', apiToken: 'x' } }, { principal: agent });
  assert.strictEqual(res.status, 403);
  assert.match(res.body.error.message, /not callable by agents/);

  // Optimistic concurrency.
  res = post(api, '/ontology/actions/recordCost/run', { params: { sessionId: 's3', costUsd: 2.5 }, expectedVersion: 99 }, { principal: bob });
  assert.strictEqual(res.status, 422);
  assert.match(res.body.error.message, /is at version 1, not 99/);
  res = post(api, '/ontology/actions/recordCost/run', { params: { sessionId: 's3', costUsd: 2.5 }, expectedVersion: 1 }, { principal: bob });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(store.get('session', 's3').properties.costUsd, 2.5);

  // Delete action.
  res = post(api, '/ontology/actions/purgeSession/run', { params: { sessionId: 's2' } }, { principal: alice });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.outcome, 'committed');
  assert.strictEqual(store.get('session', 's2'), undefined);

  // Unknown action and malformed bodies never crash the route.
  res = post(api, '/ontology/actions/nope/run', { params: {} }, { principal: alice });
  assert.strictEqual(res.status, 422);
  assert.match(res.body.error.message, /unknown action/);
  res = post(api, '/ontology/actions/recordCost/run', { params: 'nope' }, { principal: alice });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = post(api, '/ontology/actions/recordCost/run', { params: { sessionId: 's3', costUsd: 1 }, dryRun: 'yes' }, { principal: bob });
  assert.strictEqual(res.status, 400);
  res = post(api, '/ontology/actions/recordCost/run', { params: { sessionId: 's3', costUsd: 'free' } }, { principal: bob });
  assert.strictEqual(res.status, 422);
  assert.match(res.body.error.message, /costUsd/);

  // Anonymous action calls are denied and audited as such.
  res = post(api, '/ontology/actions/recordCost/run', { params: { sessionId: 's3', costUsd: 1 } });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.data.audit.actor, 'unknown');

  // Audit trail is readable and hash-chained.
  res = get(api, '/ontology/audit?limit=3');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.entries.length, 3);
  assert.strictEqual(res.body.data.total, audit.length);
  assert.strictEqual(res.body.data.head, audit.head());
  assert.strictEqual(audit.verify().length, 0);
  res = get(api, '/ontology/audit?action=cancelSession&objectType=session&key=s6');
  assert.strictEqual(res.body.data.total, 3);
  assert.ok(res.body.data.entries.every((e) => e.action === 'cancelSession' && e.key === 's6'));
  res = get(api, '/ontology/audit?limit=0');
  assert.strictEqual(res.status, 400);
  res = get(api, '/ontology/audit?limit=9999');
  assert.strictEqual(res.status, 400);
});

test('ontology API: MCP-style tools list, call and dispatch to reads and actions', () => {
  const { api, store } = setup();
  let res = get(api, '/ontology/tools');
  assert.strictEqual(res.status, 200);
  const names = res.body.data.tools.map((t) => t.name);
  assert.ok(names.includes('ontology_search'));
  assert.ok(names.includes(`${ACTION_TOOL_PREFIX}recordCost`));
  assert.ok(!names.includes(`${ACTION_TOOL_PREFIX}setToken`));

  res = post(api, '/ontology/tools/call', { name: 'ontology_list_types', arguments: {} });
  assert.deepStrictEqual(res.body.data.objectTypes.map((t) => t.id).sort(), ['approval', 'device', 'session', 'ticket']);
  res = post(api, '/ontology/tools/call', { name: 'ontology_describe_type', arguments: { type: 'session' } });
  assert.strictEqual(res.body.data.objectType.primaryKey, 'sessionId');
  res = post(api, '/ontology/tools/call', { name: 'ontology_search', arguments: { type: 'session', orderBy: [{ property: 'sessionId' }], limit: 2 } }, { principal: admin });
  assert.deepStrictEqual(keysOf(res.body.data.objects), ['s1', 's2']);
  assert.strictEqual(res.body.data.total, 6);
  res = post(api, '/ontology/tools/call', { name: 'ontology_search', arguments: { type: 'session' } });
  assert.strictEqual(res.status, 403, 'tools obey the same policy engine');

  res = post(api, '/ontology/tools/call', { name: 'ontology_get', arguments: { type: 'session', key: 's1' } }, { principal: alice });
  assert.strictEqual(res.body.data.object.key, 's1');
  assert.ok(!('apiToken' in res.body.data.object.properties));
  res = post(api, '/ontology/tools/call', { name: 'ontology_get', arguments: { type: 'ticket', key: 7 } }, { principal: admin });
  assert.strictEqual(res.body.data.object.key, 7);
  res = post(api, '/ontology/tools/call', { name: 'ontology_get', arguments: { type: 'session', key: 'nope' } }, { principal: admin });
  assert.strictEqual(res.status, 404);
  assert.strictEqual(errorOf(res), 'not_found');

  res = post(api, '/ontology/tools/call', { name: 'ontology_neighbours', arguments: { type: 'session', key: 's1', linkTypes: ['requests'] } }, { principal: alice });
  assert.deepStrictEqual(res.body.data.neighbours.map((n) => n.object.key).sort(), ['a1', 'a2']);
  res = post(api, '/ontology/tools/call', { name: 'ontology_traverse', arguments: { type: 'session', key: 's1', maxDepth: 2, direction: 'out' } }, { principal: alice });
  const reached = Object.fromEntries(res.body.data.results.map((r) => [r.object.key, r.depth]));
  assert.deepStrictEqual(reached, { a1: 1, a2: 1, mac1: 1, phone1: 2 });
  res = post(api, '/ontology/tools/call', { name: 'ontology_traverse', arguments: { type: 'session', key: 's1', maxDepth: 99 } }, { principal: alice });
  assert.strictEqual(res.status, 400);
  res = post(api, '/ontology/tools/call', { name: 'ontology_paths', arguments: { from: { type: 'session', key: 's1' }, to: { type: 'device', key: 'pad1' }, maxDepth: 3 } }, { principal: alice });
  assert.strictEqual(res.body.data.paths[0].length, 3);
  assert.strictEqual(res.body.data.truncated, false);

  res = post(api, '/ontology/tools/call', { name: 'ontology_aggregate', arguments: { metric: 'totalCost', groupBy: ['team'] } }, { principal: admin });
  assert.deepStrictEqual(res.body.data.rows.map((r) => [r.group.team, r.value]), [['core', 2], ['labs', 3.25]]);
  res = post(api, '/ontology/tools/call', { name: 'ontology_aggregate', arguments: { metric: 'sessionCount', where: [{ property: 'status', op: 'eq', value: 'failed' }] } }, { principal: admin });
  assert.strictEqual(res.body.data.rows[0].value, 3);

  res = post(api, '/ontology/tools/call', { name: 'ontology_impact', arguments: { type: 'session' } });
  assert.strictEqual(res.body.data.root, 'object:session');
  assert.ok(res.body.data.byKind.consumer.includes('consumer:architect-app'));
  assert.ok(res.body.data.byKind.agent.includes('agent:architect'));

  // Action tools run through the same governed path with viaAgent: true.
  res = post(api, '/ontology/tools/call', { name: `${ACTION_TOOL_PREFIX}startSession`, arguments: { sessionId: 's9', team: 'core', goal: 'from tool' } }, { principal: alice });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.outcome, 'committed');
  assert.strictEqual(store.get('session', 's9').properties.status, 'running');
  assert.strictEqual(res.body.data.audit.actor, 'alice');
  res = post(api, '/ontology/tools/call', { name: `${ACTION_TOOL_PREFIX}startSession`, arguments: { sessionId: 's9', team: 'core' } }, { principal: alice });
  assert.strictEqual(res.status, 422, 'creating an existing key is rejected');
  res = post(api, '/ontology/tools/call', { name: `${ACTION_TOOL_PREFIX}setToken`, arguments: { sessionId: 's6', apiToken: 'x' } }, { principal: agent });
  assert.strictEqual(res.status, 403);
  assert.match(res.body.error.message, /not callable by agents/);

  res = post(api, '/ontology/tools/call', { name: 'ontology_nope', arguments: {} });
  assert.strictEqual(res.status, 404);
  assert.strictEqual(errorOf(res), 'unknown_tool');
  res = post(api, '/ontology/tools/call', { arguments: {} });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = post(api, '/ontology/tools/call', { name: 'ontology_search', arguments: 'session' });
  assert.strictEqual(res.status, 400);
});

test('ontology API: lineage routes and the optional-lineage behaviour', () => {
  const { api } = setup();
  let res = get(api, '/ontology/lineage/impact?type=session');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.root, 'object:session');
  assert.ok(res.body.data.byKind.consumer.includes('consumer:architect-app'));
  assert.ok(res.body.data.hits.some((h) => h.node.id === 'field:session.status'));

  res = get(api, '/ontology/lineage/impact?type=session&property=status');
  assert.strictEqual(res.body.data.root, 'field:session.status');
  const ids = res.body.data.hits.map((h) => h.node.id);
  assert.ok(ids.includes('metric:failedSessions'));
  assert.ok(ids.includes('metric:failureRate'));
  assert.ok(!ids.includes('consumer:architect-app'), 'field dependents do not flow through the object containment edge');

  res = get(api, '/ontology/lineage/upstream?id=object:session');
  assert.ok(res.body.data.hits.some((h) => h.node.id === 'source:architect-sessions'));
  res = get(api, '/ontology/lineage/downstream?id=object:session&depth=1');
  assert.ok(res.body.data.hits.every((h) => h.distance === 1));
  res = get(api, '/ontology/lineage/history');
  assert.ok(res.body.data.events.length > 0);
  res = get(api, '/ontology/lineage/impact');
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = get(api, '/ontology/lineage/impact?type=session&depth=nope');
  assert.strictEqual(res.status, 400);
  res = get(api, '/ontology/lineage/upstream?id=object:nope');
  assert.strictEqual(res.status, 404);
  assert.strictEqual(errorOf(res), 'not_found');

  // Without a lineage graph the routes answer 501 and the impact tool is not advertised.
  const bare = setup({ lineage: false });
  res = get(bare.api, '/ontology/lineage/impact?type=session');
  assert.strictEqual(res.status, 501);
  assert.strictEqual(errorOf(res), 'lineage_unavailable');
  assert.ok(!bare.api.tools().some((t) => t.name === 'ontology_impact'));
  res = post(bare.api, '/ontology/tools/call', { name: 'ontology_impact', arguments: { type: 'session' } });
  assert.strictEqual(res.status, 404);
  assert.strictEqual(errorOf(res), 'unknown_tool');
});

test('ontology API over HTTP: routing, JSON bodies, principal hook, limits and errors', async () => {
  const { api, store } = setup();
  const server = createOntologyHttpServer(api, {
    maxBodyBytes: 2048,
    resolvePrincipal: (req) => {
      const id = req.headers['x-ontology-principal'];
      if (!id) return undefined;
      const roles = String(req.headers['x-ontology-roles'] ?? '').split(',').filter(Boolean);
      const team = req.headers['x-ontology-team'];
      return { id: String(id), roles, attributes: team ? { team: String(team) } : {} };
    },
  });
  const { url, port } = await listenOntologyServer(server);
  assert.ok(port > 0);
  const auth = (who, team, roles = 'operator') => ({
    'content-type': 'application/json',
    'x-ontology-principal': who,
    'x-ontology-roles': roles,
    'x-ontology-team': team,
  });
  try {
    let res = await fetch(`${url}/ontology/schema`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.strictEqual(res.headers.get('cache-control'), 'no-store');
    assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
    let body = await res.json();
    assert.strictEqual(body.ok, true);
    assert.ok(body.data.objectTypes.some((t) => t.id === 'session'));

    res = await fetch(`${url}/ontology/query/search`, {
      method: 'POST',
      headers: auth('alice', 'core'),
      body: JSON.stringify({ type: 'session', orderBy: [{ property: 'sessionId' }] }),
    });
    assert.strictEqual(res.status, 200);
    body = await res.json();
    assert.deepStrictEqual(keysOf(body.data.objects), ['s1', 's2', 's6']);
    assert.ok(body.data.objects.every((o) => !('apiToken' in o.properties)));

    // Anonymous callers are refused when policies are attached.
    res = await fetch(`${url}/ontology/query/search`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'session' }) });
    assert.strictEqual(res.status, 403);
    assert.strictEqual((await res.json()).error.code, 'forbidden');

    // Query string options survive the HTTP adapter.
    res = await fetch(`${url}/ontology/objects/session/s1/neighbours?linkTypes=requests&linkTypes=runsOn`, { headers: auth('alice', 'core') });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual((await res.json()).data.neighbours.map((n) => n.object.key).sort(), ['a1', 'a2', 'mac1']);
    res = await fetch(`${url}/ontology/objects/session/s1/traverse?maxDepth=2&direction=out&limit=10`, { headers: auth('alice', 'core') });
    assert.strictEqual((await res.json()).data.results.length, 4);
    res = await fetch(`${url}/ontology/objects/ticket/7`, { headers: auth('root', '', 'admin') });
    assert.strictEqual((await res.json()).data.object.key, 7);

    // Metrics, lineage and audit routes.
    res = await fetch(`${url}/ontology/metrics/totalCost/aggregate`, { method: 'POST', headers: auth('root', '', 'admin'), body: JSON.stringify({ groupBy: ['team'] }) });
    assert.deepStrictEqual((await res.json()).data.rows.map((r) => [r.group.team, r.value]), [['core', 2], ['labs', 3.25]]);
    res = await fetch(`${url}/ontology/lineage/impact?type=session&property=status`);
    assert.ok((await res.json()).data.hits.some((h) => h.node.id === 'metric:failedSessions'));

    // Dry run, then commit, then audit over HTTP.
    res = await fetch(`${url}/ontology/actions/cancelSession/run`, { method: 'POST', headers: auth('alice', 'core'), body: JSON.stringify({ params: { sessionId: 's6' }, dryRun: true }) });
    body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.data.outcome, 'dry_run');
    assert.strictEqual(store.get('session', 's6').properties.status, 'running');
    res = await fetch(`${url}/ontology/actions/cancelSession/run`, { method: 'POST', headers: auth('alice', 'core'), body: JSON.stringify({ params: { sessionId: 's6' } }) });
    body = await res.json();
    assert.strictEqual(body.data.outcome, 'committed');
    assert.strictEqual(store.get('session', 's6').properties.status, 'cancelled');
    res = await fetch(`${url}/ontology/actions/recordCost/run`, { method: 'POST', headers: auth('bob', 'labs'), body: JSON.stringify({ params: { sessionId: 's1', costUsd: 9 } }) });
    assert.strictEqual(res.status, 403);
    assert.strictEqual((await res.json()).error.code, 'denied');
    assert.strictEqual(store.get('session', 's1').properties.costUsd, 1.5);

    res = await fetch(`${url}/ontology/tools/call`, { method: 'POST', headers: auth('root', '', 'admin'), body: JSON.stringify({ name: 'ontology_aggregate', arguments: { metric: 'sessionCount' } }) });
    assert.strictEqual((await res.json()).data.rows[0].value, 6);
    res = await fetch(`${url}/ontology/audit?limit=2`);
    body = await res.json();
    assert.strictEqual(body.data.entries.length, 2);
    assert.strictEqual(body.data.entries[0].outcome, 'committed');
    assert.strictEqual(body.data.entries[1].outcome, 'denied');

    // Protocol errors.
    res = await fetch(`${url}/ontology/query/search`, { method: 'POST', headers: auth('alice', 'core'), body: '{not json' });
    assert.strictEqual(res.status, 400);
    assert.strictEqual((await res.json()).error.code, 'invalid_json');
    res = await fetch(`${url}/ontology/query/search`, { method: 'POST', headers: auth('alice', 'core'), body: JSON.stringify({ type: 'session', pad: 'x'.repeat(5000) }) });
    assert.strictEqual(res.status, 413);
    assert.strictEqual((await res.json()).error.code, 'payload_too_large');
    res = await fetch(`${url}/ontology/types`, { method: 'DELETE' });
    assert.strictEqual(res.status, 405);
    assert.strictEqual((await res.json()).error.code, 'method_not_allowed');
    res = await fetch(`${url}/nope`);
    assert.strictEqual(res.status, 404);
    assert.strictEqual((await res.json()).error.code, 'route_not_found');
    res = await fetch(`${url}/ontology/query/search`, { method: 'POST', headers: auth('alice', 'core') });
    assert.strictEqual(res.status, 400, 'a POST without a body is an invalid query, not a crash');
    assert.strictEqual((await res.json()).error.code, 'invalid_query');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // A resolvePrincipal that throws OntologyError("unauthenticated") yields a 401.
  const guarded = createOntologyHttpServer(api, {
    resolvePrincipal: (req) => {
      if (!req.headers.authorization) throw new OntologyError('unauthenticated', 'missing bearer token');
      return admin;
    },
  });
  const { url: guardedUrl } = await listenOntologyServer(guarded);
  try {
    let res = await fetch(`${guardedUrl}/ontology/types`);
    assert.strictEqual(res.status, 401);
    assert.strictEqual((await res.json()).error.code, 'unauthenticated');
    res = await fetch(`${guardedUrl}/ontology/query/search`, { method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' }, body: JSON.stringify({ type: 'session' }) });
    assert.strictEqual(res.status, 200);
    assert.strictEqual((await res.json()).data.total, 6);
  } finally {
    await new Promise((resolve) => guarded.close(resolve));
  }
});

test('ontology API: tool calls enforce traversal depth bounds and reject bad argument types', () => {
  const { api } = setup();
  for (const maxDepth of [0, 7, 1.5, '2']) {
    const res = post(api, '/ontology/tools/call', { name: 'ontology_traverse', arguments: { type: 'session', key: 's1', maxDepth } }, { principal: alice });
    assert.strictEqual(res.status, 400, `maxDepth ${JSON.stringify(maxDepth)} must be rejected`);
  }
  const ok = post(api, '/ontology/tools/call', { name: 'ontology_traverse', arguments: { type: 'session', key: 's1', maxDepth: 1 } }, { principal: alice });
  assert.strictEqual(ok.status, 200);
});

test('api: malformed percent-encoding is a 400 and encoded slashes stay inside one key', () => {
  const { api } = setup();
  let res = get(api, '/ontology/objects/session/%E0%A4%A', { principal: admin });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = get(api, '/ontology/objects/session/..%2F..%2Fschema', { principal: admin });
  assert.strictEqual(res.status, 404);
  assert.strictEqual(errorOf(res), 'not_found');
});

test('api: trailing slash and query-string noise do not break routing', () => {
  const { api } = setup();
  const a = get(api, '/ontology/types');
  const b = get(api, '/ontology/types/');
  assert.strictEqual(b.status, a.status);
  assert.deepStrictEqual(b.body, a.body);
});

test('api: non-boolean dryRun and unknown tool names are rejected; an agent tool call never escalates without a principal', () => {
  const { api } = setup();
  let res = post(api, '/ontology/actions/recordCost/run', { params: { sessionId: 's3', costUsd: 1 }, dryRun: 'yes' }, { principal: alice });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = post(api, '/ontology/tools/call', { name: 'ontology_does_not_exist', arguments: {} }, { principal: alice });
  assert.ok(res.status >= 400 && res.status < 500, `unknown tool must be a 4xx, got ${res.status}`);
  const anon = post(api, '/ontology/tools/call', { name: 'ontology_get', arguments: { type: 'session', key: 's1' } });
  assert.notStrictEqual(anon.status, 200, 'a tool read with no principal must not succeed');
});

test('api: unknown routes are 4xx errors with an error envelope, never a 200', () => {
  const { api } = setup();
  const res = get(api, '/ontology/definitely-not-a-route', { principal: alice });
  assert.ok(res.status >= 400 && res.status < 500, `got ${res.status}`);
  assert.notStrictEqual(res.body?.ok, true);
});

test('api: audit route rejects a non-integer limit and filters by actor', () => {
  const { api } = setup();
  let res = get(api, '/ontology/audit?limit=1.5', { principal: alice });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(errorOf(res), 'invalid_query');
  res = get(api, '/ontology/audit?actor=nobody-here', { principal: alice });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.total, 0);
  assert.deepStrictEqual(res.body.data.entries, []);
});

test('api: neighbours on an unknown type is a 4xx error and never leaks, missing key is not a 200 with data', () => {
  const { api } = setup();
  let res = get(api, '/ontology/objects/nosuchtype/s1/neighbours', { principal: alice });
  assert.ok(res.status >= 400 && res.status < 500, `got ${res.status}`);
  assert.notStrictEqual(res.body?.ok, true);
  res = get(api, '/ontology/objects/session/does-not-exist/neighbours', { principal: alice });
  assert.ok(res.status >= 400 && res.status < 500, `got ${res.status}`);
  assert.notStrictEqual(res.body?.ok, true);
});
