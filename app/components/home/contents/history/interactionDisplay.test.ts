import { describe, expect, test } from 'bun:test'
import type { Interaction } from '@/lib/main/sqlite/models'
import { fileSourceOf, getDisplayText, groupByDay } from './interactionDisplay'

const row = (asr_output: any, created_at = '2026-12-01T10:00:00') =>
  ({ id: created_at, asr_output, created_at }) as Interaction

describe('groupByDay', () => {
  test('keeps the order and starts a new group at each day', () => {
    const now = new Date()
    const yesterday = new Date(now)
    yesterday.setDate(now.getDate() - 1)
    const days = groupByDay([
      row({}, now.toISOString()),
      row({}, now.toISOString()),
      row({}, yesterday.toISOString()),
      row({}, '2025-03-03T10:00:00'),
    ])
    expect(days.map(day => day.interactions.length)).toEqual([2, 1, 1])
    expect(days.map(day => day.label)).toEqual([
      'TODAY',
      'YESTERDAY',
      'MONDAY, MAR 3',
    ])
  })

  test('has no group without rows', () => {
    expect(groupByDay([])).toEqual([])
  })
})

describe('fileSourceOf', () => {
  test('recognises imports, old ones included, but not recovered dictations', () => {
    expect(
      fileSourceOf(row({ source: { kind: 'file', fileName: 'a.m4a' } })),
    ).toEqual({ fileName: 'a.m4a', filePath: null })
    const old = { recovered: true, latency: { uploadBytes: 10 } }
    expect(fileSourceOf(row(old))?.fileName).toBe('Imported file')
    expect(fileSourceOf(row({ ...old, modeId: 'm' }))).toBeNull()
    expect(fileSourceOf(row({ transcript: 'bonjour' }))).toBeNull()
  })
})

describe('getDisplayText', () => {
  test('tells apart a transcript, a failure and a queued dictation', () => {
    expect(getDisplayText(row({ transcript: ' bonjour ' }))).toMatchObject({
      text: 'bonjour',
      tone: 'ok',
    })
    expect(getDisplayText(row({ error: 'boom' })).tone).toBe('error')
    expect(getDisplayText(row({ error: 'boom', pending: true })).tone).toBe(
      'pending',
    )
    expect(getDisplayText(row(null)).isError).toBe(true)
  })
})
