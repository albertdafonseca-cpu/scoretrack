# Licence ScoreTrack Pro (paiement Stripe, 3 appareils)

Achat unique à **4,99 €**. Sans licence, scoretrack.newgames.app est la version gratuite (1 à 4 joueurs,
fonctions Pro verrouillées) ; avec une licence, tout est débloqué, sur le même site, sans perdre ses parties.
**Une licence s'active sur 3 appareils au plus** et ne se partage pas (décisions du 03/12/2026, ci-dessous).

## Fonctionnement

Deux pièces signées avec la même clé (ECDSA P-256, `api/_licence.js`), vérifiées hors ligne par l'app avec la
clé publique (`LICENCE_PUBKEY` de `variants/pro.json` et `variants/test.json`) :

- **Licence** `ST1.<données>.<signature>`, données `{v:1, id, iat}` (`id` = session Stripe `cs_…` ou
  `gift-…` pour une licence offerte). C'est la clé que l'acheteur garde (« Copier ma clé de licence »).
  **Seule, elle n'ouvre rien** : elle sert à activer des appareils.
- **Jeton d'appareil** `ST2.<données>.<signature>`, données `{v:2, lic, dev, iat}`, remis par
  `POST /api/appareils` à **un** appareil (`dev` = identifiant tiré au hasard par l'app, 16 octets, gardé dans
  `st:<APP_ID>:device`). C'est lui qui débloque Pro (`IS_PRO = licenceActive()`). Copié sur un autre appareil,
  il ne correspond pas à son identifiant et n'ouvre rien.

Parcours :

- **Achat** : « Débloquer pour 4,99 € » → `POST /api/checkout` → Stripe Checkout → retour sur
  `/?session_id=cs_…` → `GET /api/licence` vérifie auprès de Stripe que la session est payée pour le bon prix
  et renvoie la licence → l'app active cet appareil (`/api/appareils`, action `activer`) → rechargement en Pro.
- **Autre appareil** : fenêtre Pro → « J'ai déjà une clé de licence », ou lien `#licence=…`.
- **Plus de place (4e appareil)** : l'app affiche les 3 appareils (type, ex. « iPhone · Safari », date
  d'activation, dernière vérification) avec un bouton **Libérer** ; la place libérée, cet appareil s'active.
  Réglages → **Mes appareils** : même liste, à tout moment.
- **Contrôle des 30 jours** : quand le jeton a plus de 30 jours, l'app en redemande un (action `verifier`).
  Appareil toujours inscrit → nouveau jeton ; appareil libéré → version gratuite (parties conservées, clé
  gardée, « Activer sur cet appareil » dans les réglages). **Sans réseau ou serveur injoignable : l'app reste
  complète** et réessaie au prochain lancement ou au retour du réseau. Seule une réponse claire du serveur
  (appareil retiré) enlève Pro.
- « Supprimer toutes les données » conserve la licence, l'identifiant d'appareil et le jeton.

Côté serveur (`api/appareils.js`), une entrée Redis par licence, `st:<variante>:lic:<id>` :
`{ devices: [{ id, label, added, seen }], releases: [dates] }`. Aucune donnée personnelle (ni nom ni e-mail).
Les autres appareils ne sont montrés que par une empreinte (`ref`) de leur identifiant : connaître la licence
ne suffit pas à obtenir le jeton d'un appareil déjà inscrit. Les données de Test et du site principal sont
séparées (préfixe de variante), même dans une seule base.

Limites assumées :

- Rien n'est inviolable dans une app web : quelqu'un de calé peut recopier l'identifiant d'appareil. Le
  système arrête le partage ordinaire (« je t'envoie ma clé »), pas un tricheur déterminé.
- Un appareil libéré qui ne se reconnecte jamais reste Pro (contrepartie de « hors ligne = app complète »).
- Rotation entre amis freinée par la limite de **3 libérations par période de 30 jours**.

## Offrir l'accès

`node tools/licence.mjs offrir "Pour Marie"` → affiche la clé et un lien
`https://scoretrack.newgames.app/#licence=…` qui active la licence en un clic. **Une licence offerte = une
licence** : 3 appareils au plus, comme un achat. Envoyer le lien par un moyen privé : la première personne qui
l'active occupe les places.

Un code promo Stripe à 100 % (limité à 1 utilisation) reste possible une fois Stripe en service : la personne
paie 0 € (`payment_status = no_payment_required`, accepté par `/api/licence`) et reçoit sa licence comme un
acheteur. Le tableau de bord Stripe montre alors qui a utilisé quel code.

## Mise en service (à faire une fois)

1. **Stripe** (https://dashboard.stripe.com) :
   - Produits → « ScoreTrack Pro », prix unique 4,99 € EUR → noter l'identifiant `price_…`.
   - Développeurs → Clés API → clé secrète `sk_live_…` (commencer en mode test avec `sk_test_…`).
   - Paramètres → Image de marque et adresse e-mail du support (affichées sur le reçu).
   - Facultatif : Paramètres → Checkout → lien vers les CGV, puis `STRIPE_TERMS=1` (case à cocher
     obligatoire dans Checkout).
2. **Redis (Upstash)**, indispensable à l'activation des appareils : Vercel → Storage → Marketplace →
   « Upstash for Redis » → base gratuite, **connectée aux projets `scoretrack-pro` et `scoretrack-test`**
   (Production et Preview). L'intégration pose `KV_REST_API_URL` et `KV_REST_API_TOKEN` (ou
   `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`, également acceptées). Redéployer ensuite.
   **Sans Redis, aucun appareil ne peut s'activer** (`/api/appareils` répond 503) : à faire avant de publier.
3. **Vercel**, projets `scoretrack-pro` **et** `scoretrack-test`, Settings → Environment Variables
   (Production et Preview) :
   - `STRIPE_SECRET_KEY` = `sk_…`
   - `STRIPE_PRICE_ID` = `price_…`
   - `LICENCE_PRIVATE_KEY` = contenu du fichier `licence-privee.pem` (fourni hors du dépôt ; à garder
     aussi dans un gestionnaire de mots de passe : **le perdre empêche d'émettre des licences, le
     divulguer permet d'en fabriquer**). Paire de clés recréée le 24/11/2026 (l'ancienne clé privée était
     perdue, aucune licence vendue).

## Test : accès réservé

Le site Test exige aussi une licence. Pour y accéder : `node tools/licence.mjs offrir "Test"` puis ouvrir
`https://scoretrack-test.newgames.app/#licence=…` (même clé publique que le site principal ; les places de
Test sont comptées à part). En mode test Stripe (`sk_test_…` sur le projet Test), la carte
`4242 4242 4242 4242` permet d'essayer l'achat.

## Obligations (France / UE) — à compléter par le vendeur

- **Mentions légales** et **CGV** (identité du vendeur, SIRET, contact, prix TTC, absence de
  rétractation pour un contenu numérique fourni immédiatement avec accord exprès : Checkout affiche ce
  message avant le paiement). Les CGV doivent annoncer la limite de 3 appareils et les règles de libération.
- **TVA** : franchise en base (« TVA non applicable, art. 293 B du CGI ») ou Stripe Tax selon votre statut.
- La politique de confidentialité (`privacyS2` de `src/i18n/strings.js`) mentionne Stripe et les données
  d'appareil enregistrées pour la licence.
