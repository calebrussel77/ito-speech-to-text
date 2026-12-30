import { describe, expect, test } from 'bun:test'
import {
  combinePartialText,
  encodeWorkerFrame,
  TINYASR_PARTIAL_THROTTLE_MS,
} from './TinyAsrService'

describe('TinyAsrService helpers', () => {
  test('encodes length-prefixed binary frames cleanly', () => {
    const payload = Buffer.from('{"cmd":"cancel"}', 'utf8')
    const frame = encodeWorkerFrame(1, payload)

    expect(frame.length).toBe(5 + payload.length)
    expect(frame.readUInt8(0)).toBe(1)
    expect(frame.readUInt32LE(1)).toBe(payload.length)
    expect(frame.subarray(5).toString('utf8')).toBe('{"cmd":"cancel"}')
  })

  test('combines open and tail partial text without duplicate spaces', () => {
    expect(combinePartialText('  Bonjour ', ' monde  ')).toBe('Bonjour monde')
    expect(combinePartialText('Bonjour', '')).toBe('Bonjour')
    expect(combinePartialText('', 'monde')).toBe('monde')
    expect(combinePartialText('   ', '   ')).toBe('')
  })

  test('uses a compositor-friendly partial throttle interval', () => {
    expect(TINYASR_PARTIAL_THROTTLE_MS).toBeGreaterThanOrEqual(60)
    expect(TINYASR_PARTIAL_THROTTLE_MS).toBeLessThanOrEqual(150)
  })
})
