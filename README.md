# France Student AI — API Wrapper

Wrapper Node.js pour automatiser l'authentification, le chat, la gestion des fichiers et la récupération des modèles/agents disponibles avec l'IA France Student via HTTP.

Le projet expose aussi une API **OpenAI compatible** utilisable par Cline via `/v1/models` et `/v1/chat/completions`, ainsi qu'une façade **Anthropic compatible** pour Claude Code via `/v1/messages`.

## Structure du projet
- [main.js](main.js) : serveur HTTP exposant les endpoints `/api/login`, `/api/chat`, `/api/agents`, `/api/files`, `/api/files/upload`, `/v1/models` et `/v1/chat/completions`.
- [loginService.js](loginService.js) : module d'authentification HTTP-only (pas de Playwright).
- [chatService.js](chatService.js) : module de chat IA et récupération du token Bearer IA.
 - [agentsService.js](agentsService.js) : module de récupération des modèles/agents disponibles via `GET /chats/agents` France Student.
 - [chatDetailsService.js](chatDetailsService.js) : module de récupération brute d'une conversation via `GET /chats/:chatId`.
- [openaiCompatService.js](openaiCompatService.js) : couche de compatibilité OpenAI pour Cline et autres clients compatibles.
- [filesService.js](filesService.js) : module de listing et upload de fichiers via l'API France Student.
- [package.json](package.json) : dépendances du projet (aucune actuellement).
- `.env` : variables d'environnement (credentials, URLs).

- `/api/chat` peut utiliser uniquement les variables du fichier `.env`.
- `/api/agents` peut utiliser uniquement les variables du fichier `.env` ou la session déjà en cache.
- `/api/files` et `/api/files/upload` peuvent utiliser uniquement les variables du fichier `.env` ou la session déjà en cache.
- Si tu appelles d'abord `/api/login`, les identifiants sont aussi mémorisés en mémoire pour les appels suivants.
- `/api/login` est utile pour vérifier le statut de connexion, mais il n'est pas obligatoire avant `/api/chat` ou `/api/agents`.

## Prérequis
- Node.js (version 18+)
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

### Compatibilité Anthropic / Claude Code

1. Démarrer le wrapper puis obtenir une clé locale :

```bash
curl -X POST http://127.0.0.1:3000/api/login \
  -H "Content-Type: application/json" \
  -d '{"username":"user@example.com","password":"password"}'
```

La réponse contient `apiKey` (préfixe `fs_sk_`) et `expiresAt`. La clé est aléatoire, stockée uniquement en mémoire et expire après 12 heures par défaut. Elle ne contient ni cookie ni token France Student.

2. Configurer Claude Code dans le même terminal :

```bash
export ANTHROPIC_BASE_URL="http://127.0.0.1:3000"
export ANTHROPIC_API_KEY="fs_sk_cle_retournee_par_login"
claude
```

Le wrapper accepte la clé dans `x-api-key` ou `Authorization: Bearer ...`. `POST /v1/messages` supporte les réponses JSON, le streaming SSE Anthropic, les blocs `tool_result` et une adaptation des appels d'outils. Comme le moteur France Student n'expose pas nativement le protocole d'outils Anthropic, les outils sont décrits dans le prompt et leur fiabilité dépend du modèle sélectionné.

Les outils `Read`, `Bash`, `Edit`, etc. sont exécutés localement par **Claude Code**, jamais par le wrapper ni par France Student. Claude Code doit donc être lancé dans le dossier du projet et ses demandes d’autorisation doivent être acceptées. Si Claude répond qu’il n’a pas accès aux outils alors qu’ils figurent dans la requête, sélectionne un agent France Student qui respecte correctement les sorties JSON structurées ; le wrapper demande au modèle un bloc `tool_use`, mais ne peut pas forcer un modèle qui refuse de suivre ce protocole.

Le wrapper détecte aussi les refus explicites du type « je n’ai pas accès à Read/Bash/Edit » et effectue automatiquement une seconde requête corrective avec la liste exacte des outils transmis par Claude Code. Pour diagnostiquer les sous-agents `Explore`, lance Claude Code avec son mode verbeux et vérifie que leurs requêtes `/v1/messages` contiennent bien un tableau `tools` : un sous-agent qui envoie `tools: []` ne peut pas être corrigé par le wrapper.

Pour changer la durée de validité :

```bash
API_KEY_TTL_MS=43200000 npm start
```

---

### Compatibilité OpenAI / Cline

Configurer Cline avec un fournisseur **OpenAI Compatible** :

- **Base URL** : `http://127.0.0.1:3000/v1`
- **API Key** : n'importe quelle valeur non vide, par exemple `local-france-student` (elle n'est pas vérifiée par le wrapper)
- **Model ID** : un ID d'agent France Student, par exemple `101`, ou un modèle retourné par `GET /v1/models`

> Les identifiants France Student doivent être présents dans `.env` (`LOGIN_USER` / `LOGIN_PASS`) ou déjà mémorisés via `/api/login`.

#### `GET /v1/models`

Retourne les agents France Student au format OpenAI :

```bash
curl http://127.0.0.1:3000/v1/models \
  -H "Authorization: Bearer local-france-student"
```

Réponse :

```json
{
  "object": "list",
  "data": [
    {
      "id": "101",
      "object": "model",
      "created": 0,
      "owned_by": "france-student"
    }
  ]
}
```

#### `POST /v1/chat/completions`

Endpoint principal consommé par Cline.

Requête non-streaming :

```bash
curl -X POST http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer local-france-student" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "101",
    "messages": [
      {"role": "user", "content": "Bonjour, réponds en une phrase."}
    ],
    "stream": false
  }'
```

Réponse :

```json
{
  "id": "chatcmpl-...",
  "object": "chat.completion",
  "created": 0,
  "model": "101",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "..."
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 0,
    "completion_tokens": 0,
    "total_tokens": 0
  }
}
```

Le mode streaming OpenAI est aussi supporté (`"stream": true`) et renvoie des événements SSE `chat.completion.chunk` terminés par `data: [DONE]`.

Alias également disponibles : `/models` et `/chat/completions`.

---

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
  "connected": true,
  "apiKey": "fs_sk_...",
  "expiresAt": "2026-07-31T...Z"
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

---

### `GET /api/agents`

Récupérer la liste des modèles/agents disponibles depuis France Student.

Cet endpoint :
1. réutilise la session France Student en cache ou s'authentifie avec `LOGIN_USER` / `LOGIN_PASS`,
2. récupère le token Bearer IA via `ia.francestudent.org/api/auth/api-token`,
3. appelle `GET https://api.francestudent.org/chats/agents`,
4. renvoie directement la réponse JSON de France Student.

**Requête** : aucun body.

**Exemple avec curl** :

```bash
curl http://127.0.0.1:3000/api/agents
```

**Erreurs possibles** :
- `502` si l'authentification France Student échoue.
- `502` si le token Bearer IA ne peut pas être récupéré.
- `500` si une erreur interne survient ou si la réponse de France Student n'est pas un JSON valide.

---

### `GET /api/files`

Récupérer la liste des fichiers disponibles depuis France Student.

Cet endpoint :
1. réutilise la session France Student en cache ou s'authentifie avec `LOGIN_USER` / `LOGIN_PASS`,
2. récupère le token Bearer IA via `ia.francestudent.org/api/auth/api-token`,
3. appelle `GET https://api.francestudent.org/files`,
4. renvoie directement la réponse de France Student.

**Exemple avec curl** :

```bash
curl http://127.0.0.1:3000/api/files
```

---

### `GET /api/chats/:chatId`

Récupérer une conversation existante par son UUID. Cet endpoint reproduit l'appel `GET https://api.francestudent.org/chats/:chatId` : il récupère le Bearer IA à partir de la session du wrapper et retransmet le corps de réponse **sans le parser ni le reformater**, avec le même code HTTP que l'API France Student.

Les cookies de tracking présents dans le curl navigateur ne sont pas requis. Le token Bearer n'est pas envoyé par le client local : il est obtenu depuis la session configurée avec `LOGIN_USER` et `LOGIN_PASS`.

**Exemple avec curl** :

```bash
curl http://127.0.0.1:3000/api/chats/7a1082eb-6ff8-414e-b886-b06e66b4a3e4
```

**Erreurs possibles** :
- `400` si `chatId` n'est pas un UUID valide.
- `502` si l'authentification France Student ou le Bearer IA échoue.
- `500` si le proxy local rencontre une erreur réseau.

---

### `POST /api/files/upload`

Uploader un fichier vers France Student. Le body multipart est transmis tel quel à `POST https://api.francestudent.org/files/upload` avec le token Bearer IA.

**Requête** : `multipart/form-data` avec un champ `file`.

**Exemple avec curl** :

```bash
curl -X POST http://127.0.0.1:3000/api/files/upload \
  -F "file=@./image.png"
```

**Erreurs possibles** :
- `400` si le body n'est pas en `multipart/form-data` ou s'il est vide.
- `502` si l'authentification France Student échoue ou si le token Bearer IA ne peut pas être récupéré.
- `500` si une erreur interne survient.

## Variables d'environnement

Créer un fichier `.env` à la racine :

```bash
LOGIN_USER=user@example.com
LOGIN_PASS=password
PORT=3000
IA_URL=https://ia.francestudent.org
OPENAI_DEFAULT_MODEL=101
ANTHROPIC_DEFAULT_MODEL=101
```

## Fonctionnement interne

1. **Authentification** : HTTP POST → `my.francestudent.org/login` (CSRF + credentials)
2. **Session IA** : GET `ia.francestudent.org/login` + OAuth authorize flow
3. **Agents** : Échange cookies IA → Bearer token → GET `/chats/agents`
4. **Conversation** : Échange cookies IA → Bearer token → GET `/chats/:chatId` (réponse brute)
5. **Fichiers** : Échange cookies IA → Bearer token → GET `/files` ou POST multipart `/files/upload`
6. **Chat** : Échange cookies IA → Bearer token → POST `/chats/stream` (SSE)
7. **OpenAI compatible** : conversion `messages[]` → prompt France Student, puis conversion de la réponse en `chat.completion` ou `chat.completion.chunk`
8. **Cache** : Sessions valides en cache mémoire pendant 15 minutes

## Dépannage

| Erreur | Cause | Solution |
|--------|-------|----------|
| `401 Unauthorized` | Credentials invalides | Vérifier `LOGIN_USER` et `LOGIN_PASS` |
| `502 Bad Gateway` | Token Bearer introuvable | Vérifier la connexion à `ia.francestudent.org` |
| `400 Bad Request` | Paramètres manquants | Vérifier `message` et `chatId` (si `newChat: false`) |
| `500 Internal Server Error` sur `/api/agents` | Réponse agents invalide ou erreur interne | Vérifier la disponibilité de `api.francestudent.org/chats/agents` |
| Erreur Cline `No models found` | Authentification France Student ou récupération agents impossible | Vérifier `.env`, puis tester `curl http://127.0.0.1:3000/v1/models` |

## Architecture

- **Sans Playwright** : utilise uniquement Node HTTPS pour parser les formulaires et les cookies
- **HTTP-only** : automatisation complète des flux d'authentification et chat via REST
- **Cache in-memory** : réduit les appels d'authentification répétés
- **SSE streaming** : réponses de l'IA streamées en temps réel
- **OpenAI compatible** : endpoints `/v1/models` et `/v1/chat/completions` pour Cline

## Prochaines étapes

- Persister le cache de session sur disque (fichier JSON ou Redis)
- Supporter WebSocket pour le streaming bidirectionnel
- Ajouter des logs structurés (Winston, Pino)
- Tester avec d'autres modèles IA (`agentId` différents)

## Licence

Voir LICENSE si présent.
