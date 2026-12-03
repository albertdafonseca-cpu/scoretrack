// Accès minimal à Redis par l'API REST d'Upstash (intégration « Upstash for Redis » de Vercel).
// Variables posées par l'intégration : KV_REST_API_URL et KV_REST_API_TOKEN, ou leurs équivalents
// UPSTASH_REDIS_REST_URL et UPSTASH_REDIS_REST_TOKEN. Pas de dépendance : un POST par commande.
function config() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/+$/, ''), token } : null;
}

async function redis(...command) {
  const c = config();
  if (!c) throw new Error('redis: non configuré');
  const r = await fetch(c.url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(command.map(String)),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('redis: ' + (j.error || r.status));
  return j.result;
}

module.exports = { redis, redisConfigured: () => !!config() };
