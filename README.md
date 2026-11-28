# Sigma Chat

Messagerie type WhatsApp (contacts, pas de groupes) + cartes de révision publiables, aux couleurs noir et doré de Sigma Exchange.
Node/Express, PostgreSQL, Socket.IO. Prêt pour GitHub + Render gratuit.

---

## PARTIE 1 : Mettre le projet en ligne

### 1. Base de données PostgreSQL
Render propose du PostgreSQL gratuit, mais ses conditions (durée de vie, limites) changent : vérifie-les sur render.com/pricing.
Une alternative gratuite et durable : **Neon** (neon.tech) ou **Supabase**.
Dans tous les cas, tu récupères une adresse du type `postgres://utilisateur:mdp@hote/base` : c'est ton `DATABASE_URL`.
Les tables sont créées automatiquement au premier démarrage.

### 2. GitHub
1. Crée un nouveau dépôt (New repository), par exemple `sigma-chat`.
2. Ajoute les fichiers en gardant EXACTEMENT cette arborescence :
   ```
   package.json   server.js   db.js   render.yaml   .gitignore   README.md
   public/index.html  public/style.css  public/app.js
   public/manifest.json  public/icon.svg  public/sw.js
   ```
   Sur github.com : « Add file » > « Upload files » (glisse le contenu du dossier, sous-dossier `public` compris) ou « Create new file » en tapant `public/app.js` dans le nom pour créer le dossier.
3. Ne mets JAMAIS `.env` ni `node_modules` sur GitHub.

### 3. Render
1. render.com > **New +** > **Web Service** > connecte ton compte GitHub > choisis le dépôt.
2. Réglages :
   - Runtime : **Node**
   - Build Command : `npm install`
   - Start Command : `npm start`
   - Instance Type : **Free**
3. **Environment** > ajoute :
   | Clé | Valeur |
   |---|---|
   | `DATABASE_URL` | l'adresse de ta base |
   | `JWT_SECRET` | une longue phrase au hasard |
   | `SIGMA_LOGIN_URL` | (optionnel, voir ci-dessous) |
4. **Create Web Service**. Au bout de 2-3 minutes, ton site est sur `https://sigma-chat-xxxx.onrender.com`.

Le plan gratuit met le service en veille après ~15 min sans visite : le premier chargement suivant prend 30 à 60 secondes.

### Connexion avec le compte Sigma Exchange (option B)
- Laisse `SIGMA_LOGIN_URL` **vide** : Sigma Chat a ses propres comptes (inscription incluse).
- Ou mets-y l'adresse de la route de connexion de Sigma Exchange (ex. `https://sigma-exchange.onrender.com/api/login`).
  Sigma Chat lui envoie `{username, password}` en JSON ; si elle répond « OK », le compte est créé/retrouvé dans la base de Sigma Chat.
  Si ta route attend d'autres noms de champs (ex. `email`), change `SIGMA_FIELD_USER` / `SIGMA_FIELD_PASS` dans Render.
  Si elle renvoie le pseudo ailleurs que dans `username` ou `user.username`, adapte la fonction `sigmaLogin` dans `server.js`.
  Le pseudo doit faire 3 à 20 caractères (lettres, chiffres, `_`).

### Règle des pseudos
Un pseudo pris ne peut être repris par personne. Il redevient libre uniquement si le compte est supprimé (Profil > Supprimer mon compte).

### Compte administrateur
Dans Render > **Environment**, ajoute :
| Clé | Valeur |
|---|---|
| `ADMIN_USERNAME` | le pseudo de ton compte admin (3 à 20 caractères : lettres, chiffres, `_`) |
| `ADMIN_PASSWORD` | un mot de passe de 8 caractères minimum |

Au redémarrage, le compte est créé automatiquement (et son mot de passe est remis à la valeur de `ADMIN_PASSWORD` à chaque démarrage : c'est aussi ta façon de le réinitialiser). Connecte-toi avec : un onglet **Admin** apparaît.
- Avec `SIGMA_LOGIN_URL` (connexion Sigma Exchange), `ADMIN_PASSWORD` ne sert pas : le compte dont le pseudo est `ADMIN_USERNAME` devient admin quand il se connecte.
- Ce pseudo est réservé : personne d'autre ne peut l'inscrire.
- Les admins ne sont jamais filtrés, bannis ni mis en sourdine.

**Ce que peut faire l'admin** : voir les statistiques, traiter les signalements (ignorer, supprimer la série, bannir l'auteur), chercher un utilisateur et le bannir/débannir, le mettre en sourdine 1 h, supprimer son compte (ce qui libère son pseudo), et lire le journal des infractions.

### Modération automatique
- **Mots interdits** : messages bloqués et séries refusées à la publication. Le filtre ignore les accents, les majuscules, les chiffres-lettres (`c0nnard`) et les lettres espacées (`c o n n a r d`). Ajoute tes mots dans la variable `BANNED_WORDS` (séparés par des virgules) ou dans la liste de `moderation.js`. Les pseudos sont filtrés aussi.
- **Anti-flood** : plus de 8 messages en 10 secondes = message refusé (sans sanction).
- **Anti-spam** : même message envoyé 3 fois en 30 secondes, ou plus de 3 liens dans un message = message refusé + avertissement.
- **Avertissements** : chaque infraction = 1 avertissement. 3 = sourdine de 30 min, 6 = sourdine de 60 min, 9 = bannissement automatique. Un admin peut débannir (cela remet le compteur à zéro).
- **Signalements** : chaque utilisateur peut signaler un message reçu ou une série publiée. Une série signalée par 3 personnes différentes est masquée automatiquement jusqu'à décision d'un admin.
- Une personne en sourdine ne peut ni envoyer de message ni publier de série.

La liste de mots par défaut est volontairement courte : complète-la selon ta communauté.

### Tester en local
```
npm install
cp .env.example .env     # remplis DATABASE_URL et JWT_SECRET
npm run dev              # Node 20.6+ ; ouvre http://localhost:3000
```

### Version APK / mobile
Le site est une PWA (manifest + service worker). Une fois en ligne :
- Sur téléphone : menu du navigateur > « Ajouter à l'écran d'accueil ».
- Pour un vrai fichier APK : va sur **pwabuilder.com**, colle l'adresse de ton site, choisis Android et télécharge le paquet.

---

## PARTIE 2 : Tout modifier sur un vieux projet Render

### A. Modifier le code
Render redéploie tout seul à chaque changement poussé sur la branche connectée (Auto-Deploy « On commit »).
- **Le plus simple (sans installer Git)** : sur github.com, ouvre le fichier > icône crayon > modifie > « Commit changes ». Pour remplacer plusieurs fichiers : « Add file » > « Upload files » avec les mêmes noms et chemins, puis commit.
- **Avec Git** :
  ```
  git add .
  git commit -m "mon changement"
  git push
  ```
Suis le déploiement dans l'onglet **Events** / **Logs** du service. Une erreur y apparaît en rouge.

### B. Réutiliser un vieux service Render pour ce projet
1. Ouvre ton vieux service > **Settings**.
2. **Build & Deploy** > *Repository* > **Edit** : choisis le nouveau dépôt GitHub (et la branche, souvent `main`).
3. Dans la même section : mets *Build Command* = `npm install` et *Start Command* = `npm start`. Vérifie *Root Directory* (vide si les fichiers sont à la racine du dépôt).
4. **Environment** : supprime les anciennes variables inutiles, ajoute `DATABASE_URL` et `JWT_SECRET`. Pense à ne pas garder les anciens secrets s'ils ne servent plus.
5. **Manual Deploy** > **Clear build cache & deploy**.
Si le vieux service est trop différent (autre langage, autre dossier), il est plus propre d'en créer un nouveau et de supprimer l'ancien.

### C. Modifier les variables (mots de passe, URL…)
Service > **Environment** > modifie > **Save changes** : Render redémarre le service tout seul. Ne mets jamais de secrets dans le code ni sur GitHub.

### D. Changer le nom ou l'adresse
Settings > **Name** (l'adresse `onrender.com` suit le nom si elle est libre). Un domaine perso se règle dans **Custom Domains**.

### E. Revenir en arrière
Onglet **Events** > trouve un ancien déploiement qui marchait > **Rollback**. Sur GitHub, tu peux aussi rouvrir l'historique d'un fichier et restaurer l'ancienne version.

### F. Dépanner
| Symptôme | Cause probable |
|---|---|
| « Erreur base de données » dans les Logs | `DATABASE_URL` manquant ou faux |
| Page blanche / 404 | dossier `public/` mal placé, ou *Root Directory* incorrect |
| Chargement très long au premier accès | service gratuit en veille, c'est normal |
| Message « Session expirée » à chaque fois | `JWT_SECRET` a changé : reconnecte-toi |
| La connexion Sigma échoue | mauvais `SIGMA_LOGIN_URL` ou noms de champs : regarde les Logs |

### G. Supprimer
Settings > tout en bas > **Delete Web Service**. Cela ne supprime ni ton dépôt GitHub ni ta base : supprime-les séparément.
