# Banc de mesure TinyASR — 2026-12-30

Évaluation de **TinyASR** (`TelegramMessenger/TinyASR` / `dkaraush/tinyasr`, licence **Apache 2.0**, Rust pur sans dépendance, `#![deny(unsafe_code)]`, Zipformer INT4) sur le banc exact d'ITO ([020-benchmark-modeles](../020-benchmark-modeles/README.md)).

## Contexte et sources

- Annonces Pavel Durov :
  - `https://x.com/durov/status/2137949554876313742` (#1 Hugging Face, 75 langues, on-device)
  - `https://x.com/durov/status/2138023826835623977` (licence Apache 2.0, citant `vishalsingh2972/status/2137958531982885012`)
- Modèles évalués :
  - `fr-de.tzf.gz` : 30,78 MiB gzippé → 35,30 MiB *(seul pack contenant le français — aucun pack `fr-en` n'existe)*
  - `en-es-it-pt.tzf.gz` : 30,71 MiB gzippé → 35,21 MiB
  - `silero_vad.onnx.gz` : 1,85 MiB → 2,10 MiB
  - `tinypar.tpar.gz` : 0,68 MiB → 0,77 MiB
  - `tinylid.bin.gz` : 3,70 MiB → 4,24 MiB
- Machine : **Intel Core i7-1265U** (10 cœurs / 12 threads), Windows 11, Rust 1.90.0 `--release`, 100 % CPU, **zéro réseau**.
- Binaire release compilé (harness + `tinyasr` complet) : **1,69 Mo**.
- Temps de chargement (`fr-de.tzf` + `silero_vad.onnx` + `tinypar.tpar`) : **448,7 ms**.

## Run 1 — Précision & débit batch vs catalogue cloud d'ITO (`tinyasr-bench1.json`)

Normalisation et distance de Levenshtein **identiques** à `../020-benchmark-modeles/wer.mjs` (accents conservés).

| Modèle | WER moy. | `code` (78,6 s) | `feature` (149,2 s) | CER moy. | Vitesse (RTF) | Prix |
|---|---:|---:|---:|---:|---:|---:|
| `gpt-transcribe-openai` *(étalon)* | 1,4 % | 1,6 % | 1,1 % | — | 3,2× | $0,27/h |
| `gpt-transcribe` (OR) *(étalon)* | 1,5 % | 1,6 % | 1,5 % | — | 7,7× | $0,27/h |
| `gpt-4o-mini-transcribe-openai` | 1,9 % | 1,6 % | 2,2 % | — | 4,9× | $0,18/h |
| **`tinyasr-fr-b4-4t` (local CPU, 4t)** | **2,8 %** | **1,6 %** | **4,0 %** | **1,3 %** | **16,0×** | **$0,00/h** |
| **`tinyasr-fr-b4-1t` (local CPU, 1t)** | **2,8 %** | **1,6 %** | **4,0 %** | **1,3 %** | **12,7×** | **$0,00/h** |
| `qwen3-asr-flash` (OR) | 2,9 % | 3,3 % | 2,5 % | — | 5,3× | $0,13/h |
| **`tinyasr-fr-b1-4t` (local greedy)** | **3,2 %** | **1,6 %** | **4,7 %** | **1,4 %** | **21,2×** | **$0,00/h** |
| **`tinyasr-fr-b4-4t-ctx` (biaisage)** | **3,4 %** | **2,4 %** | **4,4 %** | **1,2 %** | **15,6×** | **$0,00/h** |
| `gpt-4o-transcribe-openai` | 3,8 % | 2,4 % | 5,1 % | — | 2,7× | $0,36/h |
| `gpt-4o-transcribe` (OR) | 4,2 % | 3,3 % | 5,1 % | — | 7,9× | $0,12/h |
| `voxtral-small-stt` (OR) | 4,5 % | 2,4 % | 6,5 % | — | 6,4× | $0,18/h |
| `whisper-large-v3-turbo` (Groq) | 4,6 % | 1,6 % | 7,6 % | — | 29,8× | $0,04/h |
| `voxtral-mini-transcribe` (OR) | 5,1 % | 4,1 % | 6,2 % | — | 10,6× | $0,18/h |
| `whisper-large-v3-turbo` (OR) | 10,0 % | 7,3 % | 12,7 % | — | 5,9× | $0,012/h |
| `nova-3` (OR) | 11,1 % | 10,6 % | 11,6 % | — | 9,0× | $0,26/h |
| `whisper-large-v3` (Groq) | 45,9 % | 8,9 % | 82,9 % | — | 24,4× | $0,111/h |

### Code-switching FR/EN observé (`fr-de.tzf`)

- Sans biaisage : `agent.md`, `Cursor`, `clean code`, `best practices`, `programming`, `scalable`, `Whisper Large`, `GPT Real Time`, `OpenRouter`, `LLM`, `GPT Luna` corrects. Seuls ratés : `transcription.tx` et `Grok` (aussi fait par `gpt-transcribe` et `whisper-large-v3-turbo`).
- Avec biaisage (`set_context_phrases`) : **0/8 erreur** sur les termes techniques de `code` (`transcription.tsx` corrigé), `Whisper, Whisper Large` et `GPT Realtime` corrigés sur `feature`, CER réduit de 1,3 % → **1,2 %**.
- `beam=1` déforme `OpenRouter` en `OpenRooter` → retenir `beam=4`.
- `tinylid` (`fr, en, de`) : `code` → `fr` (93,2 %, 1 356 ms), `feature` → `fr` (91,2 %, 1 312 ms).

## Run 2 — Streaming horloge réelle, RAM pic & pack anglais (`tinyasr-bench2.json`)

Chaque run tourne dans un **sous-processus isolé** pour mesurer `PeakWorkingSet64` et `TotalProcessorTime` sans contamination.

| Run | Audio | WER | RAM pic | CPU total | Durée totale | Push CPU | Fin (`finish_ms`) | 1er texte (`ttft`) | RTF |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `batch-fr-4t-b4-code` | 78,6 s | 1,6 % | 125,8 Mo | 20,6 s | 7 283 ms | — | 7 283 ms | — | 10,8× |
| `batch-fr-4t-b4-lid-code` | 78,6 s | 1,6 % | 123,6 Mo | 22,8 s | 7 607 ms | — | 7 607 ms | — | 10,3× |
| `batch-fr-4t-b4-short20s` | 20,0 s | n/a | 109,9 Mo | 4,3 s | 1 270 ms | — | 1 270 ms | — | 15,7× |
| `stream-fr-4t-b4-clock` (`low_cpu=0`) | 78,6 s | 3,3 % | 152,0 Mo | 89,6 s | 44 705 ms | 44 542 ms | 162 ms | 252 ms | 1,8× |
| `stream-fr-4t-b4-lowcpu` (`low_cpu=1`) | 78,6 s | 4,1 % | **109,7 Mo** | 73,4 s | 28 055 ms | 27 729 ms | 326 ms | 293 ms | 2,8× |
| `stream-fr-2t-b4-live20s` *(temps réel)* | 20,0 s | n/a | **97,2 Mo** | 10,9 s | 20 932 ms | **5 300 ms** | **900 ms** | 2 294 ms | 1,0× |
| `stream-fr-2t-b4-livefeat` | 149,2 s | 5,8 % | 138,0 Mo | 79,2 s | 47 057 ms | 47 009 ms | **48 ms** | 233 ms | 3,2× |
| `batch-en-4t-b4-tts` *(TTS SAPI)* | 29,3 s | 12,5 % | 103,2 Mo | 3,0 s | 739 ms | — | 739 ms | — | **39,7×** |
| `stream-en-2t-b4-tts-live` *(TTS temps réel)* | 29,3 s | 13,9 % | **100,3 Mo** | 14,5 s | 30 080 ms | 9 004 ms | **144 ms** | **663 ms** | 1,0× |

### Enseignements clés du Run 2

1. **`low_cpu: true` est indispensable en streaming** : −42 Mo de RAM pic (152 → 110 Mo sur `code`, **97 Mo** sur 20 s live) et −37 % de temps mur (44,7 s → 28,1 s).
2. **En temps réel (2 threads, `low_cpu=1`)**, le CPU consommé pendant la parole est de **26–31 % d'un cœur** (~5,3 s de calcul sur 20 s de dictée FR, ~9,0 s sur 29,3 s EN), et la latence finale au relâchement de la touche tombe à **48–326 ms** (max 900 ms sur un segment coupé en pleine phrase).
3. ** compromis précision batch vs streaming** :
   - Batch (`Transcription`, `beam=4`) : **1,6 % (`code`) / 4,0 % (`feature`)**
   - Streaming (`Session`, `low_cpu=1`) : **4,1 % (`code`) / 5,8 % (`feature`)** (quelques coupures aux pauses, ex. `agent.` au lieu de `agent.md`).
4. **Pack anglais `en-es-it-pt.tzf`** : très rapide (**39,7× RTF**), `tinylid` OK (`en` à 84,4 % en 837 ms). Sur la voix synthétique SAPI (`Microsoft David Desktop`), 100 % des mots courants sont justes ; le WER de 12,5 % vient presque uniquement des noms propres / jargon (`Haklaude`, `transcription.ts`, `Grok`, `rooting`, `open router`, `tiny ASR`).

## Limites du banc

- L'échantillon anglais est synthétique (SAPI TTS), pas un enregistrement micro humain.
- Aucun échantillon bruité ni multi-locuteurs (TinyASR ne fait pas de diarisation).
- Aucun test de code-switching lourd (phrases entières alternant FR et EN).
- La référence de `wer.mjs` contient deux biais mineurs (`Et Claude` / `Grok`) favorisant légèrement `gpt-transcribe`.
