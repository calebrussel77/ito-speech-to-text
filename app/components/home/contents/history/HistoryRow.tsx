import { memo, useState, type CSSProperties } from 'react'
import { FileText, InfoCircle } from '@mynaui/icons-react'
import type { Interaction } from '@/lib/main/sqlite/models'
import EngineBadge from '@/app/components/home/EngineBadge'
import LatencyBadge from '@/app/components/home/LatencyBadge'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/app/components/ui/tooltip'
import RowActions from './RowActions'
import SpeakersView from './SpeakersView'
import {
  availableViews,
  fileSourceOf,
  formatDuration,
  formatTime,
  getDisplayText,
  isClampable,
  type HistoryView,
} from './interactionDisplay'

// Ce que "Add as example" a besoin de connaître d'une ligne d'historique : le
// brut et le résultat affiché, pas l'Interaction entière.
export interface ExampleDraft {
  /** The source interaction's id, used as the dialog's React key so its
   *  internal state can't survive from one history row to another. */
  id: string
  rawTranscript: string
  currentResult: string
  modeId: string | null
}

interface HistoryRowProps {
  interaction: Interaction
  onDelete: (id: string) => void
  onAddExample: (draft: ExampleDraft) => void
  onRenamed: () => Promise<boolean>
}

const VIEW_LABELS: Record<HistoryView, string> = {
  result: 'Result',
  original: 'Original',
  speakers: 'Speakers',
}

/** Une ligne hors de l'écran n'est ni mise en page ni peinte. */
const OFFSCREEN_STYLE: CSSProperties = {
  contentVisibility: 'auto',
  containIntrinsicSize: 'auto 96px',
}

const TEXT_TONES = {
  pending: 'text-[var(--subtle-foreground)] italic',
  error: 'text-destructive',
  ok: 'text-foreground',
}

/**
 * Une ligne d'historique. Elle garde elle-même sa vue, son dépliage et ses
 * bulles : ces états vivaient au niveau de la page, et survoler un bouton
 * redessinait alors toutes les dictées.
 */
const HistoryRow = memo(function HistoryRow({
  interaction,
  onDelete,
  onAddExample,
  onRenamed,
}: HistoryRowProps) {
  const [view, setView] = useState<HistoryView>('result')
  const [isExpanded, setIsExpanded] = useState(false)

  const asr = interaction.asr_output
  const display = getDisplayText(interaction)
  const views = availableViews(interaction)
  const fileSource = fileSourceOf(interaction)
  const duration = formatDuration(interaction.duration_ms)
  const shownText =
    view === 'original' && asr?.rawTranscript ? asr.rawTranscript : display.text
  // Clampability must follow shownText: the "Show more" affordance has to match
  // whichever variant is on screen.
  const showToggle = !display.isError && isClampable(shownText)

  return (
    <div
      style={OFFSCREEN_STYLE}
      className="flex items-start justify-between px-6 py-4 gap-6 hover:bg-secondary/40 transition-colors duration-200 group"
    >
      <div className="flex-1 min-w-0">
        {/* Meta line: time, engine badge, duration */}
        <div className="flex items-center flex-wrap gap-2 mb-1.5">
          <span className="text-muted-foreground text-xs font-medium tabular-nums">
            {formatTime(interaction.created_at)}
          </span>
          {fileSource && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex max-w-[260px] items-center gap-1 rounded-md border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-foreground/90">
                  <FileText className="size-3 shrink-0" />
                  <span className="truncate">{fileSource.fileName}</span>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {fileSource.filePath
                  ? `Transcribed from ${fileSource.filePath}`
                  : 'Transcribed from a file'}
              </TooltipContent>
            </Tooltip>
          )}
          <EngineBadge engine={asr?.engine} />
          <LatencyBadge
            latency={asr?.latency}
            drainTruncated={asr?.drainTruncated}
          />
          {asr?.modeName && (
            <span className="text-[11px] text-muted-foreground/70">
              {asr.modeName}
            </span>
          )}
          {views.length > 1 &&
            views.map(candidate => (
              <button
                key={candidate}
                type="button"
                onClick={() => setView(candidate)}
                className={`text-[11px] underline-offset-2 hover:underline ${
                  view === candidate
                    ? 'text-foreground'
                    : 'text-muted-foreground/70 hover:text-foreground'
                }`}
              >
                {VIEW_LABELS[candidate]}
              </button>
            ))}
          {asr?.rawTranscript && (
            <button
              type="button"
              onClick={() =>
                onAddExample({
                  id: interaction.id,
                  rawTranscript: asr.rawTranscript ?? '',
                  currentResult: display.text,
                  modeId: asr.modeId ?? null,
                })
              }
              className="text-[11px] text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
            >
              Add as example
            </button>
          )}
          {duration && (
            <span className="text-[11px] text-muted-foreground/70 tabular-nums">
              {duration}
            </span>
          )}
          {display.tooltip && (
            <Tooltip>
              <TooltipTrigger>
                <InfoCircle className="w-4 h-4 text-[var(--subtle-foreground)]" />
              </TooltipTrigger>
              <TooltipContent>{display.tooltip}</TooltipContent>
            </Tooltip>
          )}
        </div>

        {view === 'speakers' ? (
          <SpeakersView
            interactionId={interaction.id}
            segments={asr?.speakers ?? []}
            onRenamed={onRenamed}
          />
        ) : (
          <>
            <div
              className={`${TEXT_TONES[display.tone]} text-sm leading-relaxed whitespace-pre-wrap ${
                isExpanded ? '' : 'line-clamp-3'
              }`}
            >
              {shownText}
            </div>
            {showToggle && (
              <button
                className="mt-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                onClick={() => setIsExpanded(expanded => !expanded)}
              >
                {isExpanded ? 'Show less' : 'Show more'}
              </button>
            )}
          </>
        )}
      </div>

      {/* Speakers has its own Copy, tied to the named transcript. */}
      <RowActions
        interaction={interaction}
        copyText={view === 'speakers' || display.isError ? null : shownText}
        onDelete={onDelete}
      />
    </div>
  )
})

export default HistoryRow
