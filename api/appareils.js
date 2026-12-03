// POST /api/appareils {action, licence, device, ref?} : appareils d'une licence Pro (3 au plus).
//   activer  → { token, devices } ; l'appareil est ajouté s'il reste une place,
//              sinon 409 { error:'full', devices } pour que l'utilisateur en libère une
//   verifier → { token } si l'appareil est toujours inscrit (contrôle des 30 jours), sinon 410 removed
//   lister   → { devices }
//   liberer  → { devices } ; retire l'appareil « ref », 3 libérations au plus par 30 jours (429 limit)
// La licence (ST1) prouve l'achat ; le jeton (ST2) n'est remis qu'à un appareil inscrit.
// Stockage : Redis (api/_redis.js), une entrée par licence « st:<variante>:lic:<id> »
//   { devices: [{ id, label, added, seen }], releases: [dates] } — aucune donnée personnelle :
//   identifiant d'appareil tiré au hasard par l'app, type d'appareil déduit du navigateur, dates.
// Les autres appareils ne sont désignés que par « ref » (empreinte de leur identifiant) : connaître la
// licence ne suffit pas pour obtenir le jeton d'un appareil déjà inscrit.
// Variables Vercel : LICENCE_PRIVATE_KEY, KV_REST_API_URL, KV_REST_API_TOKEN (Upstash).
const crypto = require('node:crypto');
const { signDeviceToken, verifyLicence, publicKeyOf } = require('./_licence.js');
const { redis, redisConfigured } = require('./_redis.js');

const MAX_DEVICES = 3;
const MAX_RELEASES = 3;
const RELEASE_WINDOW = 30 * 24 * 3600; // secondes
const DEVICE_RE = /^[A-Za-z0-9_-]{22}$/; // 16 octets aléatoires en base64url (src/js/licence.js)
const REF_RE = /^[0-9a-f]{16}$/;

const refOf = (id) => crypto.createHash('sha256').update(id).digest('hex').slice(0, 16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Type d'appareil, pour que l'utilisateur reconnaisse ses appareils (« iPhone · Safari ») : rien de plus
function deviceLabel(ua) {
  ua = String(ua || '');
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /CrOS/.test(ua) ? 'ChromeOS' : /Windows/.test(ua) ? 'Windows' : /Macintosh|Mac OS X/.test(ua) ? 'Mac'
    : /Linux/.test(ua) ? 'Linux' : '';
  const nav = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge' : /SamsungBrowser\//.test(ua) ? 'Samsung Internet'
    : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [os, nav].filter(Boolean).join(' · ');
}

// Une seule opération à la fois par licence : sinon deux activations simultanées dépasseraient 3 places
async function withLock(key, fn) {
  for (let i = 0; i < 20; i++) {
    if (await redis('SET', key + ':lock', '1', 'NX', 'PX', '5000')) {
      try { return await fn(); } finally { await redis('DEL', key + ':lock').catch(() => {}); }
    }
    await sleep(150);
  }
  const e = new Error('busy'); e.busy = true; throw e;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'method' }); }
  res.setHeader('Cache-Control', 'no-store');
  const pk = process.env.LICENCE_PRIVATE_KEY;
  if (!pk || !redisConfigured()) return res.status(503).json({ error: 'unconfigured' });

  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const { action } = body;
  const device = String(body.device || '');
  const lic = verifyLicence(body.licence, publicKeyOf(pk));
  if (!lic || lic.v !== 1 || typeof lic.id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(lic.id)) return res.status(400).json({ error: 'licence' });
  if (!DEVICE_RE.test(device)) return res.status(400).json({ error: 'device' });
  if (!['activer', 'verifier', 'lister', 'liberer'].includes(action)) return res.status(400).json({ error: 'action' });
  if (action === 'liberer' && !REF_RE.test(String(body.ref || ''))) return res.status(400).json({ error: 'ref' });

  const variant = /^[a-z]{1,20}$/.test(process.env.SCORETRACK_VARIANT || '') ? process.env.SCORETRACK_VARIANT : 'pro';
  const key = `st:${variant}:lic:${lic.id}`;

  try {
    const out = await withLock(key, async () => {
      const now = Math.floor(Date.now() / 1000);
      const raw = await redis('GET', key);
      const rec = raw ? JSON.parse(raw) : { devices: [], releases: [] };
      rec.releases = (rec.releases || []).filter((t) => t > now - RELEASE_WINDOW);
      const save = () => redis('SET', key, JSON.stringify(rec));
      const view = () => ({
        devices: rec.devices.map((d) => ({ ref: refOf(d.id), label: d.label, added: d.added, seen: d.seen, current: d.id === device })),
        max: MAX_DEVICES,
        releasesLeft: Math.max(0, MAX_RELEASES - rec.releases.length),
        releaseAgain: rec.releases.length >= MAX_RELEASES ? Math.min(...rec.releases) + RELEASE_WINDOW : null,
      });
      const token = () => signDeviceToken({ v: 2, lic: lic.id, dev: device, iat: now }, pk);
      const mine = rec.devices.find((d) => d.id === device);

      if (action === 'lister') return [200, view()];
      if (action === 'verifier') {
        if (!mine) return [410, { error: 'removed' }];
        mine.seen = now; await save();
        return [200, { token: token() }];
      }
      if (action === 'activer') {
        if (mine) { mine.seen = now; }
        else {
          if (rec.devices.length >= MAX_DEVICES) return [409, { error: 'full', ...view() }];
          rec.devices.push({ id: device, label: deviceLabel(req.headers && req.headers['user-agent']), added: now, seen: now });
        }
        await save();
        return [200, { token: token(), ...view() }];
      }
      // liberer
      const target = rec.devices.find((d) => refOf(d.id) === body.ref);
      if (!target) return [404, { error: 'ref', ...view() }];
      if (rec.releases.length >= MAX_RELEASES) return [429, { error: 'limit', ...view() }];
      rec.devices = rec.devices.filter((d) => d !== target);
      rec.releases.push(now);
      await save();
      return [200, view()];
    });
    return res.status(out[0]).json(out[1]);
  } catch (e) {
    return res.status(503).json({ error: e.busy ? 'busy' : 'storage' });
  }
};
module.exports.deviceLabel = deviceLabel;
module.exports.refOf = refOf;
