import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAppOntologyServer, portFromEnv } from '../Packages/InfinitumKit/ontology-server.ts';

const appsDir = join(import.meta.dirname, '..', 'Apps');
const tokens = { 'tok-agent': { id: 'agent:a', roles: ['agent'] }, 'tok-admin': { id: 'root', roles: ['admin'] } };
const get = (url, token) => fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {} });

test('server: requires tokens, rejects missing/invalid bearer, serves with a valid one', async () => {
  await assert.rejects(startAppOntologyServer({ tokens: {}, appsDir }), /bearer token/);
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    assert.strictEqual((await get(`${r.url}/ontology/types`)).status, 401);
    assert.strictEqual((await get(`${r.url}/ontology/types`, 'nope')).status, 401);
    const ok = await get(`${r.url}/ontology/types`, 'tok-admin');
    assert.strictEqual(ok.status, 200);
    assert.strictEqual((await ok.json()).ok, true);
  } finally { await r.close(); }
});

test('server: close persists to dataDir and a restart restores it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'onto-srv-'));
  const a = await startAppOntologyServer({ tokens, appsDir, dataDir });
  assert.strictEqual(a.ontology.restored, false);
  await a.close();
  assert.ok(existsSync(join(dataDir, 'store.json')));
  const b = await startAppOntologyServer({ tokens, appsDir, dataDir });
  try { assert.strictEqual(b.ontology.restored, true); } finally { await b.close(); }
});

test('server: non-Bearer schemes and oversized bodies are rejected', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const basic = await fetch(`${r.url}/ontology/types`, { headers: { authorization: 'Basic tok-admin' } });
    assert.strictEqual(basic.status, 401);
    const big = await fetch(`${r.url}/ontology/query`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-admin', 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(1024 * 1024 + 10) }),
    }).catch(() => null);
    if (big) assert.ok([400, 413].includes(big.status), `status ${big.status}`);
  } finally { await r.close(); }
});

test('server: wrong HTTP method on a route yields 405 and unknown route 404', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const h = { authorization: 'Bearer tok-admin' };
    const del = await fetch(`${r.url}/ontology/types`, { method: 'DELETE', headers: h });
    assert.strictEqual(del.status, 405);
    assert.strictEqual(del.headers.get('allow'), 'GET, HEAD, POST');
    const post = await fetch(`${r.url}/ontology/types`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: '{}' });
    assert.strictEqual(post.status, 405);
    assert.strictEqual((await post.json()).ok, false);
    const nf = await fetch(`${r.url}/ontology/no-such-route`, { headers: h });
    assert.strictEqual(nf.status, 404);
  } finally { await r.close(); }
});

test('server: bearer scheme is case-insensitive, but Basic and multi-token headers are rejected', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const h = (v) => fetch(`${r.url}/ontology/types`, { headers: { authorization: v } });
    assert.strictEqual((await h('bearer tok-admin')).status, 200);
    assert.strictEqual((await h('Basic tok-admin')).status, 401);
    assert.strictEqual((await h('Bearer tok-admin extra')).status, 401);
    assert.strictEqual((await h('Bearer ')).status, 401);
  } finally { await r.close(); }
});

test('server: unknown route returns a non-2xx error envelope for authenticated callers', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const res = await get(`${r.url}/ontology/does-not-exist`, 'tok-admin');
    assert.ok(res.status >= 400 && res.status < 500);
    assert.strictEqual((await res.json()).ok, false);
  } finally { await r.close(); }
});

test('server: malformed JSON body yields a 400 error envelope and the server keeps serving', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const bad = await fetch(`${r.url}/ontology/query`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-admin', 'content-type': 'application/json' },
      body: '{not json',
    });
    assert.strictEqual(bad.status, 400);
    assert.strictEqual((await bad.json()).ok, false);
    assert.strictEqual((await get(`${r.url}/ontology/types`, 'tok-admin')).status, 200);
  } finally { await r.close(); }
});

test('server: success, 401 and 404 responses all carry no-store/nosniff headers and JSON content type', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const responses = [
      await get(`${r.url}/ontology/types`, 'tok-admin'),
      await get(`${r.url}/ontology/types`),
      await get(`${r.url}/ontology/does-not-exist`, 'tok-admin'),
    ];
    assert.deepStrictEqual(responses.map((x) => x.status).map((s) => s >= 400), [false, true, true]);
    for (const res of responses) {
      assert.match(res.headers.get('cache-control') ?? '', /no-store/);
      assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
      assert.match(res.headers.get('content-type') ?? '', /application\/json/);
      await res.arrayBuffer();
    }
  } finally { await r.close(); }
});

test('server: a principal or roles smuggled in the request body never overrides the bearer identity', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const baseline = await fetch(`${r.url}/ontology/query`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-agent', 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'nonexistent-type-xyz' }),
    });
    const spoof = await fetch(`${r.url}/ontology/query`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-agent', 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'nonexistent-type-xyz', principal: { id: 'root', roles: ['admin'] }, roles: ['admin'] }),
    });
    assert.strictEqual(spoof.status, baseline.status);
    assert.deepStrictEqual(await spoof.json(), await baseline.json());
  } finally { await r.close(); }
});

test('server: a body over the 1 MiB cap gets a 413 envelope, a body under it is processed, and the server keeps serving', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const post = (body) => fetch(`${r.url}/ontology/query`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-admin', 'content-type': 'application/json' },
      body,
    });
    let big;
    try { big = await post(JSON.stringify({ pad: 'x'.repeat(1024 * 1024 + 10) })); } catch { big = null; }
    // The server may either answer 413 or drop the socket once the cap is hit; it must never accept.
    if (big) {
      assert.strictEqual(big.status, 413);
      const env = await big.json();
      assert.strictEqual(env.ok, false);
    }
    const small = await post(JSON.stringify({ pad: 'x'.repeat(1000) }));
    assert.notStrictEqual(small.status, 413);
    const after = await get(`${r.url}/ontology/types`, 'tok-admin');
    assert.strictEqual(after.status, 200);
  } finally { await r.close(); }
});

test('server: malformed and non-object JSON bodies yield a 4xx error envelope, server stays up', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const h = { authorization: 'Bearer tok-admin', 'content-type': 'application/json' };
    for (const body of ['{not json', '[1,2,3]', '"str"', '42']) {
      const res = await fetch(`${r.url}/ontology/query`, { method: 'POST', headers: h, body });
      assert.ok(res.status >= 400 && res.status < 500, `body ${body} -> ${res.status}`);
      assert.strictEqual((await res.json()).ok, false);
    }
    assert.strictEqual((await get(`${r.url}/ontology/types`, 'tok-admin')).status, 200);
  } finally { await r.close(); }
});

test('server: PUT/PATCH are 405 error envelopes, HEAD never returns a body, and the server keeps serving', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const h = { authorization: 'Bearer tok-admin' };
    for (const method of ['PUT', 'PATCH']) {
      const res = await fetch(`${r.url}/ontology/types`, { method, headers: { ...h, 'content-type': 'application/json' }, body: '{}' });
      assert.strictEqual(res.status, 405, method);
      assert.strictEqual((await res.json()).ok, false);
    }
    const head = await fetch(`${r.url}/ontology/types`, { method: 'HEAD', headers: h });
    assert.ok(head.status >= 200 && head.status < 600);
    assert.strictEqual((await head.text()).length, 0);
    assert.strictEqual((await get(`${r.url}/ontology/types`, 'tok-admin')).status, 200);
  } finally { await r.close(); }
});

test('server: bearer tokens named after Object.prototype keys never authenticate', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    for (const t of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      assert.strictEqual((await get(`${r.url}/ontology/types`, t)).status, 401, t);
    }
    assert.strictEqual((await get(`${r.url}/ontology/types`, 'tok-admin')).status, 200);
  } finally { await r.close(); }
});

test('server: close() is safe to call twice and the port stops accepting connections', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  assert.strictEqual((await get(`${r.url}/ontology/types`, 'tok-admin')).status, 200);
  await r.close();
  await r.close();
  await assert.rejects(get(`${r.url}/ontology/types`, 'tok-admin'));
});

test('server: an empty or whitespace-only bearer value never authenticates', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    for (const h of ['Bearer ', 'Bearer    ', 'Bearer']) {
      const res = await fetch(`${r.url}/ontology/types`, { headers: { authorization: h } });
      assert.strictEqual(res.status, 401, `header ${JSON.stringify(h)}`);
    }
    assert.strictEqual((await get(`${r.url}/ontology/types`, 'tok-admin')).status, 200);
  } finally { await r.close(); }
});

test('server: binds to loopback by default so it is not exposed on other interfaces', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const addr = r.server.address();
    assert.strictEqual(typeof addr, 'object');
    assert.ok(['127.0.0.1', '::1'].includes(addr.address), `unexpected bind address ${addr.address}`);
    assert.match(r.url, /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+/);
  } finally { await r.close(); }
});

test('server: tokensFromEnv validates the ONTOLOGY_TOKENS config', async () => {
  const { tokensFromEnv } = await import('../Packages/InfinitumKit/ontology-server.ts');
  assert.throws(() => tokensFromEnv(undefined), /required/);
  assert.throws(() => tokensFromEnv('{nope'), /valid JSON/);
  assert.throws(() => tokensFromEnv('[]'), /JSON object/);
  assert.throws(() => tokensFromEnv('{"t":{"id":"","roles":[]}}'), /principal/);
  assert.throws(() => tokensFromEnv('{"t":{"id":"a","roles":"admin"}}'), /principal/);
  assert.throws(() => tokensFromEnv('{" ":{"id":"a","roles":[]}}'), /principal/);
  assert.deepStrictEqual(tokensFromEnv('{"t":{"id":"a","roles":["agent"]}}'), { t: { id: 'a', roles: ['agent'] } });
});

test('server: close resolves promptly with an idle keep-alive connection', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  const ok = await get(`${r.url}/ontology/types`, 'tok-admin');
  await ok.json();
  const t = Date.now();
  await r.close();
  assert.ok(Date.now() - t < 3000);
});

test('server: POST with a non-JSON content-type is rejected with 415', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const bad = await fetch(`${r.url}/ontology/query`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-admin', 'content-type': 'text/plain' },
      body: '{}',
    });
    assert.strictEqual(bad.status, 415);
    assert.strictEqual((await bad.json()).ok, false);
    const good = await fetch(`${r.url}/ontology/query`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-admin', 'content-type': 'application/json; charset=utf-8' },
      body: '{}',
    });
    assert.notStrictEqual(good.status, 415);
  } finally { await r.close(); }
});

test('server: portFromEnv defaults to 8787 and rejects non-numeric or out-of-range ports', () => {
  assert.strictEqual(portFromEnv(undefined), 8787);
  assert.strictEqual(portFromEnv(''), 8787);
  assert.strictEqual(portFromEnv('0'), 0);
  assert.strictEqual(portFromEnv('65535'), 65535);
  for (const bad of ['abc', '-1', '65536', '80.5', '1e3', '99999999']) {
    assert.throws(() => portFromEnv(bad), /ONTOLOGY_PORT/, bad);
  }
});

test('server: malformed percent-encoding gets 400 and oversized request line gets 431, server stays up', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    const bad = await get(`${r.url}/ontology/types/%zz`, 'tok-admin');
    assert.strictEqual(bad.status, 400);
    assert.strictEqual((await bad.json()).error.code, 'invalid_query');
    const huge = await get(`${r.url}/${'a'.repeat(20000)}`, 'tok-admin');
    assert.strictEqual(huge.status, 431);
    assert.strictEqual((await get(`${r.url}/ontology/types`, 'tok-admin')).status, 200);
  } finally { await r.close(); }
});

test('server: non-loopback bind refuses short bearer tokens', async () => {
  await assert.rejects(startAppOntologyServer({ tokens, appsDir, host: '0.0.0.0' }), /at least 24 characters/);
  const long = { ['x'.repeat(24)]: { id: 'a', roles: ['agent'] } };
  const r = await startAppOntologyServer({ tokens: long, appsDir, host: '127.0.0.1' });
  await r.close();
});

test('server: repeated failed auth from one client is throttled with 429, then even valid tokens wait', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir, authThrottle: { maxFailures: 3, windowMs: 60000 } });
  try {
    for (let i = 0; i < 3; i++) assert.strictEqual((await get(`${r.url}/ontology/types`, 'bad')).status, 401);
    assert.strictEqual((await get(`${r.url}/ontology/types`, 'bad')).status, 429);
    assert.strictEqual((await get(`${r.url}/ontology/types`, 'tok-admin')).status, 429);
  } finally { await r.close(); }
});

test('throttleFailedAuth: window expiry releases the client; successes are not counted', async () => {
  const { throttleFailedAuth } = await import('../Packages/InfinitumKit/ontology-server.ts');
  let t = 0; let ok = false;
  const res = throttleFailedAuth(() => { if (!ok) throw new Error('x'); return { id: 'p', roles: [] }; }, { maxFailures: 2, windowMs: 1000, now: () => t });
  const req = { socket: { remoteAddress: '1.2.3.4' } };
  assert.throws(() => res(req), /x/); assert.throws(() => res(req), /x/);
  assert.throws(() => res(req), /too many/);
  t = 1500; ok = true;
  assert.strictEqual(res(req).id, 'p');
  assert.strictEqual(res({ socket: { remoteAddress: '5.6.7.8' } }).id, 'p');
});

test('server: unsupported methods (PUT/DELETE/PATCH) get 405 and never mutate state', async () => {
  const r = await startAppOntologyServer({ tokens, appsDir });
  try {
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      const res = await fetch(`${r.url}/ontology/types`, { method, headers: { authorization: 'Bearer tok-admin' } });
      assert.strictEqual(res.status, 405, method);
      assert.strictEqual((await res.json()).ok, false);
    }
    assert.strictEqual((await get(`${r.url}/ontology/types`, 'tok-admin')).status, 200);
  } finally { await r.close(); }
});
