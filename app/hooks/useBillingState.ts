import { useCallback, useEffect, useMemo, useState } from 'react'

export type BillingState = {
  proStatus: 'active_pro' | 'free_trial' | 'none'
  subscriptionStartAt: Date | null
  subscriptionEndAt: Date | null
  isScheduledForCancellation: boolean
  trialDays: number
  trialStartAt: Date | null
  daysLeft: number
  isTrialActive: boolean
  hasCompletedTrial: boolean
}

/** L'état relu du cache porte aussi `fetchedAt` : seuls ces champs comptent. */
const isSameBilling = (previous: BillingState | null, next: BillingState) =>
  previous !== null &&
  (Object.keys(next) as (keyof BillingState)[]).every(
    key => JSON.stringify(previous[key]) === JSON.stringify(next[key]),
  )

export function useBillingState() {
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [state, setState] = useState<BillingState | null>(null)

  useEffect(() => {
    try {
      const authStore = window.electron?.store?.get('auth') || {}
      const cached: (BillingState & { fetchedAt?: string }) | undefined =
        authStore?.billing
      if (cached) {
        setState({
          ...cached,
          subscriptionStartAt: cached.subscriptionStartAt
            ? new Date(cached.subscriptionStartAt)
            : null,
          subscriptionEndAt: cached.subscriptionEndAt
            ? new Date(cached.subscriptionEndAt)
            : null,
          trialStartAt: cached.trialStartAt
            ? new Date(cached.trialStartAt)
            : null,
        })
      }
    } catch {
      console.warn('Failed to load billing state from cache')
    } finally {
      setIsLoading(false)
    }
  }, [])

  const cacheState = useCallback((s: BillingState) => {
    try {
      const withFetchedAt = { ...s, fetchedAt: new Date().toISOString() }
      window.api.send('electron-store-set', 'auth.billing', withFetchedAt)
    } catch {
      console.warn('Failed to cache billing state')
    }
  }, [])

  // Les relectures de fond ne passent pas par l'état « chargement » et ne
  // remplacent l'état que s'il a changé : sinon chacune redessinait toute la
  // page pour réafficher la même chose.
  const load = useCallback(async () => {
    try {
      const res = await window.api.billing.status()
      if (!res?.success) {
        setError(res?.error || 'Failed to load billing status')
      } else {
        const subStart = res?.subscriptionStartAt
          ? new Date(res.subscriptionStartAt)
          : null
        const subEnd = res?.subscriptionEndAt
          ? new Date(res.subscriptionEndAt)
          : null
        const trial = res?.trial || {}
        const next: BillingState = {
          proStatus: res.pro_status,
          subscriptionStartAt: subStart,
          subscriptionEndAt: subEnd,
          isScheduledForCancellation: !!res?.isScheduledForCancellation,
          trialDays: trial.trialDays ?? 14,
          trialStartAt: trial.trialStartAt
            ? new Date(trial.trialStartAt)
            : null,
          daysLeft: trial.daysLeft ?? 0,
          isTrialActive: !!trial.isTrialActive,
          hasCompletedTrial: !!trial.hasCompletedTrial,
        }
        setError(null)
        setState(previous => (isSameBilling(previous, next) ? previous : next))
        cacheState(next)
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to load billing status')
    }
  }, [cacheState])

  const refresh = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    await load()
    setIsLoading(false)
  }, [load])

  useEffect(() => {
    refresh()
  }, [refresh])

  // Periodically refresh billing state to stay in sync with webhook updates
  useEffect(() => {
    const interval = setInterval(
      () => {
        // Personne ne regarde une fenêtre cachée : le retour du focus relira.
        if (document.visibilityState !== 'hidden') void load()
      },
      2 * 60 * 1000,
    ) // Refresh every 2 minutes

    return () => clearInterval(interval)
  }, [load])

  // Refresh billing state when window regains focus
  useEffect(() => {
    const handleFocus = () => {
      void load()
    }

    window.addEventListener('focus', handleFocus)

    return () => {
      window.removeEventListener('focus', handleFocus)
    }
  }, [load])

  const completeTrial = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    try {
      const res = await window.api.trial.complete()
      if (!res?.success) {
        setError(res?.error || 'Failed to complete trial')
      } else {
        await refresh()
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to complete trial')
    } finally {
      setIsLoading(false)
    }
  }, [refresh])

  const api = useMemo(
    () => ({
      isLoading,
      error,
      proStatus: state?.proStatus ?? 'none',
      isPro: (state?.proStatus ?? 'none') === 'active_pro',
      hasSubscription: (state?.proStatus ?? 'none') === 'active_pro',
      subscriptionStartAt: state?.subscriptionStartAt ?? null,
      subscriptionEndAt: state?.subscriptionEndAt ?? null,
      isScheduledForCancellation: state?.isScheduledForCancellation ?? false,

      isTrialActive: !!state?.isTrialActive,
      daysLeft: state?.daysLeft ?? 0,
      trialDays: state?.trialDays ?? 14,
      trialStartAt: state?.trialStartAt ?? null,
      hasCompletedTrial: !!state?.hasCompletedTrial,
      refresh,
      completeTrial,
    }),
    [isLoading, error, state, refresh, completeTrial],
  )

  return api
}

export default useBillingState
