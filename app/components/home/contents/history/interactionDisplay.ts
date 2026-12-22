import type { Interaction } from '@/lib/main/sqlite/models'

/** Ce qu'une ligne d'historique affiche, calculé sans rien rendre. */

export type HistoryView = 'result' | 'original' | 'speakers'

export interface DisplayText {
  text: string
  isError: boolean
  tone: 'ok' | 'error' | 'pending'
  tooltip: string | null
}

const SILENT_TOOLTIP = "Ito didn't detect any words so the transcript is empty"

const failure = (text: string, tooltip: string): DisplayText => ({
  text,
  isError: true,
  tone: 'error',
  tooltip,
})

/**
 * Le fichier dont vient une ligne, ou null pour une dictée.
 *
 * Les lignes écrites depuis la 0.1.10 portent `asr_output.source`. Celles
 * d'avant n'ont rien : un import y est reconnaissable à ce qu'il est
 * « recovered » sans mode et avec une taille d'envoi, alors qu'une dictée
 * reprise après une panne réseau garde toujours son mode. Le filtre SQL de
 * `lib/main/sqlite/interactionHistory.ts` applique la même règle.
 */
export function fileSourceOf(
  interaction: Interaction,
): { fileName: string; filePath: string | null } | null {
  const asr = interaction.asr_output
  if (asr?.source?.kind === 'file') {
    return {
      fileName: asr.source.fileName || 'recording',
      filePath: asr.source.filePath ?? null,
    }
  }
  if (
    asr?.recovered &&
    !asr.modeId &&
    !asr.pending &&
    asr.latency?.uploadBytes
  ) {
    return { fileName: 'Imported file', filePath: null }
  }
  return null
}

export function getDisplayText({ asr_output: asr }: Interaction): DisplayText {
  if (asr?.error) {
    // A pending dictation still has its audio on disk: it is queued, not
    // lost, so it gets a warning tone rather than the destructive one.
    if (asr.pending) {
      return {
        text: 'Waiting for network, will retry automatically',
        isError: true,
        tone: 'pending',
        tooltip: `Transcription failed (${asr.error}). The audio is saved and will be transcribed as soon as the connection is back.`,
      }
    }
    // Prefer precise error code mapping when available
    if (asr.errorCode === 'CLIENT_TRANSCRIPTION_QUALITY_ERROR') {
      return failure(
        'Audio quality too low',
        'Audio quality was too low to generate a reliable transcript',
      )
    }
    if (
      asr.error.includes('No speech detected in audio.') ||
      asr.error.includes('Unable to transcribe audio.')
    ) {
      return failure('Audio is silent', SILENT_TOOLTIP)
    }
    return failure('Transcription failed', asr.error)
  }

  const transcript = asr?.transcript?.trim()
  if (!transcript) return failure('Audio is silent.', SILENT_TOOLTIP)

  // A dictation that was routed to the precise engine and came back from
  // Groq reads exactly like an ordinary one. The tooltip is the only place
  // that says otherwise, so it carries the engine that was skipped and why.
  const fallback = asr.fallback
  return {
    text: transcript,
    isError: false,
    tone: 'ok',
    tooltip: fallback
      ? `${fallback.from} was unavailable (${fallback.code}: ${fallback.message}). Groq transcribed this dictation instead.`
      : null,
  }
}

/**
 * Original n'existe que si la réécriture a changé quelque chose du brut
 * (InteractionManager met rawTranscript à null sinon) ; Speakers n'existe que
 * si l'audio a été diarisé. La très grande majorité des dictées n'a ni l'un
 * ni l'autre.
 */
export function availableViews({
  asr_output: asr,
}: Interaction): HistoryView[] {
  const views: HistoryView[] = ['result']
  if (asr?.rawTranscript) views.push('original')
  if (asr?.speakers?.length) views.push('speakers')
  return views
}

/**
 * Long transcripts are clamped to 3 lines; the threshold only decides whether
 * the toggle is offered, the visual clamp itself is CSS.
 */
export const isClampable = (text: string) =>
  text.length > 240 || text.split('\n').length > 3

export function formatDuration(durationMs?: number | null): string | null {
  if (!durationMs || durationMs < 1000) return null
  const totalSeconds = Math.round(durationMs / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  return `${Math.floor(totalSeconds / 60)}min ${String(totalSeconds % 60).padStart(2, '0')}s`
}

// Un seul formateur pour toutes les lignes : `toLocaleString` en reconstruit
// un à chaque appel, ce qui coûte plus cher que le reste de la ligne.
const TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
})
const DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'short',
  day: 'numeric',
})

export const formatTime = (dateString: string) =>
  TIME_FORMAT.format(new Date(dateString))

function formatDay(date: Date): string {
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return 'TODAY'
  if (date.toDateString() === yesterday.toDateString()) return 'YESTERDAY'
  return DAY_FORMAT.format(date).toUpperCase()
}

export interface HistoryDay {
  label: string
  interactions: Interaction[]
}

/** `interactions` : de la plus récente à la plus ancienne. */
export function groupByDay(interactions: Interaction[]): HistoryDay[] {
  const days: HistoryDay[] = []
  let currentDay = ''
  for (const interaction of interactions) {
    const date = new Date(interaction.created_at)
    const day = date.toDateString()
    if (day !== currentDay) {
      currentDay = day
      days.push({ label: formatDay(date), interactions: [] })
    }
    days[days.length - 1].interactions.push(interaction)
  }
  return days
}
