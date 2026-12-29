import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedAppOntology, loadProductConfigs } from '../Packages/InfinitumKit/ontology-seed.ts';

const appsDir = join(import.meta.dirname, '..', 'Apps');
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 21, 16, 0, tick++));
const app = { id: 'app', roles: ['app'] };
const admin = { id: 'root', roles: ['admin'] };
const agent = { id: 'agent:architect', roles: ['agent'] };
const dir = () => mkdtempSync(join(tmpdir(), 'onto-persist-'));
const signIn = { sessionId: 'sess-1', productId: 'scalvs', issuerHost: 'id.cumuluscloud.app', until: '2026-12-22T00:00:00.000Z', displayName: 'Ada' };

test('persist: a second boot restores store, lineage and audit instead of re-seeding', () => {
  const dataDir = dir();
  const a = seedAppOntology({ appsDir, dataDir, now: clock });
  assert.strictEqual(a.restored, false);
  assert.ok(a.actions.run('signInSession', signIn, app).ok);
  a.syncSessionLinks();
  a.persist();
  for (const f of ['store.json', 'lineage.json', 'audit.jsonl']) assert.ok(existsSync(join(dataDir, f)), f);

  const b = seedAppOntology({ appsDir, dataDir, now: clock });
  assert.strictEqual(b.restored, true);
  assert.strictEqual(b.store.count('product'), loadProductConfigs(appsDir).length);
  assert.strictEqual(b.store.get('appSession', 'sess-1').properties.displayName, 'Ada');
  assert.strictEqual(b.store.linksOfType('sessionFor').length, 1);
  assert.deepStrictEqual(b.lineage.toJSON().nodes.map((n) => n.id), a.lineage.toJSON().nodes.map((n) => n.id));
  assert.strictEqual(b.audit.length, a.audit.length);
  assert.deepStrictEqual(b.audit.verify(), []);
  // Restored ontology is fully wired: actions append to the same hash chain, policy and API work.
  assert.ok(b.actions.run('signOutSession', { sessionId: 'sess-1' }, app).ok);
  assert.strictEqual(b.store.get('appSession', 'sess-1').properties.status, 'signedOut');
  assert.ok(b.audit.length > a.audit.length);
  assert.deepStrictEqual(b.audit.verify(), []);
  assert.strictEqual(b.query.aggregate('activeSessions', {}, admin).rows[0].value, 0);
  assert.strictEqual(b.actions.run('signInSession', { ...signIn, sessionId: 's2' }, agent, { viaAgent: true }).ok, false);
  const res = b.api.handle({ method: 'GET', path: '/ontology/schema', principal: admin });
  assert.strictEqual(res.status, 200);
});

test('persist: nothing is written until persist(); no dataDir means persist() throws', () => {
  assert.throws(() => seedAppOntology({ appsDir, now: clock }).persist(), /dataDir/);
  const dataDir = dir();
  const a = seedAppOntology({ appsDir, dataDir, now: clock });
  assert.ok(a.actions.run('signInSession', signIn, app).ok);
  assert.strictEqual(existsSync(join(dataDir, 'store.json')), false);
  assert.strictEqual(seedAppOntology({ appsDir, dataDir, now: clock }).restored, false);
});

test('persist: a corrupt store or tampered audit log is refused on boot', () => {
  const dataDir = dir();
  const a = seedAppOntology({ appsDir, dataDir, now: clock });
  assert.ok(a.actions.run('signInSession', signIn, app).ok);
  a.persist();
  const auditFile = join(dataDir, 'audit.jsonl');
  const good = readFileSync(auditFile, 'utf8');
  writeFileSync(auditFile, good.replace('sess-1', 'sess-X'));
  assert.throws(() => seedAppOntology({ appsDir, dataDir, now: clock }), (e) => e.code === 'audit_corrupt');
  writeFileSync(auditFile, good);
  writeFileSync(join(dataDir, 'store.json'), '{not json');
  assert.throws(() => seedAppOntology({ appsDir, dataDir, now: clock }), (e) => e.code === 'invalid_snapshot');
});

test('persist: a corrupt lineage.json is refused on boot rather than silently re-seeded', () => {
  const dataDir = dir();
  const a = seedAppOntology({ appsDir, dataDir, now: clock });
  a.persist();
  writeFileSync(join(dataDir, 'lineage.json'), '{not json');
  assert.throws(() => seedAppOntology({ appsDir, dataDir, now: clock }));
});
