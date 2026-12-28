# Elen Docs — générer l'installateur Windows (.exe)

Le code natif (`src-tauri/`) compile et ses tests Rust passent (vérifié sous Linux).
L'installateur lui-même doit être produit sur **Windows**.

## Prérequis (une seule fois)
1. Node.js ≥ 20.19
2. Rust (https://rustup.rs) avec la cible MSVC par défaut
3. « Outils de génération Visual Studio » avec la charge de travail *Développement Desktop en C++*
4. WebView2 (déjà présent sur Windows 11)

## Commandes
```powershell
npm install
copy .env.example .env      # puis renseignez ALLOWED_ORIGINS (et l'IA si voulue)

# Développement : API + Vite + fenêtre Tauri
npm run tauri:dev

# Installateur : src-tauri\target\release\bundle\nsis\Elen Docs_0.1.0_x64-setup.exe
$env:VITE_API_BASE = "https://api.votre-domaine.example"
npm run tauri:build
```

`VITE_API_BASE` est indispensable pour l'application Windows : elle doit joindre votre serveur en ligne.

## À régler avant diffusion
- `src-tauri/tauri.conf.json` → `connect-src` accepte actuellement tout `https:` ; remplacez par l'URL exacte de votre API.
- Signature de code (certificat) : sans elle, Windows SmartScreen avertira les utilisateurs.
- Mises à jour automatiques : non activées (aucun serveur de mise à jour défini).
