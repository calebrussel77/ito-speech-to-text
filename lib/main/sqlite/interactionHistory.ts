import { all } from './utils'
import { parseInteractionJsonFields } from './repo'
import type {
  HistoryFilter,
  HistoryPageRequest,
  HistoryStats,
  Interaction,
} from './models'

/**
 * L'historique vu par le tableau de bord : une page de lignes à la fois, et
 * des statistiques calculées ici. La fenêtre chargeait auparavant toutes les
 * dictées depuis l'installation, transcripts et segments compris, pour en
 * montrer une dizaine et compter des mots.
 */

const VISIBLE = `deleted_at IS NULL AND (? IS NULL OR user_id = ? OR user_id IS NULL)`

/**
 * Le pendant SQL de `fileSourceOf` : les lignes d'avant la 0.1.10 n'ont pas de
 * `source`, un import y est « recovered », sans mode et avec une taille
 * d'envoi.
 */
const IS_FILE = `(
  CASE WHEN json_valid(asr_output) THEN
    COALESCE(json_extract(asr_output, '$.source.kind') = 'file', 0) OR (
      COALESCE(json_extract(asr_output, '$.recovered'), 0) = 1
      AND COALESCE(json_extract(asr_output, '$.modeId'), '') = ''
      AND COALESCE(json_extract(asr_output, '$.pending'), 0) = 0
      AND COALESCE(json_extract(asr_output, '$.latency.uploadBytes'), 0) > 0
    )
  ELSE 0 END
)`

const FILTERS: Record<HistoryFilter, string> = {
  all: '',
  dictation: `AND NOT ${IS_FILE}`,
  file: `AND ${IS_FILE}`,
}

export async function getHistoryPage(
  { limit, offset, filter }: HistoryPageRequest,
  userId?: string,
): Promise<Interaction[]> {
  const user = userId ?? null
  const rows = await all<Interaction>(
    `SELECT * FROM interactions
     WHERE ${VISIBLE} ${FILTERS[filter] ?? ''}
     ORDER BY created_at DESC, id
     LIMIT ? OFFSET ?`,
    [user, user, limit, offset],
  )
  return rows.map(parseInteractionJsonFields)
}

interface StatsRow {
  created_at: string
  duration_ms: number | null
  transcript: string | null
}

export async function getHistoryStats(userId?: string): Promise<HistoryStats> {
  const user = userId ?? null
  const rows = await all<StatsRow>(
    `SELECT created_at, duration_ms,
       CASE WHEN json_valid(asr_output)
         THEN json_extract(asr_output, '$.transcript') END AS transcript
     FROM interactions
     WHERE ${VISIBLE}
     ORDER BY created_at DESC`,
    [user, user],
  )
  return computeHistoryStats(rows)
}

const countWords = (text: string | null) => text?.match(/\S+/g)?.length ?? 0

/** `rows` : de la plus récente à la plus ancienne. */
export function computeHistoryStats(
  rows: StatsRow[],
  today = new Date(),
): HistoryStats {
  let totalWords = 0
  let timedWords = 0
  let timedMs = 0
  for (const row of rows) {
    const words = countWords(row.transcript)
    totalWords += words
    if (words && row.duration_ms) {
      timedWords += words
      timedMs += row.duration_ms
    }
  }

  return {
    total: rows.length,
    streakDays: countStreakDays(rows, today),
    totalWords,
    averageWPM: timedMs
      ? Math.round(Math.max(1, timedWords / (timedMs / 60_000)))
      : 0,
  }
}

/** Jours consécutifs avec au moins une dictée, en remontant depuis aujourd'hui. */
function countStreakDays(rows: StatsRow[], today: Date): number {
  const expected = new Date(today)
  let streak = 0
  for (const row of rows) {
    const day = new Date(row.created_at).toDateString()
    if (day === expected.toDateString()) {
      streak++
      expected.setDate(expected.getDate() - 1)
      continue
    }
    // Une autre dictée du jour déjà compté ne rompt rien ; un trou, si.
    const counted = new Date(expected)
    counted.setDate(counted.getDate() + 1)
    if (streak === 0 || day !== counted.toDateString()) break
  }
  return streak
}
