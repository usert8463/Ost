# Rapport de sécurité — OVL-MD-V2 Session Gen

## Failles trouvées dans l'ancienne version (et correction)

| # | Gravité | Faille | Correction |
|---|---------|--------|-----------|
| 1 | Critique | URL Postgres + mot de passe écrits en dur dans `fonctions.js` (et sur GitHub) | Variable `DATABASE_URL`. **Change le mot de passe de la base Supabase maintenant** (il est compromis). |
| 2 | Critique | `/session_id?dir=session_<Date.now()>` : le « dir » est un timestamp devinable, donc n'importe qui pouvait voler la Session ID d'un autre utilisateur en train de se connecter | ID de job aléatoire 192 bits, lisible une seule fois, expire en 2 min |
| 3 | Critique | Session ID de 8 caractères générée avec `Math.random()` (non cryptographique, ~47 bits) + `/getsession` sans limite : brute-force possible = prise de contrôle de comptes WhatsApp | CSPRNG, 24 caractères base62 (~143 bits), validation stricte du format, rate-limit 20 req/min/IP |
| 4 | Haute | Sessions WhatsApp stockées en clair en base | Chiffrement AES-256-GCM (clé `SESSION_ENC_KEY`), lié à l'ID. Anciennes sessions toujours lisibles. |
| 5 | Haute | XSS : `plugin.name/description/url` (Pastebin, source externe) injectés via `innerHTML` + `onclick="…'${url}'"` ; `json.error` aussi dans `pair.html` | Plus aucun `innerHTML` ; le serveur filtre les plugins (https uniquement, longueurs bornées) ; CSP stricte |
| 6 | Haute | `/code?number=` sans limite : spam de notifications « code WhatsApp » vers n'importe quel numéro, saturation du serveur, ban de l'IP par WhatsApp. Sockets jamais fermés si l'utilisateur ne scanne pas | Rate-limit par IP et par numéro (3/h), 2 connexions max/IP, 25 max au total, expiration 4 min avec nettoyage |
| 7 | Moyenne | `/qr?width=…` non borné (DoS mémoire) | Taille fixe |
| 8 | Moyenne | TLS base désactivé (`rejectUnauthorized:false`) | Vérification activée (CA configurable) |
| 9 | Moyenne | Scripts CDN sans SRI, axios 0.21.1 (vulnérable) et axios non épinglé | Plus aucune dépendance externe côté navigateur |
| 10 | Moyenne | Aucun en-tête de sécurité, pas de CSRF/Origin check | Helmet + CSP, HSTS, vérification Origin, JSON obligatoire |
| 11 | Moyenne | Erreurs async non gérées (crash du process), `app.use("/")` attrape tout | Gestionnaire d'erreurs, routes explicites, 404 JSON |
| 12 | Faible | Dockerfile : `git clone` d'un autre dépôt, image `buster` (EOL), root, pm2 inutile | Image alpine multi-étapes, utilisateur non-root, healthcheck |
| 13 | Faible | Cache mémoire illimité des sessions en clair | Supprimé |
| 14 | Info | Le bot faisait rejoindre des groupes/chaîne automatiquement sans consentement | Désactivé par défaut (`AUTO_JOIN=true` pour réactiver) |
| 15 | Info | `npm audit` : 4 vulnérabilités (pm2/semver, sequelize/uuid) | pm2 retiré, `uuid` surchargé → **0 vulnérabilité** |

## Tests d'intrusion (`npm test`) : 49/49 réussis
En-têtes, CSP, XSS (statique + sanitisation), injection SQL, traversée de chemin, anciens endpoints, ID devinables,
CSRF/Origin, corps oversize / JSON invalide, validation des numéros (NoSQL-style, tableaux, injection shell),
brute-force, chiffrement (falsification, déplacement de blob), pas de fuite de stack.

## Reste à faire de ton côté
1. **Rotation immédiate** du mot de passe Supabase ; purge de l'historique Git si le dépôt est public.
2. Définir `DATABASE_URL` et `SESSION_ENC_KEY` (`npm run gen-key`) dans l'hébergeur. **Sauvegarde la clé.**
3. Vérifier que le bot OVL-MD-V2 accepte des Session ID de 24 caractères (ancien format : 8).
4. Recommandé : ajouter un captcha (Cloudflare Turnstile) devant « Obtenir le code ».
5. Limite connue : les limites sont en mémoire (une instance). En multi-instances, utiliser Redis.
