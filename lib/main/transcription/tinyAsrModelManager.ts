import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import type { ModeLanguage } from '../../constants/modeLanguages'

const HF_BASE_URL =
  'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models'

export type TinyAsrPackId = 'fr-de' | 'en-es-it-pt'

export interface TinyAsrPackSpec {
  id: TinyAsrPackId
  label: string
  languages: string[]
  fileName: string
  gzFileName: string
  approxSizeMb: number
  minBytes: number
}

export interface TinyAsrAssetSpec {
  fileName: string
  gzFileName: string
  minBytes: number
}

export const TINYASR_PACKS: Record<TinyAsrPackId, TinyAsrPackSpec> = {
  'fr-de': {
    id: 'fr-de',
    label: 'French (+ German)',
    languages: ['fr'],
    fileName: 'fr-de.tzf',
    gzFileName: 'fr-de.tzf.gz',
    approxSizeMb: 35,
    minBytes: 10 * 1024 * 1024,
  },
  'en-es-it-pt': {
    id: 'en-es-it-pt',
    label: 'English & Spanish',
    languages: ['en', 'es'],
    fileName: 'en-es-it-pt.tzf',
    gzFileName: 'en-es-it-pt.tzf.gz',
    approxSizeMb: 35,
    minBytes: 10 * 1024 * 1024,
  },
}

export const TINYASR_SHARED_ASSETS: Record<
  'vad' | 'para' | 'lid',
  TinyAsrAssetSpec
> = {
  vad: {
    fileName: 'silero_vad.onnx',
    gzFileName: 'silero_vad.onnx.gz',
    minBytes: 512 * 1024,
  },
  para: {
    fileName: 'tinypar.tpar',
    gzFileName: 'tinypar.tpar.gz',
    minBytes: 128 * 1024,
  },
  lid: {
    fileName: 'tinylid.bin',
    gzFileName: 'tinylid.bin.gz',
    minBytes: 1024 * 1024,
  },
}

export interface TinyAsrPackStatus {
  id: TinyAsrPackId
  label: string
  languages: string[]
  approxSizeMb: number
  installed: boolean
  sizeBytes: number
}

export interface TinyAsrStatus {
  sharedReady: boolean
  lidReady: boolean
  packs: TinyAsrPackStatus[]
  modelsDir: string
}

export interface TinyAsrResolvedPaths {
  packId: TinyAsrPackId
  lang: 'fr' | 'en' | 'es' | 'auto'
  modelPath: string
  secondaryModelPath?: string
  vadPath: string
  paraPath: string
  lidPath?: string
}

/** Resolves which TinyASR pack serves an ITO mode language. */
export function resolvePackForLanguage(language: ModeLanguage): TinyAsrPackId {
  if (language === 'en' || language === 'es') return 'en-es-it-pt'
  return 'fr-de'
}

/** Maps a ModeLanguage to a concrete single TinyASR language code. */
export function resolveTinyAsrLang(language: ModeLanguage): 'fr' | 'en' | 'es' {
  if (language === 'en' || language === 'es') return language
  return 'fr'
}

export function getTinyAsrModelsDir(): string {
  return path.join(app.getPath('userData'), 'models', 'tinyasr')
}

function fileOk(filePath: string, minBytes: number): number {
  try {
    const stat = fs.statSync(filePath)
    return stat.isFile() && stat.size >= minBytes ? stat.size : 0
  } catch {
    return 0
  }
}

export function getTinyAsrStatus(
  modelsDir = getTinyAsrModelsDir(),
): TinyAsrStatus {
  const vadSize = fileOk(
    path.join(modelsDir, TINYASR_SHARED_ASSETS.vad.fileName),
    TINYASR_SHARED_ASSETS.vad.minBytes,
  )
  const paraSize = fileOk(
    path.join(modelsDir, TINYASR_SHARED_ASSETS.para.fileName),
    TINYASR_SHARED_ASSETS.para.minBytes,
  )
  const lidSize = fileOk(
    path.join(modelsDir, TINYASR_SHARED_ASSETS.lid.fileName),
    TINYASR_SHARED_ASSETS.lid.minBytes,
  )

  const packs = Object.values(TINYASR_PACKS).map(pack => {
    const sizeBytes = fileOk(path.join(modelsDir, pack.fileName), pack.minBytes)
    return {
      id: pack.id,
      label: pack.label,
      languages: pack.languages,
      approxSizeMb: pack.approxSizeMb,
      installed: sizeBytes > 0,
      sizeBytes,
    }
  })

  return {
    sharedReady: vadSize > 0 && paraSize > 0,
    lidReady: lidSize > 0,
    packs,
    modelsDir,
  }
}

export function hasAnyTinyAsrPack(modelsDir = getTinyAsrModelsDir()): boolean {
  const status = getTinyAsrStatus(modelsDir)
  return status.sharedReady && status.packs.some(p => p.installed)
}

export function resolveTinyAsrPaths(
  language: ModeLanguage,
  modelsDir = getTinyAsrModelsDir(),
): TinyAsrResolvedPaths | null {
  const status = getTinyAsrStatus(modelsDir)
  if (!status.sharedReady) return null

  const lidPath = path.join(modelsDir, TINYASR_SHARED_ASSETS.lid.fileName)
  const frInstalled = status.packs.some(p => p.id === 'fr-de' && p.installed)
  const enInstalled = status.packs.some(
    p => p.id === 'en-es-it-pt' && p.installed,
  )

  // Bilingual FR/EN auto-switching: active when the mode language is `auto`
  // and both packs + tinylid are installed. Single-language modes keep only
  // one pack in RAM.
  if (language === 'auto' && frInstalled && enInstalled && status.lidReady) {
    return {
      packId: 'fr-de',
      lang: 'auto',
      modelPath: path.join(modelsDir, TINYASR_PACKS['fr-de'].fileName),
      secondaryModelPath: path.join(
        modelsDir,
        TINYASR_PACKS['en-es-it-pt'].fileName,
      ),
      vadPath: path.join(modelsDir, TINYASR_SHARED_ASSETS.vad.fileName),
      paraPath: path.join(modelsDir, TINYASR_SHARED_ASSETS.para.fileName),
      lidPath,
    }
  }

  const preferred = resolvePackForLanguage(language)
  const pack =
    status.packs.find(p => p.id === preferred && p.installed) ??
    status.packs.find(p => p.installed)
  if (!pack) return null

  const lang: 'fr' | 'en' | 'es' =
    pack.id === preferred
      ? resolveTinyAsrLang(language)
      : pack.id === 'fr-de'
        ? 'fr'
        : 'en'

  return {
    packId: pack.id,
    lang,
    modelPath: path.join(modelsDir, TINYASR_PACKS[pack.id].fileName),
    vadPath: path.join(modelsDir, TINYASR_SHARED_ASSETS.vad.fileName),
    paraPath: path.join(modelsDir, TINYASR_SHARED_ASSETS.para.fileName),
    lidPath: status.lidReady ? lidPath : undefined,
  }
}

async function downloadAndGunzip(
  gzFileName: string,
  targetPath: string,
  minBytes: number,
  onProgress?: (percent: number) => void,
): Promise<void> {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${targetPath}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  const url = `${HF_BASE_URL}/${gzFileName}`

  const res = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000) })
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download ${gzFileName}: HTTP ${res.status}`)
  }

  const total = Number(res.headers.get('content-length') || 0)
  let received = 0
  const nodeReadable = Readable.fromWeb(res.body as any)
  nodeReadable.on('data', (chunk: Buffer) => {
    received += chunk.length
    if (total > 0 && onProgress) {
      onProgress(Math.min(99, Math.round((received / total) * 100)))
    }
  })

  try {
    await pipeline(
      nodeReadable,
      zlib.createGunzip(),
      fs.createWriteStream(tmpPath),
    )
    const size = fileOk(tmpPath, minBytes)
    if (size === 0) {
      throw new Error(`Downloaded ${gzFileName} is incomplete or corrupted`)
    }
    fs.renameSync(tmpPath, targetPath)
    onProgress?.(100)
  } catch (error) {
    try {
      fs.rmSync(tmpPath, { force: true })
    } catch {
      // Best-effort temp cleanup.
    }
    throw error
  }
}

export async function downloadTinyAsrPack(
  packId: TinyAsrPackId,
  onProgress?: (progress: { stage: string; percent: number }) => void,
  modelsDir = getTinyAsrModelsDir(),
): Promise<TinyAsrStatus> {
  const pack = TINYASR_PACKS[packId]
  if (!pack) throw new Error(`Unknown TinyASR pack: ${packId}`)

  const shared = [
    { spec: TINYASR_SHARED_ASSETS.vad, stage: 'Downloading VAD' },
    { spec: TINYASR_SHARED_ASSETS.para, stage: 'Downloading paragraph model' },
    {
      spec: TINYASR_SHARED_ASSETS.lid,
      stage: 'Downloading language detector',
    },
  ]
  for (const item of shared) {
    if (item.spec === TINYASR_SHARED_ASSETS.lid && lidDownloadPromise) {
      await lidDownloadPromise.catch(() => {})
    }
    const target = path.join(modelsDir, item.spec.fileName)
    if (fileOk(target, item.spec.minBytes) === 0) {
      onProgress?.({ stage: item.stage, percent: 0 })
      await downloadAndGunzip(
        item.spec.gzFileName,
        target,
        item.spec.minBytes,
        percent => onProgress?.({ stage: item.stage, percent }),
      )
    }
  }

  const packTarget = path.join(modelsDir, pack.fileName)
  if (fileOk(packTarget, pack.minBytes) === 0) {
    const stage = `Downloading ${pack.label}`
    onProgress?.({ stage, percent: 0 })
    await downloadAndGunzip(
      pack.gzFileName,
      packTarget,
      pack.minBytes,
      percent => onProgress?.({ stage, percent }),
    )
  }

  return getTinyAsrStatus(modelsDir)
}

const LID_RETRY_COOLDOWN_MS = 5 * 60_000
let lidDownloadPromise: Promise<boolean> | null = null
let lastLidFailureAt = 0

export type TinyAsrAssetDownloader = (
  gzFileName: string,
  targetPath: string,
  minBytes: number,
) => Promise<void>

/**
 * Silently downloads `tinylid.bin` in the background when both FR and EN
 * packs are already installed (e.g. users upgrading from v0.1.14) so
 * bilingual `auto` mode activates automatically without re-downloading packs.
 * Single-flight with a failure cooldown to stay offline-friendly.
 */
export function ensureTinyAsrLidIfBilingualReady(
  modelsDir = getTinyAsrModelsDir(),
  options?: {
    downloader?: TinyAsrAssetDownloader
    now?: () => number
    bypassCooldown?: boolean
  },
): Promise<boolean> {
  const status = getTinyAsrStatus(modelsDir)
  if (status.lidReady) return Promise.resolve(true)
  if (!status.sharedReady) return Promise.resolve(false)

  const frInstalled = status.packs.some(p => p.id === 'fr-de' && p.installed)
  const enInstalled = status.packs.some(
    p => p.id === 'en-es-it-pt' && p.installed,
  )
  if (!frInstalled || !enInstalled) return Promise.resolve(false)

  if (lidDownloadPromise) return lidDownloadPromise

  const now = options?.now ?? Date.now
  if (
    !options?.bypassCooldown &&
    lastLidFailureAt > 0 &&
    now() - lastLidFailureAt < LID_RETRY_COOLDOWN_MS
  ) {
    return Promise.resolve(false)
  }

  const downloader = options?.downloader ?? downloadAndGunzip
  const target = path.join(modelsDir, TINYASR_SHARED_ASSETS.lid.fileName)

  const run = (async () => {
    try {
      console.log(
        '[TinyAsrModelManager] Both FR & EN packs installed without tinylid.bin — downloading language detector in background',
      )
      await downloader(
        TINYASR_SHARED_ASSETS.lid.gzFileName,
        target,
        TINYASR_SHARED_ASSETS.lid.minBytes,
      )
      lastLidFailureAt = 0
      console.log(
        '[TinyAsrModelManager] tinylid.bin ready — bilingual FR/EN auto-switching enabled',
      )
      return true
    } catch (error) {
      lastLidFailureAt = now()
      console.warn(
        '[TinyAsrModelManager] Background tinylid.bin download failed:',
        error instanceof Error ? error.message : String(error),
      )
      return false
    } finally {
      lidDownloadPromise = null
    }
  })()

  lidDownloadPromise = run
  return run
}

export function deleteTinyAsrPack(
  packId: TinyAsrPackId,
  modelsDir = getTinyAsrModelsDir(),
): TinyAsrStatus {
  const pack = TINYASR_PACKS[packId]
  if (!pack) throw new Error(`Unknown TinyASR pack: ${packId}`)
  try {
    fs.rmSync(path.join(modelsDir, pack.fileName), { force: true })
  } catch {
    // Already removed.
  }
  return getTinyAsrStatus(modelsDir)
}
