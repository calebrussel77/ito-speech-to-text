import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  HistoryFilter,
  HistoryStats,
  Interaction,
} from '@/lib/main/sqlite/models'

const PAGE_SIZE = 40
const EMPTY_STATS: HistoryStats = {
  total: 0,
  streakDays: 0,
  totalWords: 0,
  averageWPM: 0,
}

/** L'historique, chargé page par page à mesure qu'on descend. */
export function useHistory(filter: HistoryFilter) {
  const [interactions, setInteractions] = useState<Interaction[]>([])
  const [stats, setStats] = useState(EMPTY_STATS)
  const [loading, setLoading] = useState(true)
  const [hasMore, setHasMore] = useState(false)
  // La liste telle qu'elle vient d'être décidée, sans attendre le rendu : deux
  // chargements rapprochés demanderaient sinon deux fois la même page.
  const rows = useRef<Interaction[]>([])
  // Numéro du dernier chargement complet : une réponse plus ancienne que lui
  // concerne un filtre ou une liste qui n'est plus à l'écran.
  const generation = useRef(0)
  const loadingMore = useRef(false)

  const show = useCallback((next: Interaction[]) => {
    rows.current = next
    setInteractions(next)
  }, [])

  // À part des lignes : elles portent sur tout l'historique, et ni un filtre ni
  // la page suivante n'ont à attendre leur calcul.
  const refreshStats = useCallback(async () => {
    try {
      setStats(await window.api.interactions.getStats())
    } catch (error) {
      console.error('Failed to load history stats:', error)
    }
  }, [])

  /**
   * Relit tout ce qui est déjà affiché. Retourne si la lecture a réussi :
   * SpeakersView ne ferme son panneau de renommage qu'une fois la liste
   * vraiment à jour.
   */
  const reload = useCallback(
    async (minimum = PAGE_SIZE): Promise<boolean> => {
      const current = ++generation.current
      const limit = Math.max(minimum, PAGE_SIZE)
      try {
        const page = await window.api.interactions.getPage({
          limit,
          offset: 0,
          filter,
        })
        if (current === generation.current) {
          show(page)
          setHasMore(page.length === limit)
        }
        return true
      } catch (error) {
        console.error('Failed to load interactions:', error)
        return false
      } finally {
        if (current === generation.current) setLoading(false)
      }
    },
    [filter, show],
  )

  const refresh = useCallback(() => {
    void refreshStats()
    return reload(rows.current.length)
  }, [reload, refreshStats])

  const loadMore = useCallback(async () => {
    if (loadingMore.current) return
    loadingMore.current = true
    const current = generation.current
    try {
      const page = await window.api.interactions.getPage({
        limit: PAGE_SIZE,
        offset: rows.current.length,
        filter,
      })
      if (current !== generation.current) return
      const known = new Set(rows.current.map(({ id }) => id))
      show([...rows.current, ...page.filter(({ id }) => !known.has(id))])
      setHasMore(page.length === PAGE_SIZE)
    } catch (error) {
      console.error('Failed to load more interactions:', error)
    } finally {
      loadingMore.current = false
    }
  }, [filter, show])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    void refreshStats()
  }, [refreshStats])

  useEffect(
    () => window.api.on('interaction-created', () => void refresh()),
    [refresh],
  )

  const remove = useCallback(
    async (id: string) => {
      try {
        await window.api.interactions.delete(id)
        show(rows.current.filter(row => row.id !== id))
        await refreshStats()
      } catch (error) {
        console.error('Failed to delete interaction:', error)
      }
    },
    [refreshStats, show],
  )

  const clear = useCallback(async () => {
    await window.api.interactions.clearAll()
    generation.current++
    show([])
    setHasMore(false)
    setStats(EMPTY_STATS)
  }, [show])

  return {
    interactions,
    stats,
    loading,
    hasMore,
    loadMore,
    refresh,
    remove,
    clear,
  }
}
