import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedAppOntology, loadProductConfigs } from '../Packages/InfinitumKit/ontology-seed.ts';
import { lineageId } from '../Packages/InfinitumKit/ontology-lineage.ts';

const appsDir = join(import.meta.dirname, '..', 'Apps');
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 21, 15, 0, tick++));
const admin = { id: 'root', roles: ['admin'] };
const app = { id: 'app', roles: ['app'] };
const agent = { id: 'agent:architect', roles: ['agent'] };
const call = (o, method, path, extra = {}) => o.api.handle({ method, path, ...extra });

test('seed: loads every real Apps/*/Product.json as products, endpoints, issuers and links', () => {
  const configs = loadProductConfigs(appsDir);
  const dirs = readdirSync(appsDir).filter((d) => existsSync(join(appsDir, d, 'Product.json')));
  assert.strictEqual(configs.length, dirs.length);
  assert.ok(configs.length >= 8);
  const o = seedAppOntology({ appsDir, now: clock });
  assert.strictEqual(o.store.count('product'), configs.length);
  const scalvs = o.store.get('product', 'scalvs');
  assert.strictEqual(scalvs.properties.name, 'SCALVS.ai');
  assert.strictEqual(scalvs.properties.analytics, true);
  const ends = o.store.list('endpoint').filter((e) => e.properties.productId === 'scalvs');
  assert.deepStrictEqual(ends.map((e) => e.properties.role).sort(), ['home', 'inApp', 'mirror']);
  assert.ok(o.store.get('issuer', 'id.cumuluscloud.app'));
  const trust = o.store.linksOfType('trustsIssuer').filter((l) => l.source === 'scalvs');
  assert.strictEqual(trust.length, 2);
  // Every product has exactly one home endpoint.
  const homes = o.store.list('endpoint').filter((e) => e.properties.role === 'home');
  assert.strictEqual(homes.length, configs.length);
});

test('seed: governed metrics compute from the real product data', () => {
  const o = seedAppOntology({ appsDir, now: clock });
  const configs = loadProductConfigs(appsDir);
  const v = (id) => o.query.aggregate(id, {}, admin).rows[0].value;
  assert.strictEqual(v('productCount'), configs.length);
  const analytics = configs.filter((c) => c.analytics).length;
  assert.strictEqual(v('analyticsProducts'), analytics);
  const mirrors = configs.reduce((n, c) => n + (c.mirrors?.length ?? 0), 0);
  assert.strictEqual(v('mirrorCount'), mirrors);
  assert.strictEqual(v('analyticsShare'), analytics / configs.length);
  assert.strictEqual(v('mirrorsPerProduct'), mirrors / configs.length);
});

test('seed: sign-in and sign-out actions, policy, links and audit chain', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onto-seed-'));
  const o = seedAppOntology({ appsDir, now: clock, auditPath: join(dir, 'audit.jsonl') });
  const params = { sessionId: 'sess-1', productId: 'scalvs', issuerHost: 'id.cumuluscloud.app', until: '2026-12-22T00:00:00.000Z', displayName: 'Ada' };
  // Agents may not sign anyone in; the app may.
  assert.strictEqual(o.actions.run('signInSession', params, agent, { viaAgent: true }).ok, false);
  const dry = o.actions.run('signInSession', params, app, { dryRun: true });
  assert.ok(dry.ok && dry.dryRun);
  assert.strictEqual(o.store.count('appSession'), 0);
  assert.ok(o.actions.run('signInSession', params, app).ok);
  assert.strictEqual(o.syncSessionLinks(), 2);
  assert.strictEqual(o.syncSessionLinks(), 0);
  assert.strictEqual(o.store.linksOfType('sessionFor').length, 1);
  assert.strictEqual(o.query.aggregate('activeSessions', {}, admin).rows[0].value, 1);
  // PII and secrets are hidden from agents.
  const seen = o.query.get('appSession', 'sess-1', agent);
  assert.strictEqual(seen.properties.displayName, undefined);
  assert.strictEqual(seen.properties.productId, 'scalvs');
  assert.strictEqual(o.query.get('appSession', 'sess-1', app).properties.displayName, 'Ada');
  assert.ok(o.actions.run('signOutSession', { sessionId: 'sess-1' }, app).ok);
  const again = o.actions.run('signOutSession', { sessionId: 'sess-1' }, app);
  assert.strictEqual(again.ok, false, 'precondition: already signed out');
  assert.deepStrictEqual(o.audit.verify(), []);
  assert.ok(readFileSync(join(dir, 'audit.jsonl'), 'utf8').split('\n').filter(Boolean).length >= 4);
  assert.ok(!readFileSync(join(dir, 'audit.jsonl'), 'utf8').includes('Ada'), 'pii redacted in audit');
});

test('seed: agents can only disable analytics, never enable it', () => {
  const o = seedAppOntology({ appsDir, now: clock });
  const off = loadProductConfigs(appsDir).find((c) => !c.analytics);
  const on = loadProductConfigs(appsDir).find((c) => c.analytics);
  assert.ok(off && on);
  const denied = o.actions.run('disableProductAnalytics', { productId: off.id }, agent, { viaAgent: true });
  assert.strictEqual(denied.ok, false, 'precondition: already off');
  assert.strictEqual(o.store.get('product', off.id).properties.analytics, false);
  assert.strictEqual(o.actions.list().some((a) => /enable/i.test(a.id)), false);
  assert.strictEqual(o.actions.run('disableProductAnalytics', { productId: on.id }, app).ok, false, 'app role has no rule');
  assert.ok(o.actions.run('disableProductAnalytics', { productId: on.id }, agent, { viaAgent: true }).ok);
  assert.strictEqual(o.store.get('product', on.id).properties.analytics, false);
});

test('seed: lineage traces Product.json to agents and impact of product.analytics', () => {
  const o = seedAppOntology({ appsDir, now: clock });
  const impact = o.lineage.impact(lineageId.of('source', 'Product.json'));
  const ids = JSON.stringify(impact);
  for (const want of ['object:product', 'consumer:AppModel', 'agent:conductor']) assert.ok(ids.includes(want), want);
  const field = JSON.stringify(o.lineage.impact(lineageId.field('product', 'analytics')));
  assert.ok(field.includes('consumer:ProductAnalytics'));
  assert.ok(field.includes('metric:analyticsProducts'));
});

test('seed: integration through the HTTP/agent surface', () => {
  const o = seedAppOntology({ appsDir, now: clock });
  let res = call(o, 'GET', '/ontology/types', { principal: agent });
  assert.strictEqual(res.status, 200);
  res = call(o, 'GET', '/ontology/objects/product/scalvs', { principal: agent });
  assert.strictEqual(res.status, 200);
  res = call(o, 'GET', '/ontology/objects/product/scalvs/neighbours', { principal: agent });
  assert.strictEqual(res.status, 200);
  assert.ok(JSON.stringify(res.body).includes('id.cumuluscloud.app'));
  res = call(o, 'POST', '/ontology/query/search', { principal: agent, body: { type: 'endpoint', where: [{ property: 'role', op: 'eq', value: 'mirror' }] } });
  assert.strictEqual(res.status, 200);
  res = call(o, 'POST', '/ontology/actions/signInSession/run', { principal: agent, body: { params: { sessionId: 'x', productId: 'scalvs', issuerHost: 'id.cumuluscloud.app', until: '2026-12-22T00:00:00.000Z' } } });
  assert.ok(res.status >= 400, 'agent-uncallable action refused over the agent surface');
  const tools = call(o, 'GET', '/ontology/tools', { principal: agent });
  assert.ok(!JSON.stringify(tools.body).includes('ontology_action_signInSession'));
  assert.ok(JSON.stringify(tools.body).includes('ontology_action_disableProductAnalytics'));
});

test('seed: persistence round-trip of the seeded store', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onto-seed-rt-'));
  const o = seedAppOntology({ appsDir, now: clock });
  o.store.save(join(dir, 'store.json'));
  assert.ok(existsSync(join(dir, 'store.json')));
  assert.ok(JSON.parse(readFileSync(join(dir, 'store.json'), 'utf8')));
});

test('seed: seeding twice with the same clock yields identical object counts per type', () => {
  const a = seedAppOntology({ appsDir, now: () => new Date(Date.UTC(2026, 11, 22, 1, 0, 0)) });
  const b = seedAppOntology({ appsDir, now: () => new Date(Date.UTC(2026, 11, 22, 1, 0, 0)) });
  assert.strictEqual(a.store.count('product'), b.store.count('product'));
  assert.deepStrictEqual(a.store.get('product', 'scalvs'), b.store.get('product', 'scalvs'));
});

test('seed: loadProductConfigs tolerates a missing dir and skips folders without Product.json', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  assert.deepStrictEqual(loadProductConfigs(join(tmpdir(), 'no-such-apps-dir-xyz')), []);
  const dir = mkdtempSync(join(tmpdir(), 'apps-'));
  mkdirSync(join(dir, 'Empty'));
  mkdirSync(join(dir, 'Real'));
  writeFileSync(join(dir, 'Real', 'Product.json'), JSON.stringify({ name: 'X' }));
  const out = loadProductConfigs(dir);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].name, 'X');
});

test('seed: persist throws without dataDir and restored flag reflects dataDir state', () => {
  const fresh = seedAppOntology({ appsDir });
  assert.strictEqual(fresh.restored, false);
  assert.throws(() => fresh.persist());
  const dir = mkdtempSync(join(tmpdir(), 'onto-'));
  const first = seedAppOntology({ appsDir, dataDir: dir });
  assert.strictEqual(first.restored, false);
  first.persist();
  const second = seedAppOntology({ appsDir, dataDir: dir });
  assert.strictEqual(second.restored, true);
  assert.strictEqual(second.store.count('product'), first.store.count('product'));
});

test('seed: defaultRules has unique ids, only admins hold wildcard, and agents never get write actions beyond analytics disable', async () => {
  const { defaultRules } = await import('../Packages/InfinitumKit/ontology-seed.ts');
  const rules = defaultRules();
  const ids = rules.map((r) => r.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  for (const r of rules) {
    if (r.operations.includes('*')) assert.deepStrictEqual(r.roles, ['admin']);
    if (r.roles.includes('agent')) {
      for (const op of r.operations) assert.ok(op === 'read' || op === 'action:disableProductAnalytics', op);
    }
  }
});

test('seed: referential integrity - every endpoint links to a product and every issuer is trusted by one', () => {
  const o = seedAppOntology({ appsDir, now: clock });
  const eo = o.store.linksOfType('endpointOf');
  assert.strictEqual(eo.length, o.store.count('endpoint'));
  for (const l of eo) assert.ok(o.store.get('product', l.target), `dangling endpointOf target ${l.target}`);
  const trusted = new Set(o.store.linksOfType('trustsIssuer').map((l) => l.target));
  for (const i of o.store.list('issuer')) assert.ok(trusted.has(i.properties.host), `untrusted issuer ${i.properties.host}`);
});

test('seed: lineage graph has no dangling edges and every edge endpoint is a node', () => {
  const o = seedAppOntology({ appsDir, now: clock });
  const ids = new Set(o.lineage.listNodes().map((n) => n.id));
  const edges = o.lineage.listEdges();
  assert.ok(edges.length > 0);
  for (const e of edges) {
    assert.ok(ids.has(e.from), `missing from ${e.from}`);
    assert.ok(ids.has(e.to), `missing to ${e.to}`);
  }
});
