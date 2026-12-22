import { afterEach, describe, expect, test } from 'bun:test'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Window } from 'happy-dom'
import type { HistoryPageRequest } from '@/lib/main/sqlite/models'

const page = new Window()
Object.assign(globalThis, {
  window: page,
  document: page.document,
  IS_REACT_ACT_ENVIRONMENT: true,
})
const { useHistory } = await import('./useHistory')

const stored = Array.from({ length: 100 }, (_, i) => ({ id: `row-${i}` }))
const listeners: Record<string, () => void> = {}
let requests: HistoryPageRequest[] = []
Object.assign(window, {
  api: {
    on: (channel: string, listener: () => void) => {
      listeners[channel] = listener
      return () => delete listeners[channel]
    },
    interactions: {
      getPage: async (request: HistoryPageRequest) => {
        requests.push(request)
        return stored.slice(request.offset, request.offset + request.limit)
      },
      getStats: async () => ({
        total: stored.length,
        streakDays: 0,
        totalWords: 0,
        averageWPM: 0,
      }),
      delete: async (id: string) => {
        stored.splice(
          stored.findIndex(row => row.id === id),
          1,
        )
      },
    },
  },
})

let history: ReturnType<typeof useHistory>
let root: Root
const mount = () =>
  act(async () => {
    root = createRoot(document.createElement('div'))
    root.render(
      React.createElement(() => {
        history = useHistory('all')
        return null
      }),
    )
  })

afterEach(() => {
  act(() => root.unmount())
  requests = []
})

describe('useHistory', () => {
  test('reaches the end of the history, each row once', async () => {
    await mount()
    expect(history.interactions).toHaveLength(40)

    // Deux demandes sans rendu entre elles : la seconde doit continuer après
    // la première, et non relire la même page.
    await act(async () => {
      await history.loadMore()
      await history.loadMore()
    })
    expect(requests.map(request => request.offset)).toEqual([0, 40, 80])
    expect(new Set(history.interactions.map(row => row.id)).size).toBe(100)
    expect(history.hasMore).toBe(false)
  })

  test('a deletion shifts the next page, a new dictation keeps the depth', async () => {
    await mount()
    await act(() => history.remove('row-3'))
    await act(() => history.loadMore())
    expect(history.interactions.map(row => row.id)).toEqual(
      stored.slice(0, 79).map(row => row.id),
    )

    stored.unshift({ id: 'fresh' })
    await act(async () => listeners['interaction-created']())
    expect(history.interactions[0].id).toBe('fresh')
    expect(history.interactions).toHaveLength(79)
  })
})
