import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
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
})
