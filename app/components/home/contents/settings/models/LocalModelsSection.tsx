import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/app/components/ui/button'
import { SettingsGroup } from '@/app/components/ui/settings'
import TinyAsrIcon from '@/app/components/icons/TinyAsrIcon'
import {
  IPC_EVENTS,
  type TinyAsrDownloadProgressPayload,
} from '@/lib/types/ipc'

export interface TinyAsrPackView {
  id: 'fr-de' | 'en-es-it-pt'
  label: string
  languages: string[]
  approxSizeMb: number
  installed: boolean
  sizeBytes: number
}

export interface TinyAsrStatusView {
  sharedReady: boolean
  lidReady: boolean
  packs: TinyAsrPackView[]
  modelsDir: string
}

export default function LocalModelsSection({
  onStatusChange,
}: {
  onStatusChange: (hasPack: boolean) => void
}) {
  const [status, setStatus] = useState<TinyAsrStatusView | null>(null)
  const [busyPack, setBusyPack] = useState<string | null>(null)
  const [progress, setProgress] =
    useState<TinyAsrDownloadProgressPayload | null>(null)
  const [error, setError] = useState<string | null>(null)

  const syncStatus = useCallback(
    (next: TinyAsrStatusView | null) => {
      setStatus(next)
      onStatusChange(
        Boolean(next?.sharedReady && next.packs.some(p => p.installed)),
      )
    },
    [onStatusChange],
  )

  useEffect(() => {
    window.api?.tinyasr
      ?.getStatus()
      .then((res: TinyAsrStatusView) => syncStatus(res))
      .catch(() => syncStatus(null))

    const unsub = window.api?.on?.(
      IPC_EVENTS.TINYASR_DOWNLOAD_PROGRESS,
      (payload: TinyAsrDownloadProgressPayload) => {
        setProgress(payload)
      },
    )
    return () => {
      unsub?.()
    }
  }, [syncStatus])

  const handleDownload = async (packId: 'fr-de' | 'en-es-it-pt') => {
    setError(null)
    setBusyPack(packId)
    setProgress({ packId, stage: 'Starting…', percent: 0 })
    try {
      const next = await window.api.tinyasr.downloadPack(packId)
      syncStatus(next)
    } catch (err: any) {
      setError(err?.message || 'Download failed')
    } finally {
      setBusyPack(null)
      setProgress(null)
    }
  }

  const handleDelete = async (packId: 'fr-de' | 'en-es-it-pt') => {
    setError(null)
    setBusyPack(packId)
    try {
      const next = await window.api.tinyasr.deletePack(packId)
      syncStatus(next)
    } catch (err: any) {
      setError(err?.message || 'Delete failed')
    } finally {
      setBusyPack(null)
    }
  }

  const packs = status?.packs ?? [
    {
      id: 'fr-de' as const,
      label: 'French (+ German)',
      languages: ['fr'],
      approxSizeMb: 35,
      installed: false,
      sizeBytes: 0,
    },
    {
      id: 'en-es-it-pt' as const,
      label: 'English & Spanish',
      languages: ['en', 'es'],
      approxSizeMb: 35,
      installed: false,
      sizeBytes: 0,
    },
  ]

  return (
    <SettingsGroup
      title="Local models (TinyASR)"
      description="Language packs for offline CPU speech-to-text ($0/h). Download both packs and set a mode's language to Automatic for live FR/EN switching. Unloaded after 5 min idle."
    >
      <div className="divide-y divide-border/50">
        {packs.map(pack => {
          const isBusy = busyPack === pack.id
          const isDownloading = isBusy && progress?.packId === pack.id
          const sizeMb =
            pack.sizeBytes > 0
              ? (pack.sizeBytes / (1024 * 1024)).toFixed(1)
              : `~${pack.approxSizeMb}`

          return (
            <div key={pack.id} className="flex items-center gap-3 py-2">
              <span className="size-4 shrink-0 overflow-hidden rounded-[3px] text-foreground">
                <TinyAsrIcon />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-medium text-foreground">
                  {pack.label}
                </span>
                <span className="block truncate text-[11px] leading-snug text-[var(--subtle-foreground)]">
                  {isDownloading
                    ? `${progress.stage} (${progress.percent}%)`
                    : pack.installed
                      ? `Installed (${sizeMb} MB) · Languages: ${pack.languages.join(', ')}`
                      : `Not downloaded (${sizeMb} MB) · Apache 2.0`}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {pack.installed ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busyPack !== null}
                    onClick={() => handleDelete(pack.id)}
                  >
                    Remove
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busyPack !== null}
                    onClick={() => handleDownload(pack.id)}
                  >
                    {isDownloading ? `${progress.percent}%` : 'Download'}
                  </Button>
                )}
              </span>
            </div>
          )
        })}
      </div>
      {error && <p className="mt-1.5 text-[11px] text-destructive">{error}</p>}
    </SettingsGroup>
  )
}
