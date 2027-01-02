import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ensureTinyAsrLidIfBilingualReady,
  getTinyAsrStatus,
  hasAnyTinyAsrPack,
  resolvePackForLanguage,
  resolveTinyAsrLang,
  resolveTinyAsrPaths,
  TINYASR_PACKS,
  TINYASR_SHARED_ASSETS,
} from './tinyAsrModelManager'

function writeDummy(filePath: string, size: number) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, Buffer.alloc(size, 1))
}

describe('tinyAsrModelManager', () => {
  test('maps ITO mode languages to the right pack and single language code', () => {
    expect(resolvePackForLanguage('fr')).toBe('fr-de')
    expect(resolvePackForLanguage('auto')).toBe('fr-de')
    expect(resolvePackForLanguage('en')).toBe('en-es-it-pt')
    expect(resolvePackForLanguage('es')).toBe('en-es-it-pt')

    expect(resolveTinyAsrLang('fr')).toBe('fr')
    expect(resolveTinyAsrLang('en')).toBe('en')
    expect(resolveTinyAsrLang('es')).toBe('es')
    expect(resolveTinyAsrLang('auto')).toBe('fr')
  })

  test('reports unavailable until shared assets and at least one pack exist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyasr-mgr-'))
    try {
      expect(hasAnyTinyAsrPack(dir)).toBe(false)
      expect(resolveTinyAsrPaths('fr', dir)).toBeNull()

      writeDummy(
        path.join(dir, TINYASR_SHARED_ASSETS.vad.fileName),
        TINYASR_SHARED_ASSETS.vad.minBytes,
      )
      writeDummy(
        path.join(dir, TINYASR_SHARED_ASSETS.para.fileName),
        TINYASR_SHARED_ASSETS.para.minBytes,
      )
      expect(hasAnyTinyAsrPack(dir)).toBe(false)

      writeDummy(
        path.join(dir, TINYASR_PACKS['en-es-it-pt'].fileName),
        TINYASR_PACKS['en-es-it-pt'].minBytes,
      )
      const status = getTinyAsrStatus(dir)
      expect(status.sharedReady).toBe(true)
      expect(hasAnyTinyAsrPack(dir)).toBe(true)

      const enPaths = resolveTinyAsrPaths('en', dir)
      expect(enPaths?.packId).toBe('en-es-it-pt')
      expect(enPaths?.lang).toBe('en')

      // Fallback when requested language pack is absent
      const frFallback = resolveTinyAsrPaths('fr', dir)
      expect(frFallback?.packId).toBe('en-es-it-pt')
      expect(frFallback?.lang).toBe('en')

      // Bilingual auto mode activates once both packs and tinylid are installed
      writeDummy(
        path.join(dir, TINYASR_PACKS['fr-de'].fileName),
        TINYASR_PACKS['fr-de'].minBytes,
      )
      writeDummy(
        path.join(dir, TINYASR_SHARED_ASSETS.lid.fileName),
        TINYASR_SHARED_ASSETS.lid.minBytes,
      )
      const autoPaths = resolveTinyAsrPaths('auto', dir)
      expect(autoPaths?.lang).toBe('auto')
      expect(autoPaths?.secondaryModelPath).toContain('en-es-it-pt.tzf')

      // Single-language modes still load only one pack
      const frOnly = resolveTinyAsrPaths('fr', dir)
      expect(frOnly?.lang).toBe('fr')
      expect(frOnly?.secondaryModelPath).toBeUndefined()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('ensureTinyAsrLidIfBilingualReady downloads tinylid only when both packs exist and deduplicates calls', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyasr-lid-'))
    try {
      writeDummy(
        path.join(dir, TINYASR_SHARED_ASSETS.vad.fileName),
        TINYASR_SHARED_ASSETS.vad.minBytes,
      )
      writeDummy(
        path.join(dir, TINYASR_SHARED_ASSETS.para.fileName),
        TINYASR_SHARED_ASSETS.para.minBytes,
      )
      writeDummy(
        path.join(dir, TINYASR_PACKS['fr-de'].fileName),
        TINYASR_PACKS['fr-de'].minBytes,
      )

      let calls = 0
      const fakeDownloader = async (
        _gz: string,
        targetPath: string,
        minBytes: number,
      ) => {
        calls += 1
        await new Promise(resolve => setTimeout(resolve, 20))
        writeDummy(targetPath, minBytes)
      }

      // Only 1 pack installed: should not download tinylid
      expect(
        await ensureTinyAsrLidIfBilingualReady(dir, {
          downloader: fakeDownloader,
          bypassCooldown: true,
        }),
      ).toBe(false)
      expect(calls).toBe(0)

      // Install second pack without tinylid (upgrade from v0.1.14 scenario)
      writeDummy(
        path.join(dir, TINYASR_PACKS['en-es-it-pt'].fileName),
        TINYASR_PACKS['en-es-it-pt'].minBytes,
      )
      expect(resolveTinyAsrPaths('auto', dir)?.lang).toBe('fr')

      // Concurrent calls share a single download
      const [first, second] = await Promise.all([
        ensureTinyAsrLidIfBilingualReady(dir, {
          downloader: fakeDownloader,
          bypassCooldown: true,
        }),
        ensureTinyAsrLidIfBilingualReady(dir, {
          downloader: fakeDownloader,
          bypassCooldown: true,
        }),
      ])
      expect(first).toBe(true)
      expect(second).toBe(true)
      expect(calls).toBe(1)

      // Bilingual auto mode is now active
      const autoPaths = resolveTinyAsrPaths('auto', dir)
      expect(autoPaths?.lang).toBe('auto')
      expect(autoPaths?.secondaryModelPath).toContain('en-es-it-pt.tzf')
      expect(autoPaths?.lidPath).toContain('tinylid.bin')

      // Subsequent call is a fast no-op
      expect(
        await ensureTinyAsrLidIfBilingualReady(dir, {
          downloader: fakeDownloader,
          bypassCooldown: true,
        }),
      ).toBe(true)
      expect(calls).toBe(1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('ensureTinyAsrLidIfBilingualReady applies failure cooldown when offline', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyasr-lid-fail-'))
    try {
      writeDummy(
        path.join(dir, TINYASR_SHARED_ASSETS.vad.fileName),
        TINYASR_SHARED_ASSETS.vad.minBytes,
      )
      writeDummy(
        path.join(dir, TINYASR_SHARED_ASSETS.para.fileName),
        TINYASR_SHARED_ASSETS.para.minBytes,
      )
      writeDummy(
        path.join(dir, TINYASR_PACKS['fr-de'].fileName),
        TINYASR_PACKS['fr-de'].minBytes,
      )
      writeDummy(
        path.join(dir, TINYASR_PACKS['en-es-it-pt'].fileName),
        TINYASR_PACKS['en-es-it-pt'].minBytes,
      )

      let attempts = 0
      let fakeNow = 1_000_000
      const failingDownloader = async () => {
        attempts += 1
        throw new Error('offline')
      }

      expect(
        await ensureTinyAsrLidIfBilingualReady(dir, {
          downloader: failingDownloader,
          now: () => fakeNow,
          bypassCooldown: true,
        }),
      ).toBe(false)
      expect(attempts).toBe(1)

      // Within cooldown window: skipped silently
      fakeNow += 60_000
      expect(
        await ensureTinyAsrLidIfBilingualReady(dir, {
          downloader: failingDownloader,
          now: () => fakeNow,
        }),
      ).toBe(false)
      expect(attempts).toBe(1)

      // After cooldown window: retries and succeeds
      fakeNow += 10 * 60_000
      const okDownloader = async (
        _gz: string,
        targetPath: string,
        minBytes: number,
      ) => {
        attempts += 1
        writeDummy(targetPath, minBytes)
      }
      expect(
        await ensureTinyAsrLidIfBilingualReady(dir, {
          downloader: okDownloader,
          now: () => fakeNow,
        }),
      ).toBe(true)
      expect(attempts).toBe(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
