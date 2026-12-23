import { test } from 'node:test';
import assert from 'node:assert';
import { Registry } from '../Packages/InfinitumKit/ontology.ts';

test('Registry: register and get object type', () => {
  const registry = new Registry();
  const type = {
    id: 'user',
    name: 'User',
    schema: { name: 'string' },
    version: '1.0.0'
  };
  registry.registerObjectType(type);
  assert.strictEqual(registry.getObjectType('user'), type);
});

import { OntologyError, checkValue } from '../Packages/InfinitumKit/ontology.ts';

const fixed = () => new Date('2026-12-20T11:40:00Z');
const session = (extra = {}) => ({
  id: 'session',
  displayName: 'Agent session',
  primaryKey: 'sessionId',
  version: '1.0.0',
  tags: ['core'],
  properties: {
    sessionId: { type: 'string' },
    status: { type: 'enum', values: ['running', 'done', 'failed'], required: true },
    startedAt: { type: 'timestamp', required: true },
    costUsd: { type: 'number' },
    goal: { type: 'string', tags: ['pii'] },
  },
  ...extra,
});
const run = { id: 'run', version: '1.0.0', properties: { id: { type: 'string' }, steps: { type: 'integer' }, labels: { type: 'array', items: 'string' } } };
const codeOf = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof OntologyError, String(e)); return e.code; } return null; };

test('Registry: rejects invalid object types with every problem listed', () => {
  const r = new Registry();
  let err;
  try {
    r.registerObjectType({ id: 'Bad id', version: 'v1', properties: { x: { type: 'float' }, e: { type: 'enum', values: [] }, id: { type: 'boolean' } } });
  } catch (e) { err = e; }
  assert.strictEqual(err.code, 'invalid_object_type');
  assert.ok(err.details.some((d) => d.includes('not a valid identifier')));
  assert.ok(err.details.some((d) => d.includes('MAJOR.MINOR.PATCH')));
  assert.ok(err.details.some((d) => d.includes('unknown type "float"')));
  assert.ok(err.details.some((d) => d.includes('enum property "e"')));
  assert.ok(err.details.some((d) => d.includes('must be string or integer')));
  assert.strictEqual(r.listObjectTypes().length, 0);
});

test('Registry: primary key defaults to a required string id; legacy schema shorthand works', () => {
  const r = new Registry();
  r.registerObjectType({ id: 'user', name: 'User', schema: { name: 'string' }, version: 1 });
  const t = r.describeObjectType('user');
  assert.strictEqual(t.primaryKey, 'id');
  assert.deepStrictEqual(t.properties.id, { type: 'string', required: true });
  assert.strictEqual(t.version, '1.0.0');
  assert.strictEqual(t.displayName, 'User');
});

test('Registry: write validation checks types, enums, timestamps, arrays, unknown and required fields', () => {
  const r = new Registry();
  r.registerObjectType(session());
  r.registerObjectType(run);
  assert.deepStrictEqual(r.validateObject('session', { sessionId: 's1', status: 'running', startedAt: '2026-12-20T10:00:00Z', costUsd: 0.5 }), []);
  const errors = r.validateObject('session', { sessionId: 7, status: 'paused', startedAt: 'yesterday', costUsd: Infinity, extra: 1 });
  assert.ok(errors.some((e) => e.includes('"extra" is not a property')));
  assert.ok(errors.some((e) => e.includes('"sessionId" must be string')));
  assert.ok(errors.some((e) => e.includes('"status" must be one of running, done, failed')));
  assert.ok(errors.some((e) => e.includes('"startedAt" must be timestamp')));
  assert.ok(errors.some((e) => e.includes('"costUsd" must be number')));
  assert.ok(r.validateObject('session', { sessionId: 's1' }).some((e) => e.includes('"status" is required')));
  assert.deepStrictEqual(r.validateObject('session', { status: 'done' }, { partial: true }), []);
  assert.ok(r.validateObject('run', { id: 'r', labels: ['a', 2] }).some((e) => e.includes('items must be string')));
  assert.strictEqual(codeOf(() => r.assertValidObject('session', { sessionId: 's' })), 'invalid_object');
  assert.strictEqual(codeOf(() => r.validateObject('nope', {})), 'unknown_object_type');
  assert.strictEqual(r.primaryKeyOf('session', { sessionId: 's9' }), 's9');
  assert.strictEqual(checkValue('n', { type: 'integer' }, 1.5), '"n" must be integer');
});

test('Registry: versioning is semver; additive needs a bump, breaking needs a major bump; history is recorded', () => {
  const r = new Registry({ now: fixed });
  r.registerObjectType(session());
  assert.strictEqual(r.registerObjectType(session()), r.describeObjectType('session'), 'same definition is a no-op');
  const added = session({ version: '1.0.0' });
  added.properties = { ...added.properties, model: { type: 'string' } };
  assert.strictEqual(codeOf(() => r.registerObjectType(added)), 'version_conflict');
  r.registerObjectType({ ...added, version: '1.1.0' });
  const removed = { ...added, version: '1.2.0', properties: { ...added.properties } };
  delete removed.properties.goal;
  assert.strictEqual(codeOf(() => r.registerObjectType(removed)), 'breaking_change');
  const newRequired = { ...added, version: '1.2.0', properties: { ...added.properties, owner: { type: 'string', required: true } } };
  assert.strictEqual(codeOf(() => r.registerObjectType(newRequired)), 'breaking_change');
  const narrowedEnum = { ...added, version: '1.2.0', properties: { ...added.properties, status: { type: 'enum', values: ['running', 'done'], required: true } } };
  assert.strictEqual(codeOf(() => r.registerObjectType(narrowedEnum)), 'breaking_change');
  r.registerObjectType({ ...removed, version: '2.0.0' });
  assert.strictEqual(r.describeObjectType('session').version, '2.0.0');
  const h = r.versionHistory('session');
  assert.deepStrictEqual(h.map((x) => x.change), ['created', 'minor', 'major']);
  assert.deepStrictEqual(h[1].added, ['model']);
  assert.deepStrictEqual(h[2].removed, ['goal']);
  assert.strictEqual(h[2].previous, '1.1.0');
  assert.strictEqual(h[2].at, '2026-12-20T11:40:00.000Z');
  assert.ok(Object.isFrozen(h[0]));
});

test('Registry: deprecation hides the type from listings and refuses new writes', () => {
  const r = new Registry({ now: fixed });
  r.registerObjectType(session());
  r.registerObjectType(run);
  assert.strictEqual(codeOf(() => r.deprecateObjectType('run', 'x', 'missing')), 'unknown_object_type');
  r.deprecateObjectType('run', 'merged into session', 'session');
  assert.deepStrictEqual(r.listObjectTypes().map((t) => t.id), ['session']);
  assert.strictEqual(r.listObjectTypes({ includeDeprecated: true }).length, 2);
  assert.deepStrictEqual(r.listObjectTypes({ tag: 'core' }).map((t) => t.id), ['session']);
  assert.strictEqual(codeOf(() => r.assertValidObject('run', { id: 'r1' })), 'deprecated');
  assert.strictEqual(r.describeObjectType('run').deprecated.since, '2026-12-20T11:40:00.000Z');
  assert.strictEqual(codeOf(() => r.registerLinkType({ id: 'has', sourceType: 'session', targetType: 'run', cardinality: 'one-to-many' })), 'invalid_link_type');
});

test('Registry: link types check ends, cardinality and direction; cardinality is enforced per write', () => {
  const r = new Registry();
  r.registerObjectType(session());
  r.registerObjectType(run);
  assert.strictEqual(codeOf(() => r.registerLinkType({ id: 'x', sourceType: 'session', targetType: 'ghost', cardinality: 'one-to-many' })), 'invalid_link_type');
  assert.strictEqual(codeOf(() => r.registerLinkType({ id: 'x', sourceType: 'session', targetType: 'run', cardinality: 'some' })), 'invalid_link_type');
  assert.strictEqual(codeOf(() => r.registerLinkType({ id: 'x', sourceType: 'session', targetType: 'run', cardinality: 'one-to-many', directional: false })), 'invalid_link_type');
  const l = r.registerLinkType({ id: 'sessionRuns', sourceType: 'session', targetType: 'run', cardinality: 'one-to-many', inverseName: 'session' });
  assert.strictEqual(l.directional, true);
  assert.strictEqual(r.registerLinkType({ id: 'sessionRuns', sourceType: 'session', targetType: 'run', cardinality: 'one-to-many', inverseName: 'session' }), l);
  assert.strictEqual(codeOf(() => r.registerLinkType({ id: 'sessionRuns', sourceType: 'session', targetType: 'run', cardinality: 'many-to-many' })), 'version_conflict');
  r.registerLinkType({ id: 'primaryRun', sourceType: 'session', targetType: 'run', cardinality: 'one-to-one' });
  r.registerLinkType({ id: 'related', sourceType: 'run', targetType: 'run', cardinality: 'many-to-many', directional: false });
  r.registerLinkType({ id: 'parent', sourceType: 'run', targetType: 'session', cardinality: 'many-to-one' });
  const existing = [{ source: 's1', target: 'r1' }];
  assert.strictEqual(r.checkLinkCardinality('sessionRuns', 's1', 'r2', existing), null);
  assert.match(r.checkLinkCardinality('sessionRuns', 's2', 'r1', existing), /run r1 already has a sessionRuns/);
  assert.match(r.checkLinkCardinality('primaryRun', 's1', 'r2', existing), /session s1 already has/);
  assert.match(r.checkLinkCardinality('parent', 's1', 'r9', existing), /run s1 already has/);
  assert.strictEqual(r.checkLinkCardinality('related', 's1', 'r2', existing), null);
  assert.strictEqual(r.checkLinkCardinality('primaryRun', 's1', 'r1', existing), null, 'an existing link is idempotent');
  assert.strictEqual(r.listLinkTypes('session').length, 3);
});

test('Registry: metrics have one canonical computation, type-checked, with versioned changes', () => {
  const r = new Registry();
  r.registerObjectType(session());
  assert.strictEqual(codeOf(() => r.registerMetric({ id: 'm', kind: 'aggregate', objectType: 'session', aggregation: 'sum', property: 'goal' })), 'invalid_metric');
  assert.strictEqual(codeOf(() => r.registerMetric({ id: 'm', kind: 'aggregate', objectType: 'session', aggregation: 'avg' })), 'invalid_metric');
  assert.strictEqual(codeOf(() => r.registerMetric({ id: 'm', kind: 'aggregate', objectType: 'session', aggregation: 'count', filters: [{ property: 'nope', op: 'eq', value: 1 }] })), 'invalid_metric');
  assert.strictEqual(codeOf(() => r.registerMetric({ id: 'm', kind: 'derived', op: 'ratio', inputs: ['a', 'b'] })), 'invalid_metric');
  r.registerMetric({ id: 'sessionCount', kind: 'aggregate', objectType: 'session', aggregation: 'count', unit: 'sessions' });
  r.registerMetric({ id: 'failedSessions', kind: 'aggregate', objectType: 'session', aggregation: 'count', filters: [{ property: 'status', op: 'eq', value: 'failed' }] });
  r.registerMetric({ id: 'totalCost', kind: 'aggregate', objectType: 'session', aggregation: 'sum', property: 'costUsd', unit: 'USD' });
  r.registerMetric({ id: 'failureRate', kind: 'derived', op: 'ratio', inputs: ['failedSessions', 'sessionCount'] });
  assert.strictEqual(codeOf(() => r.registerMetric({ id: 'totalCost', kind: 'aggregate', objectType: 'session', aggregation: 'avg', property: 'costUsd' })), 'version_conflict');
  r.registerMetric({ id: 'totalCost', kind: 'aggregate', objectType: 'session', aggregation: 'sum', property: 'costUsd', unit: 'USD', filters: [{ property: 'status', op: 'ne', value: 'failed' }], version: '2.0.0' });
  assert.strictEqual(r.getMetric('totalCost').version, '2.0.0');
  assert.deepStrictEqual(r.metricObjectTypes('failureRate'), ['session']);
  assert.strictEqual(r.listMetrics('session').length, 4);
  const removed = { ...session(), version: '2.0.0', properties: { ...session().properties } };
  delete removed.properties.costUsd;
  assert.strictEqual(codeOf(() => r.registerObjectType(removed)), 'dependency', 'a metric blocks removing its property');
});

test('Registry: snapshot round-trip through JSON keeps types, links, metrics, deprecation and history', () => {
  const r = new Registry({ now: fixed });
  r.registerObjectType(session());
  r.registerObjectType(run);
  r.registerLinkType({ id: 'sessionRuns', sourceType: 'session', targetType: 'run', cardinality: 'one-to-many' });
  r.registerMetric({ id: 'a', kind: 'aggregate', objectType: 'session', aggregation: 'count' });
  r.registerMetric({ id: 'b', kind: 'aggregate', objectType: 'run', aggregation: 'sum', property: 'steps' });
  r.registerMetric({ id: 'c', kind: 'derived', op: 'ratio', inputs: ['b', 'a'] });
  r.deprecateObjectType('run', 'old');
  const text = JSON.stringify(r);
  const snap = JSON.parse(text);
  snap.metrics.reverse(); // derived listed before its inputs must still load
  const back = Registry.fromJSON(snap);
  assert.strictEqual(JSON.stringify(back.toJSON().objectTypes), JSON.stringify(r.toJSON().objectTypes));
  assert.deepStrictEqual(back.getLinkType('sessionRuns'), r.getLinkType('sessionRuns'));
  assert.deepStrictEqual(back.getMetric('c'), r.getMetric('c'));
  assert.deepStrictEqual(back.versionHistory(), r.versionHistory());
  assert.ok(back.describeObjectType('run').deprecated);
  assert.strictEqual(codeOf(() => Registry.fromJSON({ format: 'other' })), 'invalid_snapshot');
});

test('deprecateObjectType: needs reason, known replacement; hidden from default list', () => {
  const r = new Registry({ now: fixed });
  r.registerObjectType(session());
  r.registerObjectType(session({ id: 'session2', displayName: 'Session v2' }));
  assert.throws(() => r.deprecateObjectType('session', ''), (e) => e.code === 'invalid_deprecation');
  assert.throws(() => r.deprecateObjectType('session', 'old', 'nope'), (e) => e.code === 'unknown_object_type');
  assert.throws(() => r.deprecateObjectType('missing', 'old'), (e) => e.code === 'unknown_object_type');
  r.deprecateObjectType('session', 'superseded', 'session2');
  assert.deepStrictEqual(r.listObjectTypes().map((t) => t.id), ['session2']);
  assert.strictEqual(r.listObjectTypes({ includeDeprecated: true }).length, 2);
  assert.strictEqual(r.describeObjectType('session').deprecated.replacedBy, 'session2');
});

test('checkValue: arrays, timestamps, null and required handling', () => {
  assert.strictEqual(checkValue('a', { type: 'array', items: 'integer' }, [1, 2]), null);
  assert.strictEqual(checkValue('a', { type: 'array', items: 'integer' }, [1, 1.5]), '"a" items must be integer');
  assert.strictEqual(checkValue('a', { type: 'array', items: 'string' }, 'x'), '"a" must be an array');
  assert.strictEqual(checkValue('t', { type: 'timestamp' }, '2026-12-20T11:40:00Z'), null);
  assert.strictEqual(checkValue('t', { type: 'timestamp' }, 'yesterday'), '"t" must be timestamp');
  assert.strictEqual(checkValue('r', { type: 'string', required: true }, undefined), '"r" is required');
  assert.strictEqual(checkValue('r', { type: 'string', required: true }, null), '"r" may not be null');
  assert.strictEqual(checkValue('r', { type: 'string', required: true, nullable: true }, null), null);
  assert.strictEqual(checkValue('n', { type: 'number' }, NaN), '"n" must be number');
});
