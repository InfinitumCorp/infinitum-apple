import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry, OntologyError } from '../Packages/InfinitumKit/ontology.ts';
import { ObjectStore } from '../Packages/InfinitumKit/ontology-store.ts';

let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 20, 12, 0, tick++));
const codeOf = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof OntologyError, String(e)); return e.code; } return null; };

function setup() {
  const r = new Registry({ now: clock });
  r.registerObjectType({
    id: 'session', primaryKey: 'sessionId', version: '1.0.0',
    properties: {
      sessionId: { type: 'string' },
      status: { type: 'enum', values: ['running', 'done', 'failed'], required: true },
      costUsd: { type: 'number' },
    },
  });
  r.registerObjectType({ id: 'approval', primaryKey: 'id', version: '1.0.0', properties: { id: { type: 'string' }, tool: { type: 'string', required: true } } });
  r.registerObjectType({ id: 'device', primaryKey: 'id', version: '1.0.0', properties: { id: { type: 'string' } } });
  r.registerLinkType({ id: 'requests', sourceType: 'session', targetType: 'approval', cardinality: 'one-to-many' });
  r.registerLinkType({ id: 'pairedWith', sourceType: 'device', targetType: 'device', cardinality: 'many-to-many', directional: false });
  r.registerLinkType({ id: 'primaryDevice', sourceType: 'session', targetType: 'device', cardinality: 'many-to-one' });
  return new ObjectStore(r, { now: clock });
}

test('Store: put validates, versions and keeps createdAt', () => {
  const s = setup();
  assert.strictEqual(codeOf(() => s.put('session', { sessionId: 's1', status: 'paused' })), 'invalid_object');
  assert.strictEqual(codeOf(() => s.put('session', { status: 'done' })), 'invalid_object');
  const a = s.put('session', { sessionId: 's1', status: 'running' });
  assert.strictEqual(a.version, 1);
  const b = s.put('session', { sessionId: 's1', status: 'done', costUsd: 0.5 });
  assert.strictEqual(b.version, 2);
  assert.strictEqual(b.createdAt, a.createdAt);
  assert.notStrictEqual(b.updatedAt, a.updatedAt);
  assert.ok(Object.isFrozen(b) && Object.isFrozen(b.properties));
  assert.strictEqual(codeOf(() => s.put('session', { sessionId: 's1', status: 'done' }, { expectedVersion: 1 })), 'conflict');
  assert.strictEqual(s.put('session', { sessionId: 's1', status: 'failed' }, { expectedVersion: 2 }).version, 3);
  assert.strictEqual(codeOf(() => s.put('nope', { id: 'x' })), 'unknown_object_type');
});

test('Store: patch merges, clears optional fields and refuses key changes', () => {
  const s = setup();
  s.put('session', { sessionId: 's1', status: 'running', costUsd: 1 });
  const p = s.patch('session', 's1', { status: 'done' });
  assert.deepStrictEqual(p.properties, { sessionId: 's1', status: 'done', costUsd: 1 });
  assert.deepStrictEqual(s.patch('session', 's1', { costUsd: null }).properties, { sessionId: 's1', status: 'done' });
  assert.strictEqual(codeOf(() => s.patch('session', 's1', { status: 'nope' })), 'invalid_object');
  assert.strictEqual(codeOf(() => s.patch('session', 's1', { sessionId: 's2' })), 'invalid_object');
  assert.strictEqual(codeOf(() => s.patch('session', 'missing', { status: 'done' })), 'not_found');
});

test('Store: links check ends and cardinality; delete refuses or cascades', () => {
  const s = setup();
  s.put('session', { sessionId: 's1', status: 'running' });
  s.put('session', { sessionId: 's2', status: 'running' });
  s.put('approval', { id: 'a1', tool: 'shell' });
  s.put('device', { id: 'mac' });
  s.put('device', { id: 'iphone' });
  assert.strictEqual(codeOf(() => s.link('requests', 's1', 'a9')), 'not_found');
  assert.strictEqual(codeOf(() => s.link('nope', 's1', 'a1')), 'unknown_link_type');
  s.link('requests', 's1', 'a1');
  s.link('requests', 's1', 'a1'); // idempotent
  assert.strictEqual(s.linksOfType('requests').length, 1);
  assert.strictEqual(codeOf(() => s.link('requests', 's2', 'a1')), 'cardinality');
  s.link('primaryDevice', 's1', 'mac');
  assert.strictEqual(codeOf(() => s.link('primaryDevice', 's1', 'iphone')), 'cardinality');
  s.link('primaryDevice', 's2', 'mac');
  // Undirected: stored once regardless of direction.
  s.link('pairedWith', 'mac', 'iphone');
  s.link('pairedWith', 'iphone', 'mac');
  assert.strictEqual(s.linksOfType('pairedWith').length, 1);
  assert.strictEqual(s.unlink('pairedWith', 'mac', 'iphone'), true);
  assert.strictEqual(s.linksOfType('pairedWith').length, 0);

  assert.strictEqual(codeOf(() => s.delete('approval', 'a1')), 'has_links');
  const removed = s.delete('session', 's1', { cascade: true });
  assert.strictEqual(removed.length, 2);
  assert.strictEqual(s.get('session', 's1'), undefined);
  assert.strictEqual(s.linksOfObject('approval', 'a1').length, 0);
  s.delete('approval', 'a1');
  assert.strictEqual(s.count('approval'), 0);
});

test('Store: deprecated types keep stored objects but refuse new writes', () => {
  const s = setup();
  s.put('device', { id: 'mac' });
  s.registry.deprecateObjectType('device', 'replaced by node');
  assert.strictEqual(codeOf(() => s.put('device', { id: 'ipad' })), 'deprecated');
  assert.ok(s.get('device', 'mac'));
});

test('Store: save/load round-trips through a JSON file and re-validates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ontology-store-'));
  try {
    const file = join(dir, 'nested', 'ontology.json');
    const s = setup();
    s.put('session', { sessionId: 's1', status: 'done', costUsd: 2.5 });
    s.put('approval', { id: 'a1', tool: 'shell' });
    s.put('device', { id: 'mac' });
    s.put('device', { id: 'iphone' });
    s.link('requests', 's1', 'a1', { reason: 'run tests' });
    s.link('pairedWith', 'mac', 'iphone');
    s.save(file);
    assert.deepStrictEqual(readdirSync(join(dir, 'nested')), ['ontology.json']); // no temp file left
    const loaded = ObjectStore.load(file);
    assert.deepStrictEqual(loaded.toJSON(), s.toJSON());
    assert.deepStrictEqual(loaded.get('session', 's1').properties, { sessionId: 's1', status: 'done', costUsd: 2.5 });
    assert.strictEqual(loaded.link('requests', 's1', 'a1'), loaded.linksOfType('requests')[0]); // still idempotent after load
    assert.strictEqual(codeOf(() => loaded.put('session', { sessionId: 's1', status: 'x' })), 'invalid_object');

    // Tampered file: an invalid object and a link that breaks cardinality are both reported.
    const snap = JSON.parse(readFileSync(file, 'utf8'));
    snap.objects.push({ type: 'session', key: 's2', version: 1, createdAt: 'x', updatedAt: 'x', properties: { sessionId: 's2', status: 'bogus' } });
    snap.objects.push({ type: 'session', key: 's3', version: 1, createdAt: 'x', updatedAt: 'x', properties: { sessionId: 's3', status: 'done' } });
    snap.links.push({ linkType: 'requests', source: 's3', target: 'a1', createdAt: 'x' });
    writeFileSync(file, JSON.stringify(snap));
    let err;
    try { ObjectStore.load(file); } catch (e) { err = e; }
    assert.strictEqual(err?.code, 'invalid_snapshot');
    assert.strictEqual(err.details.length, 2);

    writeFileSync(file, '{not json');
    assert.strictEqual(codeOf(() => ObjectStore.load(file)), 'invalid_snapshot');
    const missing = join(dir, 'none.json');
    assert.strictEqual(codeOf(() => ObjectStore.load(missing)), 'not_found');
    const fresh = ObjectStore.load(missing, { registry: s.registry });
    assert.strictEqual(fresh.count(), 0);
    assert.ok(!existsSync(missing));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Store: optimistic concurrency, null-clearing patch and immutable primary key', () => {
  const s = setup();
  s.put('session', { sessionId: 'c1', status: 'running', costUsd: 1 });
  assert.strictEqual(codeOf(() => s.put('session', { sessionId: 'c1', status: 'done' }, { expectedVersion: 5 })), 'conflict');
  assert.strictEqual(codeOf(() => s.put('session', { sessionId: 'new', status: 'done' }, { expectedVersion: 1 })), 'conflict');
  const ok = s.patch('session', 'c1', { costUsd: null }, { expectedVersion: 1 });
  assert.strictEqual(ok.version, 2);
  assert.ok(!('costUsd' in ok.properties));
  assert.strictEqual(codeOf(() => s.patch('session', 'c1', { sessionId: 'other' })), 'invalid_object');
  assert.strictEqual(s.get('session', 'c1').version, 2);
});

test('Store: failed writes do not bump revision; patch honours expectedVersion', () => {
  const s = setup();
  s.put('session', { sessionId: 's9', status: 'running' });
  const rev = s.revision;
  assert.strictEqual(codeOf(() => s.put('session', { sessionId: 's9', status: 'bogus' })), 'invalid_object');
  assert.strictEqual(codeOf(() => s.patch('session', 's9', { status: 'done' }, { expectedVersion: 7 })), 'conflict');
  assert.strictEqual(s.revision, rev);
  assert.strictEqual(s.get('session', 's9').version, 1);
  const ok = s.patch('session', 's9', { status: 'done' }, { expectedVersion: 1 });
  assert.strictEqual(ok.version, 2);
  assert.ok(s.revision > rev);
});

test('Store: count/list filter by type and get on missing key is undefined', () => {
  const s = setup();
  s.put('session', { sessionId: 's1', status: 'running' });
  s.put('session', { sessionId: 's2', status: 'done' });
  s.put('device', { id: 'd1' });
  assert.equal(s.count(), 3);
  assert.equal(s.count('session'), 2);
  assert.equal(s.list('device').length, 1);
  assert.equal(s.get('session', 'nope'), undefined);
  assert.equal(s.count('approval'), 0);
});

test('Store: unlinking a missing link returns false and leaves revision unchanged', () => {
  const s = setup();
  const before = s.revision;
  assert.strictEqual(s.unlink('pairedWith', 'nope-a', 'nope-b'), false);
  assert.strictEqual(s.revision, before);
});

test('Store: linksOfObject sees links from both ends and unlink removes them', () => {
  const s = setup();
  s.put('session', { sessionId: 's1', status: 'running' });
  s.put('approval', { id: 'a1', tool: 'shell' });
  s.link('requests', 's1', 'a1');
  assert.strictEqual(s.linksOfObject('session', 's1').length, 1);
  assert.strictEqual(s.linksOfObject('approval', 'a1').length, 1);
  assert.strictEqual(s.unlink('requests', 's1', 'a1'), true);
  assert.strictEqual(s.linksOfObject('session', 's1').length, 0);
  assert.strictEqual(s.allLinks().length, 0);
});

test('patch with stale expectedVersion is rejected and count reflects objects', () => {
  const s = setup();
  s.put('session', { sessionId: 'a', status: 'running' });
  s.patch('session', 'a', { status: 'done' }, { expectedVersion: 1 });
  let threw = false;
  try { s.patch('session', 'a', { status: 'failed' }, { expectedVersion: 1 }); } catch (e) { threw = true; assert.ok(e instanceof OntologyError); }
  assert.ok(threw);
  assert.strictEqual(s.get('session', 'a').properties.status, 'done');
  assert.strictEqual(s.count('session'), 1);
});

test('toJSON/fromJSON round-trips objects and links; bad format rejected', () => {
  const s = setup();
  s.put('session', { sessionId: 's1', status: 'running' });
  s.put('approval', { id: 'a1', tool: 'shell' });
  s.link('requests', 's1', 'a1');
  const r = ObjectStore.fromJSON(JSON.parse(JSON.stringify(s.toJSON())));
  assert.strictEqual(r.count('session'), 1);
  assert.strictEqual(r.get('session', 's1').properties.status, 'running');
  assert.strictEqual(r.allLinks().length, 1);
  assert.strictEqual(codeOf(() => ObjectStore.fromJSON({ format: 'nope' })), 'invalid_snapshot');
});

test('fromJSON re-validates: a tampered snapshot with an invalid enum is rejected', () => {
  const s = setup();
  s.put('session', { sessionId: 's1', status: 'running' });
  const snap = JSON.parse(JSON.stringify(s.toJSON()));
  const obj = snap.objects.find((o) => o.type === 'session');
  assert.ok(obj, 'snapshot has the session object');
  obj.properties.status = 'bogus';
  assert.throws(() => ObjectStore.fromJSON(snap), (e) => e instanceof OntologyError);
});

test('delete: refused while links exist, cascade removes them and reports them', () => {
  const s = setup();
  s.put('session', { sessionId: 's1', status: 'running' });
  s.put('approval', { id: 'a1', tool: 'shell' });
  s.link('requests', 's1', 'a1');
  assert.throws(() => s.delete('approval', 'a1'), (e) => e instanceof OntologyError);
  assert.strictEqual(s.allLinks().length, 1);
  const removed = s.delete('approval', 'a1', { cascade: true });
  assert.strictEqual(removed.length, 1);
  assert.strictEqual(s.get('approval', 'a1'), undefined);
  assert.strictEqual(s.allLinks().length, 0);
});

test('Store: stored objects are isolated from caller input and frozen against mutation', () => {
  const s = setup();
  const input = { sessionId: 's-iso', status: 'running', costUsd: 1 };
  const stored = s.put('session', input);
  input.status = 'failed';
  assert.strictEqual(s.get('session', 's-iso').properties.status, 'running');
  assert.ok(Object.isFrozen(stored));
  assert.ok(Object.isFrozen(stored.properties));
  assert.throws(() => { 'use strict'; stored.properties.status = 'done'; }, TypeError);
  assert.strictEqual(s.get('session', 's-iso').properties.status, 'running');
});

test('failed optimistic-lock write leaves object and revision unchanged', () => {
  const s = setup();
  s.put('session', { sessionId: 's-lock', status: 'running' });
  const rev = s.revision;
  assert.strictEqual(codeOf(() => s.put('session', { sessionId: 's-lock', status: 'done' }, { expectedVersion: 7 })), 'conflict');
  assert.strictEqual(codeOf(() => s.patch('session', 's-lock', { status: 'done' }, { expectedVersion: 0 })), 'conflict');
  assert.strictEqual(s.revision, rev);
  const o = s.get('session', 's-lock');
  assert.strictEqual(o.version, 1);
  assert.strictEqual(o.properties.status, 'running');
});
