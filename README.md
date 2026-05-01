# France Student AI — Wrapper d'API

Ce dépôt contient un petit wrapper / utilitaire Node.js utilisé pour automatiser l'authentification et l'appel d'APIs (avec un petit usage de Playwright pour persister l'état de session).

## Structure du projet
- [main.js](main.js) : point d'entrée principal du script.
- [loginService.js](loginService.js) : module gérant l'authentification (login, récupération d'état).
- playwright_storage_state.json : (optionnel) état de session Playwright sérialisé.
- playwright_cookies.json : (optionnel) cookies exportés pour réutilisation.

## Prérequis
- Node.js (version 14+ recommandée)
- npm ou yarn

## Installation
1. Cloner le dépôt.
2. Installer les dépendances si un `package.json` est présent :

```bash
npm install
# ou
yarn install
```

## Utilisation
- Pour lancer l'application :

```bash
node main.js
```

- Si le projet utilise Playwright pour l'authentification, les fichiers `playwright_storage_state.json` et `playwright_cookies.json` contiennent l'état sérialisé et peuvent être réutilisés pour éviter de se reconnecter manuellement.
- Pour forcer une reconnexion propre, supprimez ces fichiers puis relancez le script.

## Développement
- Les parties clés du code : l'entrée est [main.js](main.js) ; la logique d'authentification est dans [loginService.js](loginService.js).
- Ajouter des logs ou des tests locaux selon besoin.

## Dépannage
- Erreurs d'authentification : vérifier que `playwright_storage_state.json` est valide ou la supprimer pour recréer l'état.
- Erreurs Node : vérifier la version de Node et que les dépendances sont installées.

## Prochaines étapes suggérées
- Ajouter un `package.json` (si absent) avec des scripts `start` et `login`.
- Documenter les variables d'environnement nécessaires (s'il y en a).

## Contact
Pour modifications importantes, ouvrez une issue ou contactez l'auteur du dépôt.
# France Student AI API Wrapper

Scripts to test and automate login against `ia.francestudent.org`.

## Files

- `test_login.py`: requests-based login tester that reuses `playwright_cookies.json` when available.
- `login_playwright.py`: headless Playwright login flow with optional TOTP support.
- `.env.example`: sample environment variables for Playwright login.

## Setup

Create a virtual environment and install dependencies:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m playwright install
```

## Configuration

Copy the example env file and fill in your credentials:

```bash
cp .env.example .env
```

Required variables:

- `LOGIN_USER`
- `LOGIN_PASS`

Optional variables:

- `TOTP_SECRET`: if the account uses 2FA
- `PLAYWRIGHT_STORAGE_STATE`: custom storage state file path

## Run

Headless login and cookie persistence:

```bash
.venv/bin/python login_playwright.py
```

Visible browser for debugging:

```bash
.venv/bin/python login_playwright.py --no-headless
```

Test the session reuse with `requests`:

```bash
.venv/bin/python test_login.py
```

## Output

- `playwright_cookies.json`
- `playwright_storage_state.json`

These files can be reused by later runs to avoid manual interaction.
