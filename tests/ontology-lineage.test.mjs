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
  assert.strictEqual(codeOf(() => g.addNode('source:x', { metadata: ['a'] })), 'invalid_lineage', 'array metadata is not string -> string');
  assert.strictEqual(codeOf(() => g.addNode('source:x', { metadata: null })), 'invalid_lineage', 'null metadata is rejected');
  assert.strictEqual(codeOf(() => g.addNode('source:x', { description: 5 })), 'invalid_lineage');
  assert.strictEqual(codeOf(() => g.addNode('source:x', { owner: {} })), 'invalid_lineage');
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

test('fromJSON rejects malformed nodes/edges/events collections as invalid_snapshot', () => {
  const base = { format: 'infinitum-ontology/lineage', formatVersion: 1 };
  for (const bad of [{ nodes: 5 }, { nodes: [null] }, { edges: [null] }, { edges: {} }, { events: [null] }, { events: 'x' }, { events: [[]] }]) {
    assert.equal(codeOf(() => LineageGraph.fromJSON({ ...base, ...bad })), 'invalid_snapshot', JSON.stringify(bad));
  }
});

test('fromJSON rejects non-string/invalid timestamps as invalid_snapshot', () => {
  const base = (o) => ({ format: 'infinitum-ontology/lineage', formatVersion: 1, nodes: [], edges: [], events: [], ...o });
  const n = (id, extra = {}) => ({ id, origin: 'declared', createdAt: '2026-12-20T13:00:00.000Z', updatedAt: '2026-12-20T13:00:00.000Z', ...extra });
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(base({ nodes: [n('source:a', { createdAt: {} })] }))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(base({ nodes: [n('source:a', { updatedAt: 'garbage' })] }))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(base({
    nodes: [n('source:a'), n('source:b')],
    edges: [{ from: 'source:a', to: 'source:b', kind: 'feeds', origin: 'declared', createdAt: 5 }],
  }))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(base({ nodes: [n('source:a'), n('source:b')], edges: [{ from: 'source:a', to: 'source:b', kind: 'feeds', origin: 'declared', createdAt: '2026-12-20T13:00:00.000Z' }] }))), null);
});

test('fromJSON rejects duplicate nodes and malformed events as invalid_snapshot', () => {
  const t = '2026-12-20T13:00:00.000Z';
  const base = (o) => ({ format: 'infinitum-ontology/lineage', formatVersion: 1, nodes: [], edges: [], events: [], ...o });
  const n = (id) => ({ id, origin: 'declared', createdAt: t, updatedAt: t });
  const ev = (extra = {}) => ({ seq: 1, at: t, op: 'addNode', id: 'source:a', ...extra });
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(base({ nodes: [n('source:a'), n('source:a')] }))), 'invalid_snapshot');
  for (const bad of [{ id: 5 }, { op: 'nuke' }, { at: 'x' }, { actor: 3 }]) {
    assert.strictEqual(codeOf(() => LineageGraph.fromJSON(base({ events: [ev(bad)] }))), 'invalid_snapshot', JSON.stringify(bad));
  }
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(base({ nodes: [n('source:a')], events: [ev({ actor: 'me' })] }))), null);
});

test('fromJSON rejects duplicate edges as invalid_snapshot', () => {
  const t = '2026-12-20T13:00:00.000Z';
  const n = (id) => ({ id, origin: 'declared', createdAt: t, updatedAt: t });
  const e = { from: 'source:a', to: 'source:b', kind: 'feeds', origin: 'declared', createdAt: t };
  const snap = (edges) => ({ format: 'infinitum-ontology/lineage', formatVersion: 1, nodes: [n('source:a'), n('source:b')], edges, events: [] });
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([e, { ...e }]))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([e]))), null);
});

test('fromJSON rejects non-string edge transform as invalid_snapshot', () => {
  const t = '2026-12-20T13:00:00.000Z';
  const n = (id) => ({ id, origin: 'declared', createdAt: t, updatedAt: t });
  const e = { from: 'source:a', to: 'source:b', kind: 'feeds', origin: 'declared', createdAt: t };
  const snap = (edge) => ({ format: 'infinitum-ontology/lineage', formatVersion: 1, nodes: [n('source:a'), n('source:b')], edges: [edge], events: [] });
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap({ ...e, transform: 5 }))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap({ ...e, transform: 'SUM(x)' }))), null);
});

test('fromJSON rejects non-string edge endpoints as invalid_snapshot', () => {
  const t = '2026-12-20T13:00:00.000Z';
  const n = (id) => ({ id, origin: 'declared', createdAt: t, updatedAt: t });
  const e = { from: 'source:a', to: 'source:b', kind: 'feeds', origin: 'declared', createdAt: t };
  const snap = (edge) => ({ format: 'infinitum-ontology/lineage', formatVersion: 1, nodes: [n('source:a'), n('source:b')], edges: [edge], events: [] });
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap({ ...e, from: 5 }))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap({ ...e, to: null }))), 'invalid_snapshot');
});

test('fromJSON rejects unknown node/edge origin as invalid_snapshot', () => {
  const t = '2026-12-20T13:00:00.000Z';
  const n = (id, o = {}) => ({ id, origin: 'declared', createdAt: t, updatedAt: t, ...o });
  const e = { from: 'source:a', to: 'source:b', kind: 'feeds', origin: 'declared', createdAt: t };
  const snap = (nodes, edges = []) => ({ format: 'infinitum-ontology/lineage', formatVersion: 1, nodes, edges, events: [] });
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([n('source:a', { origin: 'bogus' })]))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([n('source:a'), n('source:b')], [{ ...e, origin: undefined }]))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([n('source:a'), n('source:b')], [e]))), null);
});

test('fromJSON rejects non-string node id and unknown edge kind as invalid_snapshot', () => {
  const t = '2026-12-20T13:00:00.000Z';
  const n = (id) => ({ id, origin: 'declared', createdAt: t, updatedAt: t });
  const e = { from: 'source:a', to: 'source:b', kind: 'feeds', origin: 'declared', createdAt: t };
  const snap = (nodes, edges = []) => ({ format: 'infinitum-ontology/lineage', formatVersion: 1, nodes, edges, events: [] });
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([n(5)]))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([n('source:a'), n('source:b')], [{ ...e, kind: 'bogus' }]))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([n('source:a'), n('source:b')], [e]))), null);
});

test('fromJSON rejects malformed node description/owner/metadata as invalid_snapshot', () => {
  const t = '2026-12-20T13:00:00.000Z';
  const n = (o = {}) => ({ id: 'source:a', origin: 'declared', createdAt: t, updatedAt: t, ...o });
  const snap = (node) => ({ format: 'infinitum-ontology/lineage', formatVersion: 1, nodes: [node], edges: [], events: [] });
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap(n({ description: 5 })))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap(n({ owner: {} })))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap(n({ metadata: 'abc' })))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap(n({ metadata: { k: 1 } })))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap(n({ description: 'd', owner: 'o', metadata: { k: 'v' } })))), null);
});

test('fromJSON rejects non-contiguous or non-numeric event seq as invalid_snapshot', () => {
  const t = '2026-12-20T13:00:00.000Z';
  const ev = (seq) => ({ seq, at: t, op: 'addNode', id: 'source:a' });
  const snap = (events) => ({ format: 'infinitum-ontology/lineage', formatVersion: 1, nodes: [], edges: [], events });
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([ev(2)]))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([ev(1), ev(3)]))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([ev('1')]))), 'invalid_snapshot');
  assert.strictEqual(codeOf(() => LineageGraph.fromJSON(snap([ev(1), ev(2)]))), null);
});

test('fromJSON drops unknown fields from restored events', () => {
  const t = '2026-12-20T13:00:00.000Z';
  const snap = { format: 'infinitum-ontology/lineage', formatVersion: 1, nodes: [], edges: [], events: [{ seq: 1, at: t, op: 'addNode', id: 'source:a', actor: 'me', injected: 'x' }] };
  const g = LineageGraph.fromJSON(snap);
  assert.deepStrictEqual(g.toJSON().events, [{ seq: 1, at: t, op: 'addNode', id: 'source:a', actor: 'me' }]);
});
