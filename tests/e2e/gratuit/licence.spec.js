const { test, expect, storage, acceptPrivacyIfAsked } = require('./helpers');
const { signLicence, signDeviceToken } = require('../../../api/_licence.js');

// Licences et jetons signés avec la clé de test de playwright.config.js ; les appels /api/* sont simulés.
// Une licence (ST1) n'ouvre Pro qu'avec un jeton (ST2) remis par /api/appareils pour CET appareil.
const PRIV = process.env.TEST_LICENCE_PRIVKEY;
// Signature ECDSA aléatoire : une même licence est signée une seule fois pour pouvoir la comparer
const signed = {};
const valid = (id = 'gift-e2e') => (signed[id] ||= signLicence({ v: 1, id, iat: 1 }, PRIV));
const token = (dev, { lic = 'gift-e2e', iat = Math.floor(Date.now() / 1000) } = {}) => signDeviceToken({ v: 2, lic, dev, iat }, PRIV);
const P = 'st:main:';
const DEV = 'e2eDeviceIdentifier000';
const DAY = 86400;
const isPro = (page) => page.evaluate(() => IS_PRO);
// Lecture tolérante pendant un rechargement de la page (WebKit : « Execution context was destroyed »)
const safe = (fn) => async () => { try { return await fn(); } catch (e) { return 'rechargement'; } };
const now = () => Math.floor(Date.now() / 1000);
const devices = (n, extra = {}) => ({
  devices: Array.from({ length: n }, (_, i) => ({ ref: String(i).repeat(16), label: ['iPhone · Safari', 'Android · Chrome', 'Windows · Edge'][i % 3], added: now() - 9 * DAY, seen: now() - DAY })),
  max: 3, releasesLeft: 3, releaseAgain: null, ...extra,
});
// /api/appareils simulé : chaque appel est noté ; « reply » reçoit le corps et renvoie [statut, json]
async function api(page, reply) {
  const calls = [];
  await page.route('**/api/appareils', (r) => {
    const body = r.request().postDataJSON();
    calls.push(body);
    const [status, json] = reply(body, calls.length);
    return r.fulfill({ status, json });
  });
  return calls;
}
const activated = (body) => [200, { token: token(body.device), ...devices(1) }];
// Licence et jeton déjà enregistrés avant le chargement (une seule fois par onglet)
async function seedPro(page, { dev = DEV, tok = token(DEV), lic = valid() } = {}) {
  await page.addInitScript(([p, l, d, t]) => {
    if (sessionStorage.getItem('__lic')) return;
    sessionStorage.setItem('__lic', '1');
    localStorage.setItem(p + 'licence', l); localStorage.setItem(p + 'device', d); localStorage.setItem(p + 'licToken', t);
  }, [P, lic, dev, tok]);
}

test.describe('Licence Pro', () => {
  // Sans service worker : une fois la page contrôlée, WebKit ne fait plus passer ses requêtes
  // par page.route (les /api/* simulés partiraient vers le serveur de test)
  test.use({ serviceWorkers: 'block' });

  test('sans licence : version gratuite, aucun appel au serveur', async ({ page }) => {
    const calls = await api(page, () => [500, {}]);
    await page.goto('/');
    expect(await isPro(page)).toBe(false);
    expect((await storage(page))[P + 'licence']).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test('lien offert (#licence=…) : appareil inscrit, jeton mémorisé, adresse nettoyée', async ({ page }) => {
    const lic = valid();
    const calls = await api(page, activated);
    await page.goto('/#licence=' + lic);
    await page.waitForURL((u) => !u.hash);
    await expect.poll(safe(() => isPro(page))).toBe(true);
    const st = await storage(page);
    expect(st[P + 'licence']).toBe(lic);
    expect(st[P + 'device']).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(calls[0]).toEqual({ action: 'activer', licence: lic, device: st[P + 'device'] });
  });

  test('clé collée dans la fenêtre Pro : activée ; clé invalide : message, rien de mémorisé', async ({ page }) => {
    const calls = await api(page, activated);
    await page.goto('/');
    await acceptPrivacyIfAsked(page);
    await page.evaluate(() => _spop());
    await page.locator('#pro-have-key').click();
    // Signature d'une autre clé : refusée sans même appeler le serveur
    const forged = valid().replace(/\.[^.]+$/, '.' + 'A'.repeat(86));
    await page.fill('#licence-input', forged);
    await page.click('#licence-activate');
    await expect(page.locator('#licence-msg')).toHaveText('Cette clé de licence n\'est pas valide.');
    await expect(page.locator('#licence-msg')).toHaveClass(/err/);
    expect((await storage(page))[P + 'licence']).toBeUndefined();
    expect(calls).toEqual([]);
    await page.fill('#licence-input', valid());
    await page.click('#licence-activate');
    await expect.poll(safe(() => isPro(page))).toBe(true);
  });

  test('4e appareil : la liste s\'affiche, une place libérée, puis cet appareil s\'active', async ({ page }) => {
    const calls = await api(page, (body) => {
      if (body.action === 'liberer') return [200, devices(2)];
      // 1er « activer » : plus de place ; après libération : accepté
      return calls.some((c) => c.action === 'liberer') ? activated(body) : [409, { error: 'full', ...devices(3) }];
    });
    await page.goto('/');
    await acceptPrivacyIfAsked(page);
    await page.evaluate(() => _spop());
    await page.locator('#pro-have-key').click();
    await page.fill('#licence-input', valid());
    await page.click('#licence-activate');
    await expect(page.locator('#licence-msg')).toHaveText('Cette licence est déjà active sur 3 appareils. Libérez-en un pour activer celui-ci.');
    await expect(page.locator('#licence-devices li')).toHaveCount(3);
    await expect(page.locator('#licence-devices h4')).toHaveText('Appareils activés : 3/3');
    await expect(page.locator('#licence-devices li').first()).toContainText('iPhone · Safari');
    // La fenêtre ne propose plus l'achat pendant ce choix
    await expect(page.locator('#pro-buy')).toBeHidden();
    // Clé gardée, mais pas encore de version Pro
    expect((await storage(page))[P + 'licence']).toBe(valid());
    expect(await isPro(page)).toBe(false);
    await page.locator('#licence-devices li').first().getByRole('button', { name: 'Libérer : iPhone · Safari' }).click();
    expect(page.dialogs.some((d) => d.startsWith('confirm:') && d.includes('iPhone · Safari'))).toBe(true);
    await expect.poll(safe(() => isPro(page))).toBe(true);
    expect(calls.map((c) => c.action)).toEqual(['activer', 'liberer', 'activer']);
    expect(calls[1].ref).toBe('0'.repeat(16));
  });

  test('libérations épuisées : boutons désactivés et date de la prochaine possible', async ({ page }) => {
    await api(page, () => [409, { error: 'full', ...devices(3, { releasesLeft: 0, releaseAgain: Date.UTC(2031, 0, 15, 12) / 1000 }) }]);
    await page.goto('/');
    await acceptPrivacyIfAsked(page);
    await page.evaluate((lic) => licenceActivate(lic), valid());
    await expect(page.locator('#licence-devices .dev-release').first()).toBeDisabled();
    await expect(page.locator('#licence-devices .dev-left')).toHaveText('Limite atteinte : 3 libérations par période de 30 jours. Prochaine possible le 15/01/2031.');
  });

  test('pas de réseau à l\'activation : message, clé gardée, version gratuite', async ({ page }) => {
    await page.route('**/api/appareils', (r) => r.abort());
    await page.goto('/');
    await acceptPrivacyIfAsked(page);
    await page.evaluate(() => _spop());
    await page.locator('#pro-have-key').click();
    await page.fill('#licence-input', valid());
    await page.click('#licence-activate');
    await expect(page.locator('#licence-msg')).toHaveText('Connexion impossible. Vérifiez votre réseau et réessayez.');
    expect((await storage(page))[P + 'licence']).toBe(valid());
    expect(await isPro(page)).toBe(false);
  });

  test('jeton copié depuis un autre appareil : n\'ouvre rien et il est retiré', async ({ page }) => {
    await api(page, () => [409, { error: 'full', ...devices(3) }]);
    await seedPro(page, { tok: token('unAutreAppareil0000000') });
    await page.goto('/');
    expect(await isPro(page)).toBe(false);
    await expect.poll(safe(async () => (await storage(page))[P + 'licToken'] ?? null)).toBe(null);
  });

  test('licence stockée mais altérée : retirée au chargement', async ({ page }) => {
    await seedPro(page, { lic: valid().slice(0, -4) + 'AAAA' });
    await page.goto('/');
    await expect.poll(safe(async () => (await storage(page))[P + 'licence'] ?? null)).toBe(null);
    await expect.poll(safe(() => isPro(page))).toBe(false);
  });

  test('jeton récent : Pro hors ligne, sans appel au serveur', async ({ page }) => {
    const calls = await api(page, () => [500, {}]);
    await seedPro(page);
    await page.goto('/');
    expect(await isPro(page)).toBe(true);
    await page.waitForTimeout(300);
    expect(calls).toEqual([]);
  });

  test('contrôle des 30 jours : nouveau jeton si l\'appareil est toujours inscrit', async ({ page }) => {
    const old = token(DEV, { iat: now() - 31 * DAY });
    const fresh = token(DEV);
    const calls = await api(page, () => [200, { token: fresh }]);
    await seedPro(page, { tok: old });
    await page.goto('/');
    expect(await isPro(page)).toBe(true);
    await expect.poll(async () => (await storage(page))[P + 'licToken']).toBe(fresh);
    expect(calls).toEqual([{ action: 'verifier', licence: valid(), device: DEV }]);
  });

  test('contrôle des 30 jours sans réseau : l\'app reste complète', async ({ page }) => {
    const old = token(DEV, { iat: now() - 90 * DAY });
    let tried = 0;
    await page.route('**/api/appareils', (r) => { tried++; return r.abort(); });
    await seedPro(page, { tok: old });
    await page.goto('/');
    await expect.poll(() => tried).toBe(1);
    expect(await isPro(page)).toBe(true);
    expect((await storage(page))[P + 'licToken']).toBe(old);
  });

  test('appareil libéré ailleurs : version gratuite au contrôle, parties et clé gardées, réactivation possible', async ({ page }) => {
    const calls = await api(page, (body) => (body.action === 'verifier' ? [410, { error: 'removed' }] : [409, { error: 'full', ...devices(3) }]));
    await seedPro(page, { tok: token(DEV, { iat: now() - 31 * DAY }) });
    await page.goto('/');
    await expect.poll(safe(() => isPro(page))).toBe(false);
    const st = await storage(page);
    expect(st[P + 'licToken']).toBeUndefined();
    expect(st[P + 'licence']).toBe(valid());
    // Pas de nouvelle tentative automatique au rechargement suivant
    expect(calls.map((c) => c.action)).toEqual(['verifier']);
    await expect(page.locator('#licence-status')).toHaveText('Licence enregistrée, mais pas active sur cet appareil.');
    await expect(page.locator('#licence-action')).toHaveText('Activer sur cet appareil');
  });

  test('réglages, version Pro : « Mes appareils » liste les appareils, celui-ci repéré par texte', async ({ page }) => {
    await api(page, () => [200, { ...devices(2), devices: [...devices(1).devices, { ref: 'f'.repeat(16), label: 'Mac · Firefox', added: now(), seen: now(), current: true }] }]);
    await seedPro(page);
    await page.goto('/');
    await expect(page.locator('#licence-status')).toHaveText('✓ ScoreTrack Pro est activé sur cet appareil.');
    await page.locator('#licence-devices-btn').evaluate((b) => b.click());
    await expect(page.locator('#licence-devices li')).toHaveCount(2);
    await expect(page.locator('#licence-devices li.current .dev-name')).toHaveText('● Mac · Firefox (cet appareil)');
    // Fenêtre refermée : elle redevient la fenêtre d'achat
    await page.click('#pro-close');
    await page.evaluate(() => _spop());
    await expect(page.locator('#licence-devices li')).toHaveCount(0);
    await expect(page.locator('#pro-buy')).toBeVisible();
  });

  test('retour de Stripe (?session_id=…) : licence obtenue auprès de /api/licence puis activée', async ({ page }) => {
    const lic = valid('cs_test_abc123456789');
    await page.route('**/api/licence?session_id=cs_test_abc123456789', (r) => r.fulfill({ json: { licence: lic } }));
    await api(page, (body) => [200, { token: token(body.device, { lic: 'cs_test_abc123456789' }), ...devices(1) }]);
    await page.goto('/?session_id=cs_test_abc123456789');
    await page.waitForURL((u) => !u.search);
    await expect.poll(safe(() => isPro(page))).toBe(true);
    expect((await storage(page))[P + 'licence']).toBe(lic);
  });

  test('retour de Stripe sans paiement confirmé : message d\'erreur, version gratuite', async ({ page }) => {
    await page.route('**/api/licence?**', (r) => r.fulfill({ status: 402, json: { error: 'unpaid' } }));
    await page.goto('/?session_id=cs_test_unpaid0000000');
    await expect(page.locator('#licence-msg')).toContainText('Paiement non confirmé');
    expect(await isPro(page)).toBe(false);
    expect(await page.evaluate(() => location.search)).toBe('');
  });

  test('achat : redirige vers Stripe Checkout ; erreur du serveur : message', async ({ page }) => {
    await page.goto('/');
    await acceptPrivacyIfAsked(page);
    await page.route('**/api/checkout', (r) => r.fulfill({ status: 503, json: { error: 'unconfigured' } }));
    await page.evaluate(() => _spop());
    await page.click('#pro-buy');
    await expect(page.locator('#licence-msg')).toContainText('Le paiement n\'est pas disponible');
    await page.unroute('**/api/checkout');
    let body = null;
    await page.route('**/api/checkout', (r) => { body = r.request().postDataJSON(); r.fulfill({ json: { url: 'https://checkout.stripe.com/c/pay/cs_test_x' } }); });
    // La redirection est interceptée (pas de vraie navigation vers stripe.com dans les tests)
    await page.evaluate(() => { _licenceGo = (u) => { window.__goto = u; }; });
    await page.click('#pro-buy');
    await expect.poll(() => page.evaluate(() => window.__goto)).toBe('https://checkout.stripe.com/c/pay/cs_test_x');
    expect(body).toEqual({ lang: 'fr' });
    // Une adresse qui n'est pas Stripe Checkout n'est jamais suivie
    await page.unroute('**/api/checkout');
    await page.route('**/api/checkout', (r) => r.fulfill({ json: { url: 'https://evil.example/pay' } }));
    await page.evaluate(() => { window.__goto = null; });
    await page.click('#pro-buy');
    await expect(page.locator('#licence-msg')).toContainText('Le paiement n\'est pas disponible');
    expect(await page.evaluate(() => window.__goto)).toBe(null);
  });

  test('réglages : état de la licence et bouton d\'achat', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#licence-status')).toHaveText('Version gratuite (1 à 4 joueurs).');
    await expect(page.locator('#licence-action')).toHaveText('Débloquer pour 4,99 €');
    await expect(page.locator('#licence-devices-btn')).toBeHidden();
  });
});
