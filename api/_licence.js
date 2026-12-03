// Licence ScoreTrack Pro et jeton d'appareil, en base64url, signés avec la même clé (ECDSA P-256) :
//   licence = « ST1.<données>.<signature> », données {v:1, id, iat} : la clé que l'acheteur garde ;
//             elle n'ouvre rien seule, elle sert à activer jusqu'à 3 appareils (api/appareils.js)
//   jeton   = « ST2.<données>.<signature> », données {v:2, lic, dev, iat} : remis à UN appareil (dev),
//             c'est lui qui débloque Pro ; l'app le revérifie auprès du serveur tous les 30 jours
//   signature = ECDSA P-256 / SHA-256 de « STn.<données> », format brut r||s (64 octets). Le préfixe
//   fait partie du texte signé : une licence ne peut pas passer pour un jeton, ni l'inverse.
// L'app vérifie les signatures hors ligne avec la clé publique (src/js/licence.js).
// Fichier préfixé « _ » : utilisé par les fonctions de api/, ce n'est pas une route Vercel.
const crypto = require('node:crypto');

const b64u = (buf) => Buffer.from(buf).toString('base64url');

// Clé privée PEM, ou PEM encodé en base64 (plus simple à coller dans une variable d'environnement)
function privateKey(raw) {
  if (!raw) throw new Error('LICENCE_PRIVATE_KEY absente');
  const pem = raw.includes('-----BEGIN') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  return crypto.createPrivateKey(pem);
}

function sign(prefix, payload, rawKey) {
  const data = b64u(JSON.stringify(payload));
  const sig = crypto.sign('sha256', Buffer.from(prefix + '.' + data), { key: privateKey(rawKey), dsaEncoding: 'ieee-p1363' });
  return prefix + '.' + data + '.' + b64u(sig);
}
const signLicence = (payload, rawKey) => sign('ST1', payload, rawKey);
const signDeviceToken = (payload, rawKey) => sign('ST2', payload, rawKey);

// Clé publique au format de l'app : « x.y » (coordonnées JWK en base64url)
function publicKeyOf(rawKey) {
  const jwk = crypto.createPublicKey(privateKey(rawKey)).export({ format: 'jwk' });
  return jwk.x + '.' + jwk.y;
}

function verify(prefix, value, publicKey) {
  const m = new RegExp('^' + prefix + '\\.([A-Za-z0-9_-]+)\\.([A-Za-z0-9_-]{86})$').exec(String(value || '').trim());
  if (!m) return null;
  try {
    const [x, y] = String(publicKey).split('.');
    const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' });
    const ok = crypto.verify('sha256', Buffer.from(prefix + '.' + m[1]), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[2], 'base64url'));
    return ok ? JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')) : null;
  } catch (e) { return null; }
}
const verifyLicence = (licence, publicKey) => verify('ST1', licence, publicKey);
const verifyDeviceToken = (token, publicKey) => verify('ST2', token, publicKey);

module.exports = { signLicence, signDeviceToken, publicKeyOf, verifyLicence, verifyDeviceToken };
