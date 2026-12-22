import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { Database } from 'bun:sqlite'

const db = new Database(':memory:')
mock.module('./utils', () => ({
  run: async (query: string, params: any[] = []) =>
    db.query(query).run(...params),
  get: async (query: string, params: any[] = []) =>
    db.query(query).get(...params),
  all: async (query: string, params: any[] = []) =>
    db.query(query).all(...params),
}))

const { computeHistoryStats, getHistoryPage, getHistoryStats } = await import(
  './interactionHistory'
)

const insert = (id: string, day: number, asr: unknown, extra: any = {}) =>
  db
    .query(
      'INSERT INTO interactions (id, user_id, asr_output, llm_output, duration_ms, created_at, deleted_at) VALUES (?, ?, ?, NULL, ?, ?, ?)',
    )
    .run(
      id,
      extra.user ?? 'me',
      typeof asr === 'string' ? asr : JSON.stringify(asr),
      extra.durationMs ?? null,
      `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`,
      extra.deleted ?? null,
    )

beforeAll(() => {
  db.run(
    'CREATE TABLE interactions (id TEXT, user_id TEXT, asr_output TEXT, llm_output TEXT, duration_ms INTEGER, created_at TEXT, deleted_at TEXT)',
  )
  insert(
    'dictation',
    20,
    { transcript: 'un deux trois', modeId: 'm' },
    {
      durationMs: 60_000,
    },
  )
  insert('file', 19, {
    transcript: 'quatre cinq',
    source: { kind: 'file', fileName: 'a.m4a' },
  })
  insert('old-file', 18, {
    transcript: 'six',
    recovered: true,
    latency: { uploadBytes: 10 },
  })
  insert('recovered-dictation', 17, {
    transcript: 'sept',
    recovered: true,
    modeId: 'm',
    latency: { uploadBytes: 10 },
  })
  insert('broken', 16, '{not json')
  insert('deleted', 21, { transcript: 'x' }, { deleted: '2026-12-21' })
  insert('someone-else', 21, { transcript: 'x' }, { user: 'other' })
})
afterAll(() => db.close())

const ids = async (filter: 'all' | 'dictation' | 'file', limit = 50, at = 0) =>
  (await getHistoryPage({ limit, offset: at, filter }, 'me')).map(r => r.id)

describe('getHistoryPage', () => {
  test('serves pages from the most recent, without deleted or foreign rows', async () => {
    expect(await ids('all', 2)).toEqual(['dictation', 'file'])
    expect(await ids('all', 2, 2)).toEqual(['old-file', 'recovered-dictation'])
    expect(await ids('all', 2, 4)).toEqual(['broken'])
  })

  test('separates imported files, including those from before 0.1.10', async () => {
    expect(await ids('file')).toEqual(['file', 'old-file'])
    expect(await ids('dictation')).toEqual([
      'dictation',
      'recovered-dictation',
      'broken',
    ])
  })
})

describe('history stats', () => {
  test('counts words over the whole history and speed over timed rows', async () => {
    const stats = await getHistoryStats('me')
    expect(stats.total).toBe(5)
    expect(stats.totalWords).toBe(7)
    expect(stats.averageWPM).toBe(3)
  })

  const on = (...days: string[]) =>
    days.map(day => ({
      created_at: `${day}T12:00:00`,
      duration_ms: null,
      transcript: null,
    }))
  const today = new Date('2026-12-22T18:00:00')

  test('the streak spans consecutive days, several dictations a day included', () => {
    const rows = on('2026-12-22', '2026-12-22', '2026-12-21', '2026-12-19')
    expect(computeHistoryStats(rows, today).streakDays).toBe(2)
  })

  test('the streak is broken when nothing was dictated today', () => {
    expect(computeHistoryStats(on('2026-12-21'), today).streakDays).toBe(0)
    expect(computeHistoryStats([], today).streakDays).toBe(0)
  })
})
