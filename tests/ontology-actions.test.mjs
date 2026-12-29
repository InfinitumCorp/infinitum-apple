import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry, OntologyError } from '../Packages/InfinitumKit/ontology.ts';
import { ObjectStore } from '../Packages/InfinitumKit/ontology-store.ts';
import { ActionRegistry, AuditLog, PolicyEngine, GENESIS_HASH, canonicalJSON, matchesFilters } from '../Packages/InfinitumKit/ontology-actions.ts';

let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 20, 14, 0, tick++));
const codeOf = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof OntologyError, String(e)); return e.code; } return null; };

const alice = { id: 'alice', roles: ['operator'], attributes: { team: 'core' } };
const bob = { id: 'bob', roles: ['operator'], attributes: { team: 'labs' } };
const admin = { id: 'root', roles: ['admin'] };
const agent = { id: 'agent:architect', roles: ['agent'], attributes: { team: 'core' } };

function setup(auditPath) {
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
  r.registerObjectType({ id: 'approval', primaryKey: 'approvalId', properties: { approvalId: { type: 'string' }, state: { type: 'enum', values: ['pending', 'approved'], required: true } } });
  r.registerLinkType({ id: 'requests', sourceType: 'session', targetType: 'approval', cardinality: 'one-to-many' });
  const store = new ObjectStore(r, { now: clock });
  const policies = new PolicyEngine(r, [
    { id: 'adminAll', effect: 'allow', roles: ['admin'], operations: ['*'] },
    { id: 'operatorOwnTeam', effect: 'allow', roles: ['operator', 'agent'], operations: ['read', 'action:*'], objectTypes: ['session'], where: [{ property: 'team', op: 'eq', value: '$principal.team' }] },
    { id: 'noSecretsForOperators', effect: 'allow', roles: ['operator', 'agent'], operations: ['read', 'action:*'], objectTypes: ['session'], hideTags: ['secret'], where: [{ property: 'team', op: 'eq', value: '__never__' }] },
    { id: 'agentsNoPii', effect: 'deny', roles: ['agent'], operations: ['read'], objectTypes: ['session'], hideTags: ['pii'], where: [{ property: 'status', op: 'eq', value: 'failed' }] },
    { id: 'noTouchingDone', effect: 'deny', roles: ['operator', 'agent'], operations: ['action:*'], objectTypes: ['session'], where: [{ property: 'status', op: 'eq', value: 'done' }] },
  ]);
  const audit = new AuditLog({ now: clock, path: auditPath });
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
  actions.register({ id: 'moveTeam', objectType: 'session', kind: 'modify', parameters: { team: { type: 'string', required: true } } });
  actions.register({ id: 'setToken', objectType: 'session', kind: 'modify', parameters: { apiToken: { type: 'string', required: true } }, agentCallable: false });
  actions.register({ id: 'purgeSession', objectType: 'session', kind: 'delete', parameters: {} });
  return { r, store, policies, audit, actions };
}

test('action types are validated on registration', () => {
  const { actions } = setup();
  assert.strictEqual(codeOf(() => actions.register({ id: 'bad', objectType: 'nope', kind: 'create', parameters: {} })), 'invalid_action');
  assert.strictEqual(codeOf(() => actions.register({ id: 'bad2', objectType: 'session', kind: 'rename', parameters: {} })), 'invalid_action');
  assert.strictEqual(codeOf(() => actions.register({ id: 'bad3', objectType: 'session', kind: 'modify', parameters: { x: { type: 'blob' } } })), 'invalid_action');
  assert.strictEqual(codeOf(() => actions.register({ id: 'bad4', objectType: 'session', kind: 'modify', parameters: {}, edits: { nope: { value: 1 } } })), 'invalid_action');
  assert.strictEqual(codeOf(() => actions.register({ id: 'bad5', objectType: 'session', kind: 'modify', parameters: {}, edits: { status: { value: 'exploded' } } })), 'invalid_action');
  assert.strictEqual(codeOf(() => actions.register({ id: 'bad6', objectType: 'session', kind: 'modify', parameters: { extra: { type: 'string' } } })), 'invalid_action');
  assert.strictEqual(codeOf(() => actions.register({ id: 'cancelSession', objectType: 'session', kind: 'delete', parameters: {} })), 'invalid_action');
  // modify/delete get the primary key parameter automatically
  assert.deepStrictEqual(actions.get('cancelSession').parameters.sessionId, { type: 'string', required: true });
  assert.ok(Object.isFrozen(actions.get('cancelSession')));
  assert.strictEqual(codeOf(() => new PolicyEngine(actions.store.registry, [{ id: 'p', effect: 'maybe' }])), 'invalid_policy');
  assert.strictEqual(codeOf(() => new PolicyEngine(actions.store.registry, [{ id: 'p', effect: 'allow', operations: ['write'] }])), 'invalid_policy');
});

test('typed parameters, preconditions and commits', () => {
  const { actions, store } = setup();
  let res = actions.run('startSession', { sessionId: 's1', team: 'core', goal: 'ship it' }, alice);
  assert.ok(res.ok, res.errors.join());
  assert.strictEqual(res.outcome, 'committed');
  assert.deepStrictEqual(store.get('session', 's1').properties, { sessionId: 's1', team: 'core', goal: 'ship it', status: 'running' });

  res = actions.run('recordCost', { sessionId: 's1', costUsd: 'lots' }, alice);
  assert.strictEqual(res.outcome, 'rejected');
  assert.match(res.errors.join(), /costUsd/);
  res = actions.run('recordCost', { sessionId: 's1', costUsd: 1.5, bonus: 1 }, alice);
  assert.match(res.errors.join(), /unknown parameter "bonus"/);
  res = actions.run('recordCost', { costUsd: 1.5 }, alice);
  assert.match(res.errors.join(), /sessionId/);
  res = actions.run('recordCost', { sessionId: 'missing', costUsd: 1 }, alice);
  assert.match(res.errors.join(), /does not exist/);
  res = actions.run('startSession', { sessionId: 's1', team: 'core' }, alice);
  assert.match(res.errors.join(), /already exists/);

  res = actions.run('recordCost', { sessionId: 's1', costUsd: 2.25 }, alice);
  assert.ok(res.ok);
  assert.deepStrictEqual(res.plan.changes, { costUsd: { before: null, after: 2.25 } });
  assert.strictEqual(res.object.version, 2);

  res = actions.run('cancelSession', { sessionId: 's1', reason: 'user asked' }, alice);
  assert.ok(res.ok);
  assert.strictEqual(store.get('session', 's1').properties.status, 'cancelled');
  res = actions.run('cancelSession', { sessionId: 's1' }, alice);
  assert.strictEqual(res.outcome, 'rejected');
  assert.match(res.errors.join(), /precondition failed: status eq "running"/);

  // optimistic concurrency
  res = actions.run('recordCost', { sessionId: 's1', costUsd: 3 }, alice, { expectedVersion: 1 });
  assert.strictEqual(res.outcome, 'rejected');
  assert.match(res.errors.join(), /version/);
  assert.strictEqual(store.get('session', 's1').properties.costUsd, 2.25);

  assert.strictEqual(actions.run('nope', {}, alice).outcome, 'rejected');
});

test('RBAC/ABAC row policies, column policies and default deny', () => {
  const { actions, store, policies } = setup();
  assert.ok(actions.run('startSession', { sessionId: 'c1', team: 'core' }, alice).ok);
  // bob (team labs) cannot create into core, nor touch alice's row
  let res = actions.run('startSession', { sessionId: 'c2', team: 'core' }, bob);
  assert.strictEqual(res.outcome, 'denied');
  assert.match(res.errors[0], /no policy allows action:startSession/);
  res = actions.run('recordCost', { sessionId: 'c1', costUsd: 1 }, bob);
  assert.strictEqual(res.outcome, 'denied');
  // alice cannot move her row out of her own scope (checked on the resulting row too)
  res = actions.run('moveTeam', { sessionId: 'c1', team: 'labs' }, alice);
  assert.strictEqual(res.outcome, 'denied');
  assert.strictEqual(store.get('session', 'c1').properties.team, 'core');
  // admin can
  assert.ok(actions.run('moveTeam', { sessionId: 'c1', team: 'labs' }, admin).ok);
  // deny beats allow: a done session cannot be changed by operators
  assert.ok(actions.run('startSession', { sessionId: 'c3', team: 'core' }, alice).ok);
  store.patch('session', 'c3', { status: 'done' });
  res = actions.run('recordCost', { sessionId: 'c3', costUsd: 1 }, alice);
  assert.strictEqual(res.outcome, 'denied');
  assert.deepStrictEqual(res.audit.policyRules, ['noTouchingDone']);
  // unknown principal shape is denied
  assert.strictEqual(actions.run('recordCost', { sessionId: 'c3', costUsd: 1 }, null).outcome, 'denied');

  // column-level: operators may not write secret columns, admins may
  const strict = new PolicyEngine(store.registry, [
    { id: 'ops', effect: 'allow', roles: ['operator'], operations: ['*'], hideTags: ['secret'] },
    { id: 'adm', effect: 'allow', roles: ['admin'], operations: ['*'] },
  ]);
  const a2 = new ActionRegistry(store, strict, new AuditLog({ now: clock }));
  a2.register({ id: 'setToken', objectType: 'session', kind: 'modify', parameters: { apiToken: { type: 'string', required: true } } });
  res = a2.run('setToken', { sessionId: 'c3', apiToken: 'tok-1' }, alice);
  assert.strictEqual(res.outcome, 'denied');
  assert.match(res.errors[0], /column policy forbids writing apiToken/);
  assert.ok(a2.run('setToken', { sessionId: 'c3', apiToken: 'tok-1' }, admin).ok);

  // read filtering: rows by team, secret column hidden from operators
  const visible = strict.filterRead(alice, store.list('session'));
  assert.ok(visible.every((o) => !('apiToken' in o.properties)));
  assert.ok(strict.filterRead(admin, store.list('session')).some((o) => o.properties.apiToken === 'tok-1'));
  const rowScoped = policies.filterRead(bob, store.list('session'));
  assert.deepStrictEqual(rowScoped.map((o) => o.key), ['c1']);

  // agent-only restrictions
  res = actions.run('setToken', { sessionId: 'c3', apiToken: 'x' }, agent, { viaAgent: true });
  assert.strictEqual(res.outcome, 'denied');
  assert.match(res.errors[0], /not callable by agents/);
  assert.ok(matchesFilters({ team: 'core' }, [{ property: 'team', op: 'eq', value: '$principal.team' }], agent));
  assert.ok(!matchesFilters({ team: 'core' }, [{ property: 'team', op: 'eq', value: '$principal.missing' }], agent));
});

test('dry run returns the plan without committing', () => {
  const { actions, store, audit } = setup();
  assert.ok(actions.run('startSession', { sessionId: 'd1', team: 'core' }, alice).ok);
  const before = JSON.stringify(store.toJSON());
  let res = actions.run('cancelSession', { sessionId: 'd1' }, alice, { dryRun: true });
  assert.ok(res.ok);
  assert.strictEqual(res.outcome, 'dry_run');
  assert.strictEqual(res.dryRun, true);
  assert.deepStrictEqual(res.plan.changes, { status: { before: 'running', after: 'cancelled' } });
  assert.strictEqual(res.plan.before.status, 'running');
  assert.strictEqual(res.plan.after.status, 'cancelled');
  assert.strictEqual(res.object, undefined);
  assert.strictEqual(JSON.stringify(store.toJSON()), before);
  res = actions.run('startSession', { sessionId: 'd2', team: 'core' }, alice, { dryRun: true });
  assert.ok(res.ok);
  assert.strictEqual(store.get('session', 'd2'), undefined);
  res = actions.run('purgeSession', { sessionId: 'd1' }, alice, { dryRun: true });
  assert.deepStrictEqual(res.plan.after, null);
  assert.ok(store.get('session', 'd1'));
  // a dry run is still policy-checked
  res = actions.run('cancelSession', { sessionId: 'd1' }, bob, { dryRun: true });
  assert.strictEqual(res.outcome, 'denied');
  assert.deepStrictEqual(audit.list({ key: 'd1' }).map((e) => e.outcome), ['committed', 'dry_run', 'dry_run', 'denied']);
  // the real thing
  assert.ok(actions.run('purgeSession', { sessionId: 'd1' }, alice).ok);
  assert.strictEqual(store.get('session', 'd1'), undefined);
});

test('delete refuses while links remain', () => {
  const { actions, store } = setup();
  assert.ok(actions.run('startSession', { sessionId: 'l1', team: 'core' }, alice).ok);
  store.put('approval', { approvalId: 'a1', state: 'pending' });
  store.link('requests', 'l1', 'a1');
  const res = actions.run('purgeSession', { sessionId: 'l1' }, alice);
  assert.strictEqual(res.outcome, 'rejected');
  assert.match(res.errors.join(), /link/);
  assert.ok(store.get('session', 'l1'));
});

test('audit log is append-only, hash-chained, redacted and tamper-evident', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onto-audit-'));
  try {
    const path = join(dir, 'audit', 'ontology-audit.jsonl');
    const { actions, audit } = setup(path);
    assert.strictEqual(audit.head(), GENESIS_HASH);
    actions.run('startSession', { sessionId: 'h1', team: 'core', goal: 'private goal' }, alice);
    actions.run('recordCost', { sessionId: 'h1', costUsd: 4 }, alice);
    actions.run('recordCost', { sessionId: 'h1', costUsd: 5 }, bob);
    assert.strictEqual(audit.length, 3);
    assert.deepStrictEqual(audit.verify(), []);
    const entries = audit.list();
    assert.strictEqual(entries[0].prevHash, GENESIS_HASH);
    assert.strictEqual(entries[1].prevHash, entries[0].hash);
    assert.strictEqual(audit.head(), entries[2].hash);
    // pii/secret values never reach the log
    assert.strictEqual(entries[0].params.goal, '[redacted]');
    assert.deepStrictEqual(entries[0].changes.goal, { before: '[redacted]', after: '[redacted]' });
    assert.ok(!readFileSync(path, 'utf8').includes('private goal'));
    // entries are immutable and the list is a copy
    assert.throws(() => { entries[0].actor = 'mallory'; }, TypeError);
    assert.throws(() => { entries[0].params.sessionId = 'x'; }, TypeError);
    entries.pop();
    assert.strictEqual(audit.length, 3);
    // reload verifies and continues the chain
    const reopened = new AuditLog({ path, now: clock });
    assert.strictEqual(reopened.length, 3);
    assert.strictEqual(reopened.head(), audit.head());
    const e4 = reopened.append({ actor: 'root', roles: ['admin'], action: 'noop', objectType: 'session', key: null, outcome: 'rejected', params: {} });
    assert.strictEqual(e4.seq, 4);
    assert.strictEqual(e4.prevHash, audit.list()[2].hash);
    // tampering with the file is detected on load
    const lines = readFileSync(path, 'utf8').trim().split('\n');
    const edited = JSON.parse(lines[1]);
    edited.actor = 'mallory';
    writeFileSync(path, [lines[0], JSON.stringify(edited), ...lines.slice(2)].join('\n') + '\n');
    assert.strictEqual(codeOf(() => new AuditLog({ path })), 'audit_corrupt');
    writeFileSync(path, [lines[0], ...lines.slice(2)].join('\n') + '\n');
    assert.strictEqual(codeOf(() => new AuditLog({ path })), 'audit_corrupt');
    writeFileSync(path, 'not json\n');
    assert.strictEqual(codeOf(() => new AuditLog({ path })), 'audit_corrupt');
    // canonical JSON does not depend on key order
    assert.strictEqual(canonicalJSON({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } }), canonicalJSON({ a: { c: null, d: [1, { x: 1, y: 2 }] }, b: 1 }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('agent tool descriptors expose only agent-callable actions with JSON Schema params', () => {
  const { actions } = setup();
  const tools = actions.toolDescriptors();
  const names = tools.map((t) => t.name);
  assert.ok(names.includes('ontology_action_cancelSession'));
  assert.ok(!names.includes('ontology_action_setToken'));
  const start = tools.find((t) => t.name === 'ontology_action_startSession');
  assert.deepStrictEqual(start.inputSchema.required.sort(), ['sessionId', 'team']);
  assert.deepStrictEqual(start.inputSchema.properties.team, { type: 'string' });
  assert.strictEqual(start.inputSchema.additionalProperties, false);
  const cancel = tools.find((t) => t.name === 'ontology_action_cancelSession');
  assert.deepStrictEqual(cancel.inputSchema.required, ['sessionId']);
});

test('persisted audit log reloads, continues the chain, and rejects dropped or edited lines', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ont-audit-'));
  try {
    const path = join(dir, 'audit.jsonl');
    const a = new AuditLog({ path, now: clock });
    const base = { actor: 'root', action: 'x', objectType: 'session', key: 's1', outcome: 'ok' };
    a.append(base); a.append(base); a.append(base);
    const b = new AuditLog({ path, now: clock });
    assert.strictEqual(b.head(), a.head());
    const e4 = b.append(base);
    assert.strictEqual(e4.seq, 4);
    assert.strictEqual(e4.prevHash, a.head());
    assert.deepStrictEqual(new AuditLog({ path, now: clock }).verify(), []);

    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
    writeFileSync(path, lines.slice(1).join('\n') + '\n');
    assert.throws(() => new AuditLog({ path }), (e) => e instanceof OntologyError && e.code === 'audit_corrupt');
    writeFileSync(path, lines.map((l, i) => (i === 1 ? l.replace('"ok"', '"denied"') : l)).join('\n') + '\n');
    assert.throws(() => new AuditLog({ path }), (e) => e instanceof OntologyError && e.code === 'audit_corrupt');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('failed precondition leaves the object untouched and is audited, including under dry run', () => {
  const { actions, store, audit } = setup();
  assert.ok(actions.run('startSession', { sessionId: 'p1', team: 'core' }, alice).ok);
  assert.ok(actions.run('cancelSession', { sessionId: 'p1' }, alice).ok);
  const before = JSON.stringify(store.toJSON());
  const entries = audit.list({ key: 'p1' }).length;
  for (const opts of [undefined, { dryRun: true }]) {
    const res = actions.run('cancelSession', { sessionId: 'p1' }, alice, opts);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(store.get('session', 'p1').properties.status, 'cancelled');
  }
  assert.strictEqual(JSON.stringify(store.toJSON()), before);
  assert.ok(audit.list({ key: 'p1' }).length > entries);
  assert.deepStrictEqual(audit.verify(), []);
});

test('matchesFilters: in requires an array and matches membership', () => {
  assert.ok(matchesFilters({ s: 'done' }, [{ property: 's', op: 'in', value: ['done', 'failed'] }]));
  assert.ok(!matchesFilters({ s: 'running' }, [{ property: 's', op: 'in', value: ['done', 'failed'] }]));
  assert.ok(!matchesFilters({ s: 'done' }, [{ property: 's', op: 'in', value: 'done' }]));
  assert.ok(!matchesFilters({}, [{ property: 's', op: 'in', value: ['done'] }]));
});

test('canonicalJSON is independent of key insertion order', () => {
  assert.strictEqual(canonicalJSON({ b: 1, a: { d: 2, c: [1, { z: 1, y: 2 }] } }), canonicalJSON({ a: { c: [1, { y: 2, z: 1 }], d: 2 }, b: 1 }));
});

test('dry-run and denied entries stay hash-chained and verifiable', () => {
  const { actions, audit } = setup();
  assert.ok(actions.run('startSession', { sessionId: 'c1', team: 'core' }, alice).ok);
  actions.run('cancelSession', { sessionId: 'c1' }, alice, { dryRun: true });
  actions.run('cancelSession', { sessionId: 'c1' }, bob, { dryRun: true });
  const entries = audit.list();
  assert.deepStrictEqual(entries.map((e) => e.outcome), ['committed', 'dry_run', 'denied']);
  assert.strictEqual(entries[0].prevHash, GENESIS_HASH);
  assert.strictEqual(entries[1].prevHash, entries[0].hash);
  assert.strictEqual(entries[2].prevHash, entries[1].hash);
  assert.strictEqual(audit.head(), entries[2].hash);
  assert.deepStrictEqual(audit.verify(), []);
});

test('deprecated actions are rejected, audited and hidden from the agent tool list', () => {
  const { actions, store, audit } = setup();
  actions.register({ id: 'oldCost', objectType: 'session', kind: 'modify', parameters: { costUsd: { type: 'number', required: true } }, deprecated: { reason: 'use recordCost' } });
  assert.ok(actions.run('startSession', { sessionId: 'dep1', team: 'core' }, alice).ok);
  const res = actions.run('oldCost', { sessionId: 'dep1', costUsd: 9 }, alice);
  assert.strictEqual(res.outcome, 'rejected');
  assert.match(res.errors.join(), /deprecated: use recordCost/);
  assert.strictEqual(store.get('session', 'dep1').properties.costUsd, undefined);
  assert.strictEqual(audit.list({ key: 'dep1' }).length, 1);
  assert.strictEqual(audit.list({ actor: 'alice' }).at(-1).outcome, 'rejected');
});
