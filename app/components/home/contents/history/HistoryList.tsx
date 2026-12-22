import { useEffect, useRef } from 'react'
import type { Interaction } from '@/lib/main/sqlite/models'
import HistoryRow, { type ExampleDraft } from './HistoryRow'
import { groupByDay } from './interactionDisplay'

interface HistoryListProps {
  interactions: Interaction[]
  hasMore: boolean
  onLoadMore: () => void
  onDelete: (id: string) => void
  onAddExample: (draft: ExampleDraft) => void
  onRenamed: () => Promise<boolean>
}

/** Les lignes groupées par jour ; la page suivante se charge avant d'arriver en bas. */
export default function HistoryList({
  interactions,
  hasMore,
  onLoadMore,
  ...rowHandlers
}: HistoryListProps) {
  const endRef = useRef<HTMLDivElement>(null)

  // Réabonné à chaque page : l'observateur ne parle qu'aux changements, et une
  // page courte peut laisser la fin de liste déjà visible.
  useEffect(() => {
    const end = endRef.current
    if (!end || !hasMore) return
    const observer = new IntersectionObserver(
      // Un défilement rapide livre plusieurs passages d'un coup, « sorti » puis
      // « revenu » : n'en lire qu'un laisserait la liste bloquée.
      entries => {
        if (entries.some(entry => entry.isIntersecting)) onLoadMore()
      },
      { root: end.closest('[data-scroll-root]'), rootMargin: '800px 0px' },
    )
    observer.observe(end)
    return () => observer.disconnect()
  }, [hasMore, onLoadMore, interactions])

  return (
    <>
      {groupByDay(interactions).map(day => (
        <div key={day.interactions[0].id} className="mb-6">
          <div className="text-xs font-semibold text-muted-foreground mb-3 pl-1 tracking-wider uppercase">
            {day.label}
          </div>
          <div className="glass-card rounded-lg divide-y divide-border/50 overflow-hidden">
            {day.interactions.map(interaction => (
              <HistoryRow
                key={interaction.id}
                interaction={interaction}
                {...rowHandlers}
              />
            ))}
          </div>
        </div>
      ))}
      <div ref={endRef} />
    </>
  )
}
