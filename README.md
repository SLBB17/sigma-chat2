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
   package.json   server.js   db.js   moderation.js   badwords.js   cosmetics.js   trophies.js   s3.js   render.yaml   .gitignore   README.md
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

### Groupes
Onglet **Discussions** > **Nouveau groupe** : donne un nom, ajoute des membres (tes contacts ou une recherche par pseudo) et crée.
Il n'existe aucun groupe par défaut : ce sont les utilisateurs qui les créent.
- Le créateur est propriétaire : il peut renommer le groupe, ajouter ou retirer des membres, et supprimer le groupe.
- Chaque membre peut quitter le groupe quand il veut. Si le propriétaire part, le plus ancien membre le remplace ; un groupe vide est supprimé.
- Un nouveau membre ne voit pas les messages écrits avant son arrivée.
- Limites (modifiables en haut de la section « Groupes » dans `server.js`) : 50 membres par groupe, 10 groupes créés par personne.
- La modération automatique, les signalements (bouton « Signaler » sous un message) et les points s'appliquent aussi aux groupes.

### Points et cosmétiques
- Chaque message envoyé (privé ou de groupe) et accepté par la modération rapporte **1 point** (3 caractères minimum).
- Pour éviter qu'on « farme » des points, il y a un plafond par jour : 200 points par défaut. Change-le avec la variable `POINTS_DAILY_CAP` sur Render.
- Onglet **Boutique** : pseudos colorés, bulles de message, badges (emoji devant le pseudo) et cadres d'avatar. On les achète avec les points, puis on les équipe ou on les retire. Les autres utilisateurs voient tes cosmétiques dans les discussions.
- Le catalogue (noms, prix, styles) se modifie dans `cosmetics.js` : copie une ligne, change l'`id` (unique), le nom, le prix et le style.
- Un message refusé par la modération ne rapporte aucun point.

### Trophées
Dans l'onglet **Profil**, 20 trophées avec une barre de progression : messages envoyés, séries créées/publiées/révisées, groupes, contacts, achats, points gagnés, ancienneté du compte.
- Un trophée se débloque une seule fois, rapporte des points bonus (de 5 à 200) et prévient en direct : « Trophée débloqué : … ».
- Une série compte comme « révisée » quand on arrive à sa dernière carte (une fois par jour et par série).
- Les comptes existants récupèrent leur nombre de messages déjà envoyés au premier démarrage.
- Pour ajouter ou changer un trophée : modifie `trophies.js` (copie une ligne, change l'`id`, la statistique `metric` et l'objectif `goal`).

### Modération des cartes (séries)
- **À la publication** : une série publiée est refusée si elle contient un mot interdit (titre, description, recto ou verso) ou plus de 3 liens. Chaque tentative donne un avertissement, avec le même barème que les messages (sourdine puis bannissement automatique). Une personne en sourdine ne peut pas publier.
- **Anti-abus** : 20 publications ou modifications de séries publiées par heure et par personne.
- **Signalements** : bouton « Signaler » sur chaque série publiée. À 3 signalements de personnes différentes, la série est masquée automatiquement jusqu'à décision d'un admin.
- **Analyse automatique** : au démarrage du serveur, et à la demande avec le bouton « Analyser toutes les séries publiées » (Admin > Séries), toutes les séries déjà publiées sont vérifiées ; celles qui enfreignent les règles sont masquées. Utile après avoir ajouté des mots ou changé le niveau (l'analyse se relance aussi toute seule dans ce cas).
- **Onglet Admin > Séries** : liste des séries publiées ou masquées (les plus signalées en premier), avec Masquer / Réafficher / Supprimer, et ouverture d'une série pour la lire.
- Les infractions apparaissent dans Admin > Journal.

### Points illimités pour l'admin
Le compte admin a des points illimités : affichage « ∞ », tous les objets de la boutique sont gratuits, et il n'a pas de plafond quotidien. Rien n'est débité de son solde.

### Groupe « 📢 Informations » (à la place des annonces)
Les annonces en bandeau ont été **supprimées** (le code, et la table de la base). Elles sont remplacées par un groupe de discussion :
- **Créé automatiquement** au démarrage dès qu'un compte admin existe (il apparaît dans Discussions avec l'icône 📢). **Tout le monde y entre** : les comptes existants au démarrage ou à leur prochaine connexion, les nouveaux à l'inscription. Il n'y a rien à configurer.
- **Seuls les admins peuvent y écrire** (messages, images, sons). Les autres le lisent : le champ de message est remplacé par « Seuls les admins peuvent écrire dans ce groupe ». Les nouveaux membres voient l'historique des informations.
- **Les membres ne peuvent pas le quitter** et le groupe ne peut pas être supprimé. Un admin peut le renommer (bouton Infos). Une personne qu'un admin en retire y revient à sa prochaine connexion.
- Les messages comptent comme les autres : notification « Nouveau message de groupe », compteur de non-lus, signalement possible.
- **Autres groupes en lecture seule** : quand un admin crée un groupe (bouton « Nouveau groupe »), une case **« Lecture seule : seuls les admins peuvent écrire »** apparaît. Utile pour un canal de règles, de nouveautés ou de concours.
- Les boutons de diffusion de **sons trolls** à toutes les personnes connectées sont maintenant dans **Admin > Sons**.

### Sons trolls
Dans une discussion (privée ou de groupe), le bouton **🔊** à gauche du champ de message ouvre une grille de 10 sons : Klaxon, Trombone triste, Sirène, Erreur, Victoire, Boing, Laser, Ba-dum-tss, Prout, Alarme. Un clic le joue chez tous les membres de la discussion.
- Les sons sont fabriqués par le navigateur (aucun fichier audio, aucun droit d'auteur) : ils se trouvent dans `public/sounds.js`.
- Garde-fous : un son toutes les 5 secondes par personne ; en message privé, il faut déjà avoir échangé un message avec la personne ; les comptes banni ou en sourdine ne peuvent pas en envoyer ; chacun peut désactiver la réception dans **Profil > Recevoir les sons trolls**.
- **Admin > Sons** contient des boutons pour diffuser un son à toutes les personnes connectées.
- Ajouter un son : ajoute une entrée dans `public/sounds.js` et son id dans `SOUND_IDS` en haut de `server.js`.
- Le navigateur n'autorise le son qu'après un premier clic ou toucher sur la page, ce qui arrive naturellement à la connexion.

### Contacts bloqués
Dans une discussion privée, bouton **Bloquer** en haut ; dans un groupe, lien « Bloquer pseudo » sous chaque message reçu. La liste se gère dans **Profil > Contacts bloqués** (bouton Débloquer).
- Une personne bloquée disparaît de tes discussions et de tes recherches, et ne peut plus t'ajouter à ses contacts ni à un groupe.
- Ses messages ne te sont plus livrés : en privé comme dans les groupes (tu ne vois plus rien d'elle). Ses sons trolls non plus.
- **Elle n'est pas prévenue** : ses messages privés lui semblent envoyés, mais ne te sont jamais livrés, même si tu la débloques plus tard.
- Les administrateurs ne peuvent pas être bloqués. Pour un vrai problème (harcèlement, menaces), utilise « Signaler » en plus du blocage.

### Faire connaître Sigma Chat
- Le bouton **Inviter des amis** (Profil) partage le lien du site (menu de partage du téléphone, ou copie du lien sur ordinateur).
- **Garder le site réveillé** : sur Render gratuit, le site s'endort après 15 min sans visite et le premier visiteur attend 30 à 60 s (beaucoup partent). Crée un moniteur gratuit sur uptimerobot.com qui appelle `https://ton-site.onrender.com/health` toutes les 5 minutes.
- Les balises de partage (titre et description) sont dans `public/index.html`. Pour une belle image d'aperçu sur WhatsApp, Discord et Instagram, ajoute une image PNG 1200x630 dans `public/` et la balise `<meta property="og:image" content="https://ton-site.onrender.com/apercu.png">`.

### Vidéos : Shorts et vidéos longues
Onglet **Vidéos** : **Shorts** (défilement vertical, lecture automatique), **Vidéos** (longues, en grille avec lecteur) et **Mes vidéos**. Bouton **Publier** pour ajouter une vidéo ; likes, vues, signalement.

**Deux façons d'ajouter une vidéo :**
1. **Lien YouTube : sans stockage, sans aucun paiement, sans rien configurer.** On publie sa vidéo sur YouTube (en « publique » ou « non répertoriée », avec l'intégration autorisée), puis on colle le lien dans Sigma Chat. Le lecteur YouTube s'affiche dans le site (adresse `youtube-nocookie.com`). Le serveur vérifie auprès de YouTube que la vidéo existe, est publique et peut être intégrée, et reprend son titre si tu n'en donnes pas. Pas de limite de durée ni de poids. Accepte les liens `youtube.com/watch`, `youtu.be`, `youtube.com/shorts` et `embed`. Une même vidéo ne peut être publiée qu'une fois.
2. **Envoi d'un fichier** (MP4, WebM, MOV) : demande un stockage externe compatible S3, voir plus bas. Sans cette configuration, seul le lien YouTube est proposé.

Les deux types passent par la même modération (validation par un admin, signalements, mots interdits, quotas par jour). Si YouTube supprime ou rend privée une vidéo, elle ne se lit plus : supprime-la de Sigma Chat.

**Pourquoi un stockage à part ?** Le disque de Render gratuit est effacé à chaque redémarrage et le serveur est petit : les vidéos sont donc envoyées *directement du navigateur vers un stockage compatible S3*, avec un lien signé valable 10 minutes. Le serveur ne reçoit jamais le fichier (il ne garde que le titre, la durée, etc. dans PostgreSQL). Sans configuration, seuls les liens YouTube sont proposés, et rien d'autre ne change.

**Mise en place avec Cloudflare R2** (le plus simple ; vérifie les conditions actuelles sur cloudflare.com : Cloudflare propose 10 Go gratuits par mois, des opérations gratuites jusqu'à un quota et aucun frais de sortie de données ; un moyen de paiement peut être demandé à l'activation) :
1. Cloudflare > **R2** > crée un **bucket** (ex. `sigma-videos`).
2. Dans le bucket > **Settings** > autorise l'accès public en lecture : soit l'adresse `r2.dev` fournie (pratique pour tester ; Cloudflare la réserve plutôt aux tests), soit ton propre domaine (conseillé en production). Note l'adresse publique.
3. Même page > **CORS Policy** : autorise ton site à envoyer et lire les fichiers (le format exact peut varier selon l'interface) :
   ```json
   [{"AllowedOrigins": ["https://ton-site.onrender.com"], "AllowedMethods": ["GET", "PUT", "HEAD"], "AllowedHeaders": ["*"], "MaxAgeSeconds": 3600}]
   ```
4. R2 > **Manage API tokens** > crée un jeton avec la permission **Object Read & Write** limitée à ce bucket. Note l'**Access Key ID** et la **Secret Access Key**.
5. Sur Render > **Environment**, ajoute :
   | Clé | Valeur |
   |---|---|
   | `S3_ENDPOINT` | `https://<ID_DE_TON_COMPTE>.r2.cloudflarestorage.com` |
   | `S3_BUCKET` | le nom du bucket |
   | `S3_ACCESS_KEY_ID` | l'Access Key ID |
   | `S3_SECRET_ACCESS_KEY` | la Secret Access Key |
   | `S3_PUBLIC_URL` | l'adresse publique du bucket (sans `/` final) |
6. Le service redémarre : l'onglet Vidéos est actif. Autres stockages S3 (Backblaze B2, AWS S3…) : mêmes variables, avec `S3_REGION` (et `S3_PATH_STYLE=false` pour AWS S3).

**Sans moyen de paiement : Backblaze B2.** Sa page d'inscription annonce « No credit card required » et 10 Go gratuits ; il est compatible S3, donc il marche avec ce projet sans rien changer au code (vérifie les conditions actuelles sur backblaze.com avant de t'inscrire) :
1. Crée un compte sur backblaze.com (B2 Cloud Storage), puis **Buckets > Create a Bucket** : nom au choix, fichiers **Public**.
2. Sur la page du bucket, note l'**Endpoint** (du type `s3.us-west-004.backblazeb2.com`) : la partie `us-west-004` est ta région. Ouvre un fichier envoyé pour lire son **Friendly URL** (du type `https://f004.backblazeb2.com/file/NOM_DU_BUCKET/...`).
3. **Bucket Settings > CORS Rules** : choisis le partage avec ton site (le plus simple pour commencer : « Share everything in this bucket with this origin », en indiquant `https://ton-site.onrender.com`). Si l'envoi est bloqué par une erreur CORS dans la console du navigateur, passe aux règles personnalisées (avec les opérations S3 : voir la page « Cross-Origin Resource Sharing Rules » de la documentation Backblaze).
4. **Application Keys > Add a New Application Key** : limite-la à ce bucket, accès lecture et écriture. Note le **keyID** et l'**applicationKey** (affichée une seule fois).
5. Variables sur Render :
   | Clé | Valeur |
   |---|---|
   | `S3_ENDPOINT` | `https://s3.us-west-004.backblazeb2.com` (ton endpoint) |
   | `S3_REGION` | `us-west-004` (ta région) |
   | `S3_BUCKET` | le nom du bucket |
   | `S3_ACCESS_KEY_ID` | le keyID |
   | `S3_SECRET_ACCESS_KEY` | l'applicationKey |
   | `S3_PUBLIC_URL` | `https://f004.backblazeb2.com/file/NOM_DU_BUCKET` (sans `/` final) |
6. Avec seulement 10 Go gratuits, protège-toi : mets par exemple `VIDEO_LONG_MAX_MB=200` et `VIDEO_USER_QUOTA_MB=300`. Backblaze annonce des téléchargements gratuits jusqu'à 3 fois le volume stocké par mois, puis un tarif au-delà : regarde dans ton compte (Caps & Alerts) ce qui se passe quand tu dépasses sans carte enregistrée.

**Limites** (modifiables avec des variables sur Render) : short 60 s et 60 Mo (`VIDEO_SHORT_MAX_MB`), vidéo longue 30 min (`VIDEO_LONG_MAX_MIN`) et 500 Mo (`VIDEO_LONG_MAX_MB`), 5 vidéos par jour (`VIDEO_DAILY_LIMIT`), 2 Go par personne (`VIDEO_USER_QUOTA_MB`). Formats : MP4, WebM, MOV. Les admins n'ont pas de limite de quota.

**Modération des vidéos (important)** : aucun logiciel gratuit ne peut « regarder » une vidéo pour toi, donc :
- **Validation avant publication** : les vidéos d'une personne sont d'abord *en attente* ; un admin les regarde dans **Admin > Vidéos** (Regarder, Approuver, Supprimer). Après 3 vidéos publiées sans aucun avertissement, la personne devient « de confiance » et publie directement. Les admins publient directement. `VIDEO_REVIEW=off` désactive la validation (déconseillé).
- **Signalement** : bouton ⚑ sur les shorts et « Signaler » dans le lecteur. À 3 signalements de personnes différentes, la vidéo est masquée automatiquement jusqu'à décision d'un admin (Admin > Signalements ou Admin > Vidéos).
- Le titre et la description passent par le dictionnaire de mots interdits. Chaque envoi demande de certifier avoir les droits sur la vidéo.
- Supprimer une vidéo (ou un compte) supprime aussi le fichier du stockage. Une vidéo masquée reste accessible à qui connaît son adresse exacte (longue et aléatoire) : supprime-la pour qu'elle disparaisse vraiment.
- Les vidéos de personnes que tu as bloquées n'apparaissent plus dans tes fils.
- Tu es responsable de ce qui est hébergé sur ton site : retire rapidement tout contenu illégal, et ajoute des mentions légales et un moyen de te contacter.
- Nouveaux trophées : Réalisateur, Créateur de contenu, Succès d'audience.

### Cadeaux et virements
Dans **Boutique > Cadeaux**, ou avec le bouton 🎁 en haut d'une discussion privée :
- **Virement de points** : envoie des points à quelqu'un (maximum 500 par virement, 1000 par jour par défaut).
- **Offrir un objet** : choisis un objet de la boutique (bouton « Offrir » sur chaque objet, ou depuis l'onglet Cadeaux). Tu le paies au prix de la boutique ; il arrive dans la collection de la personne, qui l'équipe quand elle veut. On ne peut pas offrir un objet que la personne possède déjà.
- La personne est prévenue en direct (« Untel t'a offert … »), ou à sa prochaine connexion, et retrouve tout dans l'**historique** de Boutique > Cadeaux. Un petit message de 100 caractères peut accompagner l'envoi (il passe par la modération).
- **Les points et les objets sont virtuels et n'ont aucune valeur réelle.** Un envoi ne peut pas être annulé. Ne vends pas de points contre de l'argent : ce n'est pas prévu et c'est la porte ouverte aux arnaques.
- **Garde-fous contre les abus** (comptes multiples qui se passent des points) : compte de plus de 24 h, plafond par envoi et par jour, pas d'envoi à soi-même, à une personne bloquée ou qui t'a bloqué, ni quand on est en sourdine. Tu peux ajouter des frais sur les virements avec `TRANSFER_FEE_PERCENT`.
- **Admin** : tes points sont illimités, donc tes envois ne te coûtent rien et n'ont pas de limite (pratique pour récompenser quelqu'un). Admin > Journal liste les 100 derniers virements et cadeaux pour repérer les abus.
- Nouveaux trophées : Généreux et Mécène.

### Images dans les discussions
Le bouton **📷** à gauche du champ de message envoie une image dans une discussion privée ou un groupe (la légende éventuelle est le texte déjà tapé). Touche l'image pour l'agrandir.
- **Rien à configurer, rien à payer** : l'image est réduite à 1280 px et recompressée en JPEG par le navigateur (cela retire aussi la localisation GPS des photos), puis stockée dans ta base PostgreSQL. Les GIF animés deviennent des images fixes.
- **Elle n'est visible que par les personnes de la discussion** (et les admins pour la modération) : elle est téléchargée avec le jeton de connexion, il n'existe aucun lien public.
- **Ta base gratuite a un espace limité** : vérifie sa taille chez ton hébergeur. Pour ne pas la remplir, les images sont supprimées après 14 jours (le message reste, avec « Image expirée »), chaque personne est limitée à 20 images par jour et 20 Mo en tout. Admin > Statistiques affiche l'espace d'images utilisé. Pour beaucoup d'images, il faudra un vrai stockage (voir Vidéos).
- **Garde-fous contre les abus** : compte de plus d'1 h, pas d'image en message privé à quelqu'un avec qui on n'a pas encore échangé de message, pas d'envoi en sourdine, images bloquées pour les personnes qui t'ont bloqué, format vérifié sur le contenu du fichier (JPEG, PNG, WebP seulement).
- **Modération** : aucun outil gratuit ne peut analyser les images à ta place. Le bouton « Signaler » sous un message fonctionne sur les images ; dans Admin > Signalements, « Voir l'image » l'affiche. Surveille les signalements et supprime ou bannis rapidement en cas de contenu choquant ou illégal : tu es responsable de ce qui circule sur ton site.

### Thèmes de saison (Noël, Pâques, Halloween)
Admin > **Thème** : un **curseur** à 5 positions : Auto, Classique, Noël 🎄, Pâques 🐣, Halloween 🎃.
- Déplace le curseur pour voir un **aperçu** (toi seul le vois, il disparaît quand tu changes de page ou cliques sur « Annuler l'aperçu »). Clique sur **Appliquer pour tout le monde** : le style change tout de suite chez toutes les personnes connectées, et dès l'écran de connexion pour les autres.
- Chaque thème change les couleurs de l'appli, ajoute une guirlande colorée en haut de l'écran, un petit emoji à côté du logo et des éléments qui tombent doucement (flocons pour Noël, chauves-souris et citrouilles pour Halloween, œufs et fleurs pour Pâques).
- **Auto** suit la date : Halloween du 15 octobre au 1er novembre, Noël du 1er décembre au 6 janvier, Pâques de 2 semaines avant jusqu'au lundi de Pâques (la date de Pâques est calculée chaque année). Le reste de l'année : style classique.
- Les animations sont coupées pour les personnes qui ont activé « réduire les animations » dans leur téléphone ou ordinateur.
- Pour modifier un thème ou en ajouter un : les couleurs sont dans `public/style.css` (blocs `html[data-theme="..."]`), les emojis qui tombent dans `public/app.js` (`THEME_FX`) et la liste des thèmes dans `server.js` (`THEMES`).

### Polices
Titres en **Playfair Display** (élégance dorée) et texte en **Inter** (lisibilité maximale sur écran, accents français inclus), chargées depuis Google Fonts. Si le chargement échoue, le site utilise les polices du système sans rien casser. Pour les changer : modifie le lien Google Fonts dans `public/index.html` et les variables `--serif` et `--sans` au début de `public/style.css`.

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
- **Dictionnaire complet** (`badwords.js`) : environ 390 mots, 170 expressions et 9 racines couvrant le français, l'anglais, l'espagnol, le portugais, l'italien, l'allemand, le turc, l'arabe, le russe et le polonais (translittérés), classés en 3 niveaux : **grave** (racisme, homophobie, haine, menaces, incitation au suicide), **insulte** (injures) et **grossier** (vulgarités et insultes légères).
- **Niveau réglable en direct** dans Admin > Mots, sans redéployer : **Souple** = propos graves seulement ; **Normal** (par défaut) = graves + insultes ; **Strict** = + langage grossier. Variable `MODERATION_LEVEL` sur Render pour le niveau de départ.
- **Le filtre repère les contournements** : accents et majuscules ignorés, chiffres-lettres (`c0nnard`), lettres espacées ou séparées (`c o n n a r d`, `c.o.n.n.a.r.d`), lettres répétées (`connnnard`), chiffres collés (`salope123`), pluriels. Il ne bloque pas les mots courants qui contiennent un mot interdit (`salopette`, `Conan`, `Niger`, `tant pis`, `retard`, `douche`, `pédale de frein`…).
- **Contextes** : les messages utilisent tout le dictionnaire. Les **séries de cartes** ignorent le niveau « grossier » et une liste de mots tolérés en cours (nazi en histoire, dyke en géologie, bitch en biologie, boche en histoire de 14-18, menaces citées…). Les **pseudos et noms de groupe** bloquent tout.
- **Gérer les mots toi-même** (Admin > Mots) : ajouter un mot ou une expression à bloquer (avec son niveau ; `mot*` = tous les mots qui commencent ainsi), **autoriser** un mot bloqué à tort (faux positif), supprimer un de tes mots, et **tester un texte** pour voir ce qui serait bloqué dans un message, une série ou un pseudo.
- Mots ambigus à connaître en mode Strict : `bite` (aussi le mot anglais), `cum` (latin), `cul`. Autorise-les dans Admin > Mots si besoin. Pour ajouter des mots sans l'interface : variable `BANNED_WORDS` (ils sont traités comme des insultes) ; pour en autoriser : `ALLOWED_WORDS`.
- **Majuscules et répétitions** : un message écrit presque entièrement en majuscules (25 lettres ou plus) ou avec un caractère répété 20 fois est refusé, sans avertissement.
- **Anti-flood** : plus de 8 messages en 10 secondes = message refusé (sans sanction).
- **Anti-spam** : même message envoyé 3 fois en 30 secondes, ou plus de 3 liens dans un message = message refusé + avertissement.
- **Avertissements** : une insulte, un langage grossier, trop de liens ou un message répété = 1 avertissement ; un propos **grave** (haine, menace) = **2 avertissements**. À chaque palier de 3 : sourdine de 30 min (puis 60 min au palier 6) ; à 9 : bannissement automatique. Un admin peut débannir (cela remet le compteur à zéro).
- **Signalements** : chaque utilisateur peut signaler un message reçu ou une série publiée. Une série signalée par 3 personnes différentes est masquée automatiquement jusqu'à décision d'un admin.
- Une personne en sourdine ne peut ni envoyer de message ni publier de série.

Aucun dictionnaire n'est parfait : surveille Admin > Journal les premiers jours et ajuste avec Admin > Mots.

### Toutes les variables Render (Environment)
Service Render > **Environment** > **Add Environment Variable** > **Save changes** (le service redémarre tout seul). Ne mets jamais ces valeurs dans le code ni sur GitHub.

| Clé | Obligatoire ? | Exemple | À quoi ça sert (valeur par défaut) |
|---|---|---|---|
| `DATABASE_URL` | **Oui** | `postgres://user:mdp@hote/base` | Adresse de la base PostgreSQL (Neon, Supabase…) |
| `JWT_SECRET` | **Oui** | une longue phrase au hasard | Sécurise les connexions. Si elle change, tout le monde doit se reconnecter |
| `PORT` | Non | | Fourni par Render, n'y touche pas |
| `ADMIN_USERNAME` | Recommandé | `admin_sigma` | Pseudo du compte admin (3 à 20 caractères : lettres, chiffres, `_`) |
| `ADMIN_PASSWORD` | Recommandé | 8 caractères minimum | Mot de passe admin, réappliqué à chaque démarrage. Inutile avec la connexion Sigma Exchange |
| `SIGMA_LOGIN_URL` | Non | adresse de la route de connexion de Sigma Exchange | Active la connexion avec le compte Sigma Exchange. Vide = comptes propres à Sigma Chat |
| `SIGMA_FIELD_USER` | Non | `username` | Nom du champ « identifiant » attendu par Sigma Exchange (`username`) |
| `SIGMA_FIELD_PASS` | Non | `password` | Nom du champ « mot de passe » attendu par Sigma Exchange (`password`) |
| `MODERATION_LEVEL` | Non | `normal` | Niveau de départ : `souple`, `normal` ou `strict`. Le réglage fait ensuite dans Admin > Mots est prioritaire (`normal`) |
| `BANNED_WORDS` | Non | `mot1,mot2` | Mots interdits en plus du dictionnaire, traités comme des insultes (aucun) |
| `ALLOWED_WORDS` | Non | `mot1,mot2` | Mots à autoriser malgré le dictionnaire (aucun) |
| `POINTS_DAILY_CAP` | Non | `200` | Plafond de points gagnés par jour et par personne (`200`) |
| `TRANSFER_MAX` | Non | `500` | Points maximum par virement (`500`) |
| `TRANSFER_DAILY_MAX` | Non | `1000` | Points maximum envoyés par jour et par personne, virements et valeur des cadeaux compris (`1000`) |
| `TRANSFER_MIN_AGE_HOURS` | Non | `24` | Ancienneté minimale du compte pour envoyer des points ou des cadeaux, en heures (`24`) |
| `TRANSFER_FEE_PERCENT` | Non | `5` | Frais sur les virements de points, en %, payés en plus par l'expéditeur (`0`) |
| `IMAGE_MAX_KB` | Non | `1500` | Poids maximum d'une image envoyée, en Ko, après compression (`1500`) |
| `IMAGE_DAILY_LIMIT` | Non | `20` | Images envoyées par jour et par personne (`20`) |
| `IMAGE_QUOTA_MB` | Non | `20` | Espace d'images total par personne, en Mo (`20`) |
| `IMAGE_MIN_AGE_HOURS` | Non | `1` | Ancienneté minimale du compte pour envoyer des images, en heures (`1`) |
| `IMAGE_RETENTION_DAYS` | Non | `14` | Durée de conservation des images en jours, `0` = pour toujours (`14`) |
| `S3_ENDPOINT` | Pour les vidéos | `https://s3.us-west-004.backblazeb2.com` | Adresse S3 du stockage |
| `S3_BUCKET` | Pour les vidéos | `sigma-videos` | Nom du bucket |
| `S3_ACCESS_KEY_ID` | Pour les vidéos | | Identifiant de la clé d'accès (keyID chez Backblaze) |
| `S3_SECRET_ACCESS_KEY` | Pour les vidéos | | Clé secrète (applicationKey chez Backblaze) |
| `S3_PUBLIC_URL` | Pour les vidéos | `https://f004.backblazeb2.com/file/sigma-videos` | Adresse publique de lecture, sans `/` final |
| `S3_REGION` | Non | `us-west-004` | Région du stockage (`auto`, adapté à Cloudflare R2) |
| `S3_PATH_STYLE` | Non | `false` | Mets `false` seulement pour AWS S3 (`true`) |
| `VIDEO_SHORT_MAX_MB` | Non | `60` | Poids maximum d'un short, en Mo (`60`) |
| `VIDEO_LONG_MAX_MB` | Non | `200` | Poids maximum d'une vidéo longue, en Mo (`500`) |
| `VIDEO_LONG_MAX_MIN` | Non | `30` | Durée maximum d'une vidéo longue, en minutes (`30`) |
| `VIDEO_USER_QUOTA_MB` | Non | `300` | Espace vidéo maximum par personne, en Mo (`2000`) |
| `VIDEO_DAILY_LIMIT` | Non | `5` | Nombre maximum de vidéos envoyées par jour et par personne (`5`) |
| `VIDEO_REVIEW` | Non | `off` | `off` = publication sans validation par un admin, déconseillé (`on`) |

Les 5 variables `S3_...` sont toutes nécessaires pour activer l'**envoi de fichiers** ; les liens YouTube fonctionnent sans aucune variable. Si tu déploies avec `render.yaml` (Blueprint), certaines (`JWT_SECRET`, `MODERATION_LEVEL`, `POINTS_DAILY_CAP`) y ont déjà une valeur ; les autres sont à remplir à la main dans Render.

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
