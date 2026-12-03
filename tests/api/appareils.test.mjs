// Tests de api/appareils.js (node --test) avec un faux Redis : fetch est remplacé par une table en mémoire
// qui parle comme l'API REST d'Upstash (GET, SET [NX] [PX], DEL).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const require = createRequire(import.meta.url);
const appareils = require('../../api/appareils.js');
const { signLicence, verifyDeviceToken, publicKeyOf } = require('../../api/_licence.js');

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUB = publicKeyOf(PEM);
const ENV = { LICENCE_PRIVATE_KEY: PEM, KV_REST_API_URL: 'https://redis.test', KV_REST_API_TOKEN: 'tok', SCORETRACK_VARIANT: 'pro' };
const LIC = signLicence({ v: 1, id: 'gift-abc', iat: 1 }, PEM);
const dev = () => randomBytes(16).toString('base64url');
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function fakeRedis() {
  const db = new Map();
  const fetch = async (url, opts) => {
    assert.equal(url, 'https://redis.test');
    assert.equal(opts.headers.Authorization, 'Bearer tok');
    const [cmd, key, val, ...rest] = JSON.parse(opts.body);
    let result = null;
    if (cmd === 'GET') result = db.has(key) ? db.get(key) : null;
    else if (cmd === 'SET') { if (rest.includes('NX') && db.has(key)) result = null; else { db.set(key, val); result = 'OK'; } }
    else if (cmd === 'DEL') result = db.delete(key) ? 1 : 0;
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  return { db, fetch };
}

function res() {
  const r = { code: 200, headers: {}, body: undefined };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}
async function call(red, body, { env = ENV, ua = IPHONE, method = 'POST' } = {}) {
  const saved = { ...process.env }, savedFetch = globalThis.fetch;
  Object.assign(process.env, env);
  globalThis.fetch = red.fetch;
  try { const r = res(); await appareils({ method, headers: { 'user-agent': ua }, body }, r); return r; }
  finally { process.env = saved; globalThis.fetch = savedFetch; }
}
const record = (red) => JSON.parse(red.db.get('st:pro:lic:gift-abc'));

test('activer : jeton signé pour cet appareil et cette licence, appareil inscrit avec son type', async () => {
  const red = fakeRedis(), d = dev();
  const r = await call(red, { action: 'activer', licence: LIC, device: d });
  assert.equal(r.code, 200);
  assert.equal(r.headers['Cache-Control'], 'no-store');
  const tok = verifyDeviceToken(r.body.token, PUB);
  assert.equal(tok.v, 2); assert.equal(tok.lic, 'gift-abc'); assert.equal(tok.dev, d);
  assert.deepEqual(r.body.devices.map((x) => [x.label, x.current]), [['iPhone · Safari', true]]);
  assert.equal(r.body.devices[0].ref.length, 16);
  assert.ok(!JSON.stringify(r.body.devices).includes(d), 'l\'identifiant d\'appareil ne sort jamais du serveur');
  // Réactiver le même appareil ne prend pas de deuxième place ; le verrou est rendu
  await call(red, { action: 'activer', licence: LIC, device: d });
  assert.equal(record(red).devices.length, 1);
  assert.equal(red.db.has('st:pro:lic:gift-abc:lock'), false);
});

test('3 appareils au plus : le 4e reçoit la liste, libère une place, puis s\'active', async () => {
  const red = fakeRedis(), ds = [dev(), dev(), dev()], d4 = dev();
  for (const d of ds) assert.equal((await call(red, { action: 'activer', licence: LIC, device: d })).code, 200);
  const full = await call(red, { action: 'activer', licence: LIC, device: d4 });
  assert.equal(full.code, 409);
  assert.equal(full.body.error, 'full');
  assert.equal(full.body.devices.length, 3);
  assert.equal(full.body.token, undefined);
  const lib = await call(red, { action: 'liberer', licence: LIC, device: d4, ref: full.body.devices[0].ref });
  assert.equal(lib.code, 200);
  assert.equal(lib.body.devices.length, 2);
  assert.equal(lib.body.releasesLeft, 2);
  assert.equal((await call(red, { action: 'activer', licence: LIC, device: d4 })).code, 200);
  // L'appareil libéré est refusé au contrôle des 30 jours
  const v = await call(red, { action: 'verifier', licence: LIC, device: ds[0] });
  assert.equal(v.code, 410);
  assert.equal(v.body.error, 'removed');
});

test('verifier : nouveau jeton si l\'appareil est inscrit, sans jamais inscrire un appareil inconnu', async () => {
  const red = fakeRedis(), d = dev();
  assert.equal((await call(red, { action: 'verifier', licence: LIC, device: d })).code, 410);
  assert.equal(red.db.has('st:pro:lic:gift-abc'), false);
  await call(red, { action: 'activer', licence: LIC, device: d });
  const v = await call(red, { action: 'verifier', licence: LIC, device: d });
  assert.equal(v.code, 200);
  assert.equal(verifyDeviceToken(v.body.token, PUB).dev, d);
});

test('3 libérations au plus par période de 30 jours, puis date de la prochaine possible', async () => {
  const red = fakeRedis(), me = dev();
  for (let i = 0; i < 3; i++) {
    const other = dev();
    await call(red, { action: 'activer', licence: LIC, device: other });
    const l = await call(red, { action: 'lister', licence: LIC, device: me });
    assert.equal((await call(red, { action: 'liberer', licence: LIC, device: me, ref: l.body.devices[0].ref })).code, 200);
  }
  await call(red, { action: 'activer', licence: LIC, device: dev() });
  const l = await call(red, { action: 'lister', licence: LIC, device: me });
  assert.equal(l.body.releasesLeft, 0);
  const refused = await call(red, { action: 'liberer', licence: LIC, device: me, ref: l.body.devices[0].ref });
  assert.equal(refused.code, 429);
  assert.equal(refused.body.error, 'limit');
  assert.ok(refused.body.releaseAgain > Date.now() / 1000 + 29 * 86400);
  assert.equal(record(red).devices.length, 1);
  // Des libérations de plus de 30 jours ne comptent plus
  const rec = record(red); rec.releases = rec.releases.map((t) => t - 31 * 86400);
  red.db.set('st:pro:lic:gift-abc', JSON.stringify(rec));
  assert.equal((await call(red, { action: 'liberer', licence: LIC, device: me, ref: l.body.devices[0].ref })).code, 200);
});

test('refus : licence d\'une autre clé, appareil ou référence mal formés, action inconnue, méthode', async () => {
  const red = fakeRedis();
  const { privateKey: other } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const forged = signLicence({ v: 1, id: 'gift-abc', iat: 1 }, other.export({ type: 'pkcs8', format: 'pem' }));
  assert.equal((await call(red, { action: 'activer', licence: forged, device: dev() })).code, 400);
  assert.equal((await call(red, { action: 'activer', licence: LIC, device: 'court' })).code, 400);
  assert.equal((await call(red, { action: 'activer', licence: LIC, device: dev() + '"' })).code, 400);
  assert.equal((await call(red, { action: 'liberer', licence: LIC, device: dev(), ref: 'x' })).code, 400);
  assert.equal((await call(red, { action: 'supprimer', licence: LIC, device: dev() })).code, 400);
  assert.equal((await call(red, { action: 'liberer', licence: LIC, device: dev(), ref: '0123456789abcdef' })).code, 404);
  assert.equal((await call(red, {}, { method: 'GET' })).code, 405);
  assert.equal(red.db.size, 0);
});

test('sans Redis ou sans clé privée : 503 ; Redis en panne : 503, rien d\'accordé', async () => {
  const red = fakeRedis();
  assert.equal((await call(red, { action: 'activer', licence: LIC, device: dev() }, { env: { KV_REST_API_URL: '', KV_REST_API_TOKEN: '' } })).code, 503);
  assert.equal((await call(red, { action: 'activer', licence: LIC, device: dev() }, { env: { LICENCE_PRIVATE_KEY: '' } })).code, 503);
  const down = { fetch: async () => ({ ok: false, status: 500, json: async () => ({ error: 'down' }) }) };
  const r = await call(down, { action: 'activer', licence: LIC, device: dev() });
  assert.equal(r.code, 503);
  assert.equal(r.body.token, undefined);
});

test('données séparées par site : Test n\'entame pas les places du site principal', async () => {
  const red = fakeRedis();
  await call(red, { action: 'activer', licence: LIC, device: dev() }, { env: { ...ENV, SCORETRACK_VARIANT: 'test' } });
  assert.ok(red.db.has('st:test:lic:gift-abc'));
  assert.equal(red.db.has('st:pro:lic:gift-abc'), false);
});

test('type d\'appareil lisible, sans autre détail du navigateur', () => {
  const { deviceLabel } = appareils;
  assert.equal(deviceLabel(IPHONE), 'iPhone · Safari');
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'), 'Android · Chrome');
  assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0'), 'Windows · Edge');
  assert.equal(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Mac · Firefox');
  assert.equal(deviceLabel(''), '');
});
