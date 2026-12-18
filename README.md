# OVL-MD V2 — Session ID Generator

```bash
cp .env.example .env      # remplis DATABASE_URL et SESSION_ENC_KEY (npm run gen-key)
npm install
node --env-file=.env index.js
npm test                  # tests d'intrusion automatisés
```
Voir `SECURITY.md` pour le détail des corrections. Endpoint du bot (inchangé) : `GET /getsession?id=<SESSION_ID>`.
