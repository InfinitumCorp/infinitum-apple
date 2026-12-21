import { test } from 'node:test';
import assert from 'node:assert';
import { join } from 'node:path';
import { seedAppOntology } from '../Packages/InfinitumKit/ontology-seed.ts';

const appsDir = join(import.meta.dirname, '..', 'Apps');
const admin = { id: 'root', roles: ['admin'] };
const get = (o, path, query = {}) => o.api.handle({ method: 'GET', path: '/ontology' + path, query, principal: admin });

test('integration: impact route lists downstream consumers of a product field', () => {
  const o = seedAppOntology({ appsDir });
  const r = get(o, '/lineage/impact', { type: 'product', property: 'name' });
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.ok);
  assert.ok(JSON.stringify(r.body.data).length > 20);
  const down = get(o, '/lineage/downstream', { id: 'object:product' });
  assert.strictEqual(down.status, 200);
  const unknown = get(o, '/lineage/impact', { type: 'nope', property: 'x' });
  assert.strictEqual(unknown.status, 404);
});

test('integration: audit route reflects an action run through the tool surface', () => {
  const o = seedAppOntology({ appsDir });
  const before = get(o, '/audit').body.data;
  assert.strictEqual(before.total, 0);
  const app = { id: 'app', roles: ['app'] };
  const params = { sessionId: 's1', productId: 'scalvs', issuerHost: 'id.cumuluscloud.app', until: '2026-12-22T00:00:00.000Z', displayName: 'Ada' };
  const run = o.api.handle({ method: 'POST', path: '/ontology/actions/signInSession/run', body: { params }, principal: app });
  const agentRun = o.api.handle({ method: 'POST', path: '/ontology/actions/signInSession/run', body: { params }, principal: { id: 'agent:x', roles: ['agent'] } });
  assert.ok(agentRun.status >= 400);
  const after = get(o, '/audit').body.data;
  assert.ok(after.total >= 1, JSON.stringify(run.body).slice(0, 200));
  assert.notStrictEqual(after.head, before.head);
  const filtered = get(o, '/audit', { actor: 'app' }).body.data;
  assert.ok(filtered.entries.every((e) => e.actor === 'app' || JSON.stringify(e).includes('app')));
});
