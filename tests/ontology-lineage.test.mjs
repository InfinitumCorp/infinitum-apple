import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, readdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry, OntologyError } from '../Packages/InfinitumKit/ontology.ts';
import { LineageGraph, lineageId } from '../Packages/InfinitumKit/ontology-lineage.ts';

let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 20, 13, 0, tick++));
const codeOf = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof OntologyError, String(e)); return e.code; } return null; };

function registry() {
  const r = new Registry({ now: clock });
  r.registerObjectType({
    id: 'session', primaryKey: 'sessionId', version: '1.0.0',
    properties: {
      sessionId: { type: 'string' },
      status: { type: 'enum', values: ['running', 'done', 'failed'], required: true },
      costUsd: { type: 'number' },
      goal: { type: 'string', tags: ['pii'] },
    },
  });
  r.registerMetric({ id: 'totalCost', kind: 'aggregate', objectType: 'session', aggregation: 'sum', property: 'costUsd', filters: [{ property: 'status', op: 'eq', value: 'done' }] });
  r.registerMetric({ id: 'sessionCount', kind: 'aggregate', objectType: 'session', aggregation: 'count' });
  r.registerMetric({ id: 'costPerSession', kind: 'derived', op: 'ratio', inputs: ['totalCost', 'sessionCount'] });
  return r;
}

function graph() {
  const r = registry();
  const g = new LineageGraph({ registry: r, now: clock });
  g.syncFromRegistry();
  g.addNode('source:SessionStore', { description: 'Swift SessionStore JSON', owner: 'app' });
  g.addNode('transform:sessionImport');
  g.addNode('agent:architect');
  g.addNode('consumer:costDashboard');
  g.addEdge('source:SessionStore', 'transform:sessionImport');
  g.addEdge('transform:sessionImport', lineageId.field('session', 'costUsd'), 'feeds', { transform: 'cost_usd -> costUsd' });
  g.addEdge('transform:sessionImport', lineageId.field('session', 'status'));
  g.addEdge(lineageId.metric('costPerSession'), 'consumer:costDashboard', 'reads');
  g.addEdge(lineageId.field('session', 'goal'), 'agent:architect', 'reads');
  return { r, g };
}

test('Lineage: syncFromRegistry derives object, field and metric nodes with column-level edges', () => {
  const { g } = graph();
  assert.ok(g.getNode('object:session'));
  assert.ok(g.getNode('field:session.costUsd'));
  assert.strictEqual(g.getNode('metric:totalCost').origin, 'registry');
  const edges = g.listEdges();
  const has = (from, to, kind) => edges.some((e) => e.from === from && e.to === to && e.kind === kind);
  assert.ok(has('field:session.costUsd', 'object:session', 'partOf'));
  assert.ok(has('field:session.costUsd', 'metric:totalCost', 'computes'));
  assert.ok(has('field:session.status', 'metric:totalCost', 'computes'), 'filter columns are inputs too');
  assert.ok(has('object:session', 'metric:sessionCount', 'computes'), 'count(*) reads the object');
  assert.ok(has('metric:totalCost', 'metric:costPerSession', 'computes'));
  const t = edges.find((e) => e.from === 'field:session.costUsd' && e.to === 'metric:totalCost');
  assert.strictEqual(t.transform, 'SUM(costUsd) WHERE status eq "done"');
  // Idempotent.
  assert.deepStrictEqual(g.syncFromRegistry(), { added: 0, removed: 0 });
});

test('Lineage: node ids, registry refs, missing ends, self-loops and cycles are refused', () => {
  const { g } = graph();
  assert.strictEqual(codeOf(() => g.addNode('bogus')), 'invalid_lineage');
  assert.strictEqual(codeOf(() => g.addNode('planet:x')), 'invalid_lineage');
  assert.strictEqual(codeOf(() => g.addNode('object:nope')), 'invalid_lineage');
  assert.strictEqual(codeOf(() => g.addNode('field:session.nope')), 'invalid_lineage');
  assert.strictEqual(codeOf(() => g.addNode('metric:nope')), 'invalid_lineage');
  assert.strictEqual(codeOf(() => g.addNode('source:x', { metadata: { n: 1 } })), 'invalid_lineage');
  assert.strictEqual(codeOf(() => g.addEdge('source:SessionStore', 'source:missing')), 'not_found');
  assert.strictEqual(codeOf(() => g.addEdge('agent:architect', 'agent:architect')), 'invalid_lineage');
  assert.strictEqual(codeOf(() => g.addEdge('consumer:costDashboard', 'source:SessionStore')), 'lineage_cycle');
  assert.strictEqual(codeOf(() => g.addEdge('source:SessionStore', 'agent:architect', 'teleports')), 'invalid_lineage');
  const before = g.listEdges().length;
  g.addEdge('source:SessionStore', 'transform:sessionImport');
  assert.strictEqual(g.listEdges().length, before, 'duplicate edge is a no-op');
});

test('Lineage: upstream/downstream with depth limits and shortest paths', () => {
  const { g } = graph();
  const down = g.downstream('source:SessionStore');
  const ids = down.map((h) => h.node.id);
  assert.ok(ids.includes('consumer:costDashboard'));
  assert.ok(!ids.includes('agent:architect'), 'goal is not fed by the import');
  const dash = down.find((h) => h.node.id === 'consumer:costDashboard');
  assert.deepStrictEqual(dash.path, ['source:SessionStore', 'transform:sessionImport', 'field:session.costUsd', 'metric:totalCost', 'metric:costPerSession', 'consumer:costDashboard']);
  assert.strictEqual(dash.distance, 5);
  assert.deepStrictEqual(g.downstream('source:SessionStore', { depth: 1 }).map((h) => h.node.id), ['transform:sessionImport']);
  const up = g.upstream('consumer:costDashboard').map((h) => h.node.id);
  for (const want of ['metric:costPerSession', 'metric:totalCost', 'metric:sessionCount', 'field:session.costUsd', 'object:session', 'source:SessionStore']) assert.ok(up.includes(want), want);
  assert.strictEqual(codeOf(() => g.downstream('source:missing')), 'not_found');
  assert.strictEqual(codeOf(() => g.downstream('source:SessionStore', { depth: 0 })), 'invalid_query');
});

test('Lineage: impact analysis for a field, an object and a source', () => {
  const { g } = graph();
  const f = g.impact('field:session.goal');
  assert.deepStrictEqual(f.byKind.agent, ['agent:architect']);
  assert.deepStrictEqual(f.byKind.object, ['object:session']);
  assert.ok(!(f.byKind.consumer ?? []).length, 'goal does not reach the cost dashboard');
  const o = g.impact('object:session');
  assert.ok(o.byKind.agent.includes('agent:architect'), 'object impact includes dependents of its columns');
  assert.ok(o.byKind.consumer.includes('consumer:costDashboard'));
  assert.ok(o.byKind.field.includes('field:session.goal'));
  assert.ok(!o.hits.some((h) => h.node.id === 'object:session'));
  const s = g.impact('source:SessionStore');
  // Import feeds costUsd/status -> totalCost -> costPerSession; the object is reached but count(*) is not
  // (a partOf edge is containment, not data flow).
  assert.deepStrictEqual(s.byKind.metric, ['metric:totalCost', 'metric:costPerSession']);
  assert.deepStrictEqual(s.byKind.object, ['object:session']);
  assert.strictEqual(s.total, s.hits.length);
});

test('Lineage: registry changes resync; removed columns drop their edges; declared nodes survive', () => {
  const { r, g } = graph();
  r.registerObjectType({
    id: 'session', primaryKey: 'sessionId', version: '2.0.0',
    properties: {
      sessionId: { type: 'string' },
      status: { type: 'enum', values: ['running', 'done', 'failed'], required: true },
      costUsd: { type: 'number' },
      model: { type: 'string' },
    },
  });
  const res = g.syncFromRegistry();
  assert.ok(res.added >= 2 && res.removed >= 2, JSON.stringify(res));
  assert.strictEqual(g.getNode('field:session.goal'), undefined);
  assert.ok(g.getNode('field:session.model'));
  assert.ok(g.getNode('agent:architect'), 'declared node kept');
  assert.ok(!g.listEdges().some((e) => e.to === 'agent:architect'));
  assert.ok(g.history('field:session.goal').some((e) => e.op === 'removeNode'));
});

test('Lineage: audit events are append-only and stamped; nodes and edges are frozen', () => {
  const { g } = graph();
  const h = g.history();
  assert.ok(h.length > 10);
  h.forEach((e, i) => assert.strictEqual(e.seq, i + 1));
  h[0].op = 'tampered';
  assert.notStrictEqual(g.history()[0].op, 'tampered');
  const n = g.getNode('source:SessionStore');
  assert.ok(Object.isFrozen(n) && Object.isFrozen(n.metadata));
  assert.throws(() => { 'use strict'; n.owner = 'x'; });
  const updated = g.addNode('source:SessionStore', { owner: 'platform', actor: 'william' });
  assert.strictEqual(updated.createdAt, n.createdAt);
  assert.strictEqual(updated.description, 'Swift SessionStore JSON');
  assert.strictEqual(g.history('source:SessionStore').at(-1).actor, 'william');
  assert.strictEqual(g.history('source:SessionStore').at(-1).op, 'updateNode');
});

test('Lineage: save/load round-trip is atomic and re-validated', () => {
  const { r, g } = graph();
  const dir = mkdtempSync(join(tmpdir(), 'ont-lineage-'));
  try {
    const p = join(dir, 'nested', 'lineage.json');
    g.save(p);
    assert.deepStrictEqual(readdirSync(join(dir, 'nested')), ['lineage.json']);
    const back = LineageGraph.load(p, { registry: r, now: clock });
    assert.deepStrictEqual(back.toJSON(), g.toJSON());
    assert.deepStrictEqual(back.impact('object:session'), g.impact('object:session'));
    assert.strictEqual(LineageGraph.load(join(dir, 'missing.json')).listNodes().length, 0);
    // A tampered file with a cycle is refused.
    const snap = JSON.parse(readFileSync(p, 'utf8'));
    snap.edges.push({ from: 'consumer:costDashboard', to: 'source:SessionStore', kind: 'feeds', origin: 'declared', createdAt: snap.edges[0].createdAt });
    writeFileSync(join(dir, 'bad.json'), JSON.stringify(snap));
    assert.strictEqual(codeOf(() => LineageGraph.load(join(dir, 'bad.json'), { registry: r })), 'lineage_cycle');
    // A gap in the event log is refused.
    const snap2 = JSON.parse(readFileSync(p, 'utf8'));
    snap2.events.splice(2, 1);
    writeFileSync(join(dir, 'gap.json'), JSON.stringify(snap2));
    assert.strictEqual(codeOf(() => LineageGraph.load(join(dir, 'gap.json'), { registry: r })), 'invalid_snapshot');
    writeFileSync(join(dir, 'junk.json'), '{');
    assert.strictEqual(codeOf(() => LineageGraph.load(join(dir, 'junk.json'))), 'invalid_snapshot');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Lineage: depth limit bounds downstream hits and cycles are rejected', () => {
  const g = new LineageGraph({ now: clock });
  for (const id of ['source:a', 'transform:b', 'transform:c', 'consumer:d']) g.addNode(id);
  g.addEdge('source:a', 'transform:b');
  g.addEdge('transform:b', 'transform:c');
  g.addEdge('transform:c', 'consumer:d');
  const ids = (hits) => hits.map((h) => h.node.id).sort();
  assert.deepStrictEqual(ids(g.downstream('source:a', { depth: 1 })), ['transform:b']);
  assert.deepStrictEqual(ids(g.downstream('source:a', { depth: 2 })), ['transform:b', 'transform:c']);
  assert.strictEqual(g.downstream('source:a').length, 3);
  // Cycles are rejected at write time, so traversal can never loop.
  assert.strictEqual(codeOf(() => g.addEdge('consumer:d', 'transform:b')), 'lineage_cycle');
  assert.strictEqual(g.downstream('source:a').length, 3);
});

test('removeNode drops touching edges so impact no longer traverses them; removeEdge/removeNode on unknowns return false', () => {
  const g = new LineageGraph({ now: clock });
  g.addNode('source:a'); g.addNode('transform:b'); g.addNode('object:c');
  g.addEdge('source:a', 'transform:b'); g.addEdge('transform:b', 'object:c');
  assert.ok(g.downstream('source:a').some((h) => h.node.id === 'object:c'));
  assert.strictEqual(g.removeNode('transform:b', 'tester'), true);
  assert.strictEqual(g.downstream('source:a').length, 0);
  assert.strictEqual(g.upstream('object:c').length, 0);
  assert.strictEqual(g.listEdges().length, 0);
  assert.strictEqual(g.removeNode('transform:b'), false);
  assert.strictEqual(g.removeEdge('source:a', 'object:c'), false);
});

test('syncFromRegistry is idempotent: second sync adds and removes nothing', () => {
  const { g } = graph();
  const before = JSON.stringify(g.listEdges().map((e) => [e.from, e.to, e.kind]).sort());
  const res = g.syncFromRegistry();
  assert.strictEqual(res.added, 0);
  assert.strictEqual(res.removed, 0);
  assert.strictEqual(JSON.stringify(g.listEdges().map((e) => [e.from, e.to, e.kind]).sort()), before);
});

test('Lineage: downstream/upstream depth limit bounds distance and shortens results', () => {
  const { g } = graph();
  const all = g.downstream('source:SessionStore');
  const one = g.downstream('source:SessionStore', { depth: 1 });
  assert.ok(all.length > one.length);
  assert.ok(one.every((h) => h.distance === 1));
  assert.ok(all.every((h, i) => i === 0 || h.distance >= all[i - 1].distance), 'nearest first');
  const upOne = g.upstream('field:session.costUsd', { depth: 1 });
  assert.ok(upOne.every((h) => h.distance <= 1));
  assert.ok(upOne.some((h) => h.node.id === 'transform:sessionImport'));
});

test('removeEdge returns false for a non-existent edge', () => {
  const { g } = graph();
  assert.strictEqual(g.removeEdge('nope:a', 'nope:b'), false);
});

test('addEdge refuses self-loops and cycles', () => {
  const g = new LineageGraph({ now: clock });
  g.addNode('source:A');
  g.addNode('source:B');
  g.addEdge('source:A', 'source:B', 'feeds');
  assert.ok(codeOf(() => g.addEdge('source:A', 'source:A', 'feeds')));
  assert.ok(codeOf(() => g.addEdge('source:B', 'source:A', 'feeds')));
  assert.strictEqual(g.listEdges().length, 1);
});

test('lineageId helpers build canonical ids', () => {
  assert.strictEqual(lineageId.object('session'), 'object:session');
  assert.strictEqual(lineageId.field('session', 'status'), 'field:session.status');
  assert.strictEqual(lineageId.metric('m'), 'metric:m');
  assert.strictEqual(lineageId.of('source', 'db'), 'source:db');
});

test('addNode rejects non-string metadata and updates keep createdAt, description and metadata', () => {
  const g = new LineageGraph({ now: clock });
  assert.equal(codeOf(() => g.addNode('source:X', { metadata: { a: 1 } })), 'invalid_lineage');
  const first = g.addNode('source:X', { description: 'desc', metadata: { k: 'v' } });
  const second = g.addNode('source:X', { owner: 'team' });
  assert.equal(second.createdAt, first.createdAt);
  assert.notEqual(second.updatedAt, first.updatedAt);
  assert.equal(second.description, 'desc');
  assert.equal(second.owner, 'team');
  assert.deepEqual({ ...second.metadata }, { k: 'v' });
});

test('removeNode drops its edges and reports false for unknown ids', () => {
  const g = new LineageGraph({ now: clock });
  for (const n of ['source:A', 'source:B', 'source:C']) g.addNode(n);
  g.addEdge('source:A', 'source:B');
  g.addEdge('source:B', 'source:C');
  assert.equal(g.removeNode('source:B'), true);
  assert.equal(g.removeNode('source:B'), false);
  assert.equal(g.listEdges().length, 0);
  assert.deepEqual(g.downstream('source:A'), []);
});

test('lineage: cycles and self-loops refused, duplicate edge is idempotent', () => {
  const g = new LineageGraph({ now: clock });
  g.addNode('source:a');
  g.addNode('source:b');
  g.addNode('source:c');
  g.addEdge('source:a', 'source:b');
  g.addEdge('source:b', 'source:c');
  const before = g.listEdges().length;
  g.addEdge('source:a', 'source:b');
  assert.strictEqual(g.listEdges().length, before);
  assert.ok(codeOf(() => g.addEdge('source:c', 'source:a')));
  assert.ok(codeOf(() => g.addEdge('source:a', 'source:a')));
  assert.strictEqual(g.listEdges().length, before);
});

test('lineage: invalid edge kind, missing endpoints, bad ids and bad metadata are refused', () => {
  const g = new LineageGraph({ now: clock });
  g.addNode('source:a');
  g.addNode('source:b');
  assert.equal(codeOf(() => g.addEdge('source:a', 'source:b', 'bogus')), 'invalid_lineage');
  assert.ok(codeOf(() => g.addEdge('source:a', 'source:missing')));
  assert.equal(codeOf(() => g.addNode('nocolon')), 'invalid_lineage');
  assert.equal(codeOf(() => g.addNode('widget:x')), 'invalid_lineage');
  assert.equal(codeOf(() => g.addNode('source:c', { metadata: { k: 1 } })), 'invalid_lineage');
  assert.strictEqual(g.listEdges().length, 0);
  assert.strictEqual(g.getNode('source:c'), undefined);
});

test('Lineage: edge events carry the actor and history(id) matches both ends of an edge', () => {
  const { g } = graph();
  g.addNode('consumer:auditReport');
  g.addEdge('source:SessionStore', 'consumer:auditReport', 'feeds', { actor: 'alice' });
  const forSource = g.history('source:SessionStore').filter((e) => e.id.endsWith('consumer:auditReport'));
  assert.strictEqual(forSource.length, 1);
  assert.strictEqual(forSource[0].actor, 'alice');
  assert.strictEqual(g.history('consumer:auditReport').filter((e) => e.id.includes(' -> ')).at(-1).actor, 'alice');
  assert.strictEqual(g.history('consumer:neverSeen').length, 0);
});
