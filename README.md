# Anticheat : épreuves surveillées en ligne

- Administration : `https://anticheat.cloud.bochet.fr/admin`
- Documentation : bouton « Documentation » dans l'admin ; aide des étudiants sur `https://anticheat.cloud.bochet.fr/aide` et par le bouton « Aide » de l'épreuve
- Étudiants : lien `https://anticheat.cloud.bochet.fr/e/…` généré pour chaque épreuve

## Installer sur Coolify

1. Pousser ce dossier dans un dépôt Git **privé** accessible à Coolify.
2. Coolify : **New Resource**, choisir le dépôt, puis **Build Pack : Docker Compose** (fichier `/docker-compose.yml`).
3. **Environment Variables** : créer `ADMIN_PASSWORD`, au moins 10 caractères, long et unique.
4. **Domains** du service `anticheat` : `https://anticheat.cloud.bochet.fr:3000`. Le `:3000` indique à Coolify le port interne ; l'adresse publique reste sans port.
5. **Deploy**, puis ouvrir `/admin`.

Les copies sont dans le volume `anticheat-data`. Le sauvegarder après chaque épreuve et ne jamais redéployer pendant une épreuve.

## Utiliser

Le déroulement de l'épreuve, la résolution des problèmes et la lecture des rapports sont décrits dans la documentation intégrée. Ses textes sont dans `public/admin-aide.html` et `public/aide.html` ; si un seuil change dans `src/analysis.ts` ou `src/rules.ts`, les mettre à jour.

## Développer

```bash
npm install
npm run dev     # http://localhost:3000/admin, mot de passe : motdepasse-local
npm test
npm run check
```
Test de charge, jamais pendant une épreuve : `ADMIN_PASSWORD=… node test/load.ts http://localhost:3000 300 60`
