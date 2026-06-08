# France Student AI — API Wrapper

Wrapper Node.js pour automatiser l'authentification et le chat avec l'IA France Student via HTTP.

## Structure du projet
- [main.js](main.js) : serveur HTTP exposant les endpoints `/api/login` et `/api/chat`.
- [loginService.js](loginService.js) : module d'authentification HTTP-only (pas de Playwright).
- [package.json](package.json) : dépendances du projet (aucune actuellement).
- `.env` : variables d'environnement (credentials, URLs).

- `/api/chat` peut utiliser uniquement les variables du fichier `.env`.
- Si tu appelles d'abord `/api/login`, les identifiants sont aussi mémorisés en mémoire pour les appels suivants.
- `/api/login` est utile pour vérifier le statut de connexion, mais il n'est pas obligatoire avant `/api/chat`.

## Prérequis
- Node.js (version 14+)
- Identifiants France Student valides

## Installation & démarrage

```bash
# Installer les dépendances
npm install

# Configurer les identifiants dans .env
cp .env.example .env
# Éditer .env avec LOGIN_USER et LOGIN_PASS

# Démarrer le serveur
npm start
# ou
node main.js
```

Le serveur écoute par défaut sur `http://127.0.0.1:3000`.

## Endpoints

### `POST /api/login`

Vérifier si l'utilisateur est bien connecté.

**Requête** :
```json
{
  "username": "user@example.com",
  "password": "password"
}
```

**Réponse** :
```json
{
  "ok": true,
  "connected": true
}
```

ou

```json
{
  "ok": false,
  "connected": false,
  "error": "..."
}
```

**Notes** :
- Les identifiants sont optionnels si une session est en cache (TTL 15 min).

---

### `POST /api/chat`

Envoyer un message à l'IA et recevoir la réponse en SSE.

**Requête** :
```json
{
  "message": "Bonjour, combien font 1 + 1 ?",
  "newChat": true,
  "llmId": 101,
  "agentId": 101,
  "enableCanvas": false,
  "enableWebSearch": false,
  "images": [],
  "isIncognito": false,
  "isPrivate": true
}
```

**Paramètres** :
- `message` (requis) : question ou instruction pour l'IA
- `newChat` (booléen, défaut `true`) : créer une nouvelle conversation ou ajouter à une existante
- `chatId` (string) : UUID de la conversation existante (obligatoire si `newChat: false`)
- `llmId` (nombre ou string, défaut `101`) : ID du LLM à utiliser pour une nouvelle conversation
- `agentId` (nombre ou string, défaut `101`) : ancien nom du même paramètre, conservé pour compatibilité. Si `llmId` et `agentId` sont fournis ensemble, `llmId` est prioritaire.
- `enableCanvas`, `enableWebSearch`, `images`, `isIncognito`, `isPrivate` : options avancées

- **Authentification** :
- Si `LOGIN_USER` et `LOGIN_PASS` sont présents dans `.env`, `/api/chat` peut fonctionner sans envoyer `username` et `password`.
- Si une session a déjà été créée via `/api/login`, `/api/chat` peut réutiliser les identifiants mémorisés en mémoire.
- Si aucune de ces sources n'est disponible, il faut fournir `username` et `password` dans la requête ou les ajouter au fichier `.env`.

**Réponse** (SSE) :
```
event:completed
data:{"chat_id":"...","message":{"role":"assistant","content":"1 + 1 = 2",...}}
```

**Exemple avec curl** :

```bash
# Nouvelle conversation
curl -X POST http://127.0.0.1:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message":"Bonjour"}'

# Nouvelle conversation avec choix du LLM
curl -X POST http://127.0.0.1:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message":"Bonjour","llmId":101}'

# Ajouter à une conversation existante
curl -X POST http://127.0.0.1:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{
    "message": "Quelle est ta réponse ?",
    "newChat": false,
    "chatId": "7866d6ea-3699-40be-8dca-c67609ed14c6"
  }'
```

## Variables d'environnement

Créer un fichier `.env` à la racine :

```bash
LOGIN_USER=user@example.com
LOGIN_PASS=password
PORT=3000
IA_URL=https://ia.francestudent.org
```

## Fonctionnement interne

1. **Authentification** : HTTP POST → `my.francestudent.org/login` (CSRF + credentials)
2. **Session IA** : GET `ia.francestudent.org/login` + OAuth authorize flow
3. **Chat** : Échange cookies IA → Bearer token → POST `/chats/stream` (SSE)
4. **Cache** : Sessions valides en cache mémoire pendant 15 minutes

## Dépannage

| Erreur | Cause | Solution |
|--------|-------|----------|
| `401 Unauthorized` | Credentials invalides | Vérifier `LOGIN_USER` et `LOGIN_PASS` |
| `502 Bad Gateway` | Token Bearer introuvable | Vérifier la connexion à `ia.francestudent.org` |
| `400 Bad Request` | Paramètres manquants | Vérifier `message` et `chatId` (si `newChat: false`) |

## Architecture

- **Sans Playwright** : utilise uniquement Node HTTPS pour parser les formulaires et les cookies
- **HTTP-only** : automatisation complète des flux d'authentification et chat via REST
- **Cache in-memory** : réduit les appels d'authentification répétés
- **SSE streaming** : réponses de l'IA streamées en temps réel

## Prochaines étapes

- Persister le cache de session sur disque (fichier JSON ou Redis)
- Supporter WebSocket pour le streaming bidirectionnel
- Ajouter des logs structurés (Winston, Pino)
- Tester avec d'autres modèles IA (`agentId` différents)

## Licence

Voir LICENSE si présent.
