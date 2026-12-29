import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry, OntologyError } from '../Packages/InfinitumKit/ontology.ts';
import { ObjectStore } from '../Packages/InfinitumKit/ontology-store.ts';
import { PolicyEngine } from '../Packages/InfinitumKit/ontology-actions.ts';
import { QueryEngine, MAX_DEPTH, MAX_LIMIT, DEFAULT_LIMIT } from '../Packages/InfinitumKit/ontology-query.ts';

let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 20, 15, 0, tick++));
const codeOf = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof OntologyError, String(e)); return e.code; } return null; };

// Deterministic fixture: sessions on devices, each session requesting approvals; devices paired.
function setup() {
  const r = new Registry({ now: clock });
  r.registerObjectType({
    id: 'session', primaryKey: 'sessionId', version: '1.0.0',
    properties: {
      sessionId: { type: 'string' },
      status: { type: 'enum', values: ['running', 'done', 'failed'], required: true },
      team: { type: 'string', required: true },
      model: { type: 'string' },
      costUsd: { type: 'number' },
      tokens: { type: 'integer' },
      startedAt: { type: 'timestamp' },
      goal: { type: 'string', tags: ['pii'] },
    },
  });
  r.registerObjectType({ id: 'approval', primaryKey: 'approvalId', version: '1.0.0', properties: { approvalId: { type: 'string' }, state: { type: 'enum', values: ['pending', 'approved', 'denied'], required: true } } });
  r.registerObjectType({ id: 'device', primaryKey: 'deviceId', version: '1.0.0', properties: { deviceId: { type: 'string' }, platform: { type: 'enum', values: ['mac', 'iphone', 'ipad'], required: true } } });
  r.registerLinkType({ id: 'requests', sourceType: 'session', targetType: 'approval', cardinality: 'one-to-many' });
  r.registerLinkType({ id: 'runsOn', sourceType: 'session', targetType: 'device', cardinality: 'many-to-one' });
  r.registerLinkType({ id: 'pairedWith', sourceType: 'device', targetType: 'device', cardinality: 'many-to-many', directional: false });
  r.registerMetric({ id: 'sessionCount', kind: 'aggregate', objectType: 'session', aggregation: 'count', version: '1.0.0' });
  r.registerMetric({ id: 'failedSessions', kind: 'aggregate', objectType: 'session', aggregation: 'count', filters: [{ property: 'status', op: 'eq', value: 'failed' }], version: '1.0.0' });
  r.registerMetric({ id: 'failureRate', kind: 'derived', op: 'ratio', inputs: ['failedSessions', 'sessionCount'], version: '1.0.0' });
  r.registerMetric({ id: 'totalCost', kind: 'aggregate', objectType: 'session', aggregation: 'sum', property: 'costUsd', unit: 'USD', version: '1.0.0' });
  r.registerMetric({ id: 'avgTokens', kind: 'aggregate', objectType: 'session', aggregation: 'avg', property: 'tokens', version: '1.0.0' });
  r.registerMetric({ id: 'firstStart', kind: 'aggregate', objectType: 'session', aggregation: 'min', property: 'startedAt', version: '1.0.0' });
  r.registerMetric({ id: 'modelsUsed', kind: 'aggregate', objectType: 'session', aggregation: 'countDistinct', property: 'model', version: '1.0.0' });
  r.registerMetric({ id: 'goalCount', kind: 'aggregate', objectType: 'session', aggregation: 'countDistinct', property: 'goal', version: '1.0.0' });

  const s = new ObjectStore(r, { now: clock });
  const sessions = [
    ['s1', 'done', 'core', 'opus', 1.5, 1000, '2026-12-20T10:00:00Z', 'fix login'],
    ['s2', 'failed', 'core', 'sonnet', 0.5, 400, '2026-12-20T09:00:00Z', 'ship csi'],
    ['s3', 'running', 'labs', 'opus', 2.0, undefined, '2026-12-20T11:00:00Z', 'ue5 scene'],
    ['s4', 'failed', 'labs', 'opus', 1.0, 600, '2026-12-20T12:00:00Z', 'ue5 scene'],
    ['s5', 'done', 'core', undefined, undefined, 2000, undefined, undefined],
  ];
  for (const [sessionId, status, team, model, costUsd, tokens, startedAt, goal] of sessions) {
    s.put('session', Object.fromEntries(Object.entries({ sessionId, status, team, model, costUsd, tokens, startedAt, goal }).filter(([, v]) => v !== undefined)));
  }
  for (const [deviceId, platform] of [['mac1', 'mac'], ['phone1', 'iphone'], ['pad1', 'ipad']]) s.put('device', { deviceId, platform });
  for (const [approvalId, state] of [['a1', 'pending'], ['a2', 'approved'], ['a3', 'denied']]) s.put('approval', { approvalId, state });
  s.link('requests', 's1', 'a1');
  s.link('requests', 's1', 'a2');
  s.link('requests', 's3', 'a3');
  s.link('runsOn', 's1', 'mac1');
  s.link('runsOn', 's2', 'mac1');
  s.link('runsOn', 's3', 'phone1');
  s.link('pairedWith', 'phone1', 'mac1');
  s.link('pairedWith', 'pad1', 'phone1');
  return { r, s };
}

const keys = (res) => (res.objects ?? res).map((o) => o.key ?? o.object.key);

test('ontology query: filtered search with operators, ordering, pagination, select and validation', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  assert.deepStrictEqual(keys(q.search({ type: 'session', where: [{ property: 'status', op: 'eq', value: 'failed' }] })), ['s2', 's4']);
  assert.deepStrictEqual(keys(q.search({ type: 'session', where: [{ property: 'costUsd', op: 'gte', value: 1 }], orderBy: [{ property: 'costUsd', direction: 'desc' }] })), ['s3', 's1', 's4']);
  assert.deepStrictEqual(keys(q.search({ type: 'session', where: [{ property: 'model', op: 'exists', value: false }] })), ['s5']);
  assert.deepStrictEqual(keys(q.search({ type: 'session', where: [{ property: 'team', op: 'in', value: ['labs'] }, { property: 'status', op: 'ne', value: 'running' }] })), ['s4']);
  // Missing values sort last; ties break on the key.
  assert.deepStrictEqual(keys(q.search({ type: 'session', orderBy: [{ property: 'tokens' }] })), ['s2', 's4', 's1', 's5', 's3']);
  const page = q.search({ type: 'session', orderBy: [{ property: 'startedAt' }], limit: 2, offset: 1, select: ['status'] });
  assert.deepStrictEqual(keys(page), ['s1', 's3']);
  assert.strictEqual(page.total, 5);
  assert.deepStrictEqual(page.objects[0].properties, { sessionId: 's1', status: 'done' });
  assert.strictEqual(codeOf(() => q.search({ type: 'nope' })), 'unknown_type');
  assert.strictEqual(codeOf(() => q.search({ type: 'session', where: [{ property: 'colour', op: 'eq', value: 1 }] })), 'invalid_query');
  assert.strictEqual(codeOf(() => q.search({ type: 'session', where: [{ property: 'team', op: 'like', value: 'c' }] })), 'invalid_query');
  assert.strictEqual(codeOf(() => q.search({ type: 'session', where: [{ property: 'team', op: 'in', value: 'core' }] })), 'invalid_query');
  assert.strictEqual(codeOf(() => q.search({ type: 'session', limit: 5000 })), 'invalid_query');
  assert.strictEqual(codeOf(() => q.search({ type: 'session', offset: -1 })), 'invalid_query');
  assert.strictEqual(codeOf(() => q.search({ type: 'session', orderBy: [{ property: 'team', direction: 'up' }] })), 'invalid_query');
});

test('ontology query: equality indexes narrow the scan and rebuild after writes', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const res = q.search({ type: 'session', where: [{ property: 'team', op: 'eq', value: 'labs' }, { property: 'costUsd', op: 'gt', value: 0 }] });
  assert.deepStrictEqual(keys(res), ['s3', 's4']);
  assert.strictEqual(res.index, 'session.team');
  assert.strictEqual(res.scanned, 2);
  assert.deepStrictEqual(q.indexes(), ['session.team']);
  // The most selective index wins.
  const narrow = q.search({ type: 'session', where: [{ property: 'team', op: 'eq', value: 'core' }, { property: 'model', op: 'eq', value: 'sonnet' }] });
  assert.strictEqual(narrow.index, 'session.model');
  assert.strictEqual(narrow.scanned, 1);
  // Writes bump the store revision, so stale index buckets are never served.
  s.patch('session', 's1', { team: 'labs' });
  s.delete('session', 's4');
  assert.deepStrictEqual(q.indexes(), []);
  assert.deepStrictEqual(keys(q.search({ type: 'session', where: [{ property: 'team', op: 'eq', value: 'labs' }] })), ['s1', 's3']);
  // Number keys and string keys never collide in an index.
  assert.deepStrictEqual(keys(q.search({ type: 'session', where: [{ property: 'tokens', op: 'eq', value: '400' }] })), []);
  assert.deepStrictEqual(keys(q.search({ type: 'session', where: [{ property: 'tokens', op: 'eq', value: 400 }] })), ['s2']);
});

test('ontology query: neighbours honour direction, link types and undirected links', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const n = q.neighbours('session', 's1');
  assert.deepStrictEqual(n.map((x) => `${x.linkType}:${x.direction}:${x.object.key}`), ['requests:out:a1', 'requests:out:a2', 'runsOn:out:mac1']);
  assert.deepStrictEqual(q.neighbours('device', 'mac1', { direction: 'in', linkTypes: ['runsOn'] }).map((x) => x.object.key), ['s1', 's2']);
  assert.deepStrictEqual(q.neighbours('device', 'mac1', { direction: 'out' }).map((x) => x.object.key), ['phone1']); // pairedWith is undirected
  assert.deepStrictEqual(q.neighbours('device', 'phone1', { linkTypes: ['pairedWith'], direction: 'out' }).map((x) => x.object.key), ['mac1', 'pad1']);
  assert.deepStrictEqual(q.neighbours('session', 's1', { direction: 'in' }), []);
  assert.strictEqual(codeOf(() => q.neighbours('session', 'zz')), 'not_found');
  assert.strictEqual(codeOf(() => q.neighbours('session', 's1', { linkTypes: ['nope'] })), 'invalid_query');
  assert.strictEqual(codeOf(() => q.neighbours('session', 's1', { direction: 'sideways' })), 'invalid_query');
});

test('ontology query: multi-hop traversal and paths respect depth limits and are shortest-first', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const reach1 = q.traverse('approval', 'a1', { maxDepth: 1 });
  assert.deepStrictEqual(reach1.map((x) => `${x.depth}:${x.object.key}`), ['1:s1']);
  const reach3 = q.traverse('approval', 'a1', { maxDepth: 3 });
  assert.deepStrictEqual(reach3.map((x) => `${x.depth}:${x.object.key}`), ['1:s1', '2:a2', '2:mac1', '3:phone1', '3:s2']);
  assert.deepStrictEqual(reach3.find((x) => x.object.key === 'phone1').via.steps, [
    { linkType: 'requests', direction: 'in' }, { linkType: 'runsOn', direction: 'out' }, { linkType: 'pairedWith', direction: 'out' }, // stored canonically as mac1 -> phone1
  ]);
  assert.strictEqual(q.traverse('approval', 'a1', { maxDepth: 3, limit: 2 }).length, 2);
  assert.deepStrictEqual(q.traverse('session', 's1', { direction: 'out', maxDepth: 3, linkTypes: ['runsOn'] }).map((x) => x.object.key), ['mac1']);

  const { paths, truncated } = q.paths({ type: 'session', key: 's1' }, { type: 'session', key: 's3' }, { maxDepth: 4 });
  assert.strictEqual(truncated, false);
  assert.deepStrictEqual(paths.map((p) => p.nodes.map((n) => n.key).join('>')), ['s1>mac1>phone1>s3']);
  assert.deepStrictEqual(q.paths({ type: 'session', key: 's1' }, { type: 'session', key: 's3' }, { maxDepth: 2 }).paths, []);
  const many = q.paths({ type: 'approval', key: 'a1' }, { type: 'device', key: 'pad1' }, { maxDepth: 5 });
  assert.deepStrictEqual(many.paths.map((p) => p.length), [4]);
  const single = q.paths({ type: 'session', key: 's1' }, { type: 'device', key: 'mac1' }, { maxDepth: 5, maxPaths: 1 });
  assert.deepStrictEqual([single.paths.length, single.truncated], [1, false]); // only one path exists
  s.link('pairedWith', 'mac1', 'pad1'); // closes the mac1-phone1-pad1 triangle
  const both = q.paths({ type: 'device', key: 'phone1' }, { type: 'device', key: 'mac1' }, { maxDepth: 5 });
  assert.deepStrictEqual(both.paths.map((p) => p.nodes.map((n) => n.key).join('>')), ['phone1>mac1', 'phone1>pad1>mac1']);
  const capped = q.paths({ type: 'device', key: 'phone1' }, { type: 'device', key: 'mac1' }, { maxDepth: 5, maxPaths: 1 });
  assert.deepStrictEqual(capped.paths.map((p) => p.length), [1]);
  assert.strictEqual(capped.truncated, true);
  assert.strictEqual(codeOf(() => q.traverse('session', 's1', { maxDepth: MAX_DEPTH + 1 })), 'invalid_query');
  assert.strictEqual(codeOf(() => q.paths({ type: 'session', key: 's1' }, { type: 'session', key: 's3' }, { maxDepth: 0 })), 'invalid_query');
});

test('ontology query: governed metrics aggregate and group by, derived metrics combine per group', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  assert.deepStrictEqual(q.aggregate('sessionCount').rows, [{ group: {}, value: 5, count: 5 }]);
  const cost = q.aggregate('totalCost', { groupBy: ['team'] });
  assert.strictEqual(cost.unit, 'USD');
  assert.strictEqual(cost.version, '1.0.0');
  assert.deepStrictEqual(cost.rows, [{ group: { team: 'core' }, value: 2, count: 3 }, { group: { team: 'labs' }, value: 3, count: 2 }]);
  assert.deepStrictEqual(q.aggregate('avgTokens', { groupBy: ['team'] }).rows.map((r) => r.value), [3400 / 3, 600]);
  assert.deepStrictEqual(q.aggregate('firstStart').rows[0].value, '2026-12-20T09:00:00Z');
  assert.deepStrictEqual(q.aggregate('modelsUsed').rows[0].value, 2);
  // Derived ratio per group; a group with no failures reads 0, not missing.
  const rate = q.aggregate('failureRate', { groupBy: ['team', 'model'] });
  assert.deepStrictEqual(rate.rows, [
    { group: { team: 'core', model: 'opus' }, value: 0 },
    { group: { team: 'core', model: 'sonnet' }, value: 1 },
    { group: { team: 'core', model: null }, value: 0 },
    { group: { team: 'labs', model: 'opus' }, value: 0.5 },
  ]);
  // Extra where filters narrow the population; an empty population is 0 for count and null for a ratio.
  assert.deepStrictEqual(q.aggregate('failureRate', { where: [{ property: 'team', op: 'eq', value: 'nobody' }] }).rows, [{ group: {}, value: null }]);
  assert.deepStrictEqual(q.aggregate('sessionCount', { where: [{ property: 'team', op: 'eq', value: 'nobody' }] }).rows, [{ group: {}, value: 0, count: 0 }]);
  assert.strictEqual(codeOf(() => q.aggregate('nope')), 'unknown_metric');
  assert.strictEqual(codeOf(() => q.aggregate('totalCost', { groupBy: ['colour'] })), 'invalid_query');
});

test('ontology query: policies hide rows from search, traversal and metrics, and refuse hidden columns', () => {
  const { r, s } = setup();
  const policies = new PolicyEngine(r, [
    { id: 'admin', effect: 'allow', roles: ['admin'], operations: ['*'] },
    { id: 'ownTeam', effect: 'allow', roles: ['agent'], operations: ['read'], objectTypes: ['session'], where: [{ property: 'team', op: 'eq', value: '$principal.team' }], hideTags: ['pii'] },
    { id: 'devices', effect: 'allow', roles: ['agent'], operations: ['read'], objectTypes: ['device', 'approval'] },
    { id: 'noPad', effect: 'deny', roles: ['agent'], operations: ['read'], objectTypes: ['device'], where: [{ property: 'platform', op: 'eq', value: 'ipad' }] },
  ]);
  const q = new QueryEngine(s, { policies });
  const agent = { id: 'agent:architect', roles: ['agent'], attributes: { team: 'core' } };
  const admin = { id: 'root', roles: ['admin'] };
  assert.strictEqual(codeOf(() => q.search({ type: 'session' })), 'forbidden');
  const mine = q.search({ type: 'session' }, agent);
  assert.deepStrictEqual(keys(mine), ['s1', 's2', 's5']);
  assert.strictEqual(mine.total, 3);
  assert.ok(mine.objects.every((o) => !('goal' in o.properties)));
  assert.strictEqual(codeOf(() => q.search({ type: 'session', where: [{ property: 'goal', op: 'eq', value: 'ship csi' }] }, agent)), 'forbidden_column');
  assert.strictEqual(codeOf(() => q.search({ type: 'session', orderBy: [{ property: 'goal' }] }, agent)), 'forbidden_column');
  assert.strictEqual(q.get('session', 's3', agent), undefined);
  assert.strictEqual(q.get('session', 's3', admin).key, 's3');
  // An unreadable start object looks missing; unreadable objects are not walked through.
  assert.strictEqual(codeOf(() => q.neighbours('session', 's3', {}, agent)), 'not_found');
  assert.deepStrictEqual(q.traverse('device', 'mac1', { maxDepth: 3 }, agent).map((x) => x.object.key), ['phone1', 's1', 's2', 'a1', 'a2']);
  assert.deepStrictEqual(q.traverse('device', 'mac1', { maxDepth: 3 }, admin).map((x) => x.object.key), ['phone1', 's1', 's2', 'pad1', 's3', 'a1', 'a2', 'a3']);
  assert.strictEqual(codeOf(() => q.paths({ type: 'device', key: 'mac1' }, { type: 'device', key: 'pad1' }, {}, agent)), 'not_found');
  // Metrics only count readable rows, and a metric over a hidden column is refused.
  assert.deepStrictEqual(q.aggregate('totalCost', {}, agent).rows, [{ group: {}, value: 2, count: 3 }]);
  assert.deepStrictEqual(q.aggregate('totalCost', {}, admin).rows, [{ group: {}, value: 5, count: 5 }]);
  assert.strictEqual(codeOf(() => q.aggregate('goalCount', {}, agent)), 'forbidden_column');
  assert.strictEqual(codeOf(() => q.aggregate('sessionCount', { groupBy: ['goal'] }, agent)), 'forbidden_column');
  assert.strictEqual(q.aggregate('goalCount', {}, admin).rows[0].value, 3);
});

test('ontology query: results survive a save/load round trip of the store', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onto-query-'));
  try {
    const { s } = setup();
    const before = new QueryEngine(s);
    const path = join(dir, 'store.json');
    s.save(path);
    const after = new QueryEngine(ObjectStore.load(path, { now: clock }));
    const probe = (q) => JSON.stringify([
      keys(q.search({ type: 'session', where: [{ property: 'status', op: 'in', value: ['done', 'failed'] }], orderBy: [{ property: 'costUsd' }] })),
      q.traverse('approval', 'a3', { maxDepth: 4 }).map((x) => [x.depth, x.object.type, x.object.key]),
      q.paths({ type: 'approval', key: 'a1' }, { type: 'device', key: 'pad1' }, { maxDepth: 5 }).paths.map((p) => p.nodes),
      q.aggregate('failureRate', { groupBy: ['team'] }).rows,
      q.aggregate('totalCost', { groupBy: ['status'] }).rows,
    ]);
    assert.strictEqual(probe(after), probe(before));
    assert.ok(probe(after).includes('pad1'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ontology query: "in" filters with repeated values do not return duplicate objects', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const res = q.search({ type: 'session', where: [{ property: 'status', op: 'in', value: ['failed', 'failed', 'done'] }] });
  assert.deepStrictEqual(keys(res), ['s1', 's2', 's4', 's5']);
  assert.strictEqual(res.total, 4);
});

test('ontology query: pagination rejects non-integer limit/offset and pages do not overlap', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  for (const bad of [{ limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: NaN }, { limit: '2' }, { offset: 0.5 }, { offset: NaN }, { offset: '1' }]) {
    assert.strictEqual(codeOf(() => q.search({ type: 'session', ...bad })), 'invalid_query', JSON.stringify(bad));
  }
  const all = keys(q.search({ type: 'session', orderBy: [{ property: 'sessionId' }] }));
  const pages = [];
  for (let offset = 0; offset < all.length; offset += 2) pages.push(...keys(q.search({ type: 'session', orderBy: [{ property: 'sessionId' }], limit: 2, offset })));
  assert.deepStrictEqual(pages, all);
});

test('ontology query: empty "in" list matches nothing; unknown filter property is rejected', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const res = q.search({ type: 'session', where: [{ property: 'status', op: 'in', value: [] }] });
  assert.strictEqual(res.total, 0);
  assert.deepStrictEqual(keys(res), []);
  assert.ok(codeOf(() => q.search({ type: 'session', where: [{ property: 'nope', op: 'eq', value: 1 }] })));
});

test('ontology query: traverse rejects out-of-range depth and limit', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  for (const maxDepth of [0, -1, 1.5, MAX_DEPTH + 1]) {
    assert.strictEqual(codeOf(() => q.traverse('approval', 'a1', { maxDepth })), 'invalid_query', `maxDepth ${maxDepth}`);
  }
  for (const limit of [0, -3, 2.5]) {
    assert.strictEqual(codeOf(() => q.traverse('approval', 'a1', { limit })), 'invalid_query', `limit ${limit}`);
  }
});

test('ontology query: derived ratio over an empty filtered group does not throw or yield NaN/Infinity', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const res = q.aggregate('failureRate', { where: [{ property: 'team', op: 'eq', value: 'no-such-team' }] });
  const rows = res.rows ?? res.groups ?? [];
  for (const row of rows) {
    const v = row.value;
    assert.ok(v === null || (typeof v === 'number' && Number.isFinite(v)), `unexpected value ${v}`);
  }
});

test('ontology query: multi-key orderBy applies secondary key and descending direction', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  // team asc (core, labs), then costUsd desc within team (rows with a cost only).
  assert.deepStrictEqual(
    keys(q.search({ type: 'session', where: [{ property: 'costUsd', op: 'exists', value: true }], orderBy: [{ property: 'team' }, { property: 'costUsd', direction: 'desc' }] })),
    ['s1', 's2', 's3', 's4'],
  );
});

test('ontology query: ne, lt/lte and exists:false are mutually consistent with their complements', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const ids = (where) => keys(q.search({ type: 'session', where, orderBy: [{ property: 'sessionId' }] }));
  const all = ids([]);
  const eqDone = ids([{ property: 'status', op: 'eq', value: 'done' }]);
  const neDone = ids([{ property: 'status', op: 'ne', value: 'done' }]);
  assert.deepStrictEqual([...eqDone, ...neDone].sort(), [...all].sort());
  assert.ok(eqDone.every((k) => !neDone.includes(k)));
  const withCost = ids([{ property: 'costUsd', op: 'exists', value: true }]);
  const noCost = ids([{ property: 'costUsd', op: 'exists', value: false }]);
  assert.deepStrictEqual([...withCost, ...noCost].sort(), [...all].sort());
  const lt1 = ids([{ property: 'costUsd', op: 'lt', value: 1 }]);
  const lte1 = ids([{ property: 'costUsd', op: 'lte', value: 1 }]);
  assert.ok(lt1.every((k) => lte1.includes(k)));
  assert.ok(lte1.every((k) => withCost.includes(k)));
});

test('ontology query: offset/limit paginate consistently and total ignores the page window', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const base = { type: 'session', orderBy: [{ property: 'sessionId' }] };
  const full = q.search(base);
  const p1 = q.search({ ...base, limit: 2, offset: 0 });
  const p2 = q.search({ ...base, limit: 2, offset: 2 });
  const p3 = q.search({ ...base, limit: 2, offset: 4 });
  assert.strictEqual(p1.total, full.total);
  assert.strictEqual(p3.total, full.total);
  assert.deepStrictEqual([...keys(p1), ...keys(p2), ...keys(p3)], keys(full));
  assert.deepStrictEqual(keys(q.search({ ...base, offset: 100 })), []);
});

test('ontology query: aggregate of an unknown metric and groupBy of an unknown property are rejected', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  assert.ok(codeOf(() => q.aggregate('noSuchMetric')) !== null);
  assert.ok(codeOf(() => q.aggregate('sessionCount', { groupBy: ['colour'] })) !== null);
});

test('ontology query: search on an unknown type is rejected', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  assert.ok(codeOf(() => q.search({ type: 'noSuchType' })) !== null);
});

test('ontology query: traverse with a link-type filter never crosses other link types', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const reach = q.traverse('device', 'pad1', { linkTypes: ['pairedWith'], maxDepth: 3 });
  assert.deepStrictEqual(reach.map((x) => `${x.depth}:${x.object.key}`).sort(), ['1:phone1', '2:mac1']);
  assert.ok(reach.every((x) => x.via.steps.every((st) => st.linkType === 'pairedWith')));
});

test('ontology query: out-of-range limit and traverse depth are rejected', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  assert.ok(codeOf(() => q.search({ type: 'session', limit: 0 })) !== null);
  assert.ok(codeOf(() => q.search({ type: 'session', limit: 1001 })) !== null);
  assert.ok(codeOf(() => q.traverse('device', 'pad1', { maxDepth: MAX_DEPTH + 1 })) !== null);
  assert.ok(codeOf(() => q.traverse('device', 'pad1', { maxDepth: 0 })) !== null);
});

test('ontology query: aggregate where-filter narrows groups and multi-key groupBy yields one row per combination', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const narrowed = q.aggregate('sessionCount', { where: [{ property: 'team', op: 'eq', value: 'core' }] });
  assert.deepStrictEqual(narrowed.rows, [{ group: {}, value: 3, count: 3 }]);
  const combo = q.aggregate('sessionCount', { groupBy: ['team', 'status'] });
  assert.strictEqual(combo.rows.reduce((n, r) => n + r.value, 0), 5);
  assert.strictEqual(combo.rows.length, new Set(combo.rows.map((r) => JSON.stringify(r.group))).size);
  const none = q.aggregate('sessionCount', { where: [{ property: 'team', op: 'eq', value: 'nobody' }] });
  assert.ok(none.rows.every((r) => r.value === 0));
});

test('ontology query: range filters never match objects missing the property, and exists=false finds them', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  // s3 has no tokens, s5 has no cost: range/ne comparisons must not surface absent values as matches.
  const gt = keys(q.search({ type: 'session', where: [{ property: 'tokens', op: 'gt', value: 0 }], orderBy: [{ property: 'sessionId' }] }));
  assert.ok(!gt.includes('s3'));
  const lt = keys(q.search({ type: 'session', where: [{ property: 'costUsd', op: 'lt', value: 100 }], orderBy: [{ property: 'sessionId' }] }));
  assert.ok(!lt.includes('s5'));
  const missing = keys(q.search({ type: 'session', where: [{ property: 'tokens', op: 'exists', value: false }] }));
  assert.deepStrictEqual(missing, ['s3']);
});

test('ontology query: traverse from a missing start object or unknown type fails with a typed error', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  assert.ok(codeOf(() => q.traverse('approval', 'no-such-approval', { maxDepth: 2 })) !== null);
  assert.ok(codeOf(() => q.traverse('no-such-type', 'x', { maxDepth: 2 })) !== null);
});

test('ontology query: aggregate of an unknown metric or grouping by an unknown property fails with a typed error', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  assert.ok(codeOf(() => q.aggregate('no-such-metric')) !== null);
  assert.ok(codeOf(() => q.aggregate('sessionCount', { groupBy: ['no_such_property'] })) !== null);
});

test('ontology query: limit and maxPaths upper bounds are enforced and accepted at the cap', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  assert.strictEqual(codeOf(() => q.search({ type: 'session', limit: MAX_LIMIT + 1 })), 'invalid_query');
  assert.strictEqual(codeOf(() => q.search({ type: 'session', limit: MAX_LIMIT })), null);
  assert.ok(q.search({ type: 'session' }).objects.length <= DEFAULT_LIMIT);
  assert.strictEqual(codeOf(() => q.traverse('session', 's1', { limit: MAX_LIMIT + 1 })), 'invalid_query');
});

test('ontology query: paths rejects out-of-range maxPaths', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  const a = { type: 'session', key: 's1' };
  const b = { type: 'session', key: 's3' };
  for (const bad of [0, -1, 1.5, MAX_LIMIT + 1]) {
    assert.strictEqual(codeOf(() => q.paths(a, b, { maxDepth: 3, maxPaths: bad })), 'invalid_query');
  }
});

test('ontology query: search rejects unknown type, unknown filter/order/select property and unknown op', () => {
  const { s } = setup();
  const q = new QueryEngine(s);
  for (const bad of [
    { type: 'nope' },
    { type: 'session', where: [{ property: 'nope', op: 'eq', value: 1 }] },
    { type: 'session', orderBy: [{ property: 'nope' }] },
    { type: 'session', select: ['nope'] },
    { type: 'session', where: [{ property: 'status', op: 'bogus', value: 'done' }] },
  ]) {
    assert.ok(codeOf(() => q.search(bad)) !== null, JSON.stringify(bad));
  }
});
