# TalentFlow AI

Plateforme RH qui **lit automatiquement les documents des employés et des candidats** (CV, fiches de paie, contrats, pièces d'identité, virements…), en extrait les données avec l'IA et permet de **rechercher les profils** et de les **comparer aux postes à pourvoir**.

Backend Node.js (Express) + base SQL Server + OpenAI, interface web en italien.

## Fonctionnalités

- **Import en masse** (jusqu'à 30 fichiers : PDF, DOCX, images) avec file d'attente et progression en temps réel (Socket.IO).
- **Extraction de texte** : PDF, Word (mammoth) et OCR des images (Tesseract, italien + anglais), lecture des zones MRZ des passeports.
- **Classification et extraction de champs par IA** (GPT) : type de document, nom, dates, montants, compétences…
- **Profils de personnes** consolidés : compétences, expériences, formations, langues.
- **Recherche sémantique** (embeddings OpenAI + recherche floue) dans tous les documents.
- **Matching postes ↔ profils** avec score et analyses générées par IA.
- **Tableaux de bord** et exports CSV / Word.
- **Authentification** par session JWT (cookie httpOnly) et mots de passe hachés (bcrypt).

## Prérequis

- Node.js **20+**
- SQL Server (TCP/IP activé)
- Une clé API OpenAI

## Installation

```bash
npm install
cp .env.example .env      # puis remplissez DB_PASSWORD, OPENAI_API_KEY, INITIAL_ADMIN_PASSWORD
npm run bootstrap         # génère SESSION_SECRET et vérifie .env
npm run setup             # crée le schéma de la base
npm run ensure-admin      # crée le compte administrateur
npm start
```

Ouvrez ensuite http://localhost:3000 (ou le `PORT` choisi).

Sous Windows, **double-cliquez sur `START.cmd`** : il fait toutes ces étapes automatiquement.

## Scripts utiles

| Commande | Rôle |
|---|---|
| `npm start` / `npm run dev` | Lance le serveur (dev = rechargement auto) |
| `npm test` | Lance les tests unitaires |
| `npm run doctor` | Diagnostic (.env, base de données, comptes) |
| `npm run users` | Liste les comptes — `node scripts/users.js set <user> "<mdp>"` pour en créer / réinitialiser un |

## Structure

```
├── server.js              # Point d'entrée Express + Socket.IO
├── START.cmd              # Lanceur Windows tout-en-un
├── src/
│   ├── ai/                # Client OpenAI, prompts, embeddings, index vectoriel
│   ├── extract/           # Extraction texte / OCR / MRZ
│   ├── routes/            # API : auth, upload, documents, profils, postes
│   ├── services/          # File d'attente, recherche, matching, analytics…
│   └── db.js, db_setup.js # Connexion et schéma SQL Server
├── public/                # Interface web (HTML/CSS/JS)
├── scripts/               # Outils d'installation et d'administration
└── tests/                 # Tests unitaires
```

## Données et confidentialité

Les documents importés et les fichiers générés sont stockés dans `storage/`, et les secrets dans `.env` : **ces deux éléments sont exclus du dépôt** (`.gitignore`).

## Technologies

Node.js · Express · SQL Server (mssql) · OpenAI · Tesseract.js · Socket.IO · JWT · bcrypt
