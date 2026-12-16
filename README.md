# Anticheat

Application web pour faire composer un amphi d'étudiants sur leur propre ordinateur, avec un journal des frappes et un rapport d'authenticité par copie.

Interface en français. Auto-hébergée, en un seul conteneur, sans service tiers.

## Fonctionnalités

**Pour l'étudiant**
- Un lien, un nom, un prénom, puis une zone de texte brut en plein écran, ouverte à l'heure prévue.
- Enregistrement continu. En cas de coupure réseau, la saisie continue et les frappes sont envoyées ensuite.
- Aide consultable sans quitter l'épreuve.

**Pour l'enseignant**
- Création d'épreuves, suivi en direct, reprise d'une copie sur un autre poste.
- Aménagements par étudiant : temps ajouté, correcteur du navigateur au clic droit, correcteur anglais intégré.
- Rapport par copie : signaux, chronologie, relecture animée de la rédaction, passages communs entre copies.
- PDF : copie précédée de son rapport, rapport seul, ou toutes les copies d'une épreuve. Export CSV.

**Contre la fraude**
- Copier, coller, glisser-déposer, annulation et modifications en bloc sont bloqués.
- Toute sortie du plein écran suspend la saisie et figure au rapport.
- Le serveur reconstruit le texte à partir des frappes : il n'accepte jamais un texte tout fait.
- Le journal est chaîné par empreintes SHA-256, ce qui rend visible une altération ultérieure.

## Limites

Une page web ne contrôle pas un ordinateur. Un téléphone, un second poste ou un voisin qui dicte restent invisibles, et un étudiant peut retaper un texte lu ailleurs. Le rapport donne des **indices, pas des preuves** : il ne doit jamais fonder seul une sanction. Une surveillance humaine reste nécessaire.

Les seuils de détection sont publics (`src/analysis.ts`) et réglés sur des frappes simulées. Faites une épreuve blanche avant tout usage noté.

Il n'y a pas de code personnel : l'identité des étudiants est à vérifier dans la salle.

## Installation

### Docker Compose

```bash
git clone https://github.com/rbochet/anticheat.git
```
```bash
cd anticheat && echo "ADMIN_PASSWORD=remplacez-par-un-long-mot-de-passe" > .env
```
```bash
docker compose up -d --build
```

Le conteneur écoute sur le port 3000, sans le publier. Placez devant lui **un seul** reverse proxy qui gère le HTTPS et transmet `X-Forwarded-For`. Le HTTPS est indispensable : la connexion admin et le plein écran en dépendent.

### Coolify

1. Nouvelle ressource à partir du dépôt, build pack **Docker Compose**, fichier `/docker-compose.yml`.
2. Variable d'environnement `ADMIN_PASSWORD`.
3. Domaine du service : `https://epreuves.exemple.fr:3000`. Le port désigne le port interne ; l'adresse publique reste sans port.
4. Déployer, puis ouvrir `/admin`.

Désactivez le déploiement automatique pendant les épreuves : il redémarre l'application.

### Configuration

| Variable | Défaut | Rôle |
|---|---|---|
| `ADMIN_PASSWORD` | obligatoire | Mot de passe de `/admin`, 10 caractères au minimum |
| `PORT` | `3000` | Port d'écoute |
| `DATA_DIR` | `/data` | Dossier de la base SQLite |

Les copies sont dans le volume `anticheat-data`. Sauvegardez-le après chaque épreuve.

Prévoyez 1 Go de mémoire vive : le PDF réunissant 300 copies en utilise environ 700 Mo pendant une quinzaine de secondes.

## Utilisation

La documentation complète est dans l'application : bouton « Documentation » de l'admin pour l'enseignant, page `/aide` pour les étudiants.

## Données personnelles

L'application enregistre le nom, le texte, les frappes horodatées et les sorties de l'épreuve. Elle n'utilise ni caméra, ni micro, ni capture d'écran. Chaque épreuve a une durée de conservation, après laquelle ses copies sont supprimées. L'établissement qui l'utilise doit informer les étudiants et respecter le RGPD.

## Développement

Node.js 24 ou plus récent. Le serveur est en TypeScript, exécuté sans compilation.

```bash
npm install
```
```bash
npm run dev
```

L'admin est alors sur `http://localhost:3000/admin`, avec le mot de passe `motdepasse-local`.

| Commande | Rôle |
|---|---|
| `npm test` | Tests automatiques |
| `npm run check` | Vérification des types |
| `npm run build:spell` | Reconstruit le correcteur anglais après modification de `client/` |
| `ADMIN_PASSWORD=… node test/load.ts http://localhost:3000 300 60` | Test de charge, jamais pendant une épreuve |

| Fichier | Contenu |
|---|---|
| `src/app.ts` | Routes étudiant et admin |
| `src/journal.ts` | Contrôle et stockage des frappes |
| `src/analysis.ts`, `src/rules.ts` | Signaux, seuils et limites |
| `src/pdf.ts` | Mise en page des PDF |
| `public/` | Interfaces et documentations, sans étape de compilation |

À chaque version, changez le numéro avec `npm version --no-git-tag-version` et complétez l'historique dans `public/version.html`.

Si un seuil change, mettez à jour `public/admin-aide.html` et `public/aide.html`.

## Composants tiers

- Dictionnaires anglais issus de [SCOWL](http://wordlist.sourceforge.net), licences dans `public/en-GB.license.txt` et `public/en-US.license.txt`.
- [nspell](https://github.com/wooorm/nspell) (MIT, `public/nspell.license.txt`), inclus dans `public/spell-worker.js`.
- Polices [DejaVu](https://dejavu-fonts.github.io), intégrées aux PDF.

## Licence

Copyright © 2026 Romain Bochet, Carole Delhorme.

Logiciel libre sous licence [GNU AGPL](LICENSE), version 3 ou ultérieure. Si vous modifiez Anticheat et le proposez en ligne, vous devez donner à ses utilisateurs accès au code source de votre version : adaptez alors le lien de `public/version.html`.
