import React, { useCallback, useEffect, useState } from 'react'
import { ChartNoAxesColumn, InfoCircle, Trash } from '@mynaui/icons-react'
import { EXTERNAL_LINKS } from '@/lib/constants/external-links'
import { useSettingsStore } from '../../../store/useSettingsStore'
import { useModesStore } from '../../../store/useModesStore'
import { Tooltip, TooltipTrigger, TooltipContent } from '../../ui/tooltip'
import { useAuthStore } from '@/app/store/useAuthStore'
import type { HistoryFilter } from '@/lib/main/sqlite/models'
import { TotalWordsIcon } from '../../icons/TotalWordsIcon'
import { SpeedIcon } from '../../icons/SpeedIcon'
import {
  STREAK_MESSAGES,
  SPEED_MESSAGES,
  TOTAL_WORDS_MESSAGES,
  getStreakLevel,
  getSpeedLevel,
  getTotalWordsLevel,
  getActivityMessage,
} from './activityMessages'
import { formatChord, formatChordDetailed } from '@/app/utils/keyboard'
import { Kbd } from '@/app/components/ui/kbd'
import { KeyName } from '@/lib/types/keyboard'
import { usePlatform } from '@/app/hooks/usePlatform'
import { ProUpgradeDialog } from '../ProUpgradeDialog'
import useBillingState from '@/app/hooks/useBillingState'
import AddAsExampleDialog from './history/AddAsExampleDialog'
import HistoryList from './history/HistoryList'
import type { ExampleDraft } from './history/HistoryRow'
import { useHistory } from './history/useHistory'

const StatCard = ({
  title,
  value,
  description,
  icon,
}: {
  title: string
  value: string
  description: string
  icon: React.ReactNode
}) => {
  return (
    // `flex-1 min-w-0` et non `w-1/3` : sans `min-w-0` un enfant flex refuse
    // de passer sous la largeur de son contenu, et la carte déborde au lieu
    // de tronquer. `justify-between` colle la description en bas pour que les
    // trois cartes s'alignent quelle que soit la longueur du libellé.
    <div className="surface-1 flex min-w-0 flex-1 flex-col justify-between gap-2 rounded-xl p-3 transition-colors duration-200 hover:bg-[var(--surface-2)]">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-xs text-muted-foreground">{title}</div>
          <div className="mt-0.5 font-heading text-sm font-semibold text-foreground">
            {value}
          </div>
        </div>
        {icon}
      </div>
      <div className="text-[11px] leading-snug text-[var(--subtle-foreground)]">
        {description}
      </div>
    </div>
  )
}

interface HomeContentProps {
  isStartingTrial?: boolean
}

const HISTORY_FILTERS: { value: HistoryFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'dictation', label: 'Dictations' },
  { value: 'file', label: 'Files' },
]

const formatStreakText = (days: number): string => {
  if (days === 0) return '0 days'
  if (days === 1) return '1 day'
  if (days < 7) return `${days} days`
  if (days < 14) return '1 week'
  if (days < 30) return `${Math.floor(days / 7)} weeks`
  if (days < 60) return '1 month'
  return `${Math.floor(days / 30)} months`
}

export default function HomeContent({
  isStartingTrial = false,
}: HomeContentProps) {
  const { keyboardShortcuts, recordingMode } = useSettingsStore()
  const { activeModeId, loaded: modesLoaded, load: loadModes } = useModesStore()
  useEffect(() => {
    if (!modesLoaded) void loadModes()
  }, [modesLoaded, loadModes])
  // Le raccourci qui dicte vraiment : celui du mode actif, sinon celui qui
  // suit le mode actif, sinon le premier lié. L'ancien code cherchait le
  // mode « voice-to-text » par son id et n'affichait rien dès que le
  // raccourci était porté par un autre mode.
  const keyboardShortcut = (
    keyboardShortcuts.find(
      shortcut => shortcut.modeId === activeModeId && shortcut.keys.length,
    ) ??
    keyboardShortcuts.find(
      shortcut => shortcut.modeId === null && shortcut.keys.length,
    ) ??
    keyboardShortcuts.find(shortcut => shortcut.keys.length)
  )?.keys as KeyName[] | undefined
  const { user } = useAuthStore()
  const firstName = user?.name?.split(' ')[0]
  const platform = usePlatform()
  const [isClearingAll, setIsClearingAll] = useState(false)
  const [pendingCount, setPendingCount] = useState(0)
  const [isRetryingPending, setIsRetryingPending] = useState(false)
  const [exampleFor, setExampleFor] = useState<ExampleDraft | null>(null)
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all')
  const history = useHistory(historyFilter)
  const { interactions, stats, loading } = history
  const [showProDialog, setShowProDialog] = useState(false)
  const billingState = useBillingState()

  // Persist "has shown trial dialog" flag in electron-store to survive remounts
  const [hasShownTrialDialog, setHasShownTrialDialogState] = useState(() => {
    try {
      const authStore = window.electron?.store?.get('auth') || {}
      const value = authStore?.hasShownTrialDialog === true
      return value
    } catch {
      return false
    }
  })

  const setHasShownTrialDialog = useCallback((value: boolean) => {
    try {
      setHasShownTrialDialogState(value)
      window.api.send('electron-store-set', 'auth.hasShownTrialDialog', value)
    } catch {
      console.warn('Failed to persist hasShownTrialDialog flag')
    }
  }, [])

  // Show trial dialog when trial starts
  useEffect(() => {
    if (
      billingState.isTrialActive &&
      billingState.proStatus === 'free_trial' &&
      !hasShownTrialDialog &&
      !billingState.isLoading
    ) {
      setShowProDialog(true)
      setHasShownTrialDialog(true)
    }
  }, [
    billingState.isTrialActive,
    billingState.proStatus,
    billingState.isLoading,
    isStartingTrial,
    hasShownTrialDialog,
    setHasShownTrialDialog,
  ])

  // Listen for trial start event to refresh billing state
  useEffect(() => {
    const offTrialStarted = window.api.on('trial-started', async () => {
      await billingState.refresh()
    })

    const offBillingSuccess = window.api.on(
      'billing-session-completed',
      async () => {
        await billingState.refresh()
      },
    )

    return () => {
      offTrialStarted?.()
      offBillingSuccess?.()
    }
  }, [billingState])

  // Reset dialog flag when trial is no longer active or user becomes pro
  // Only reset if we're certain the trial has ended (not just during loading/refreshing)
  useEffect(() => {
    if (billingState.isLoading) {
      // Don't reset during loading to avoid race conditions
      return
    }

    const shouldReset =
      billingState.proStatus === 'active_pro' ||
      (billingState.proStatus === 'none' && !billingState.isTrialActive)

    if (shouldReset && hasShownTrialDialog) {
      setHasShownTrialDialog(false)
    }
  }, [
    billingState.proStatus,
    billingState.isTrialActive,
    billingState.isLoading,
    hasShownTrialDialog,
    setHasShownTrialDialog,
  ])

  // Track failed dictations waiting on disk for a network retry
  useEffect(() => {
    window.api.pendingDictations
      .count()
      .then(setPendingCount)
      .catch(() => {})

    const unsubscribe = window.api.on(
      'pending-dictations-update',
      (payload: { count: number }) => setPendingCount(payload.count),
    )

    // When the network comes back, resume recovery right away instead of
    // waiting for the next app start or successful dictation.
    const handleOnline = () => {
      window.api.pendingDictations.retry().catch(() => {})
    }
    window.addEventListener('online', handleOnline)

    return () => {
      unsubscribe()
      window.removeEventListener('online', handleOnline)
    }
  }, [])

  const handleRetryPending = async () => {
    setIsRetryingPending(true)
    try {
      await window.api.pendingDictations.retry()
    } catch (error) {
      console.error('Failed to retry pending dictations:', error)
    } finally {
      setIsRetryingPending(false)
    }
  }

  const handleClearAllInteractions = async () => {
    if (loading || stats.total === 0 || isClearingAll) return

    const confirmed = window.confirm(
      'Clear all transcriptions?\n\nThis will remove everything in Recent activity and cannot be undone.',
    )
    if (!confirmed) return

    try {
      setIsClearingAll(true)
      await history.clear()
    } catch (error) {
      console.error('Failed to clear interactions:', error)
    } finally {
      setIsClearingAll(false)
    }
  }

  return (
    <div className="w-full h-full flex flex-col font-sans">
      {/* Fixed Header Content */}
      <div className="flex-shrink-0">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h1 className="text-2xl font-heading font-semibold tracking-tight text-foreground">
              Welcome back{firstName ? `, ${firstName}!` : '!'}
            </h1>
          </div>
        </div>
        <div className="w-full mb-6">
          <div className="flex w-full items-stretch gap-2.5">
            <StatCard
              title="Weekly Streak"
              value={formatStreakText(stats.streakDays)}
              description={getActivityMessage(
                STREAK_MESSAGES,
                getStreakLevel(stats.streakDays),
              )}
              icon={
                <div className="p-2 bg-[var(--surface-3)] rounded-lg shrink-0">
                  <ChartNoAxesColumn
                    className="w-4 h-4 text-[var(--muted-foreground)]"
                    strokeWidth={2.5}
                  />
                </div>
              }
            />
            <StatCard
              title="Average Speed"
              value={`${stats.averageWPM} words / minute`}
              description={getActivityMessage(
                SPEED_MESSAGES,
                getSpeedLevel(stats.averageWPM),
              )}
              icon={
                <div className="p-2 bg-[var(--surface-3)] rounded-lg shrink-0">
                  <SpeedIcon className="text-[var(--muted-foreground)]" />
                </div>
              }
            />
            <StatCard
              title="Total Words"
              value={`${stats.totalWords} ${stats.totalWords === 1 ? 'word' : 'words'}`}
              description={getActivityMessage(
                TOTAL_WORDS_MESSAGES,
                getTotalWordsLevel(stats.totalWords),
              )}
              icon={
                <div className="p-2 bg-[var(--surface-3)] rounded-lg shrink-0">
                  <TotalWordsIcon className="text-[var(--muted-foreground)]" />
                </div>
              }
            />
          </div>
        </div>

        {/* Dictation Info Box */}
        <div className="surface-1 rounded-xl p-4 flex items-center justify-between gap-4 mb-6 transition-colors duration-200 hover:bg-[var(--surface-2)] relative overflow-hidden">
          <div className="relative z-10">
            <div className="text-base font-medium mb-1 font-heading text-foreground">
              Voice dictation in any app
            </div>
            <div className="text-sm text-muted-foreground">
              {keyboardShortcut ? (
                <>
                  {recordingMode === 'toggle' ? 'Press ' : 'Hold down '}
                  <Kbd
                    className="mx-0.5 align-middle"
                    title={formatChordDetailed(keyboardShortcut, platform)}
                  >
                    {formatChord(keyboardShortcut, platform)}
                  </Kbd>
                  {recordingMode === 'toggle'
                    ? ' to start, speak, then press it again to stop'
                    : ' and speak into any textbox'}
                </>
              ) : (
                'Set a dictation shortcut in Settings › Keyboard'
              )}
            </div>
          </div>
          <button
            className="relative z-10 shrink-0 whitespace-nowrap bg-primary text-primary-foreground px-4 py-1.5 rounded-full font-medium text-xs hover:opacity-90 transition-opacity duration-150 cursor-pointer"
            onClick={() =>
              window.api?.invoke('web-open-url', EXTERNAL_LINKS.WEBSITE)
            }
          >
            Explore use cases
          </button>
        </div>

        {/* Pending dictations banner — failed transcriptions waiting for network */}
        {/* Pas d'ambre : le système n'a qu'un accent, réservé à la dictée.
            L'attention passe par le contraste (texte pleine intensité,
            bordure renforcée) plutôt que par la teinte. */}
        {pendingCount > 0 && (
          <div className="mb-4 flex items-center justify-between gap-4 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-4 py-3">
            <div className="flex items-center gap-2.5 text-sm text-foreground">
              <InfoCircle className="w-4 h-4 shrink-0" />
              <span>
                {pendingCount} dictation{pendingCount > 1 ? 's' : ''} could not
                be transcribed and {pendingCount > 1 ? 'are' : 'is'} waiting for
                the network — recovery will resume automatically.
              </span>
            </div>
            <button
              className="shrink-0 rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium text-foreground hover:bg-[var(--surface-3)] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              onClick={handleRetryPending}
              disabled={isRetryingPending}
            >
              {isRetryingPending ? 'Retrying…' : 'Retry now'}
            </button>
          </div>
        )}

        {/* Recent Activity Header */}
        <div className="mb-4 pl-1 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="text-sm font-medium text-muted-foreground">
              Recent activity
            </div>
            {/* Dictées ou fichiers importés : deux origines, un seul fil.
                Même sobriété que le reste : le filtre actif est plein, les
                autres en retrait, sans teinte. */}
            <div className="flex items-center rounded-lg border border-[var(--border)] p-0.5">
              {HISTORY_FILTERS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setHistoryFilter(value)}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    historyFilter === value
                      ? 'bg-[var(--surface-3)] text-foreground'
                      : 'text-muted-foreground/70 hover:text-foreground'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                className="p-1.5 hover:bg-destructive/10 rounded transition-colors cursor-pointer text-destructive/80 hover:text-destructive disabled:opacity-40 disabled:cursor-not-allowed"
                onClick={handleClearAllInteractions}
                disabled={loading || stats.total === 0 || isClearingAll}
              >
                <Trash className="w-4 h-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={5}>
              {isClearingAll ? 'Clearing…' : 'Clear all transcriptions'}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Scrollable Recent Activity Section */}
      <div className="flex-1">
        {loading ? (
          <div className="glass-card rounded-lg p-8 text-center text-muted-foreground">
            Loading recent activity...
          </div>
        ) : stats.total > 0 && interactions.length === 0 ? (
          <div className="glass-card rounded-lg p-8 text-center text-muted-foreground">
            <p className="text-sm">
              {historyFilter === 'file'
                ? 'No file transcriptions yet'
                : 'No dictations yet'}
            </p>
            <p className="text-xs mt-1 opacity-70">
              {historyFilter === 'file'
                ? 'Use “Transcribe a file” on the Modes page to import a recording.'
                : 'Dictate with your shortcut to see it here.'}
            </p>
          </div>
        ) : interactions.length === 0 ? (
          <div className="glass-card rounded-lg p-8 text-center text-muted-foreground">
            <p className="text-sm">No interactions yet</p>
            <p className="text-xs mt-1 opacity-70">
              {keyboardShortcut
                ? `Try using voice dictation by pressing ${formatChordDetailed(keyboardShortcut, platform)}`
                : 'Set a dictation shortcut in Settings › Keyboard to start'}
            </p>
          </div>
        ) : (
          <HistoryList
            interactions={interactions}
            hasMore={history.hasMore}
            onLoadMore={history.loadMore}
            onDelete={history.remove}
            onAddExample={setExampleFor}
            onRenamed={history.refresh}
          />
        )}
      </div>

      {/* Pro Upgrade Dialog */}
      <ProUpgradeDialog open={showProDialog} onOpenChange={setShowProDialog} />

      {exampleFor && (
        <AddAsExampleDialog
          key={exampleFor.id}
          rawTranscript={exampleFor.rawTranscript}
          currentResult={exampleFor.currentResult}
          defaultModeId={exampleFor.modeId}
          onClose={() => setExampleFor(null)}
        />
      )}
    </div>
  )
}
