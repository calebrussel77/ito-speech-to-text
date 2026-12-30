# Plan d'intégration TinyASR (batch + streaming) dans ITO

> **Statut** : Plan d'architecture (aucune modification applicative appliquée).
> **Objectif** : Intégrer TinyASR comme moteur local **offline, gratuit ($0/h)** avec **mode streaming temps réel**, tout en gardant ITO **léger, rapide et réactif** (zéro impact pour les utilisateurs cloud, RAM maîtrisée, aucune saccade sur le thread principal Electron ni sur la Pill).

---

## 1. Principes de performance non négociables

1. **Coût zéro quand inutilisé (lazy sidecar)** : aucun binaire `tinyasr-worker` lancé au démarrage d'ITO, aucun modèle chargé en RAM tant qu'aucun mode n'utilise un modèle `provider: 'local'`. Un timer d'inactivité (ex. **5 min** sans dictée) termine proprement le worker pour rendre les ~97–125 Mo de RAM à l'OS.
2. **Thread principal Electron strictement non bloqué** : tout le calcul Rust/SIMD reste dans un processus natif dédié (`native/tinyasr-worker`), suivant exactement le patron déjà en place dans [lib/media/audio.ts](file:///C:/Labs/ito/lib/media/audio.ts) (`stdio: ['pipe', 'pipe', 'pipe']`).
3. **Zéro encodeur MP3 inutile** : quand le mode sélectionné est local, `ItoStreamController` **ne démarre pas** `StreamingMp3Encoder` (`startEncoder()` ignoré) et **ne prépare pas** de WAV compressé / base64 → économie immédiate de CPU et d'allocations mémoire.
4. **Audio direct en mémoire, `tinyasr` borné** : réutiliser `AudioStreamManager.onChunk()` pour alimenter le worker en blocs PCM 16 kHz mono 16 bits au fil de l'eau (même patron que `StreamingMp3Encoder`), avec une fenêtre glissante bornée côté Rust (`Session` / `Transcription`).
5. **Streaming rapide ET option précision maximale** :
   - Par défaut en streaming : `threads=2`, `low_cpu=true`, `beam=4` (**~97 Mo RAM pic**, **~26–31 % d'un cœur**, **48–326 ms** de latence au relâchement).
   - Mode batch (ou passe finale optionnelle à la demande) : `Transcription` (`threads=4`, `beam=4`, **16× RTF**, **1,6 % WER** sur `code`).
6. **UI Pill sans jank** : throttling des mises à jour `STREAMING_TRANSCRIPT_UPDATE` côté main process (max **~10–12 Hz**, soit toutes les 80–100 ms, uniquement si le texte a changé). Pas d'animation layout coûteuse dans [Pill.tsx](file:///C:/Labs/ito/app/components/pill/Pill.tsx).

---

## 2. Architecture cible

```mermaid
flowchart LR
  Mic["audio-recorder (Rust)"] -->|"PCM 16kHz mono"| ASM["AudioStreamManager"]
  ASM -->|"onChunk (si local)"| Worker["tinyasr-worker (Rust sidecar)"]
  ASM -->|"si cloud"| MP3["StreamingMp3Encoder"]
  Worker -->|"JSONL: partial / commit / final"| Ctrl["ItoStreamController"]
  Ctrl -->|"IPC throttlé (≤12 Hz)"| Pill["Pill window (preview live)"]
  Ctrl -->|"final + dictionnaire + LLM optionnel"| Insert["TextInserter"]
  Dict["useDictionaryStore / ContextGrabber"] -->|"set_context_phrases"| Worker
```

### Protocole IPC stdin/stdout du sidecar `native/tinyasr-worker`

Reprendre un protocole binaire/JSONL minimaliste inspiré de `audio-recorder` (débit minimal, zéro overhead JSON pour l'audio) :

- **En-tête stdin** : `[u8 type][u32 le len][payload]`
  - `type = 1` (**JSON command**) :
    - `{ "cmd": "load", "model": "fr-de", "lang": "fr", "threads": 2, "beam": 4, "low_cpu": true, "models_dir": "..." }`
    - `{ "cmd": "start_stream", "lang": "fr", "hotwords": ["Ito", "transcription.tsx", ...] }`
    - `{ "cmd": "start_batch", "lang": "fr", "hotwords": [...] }`
    - `{ "cmd": "finish" }`
    - `{ "cmd": "cancel" }`
    - `{ "cmd": "detect_lang", "allowed": ["fr", "en", "es"] }` (pour `mode.language === 'auto'`)
  - `type = 2` (**PCM audio**) : octets bruts `i16 LE` 16 kHz mono (convertis en `f32` côté Rust sans allocation par bloc grâce à un buffer réutilisé).
- **Sortie stdout** (JSONL, une ligne par événement) :
  - `{ "type": "ready", "langs": ["fr", "de"], "load_ms": 448 }`
  - `{ "type": "partial", "open": "...", "tail": "..." }`
  - `{ "type": "commit", "text": "..." }`
  - `{ "type": "final", "text": "...", "finish_ms": 162, "duration_ms": 20000 }`
  - `{ "type": "lang", "code": "fr", "prob": 0.93 }`
  - `{ "type": "error", "message": "..." }`

---

## 3. Gestion des modèles (packs téléchargés à la demande, pas dans l'installeur)

- **Ne pas alourdir l'installeur** Electron (chaque pack fait ~31 Mo gzippé).
- Stocker les modèles décompressés dans `path.join(app.getPath('userData'), 'models', 'tinyasr')` :
  - Socle commun (~8 Mo décompressé) : `silero_vad.onnx` (2,1 Mo), `tinypar.tpar` (0,8 Mo), et `tinylid.bin` (4,2 Mo, uniquement si `auto` est utilisé).
  - Pack FR : `fr-de.tzf` (35,3 Mo, couvre `fr`).
  - Pack EN/ES : `en-es-it-pt.tzf` (35,2 Mo, couvre `en` et `es` — un seul pack pour deux langues d'ITO !).
- Téléchargement **à la demande** depuis Hugging Face (`TelegramMessenger/TinyASR`) avec vérification SHA-256, écriture atomique (`.tmp` → `rename`), progression IPC et bouton de suppression pour libérer le disque.
- Résoudre le modèle selon `mode.language` ([modeLanguages.ts](file:///C:/Labs/ito/lib/constants/modeLanguages.ts)) :
  - `fr` → `fr-de.tzf`
  - `en` | `es` → `en-es-it-pt.tzf`
  - `auto` → `tinylid.bin` sur les ~2–3 premières secondes de parole (uniquement si les 2 packs sont installés), puis verrouillage sur le bon pack.
- **Un seul pack en RAM à la fois** : si l'utilisateur change de langue (`fr` → `en`), décharger `fr-de.tzf` avant de charger `en-es-it-pt.tzf` (évite de doubler l'empreinte à ~220 Mo).

---

## 4. Fichiers exacts à créer / modifier

Référence issue de l'audit complet du dépôt (`app/`, `lib/`, `native/`, packaging) :

### A. Natif (Rust)
- **Créer** `native/tinyasr-worker/` (`Cargo.toml`, `src/main.rs`) :
  - Dépendance locale ou vendored/pinned sur `dkaraush/tinyasr` (Apache 2.0, 0 dépendance externe — ne gonfle ni `Cargo.lock` ni le temps de build).
  - Réutilise `tinyasr::{Models, Session, Transcription, lid::Model}` + `tinypar` + `silero_vad`.
  - Prend en charge `start_stream`, `start_batch`, `finish`, `cancel`, `set_context_phrases`, et décharge proprement les sessions sur `cancel`.
  - Vérifier l'existence des flags SIMD (`AVX2` x86_64, `NEON`/`dotprod` ARM64 macOS) en release.
- **Modifier** [native/Cargo.toml](file:///C:/Labs/ito/native/Cargo.toml) : ajouter `"tinyasr-worker"` dans `workspace.members`.
- **Modifier** [electron-builder.config.js](file:///C:/Labs/ito/electron-builder.config.js) : ajouter `'tinyasr-worker'` dans `nativeBinaries` (~1,7 Mo par plateforme).

### B. Catalogue & routage (TypeScript `lib/`)
- **Modifier** [lib/constants/modelCatalog.ts](file:///C:/Labs/ito/lib/constants/modelCatalog.ts) :
  - Ajouter `'local'` à `CatalogProvider` et `PROVIDER_LABELS` (`local: 'Local'`).
  - Ajouter `'telegram'` (ou `'tinyasr'`) à `ModelLab`.
  - Ajouter deux entrées dans `VOICE_MODELS` :
    - `tinyasr-stream` (`slug: 'tinyasr/stream'`, `provider: 'local'`, `price: '$0 / h'`, `speed: 5`, `accuracy: 4`, `note: 'Offline live streaming (~97 MB)'`)
    - `tinyasr-local` (`slug: 'tinyasr/batch'`, `provider: 'local'`, `price: '$0 / h'`, `speed: 4`, `accuracy: 5`, `note: 'Offline high accuracy (~125 MB)'`)
- **Modifier** [lib/main/transcription/transcriptionRouter.ts](file:///C:/Labs/ito/lib/main/transcription/transcriptionRouter.ts) :
  - Ajouter `'local'` à `TranscriptionPath`.
  - Si `voiceModelProvider === 'local'` et `!identifySpeakers` et le modèle est installé → router directement vers `'local'` (sans plafond de taille `GROQ_MAX_BYTES` / `OPENROUTER_MAX_BYTES` !).
  - Si `identifySpeakers === true` → conserver le routage diarisation (`deepgram` / `google` / etc.), TinyASR ne diarise pas.
  - Si les fichiers modèle manquent → fallback propre vers Groq (comme les autres fournisseurs sans clé) + notification claire.
- **Créer** `lib/main/transcription/TinyAsrService.ts` (+ `.test.ts`) :
  - Gère le cycle de vie du sidecar via `getNativeBinaryPath('tinyasr-worker')` ([native-interface.ts](file:///C:/Labs/ito/lib/media/native-interface.ts)).
  - File de commandes sérialisée, timeout de sécurité, auto-redémarrage si crash, **idle shutdown après 5 min**.
  - Exposition propre d'un événement `onPartial` throttlé à ~10–12 Hz et de `startStream()` / `pushPcm()` / `finish()` / `cancel()`.
- **Créer** `lib/main/transcription/tinyAsrModelManager.ts` (+ `.test.ts`) :
  - Vérifie présence/intégrité SHA-256, télécharge et décompresse (via `zlib.createGunzip` natif Node/Bun, zéro dépendance) les packs dans `userData/models/tinyasr`.
- **Modifier** [lib/main/itoStreamController.ts](file:///C:/Labs/ito/lib/main/itoStreamController.ts) :
  - Dans `initialize(mode)` : si le modèle est `local`, ne pas lancer `startEncoder()`, mais démarrer `tinyAsrService.startStream()` (en mode `tinyasr-stream`) ou laisser bufferiser pour `batch` (en mode `tinyasr-local`), avec les `hotwords` extraits de `vocabularyWords` / `dictionaryEntries`.
  - Sur `cancelTranscription()` : envoyer `cancel` au sidecar immédiatement.
  - Au relâchement (`processLocalTranscription()`) : récupérer `final` (48–326 ms en streaming !), passer ensuite `applyDictionaryCorrections()` ([DictionaryCorrector.ts](file:///C:/Labs/ito/lib/main/transcription/DictionaryCorrector.ts)) et le LLM du mode si `mode.useLlm === true`.
  - En cas d'échec/crash du sidecar : fallback automatique vers Groq sur le `audioChunks` déjà en mémoire (la dictée n'est **jamais perdue** !).
- **Modifier** [lib/main/recordingStateNotifier.ts](file:///C:/Labs/ito/lib/main/recordingStateNotifier.ts) et [lib/types/ipc.ts](file:///C:/Labs/ito/lib/types/ipc.ts) :
  - Ajouter `STREAMING_TRANSCRIPT_UPDATE: 'streaming-transcript-update'` avec payload `{ committed: string; partial: string }`.
- **Modifier** [lib/main/transcription/providerHealth.ts](file:///C:/Labs/ito/lib/main/transcription/providerHealth.ts) : exclure `'local'` des vérifications de clés API rejetées.

### C. Interface (`app/`)
- **Modifier** [app/components/icons/modelLabIcons.tsx](file:///C:/Labs/ito/app/components/icons/modelLabIcons.tsx) (+ `.test.ts`) : icône locale / TinyASR.
- **Modifier** [app/components/home/EngineBadge.tsx](file:///C:/Labs/ito/app/components/home/EngineBadge.tsx) : label `Local` dans `PROVIDER_LABELS`.
- **Modifier** [app/components/home/contents/modes/ModelSelect.tsx](file:///C:/Labs/ito/app/components/home/contents/modes/ModelSelect.tsx) : considérer `local` disponible si les fichiers modèle requis sont téléchargés (ou afficher un lien direct vers le téléchargement).
- **Modifier** [app/components/home/contents/settings/ModelsSettingsContent.tsx](file:///C:/Labs/ito/app/components/home/contents/settings/ModelsSettingsContent.tsx), [ModelTable.tsx](file:///C:/Labs/ito/app/components/home/contents/settings/models/ModelTable.tsx) et [ProviderKeyRow.tsx](file:///C:/Labs/ito/app/components/home/contents/settings/models/ProviderKeyRow.tsx) : section « Local (TinyASR) » avec bouton Télécharger / Supprimer, taille disque (~40 Mo / pack) et état prêt/absent (sans champ clé API).
- **Modifier** [app/components/pill/Pill.tsx](file:///C:/Labs/ito/app/components/pill/Pill.tsx) : option visuelle légère (dernière ligne en `white-space: nowrap; overflow: hidden; text-overflow: ellipsis`, texte tronqué aux derniers ~48–60 caractères) pour afficher le texte live pendant la dictée streaming sans redimensionner la fenêtre à chaque mot. *(Évite les reflows/resizes OS saccadés sur Windows/macOS.)*

---

## 5. Tests & budget de performance à valider

1. **Tests unitaires** (`bun runLibTests` + `bun runNativeTests`) :
   - `TinyAsrService.test.ts` (lifecycle, idle unload, throttling, crash fallback vers Groq).
   - `tinyAsrModelManager.test.ts` (vérification SHA-256, écriture atomique, absence de pack).
   - `transcriptionRouter.test.ts` (local sans clé, local ignoré si `identifySpeakers`, fallback si pack absent).
   - `modelCatalog.test.ts`, `modelLabIcons.test.ts`.
   - Tests Rust `tinyasr-worker` (parsing du protocole binaire/JSONL, conversion `i16 -> f32`, `cancel` propre).
2. **Budgets de perf mesurés (à vérifier sur PR)** :
   - Impact démarrage app (mode cloud) : **0 ms, +0 Mo RAM**.
   - RAM pic `tinyasr-worker` en streaming : **≤ 120 Mo** (`low_cpu=true`).
   - Latence au relâchement en streaming (`finish_ms`) : **≤ 500 ms** en moyenne.
   - CPU moyen pendant la parole : **≤ 35 % d'un cœur** sur i7-1265U.
   - Taille ajoutée à l'installeur : **≤ 2,5 Mo** (binaire seul, packs téléchargés à la demande).
   - Zéro baisse de FPS dans `Pill.tsx` pendant la réception des partials.

---

## 6. Questions ouvertes avant implémentation

Avant de coder la moindre ligne, quelques décisions produit à trancher :
1. **Affichage streaming** : veux-tu le texte live **dans la Pill uniquement** (plus rapide, zéro risque de casser l'app focalisée), ou aussi la **frappe/insertion en direct au curseur** (attention : `text-writer` simule des frappes/collages et peut entrer en conflit avec les touches de raccourci push-to-talk encore maintenues, comme documenté dans `itoSessionManager.ts` !) ?
2. **Précision après streaming** : préfères-tu garder **directement** le résultat du streaming (48–326 ms au relâchement, WER ~4,1 % sur `code`), **ou** lancer une passe de rafraîchissement silencieuse / utiliser le LLM de nettoyage du mode ? *(En mode `Intelligent`, le LLM corrige déjà la ponctuation et les petits ratés comme `agent.` → `agent.md` si le contexte est fourni.)*
3. **Dépendance Rust** : vendoring léger de `dkaraush/tinyasr` (reproductible, hors ligne, commit figé) ou dépendance Git Cargo épinglée par `rev` ?
