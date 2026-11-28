import { app, powerMonitor, screen } from 'electron'
import { getPillWindow, isPillBusy, recreatePillWindow } from './app'

/**
 * Garde la pill visible sur une machine qui reste allumée des jours.
 *
 * L'enregistrement et le collage vivent dans le processus principal : quand
 * la pill cesse d'être dessinée, la dictée marche toujours, seul l'indicateur
 * disparaît. Trois causes laissent une fenêtre « affichée » que Windows ne
 * dessine plus : le rendu de la pill qui meurt, le processus GPU qui redémarre
 * (pilote Intel réinitialisé, veille), et une sortie de veille ou un
 * déverrouillage après lesquels la surface transparente n'est plus composée.
 * Aucun de ces cas n'émet d'erreur côté pill ; on les écoute ici et on
 * reconstruit la fenêtre, ce qui coûte quelques millisecondes et rien d'autre.
 */

/** Une reconstruction qui échoue ne doit pas boucler. */
const MIN_RECOVERY_INTERVAL_MS = 10_000
/** Le GPU et la composition reviennent après l'événement de réveil. */
const AFTER_WAKE_DELAY_MS = 2_000
const HEALTH_CHECK_INTERVAL_MS = 30_000

export function createRecoveryGate(
  minIntervalMs: number,
  now: () => number = Date.now,
) {
  let last = Number.NEGATIVE_INFINITY
  return () => {
    const t = now()
    if (t - last < minIntervalMs) return false
    last = t
    return true
  }
}

const gate = createRecoveryGate(MIN_RECOVERY_INTERVAL_MS)

function recover(reason: string) {
  if (!gate()) {
    console.warn(`[PillWatchdog] ${reason} — recovery skipped (too recent)`)
    return
  }
  console.warn(`[PillWatchdog] ${reason} — recreating the pill window`)
  recreatePillWindow()
}

/**
 * Après un réveil, on reconstruit la pill si elle est au repos : personne ne
 * dicte pendant une veille, et une fenêtre neuve repart d'une surface saine.
 * En pleine dictée, on se contente de la remettre au premier plan.
 */
function refreshAfterWake(event: string) {
  console.log(`[PillWatchdog] ${event}`)
  setTimeout(() => {
    if (isPillBusy()) {
      reassertPill()
      return
    }
    recover(`after ${event}`)
  }, AFTER_WAKE_DELAY_MS)
}

/** Remet la pill visible et au-dessus des autres fenêtres, sans focus. */
export function reassertPill() {
  const pill = getPillWindow()
  if (!pill || pill.isDestroyed()) return
  if (!pill.isVisible()) pill.showInactive()
  if (!pill.isAlwaysOnTop()) pill.setAlwaysOnTop(true, 'screen-saver')
  pill.moveTop()
}

function checkHealth() {
  const pill = getPillWindow()
  if (!pill || pill.isDestroyed()) {
    recover('pill window missing')
    return
  }
  if (pill.webContents.isCrashed()) {
    recover('pill renderer crashed')
    return
  }
  if (!pill.isVisible()) {
    console.warn('[PillWatchdog] pill window hidden — showing it again')
    pill.showInactive()
  }
}

export function startPillWatchdog() {
  app.on('render-process-gone', (_event, webContents, details) => {
    if (webContents !== getPillWindow()?.webContents) return
    recover(`pill renderer gone (${details.reason}, code ${details.exitCode})`)
  })

  app.on('child-process-gone', (_event, details) => {
    if (details.type !== 'GPU') return
    recover(`GPU process gone (${details.reason}, code ${details.exitCode})`)
  })

  app.on('browser-window-created', (_event, created) => {
    created.on('unresponsive', () => {
      if (created === getPillWindow()) recover('pill renderer unresponsive')
    })
  })

  powerMonitor.on('resume', () => refreshAfterWake('system resume'))
  powerMonitor.on('unlock-screen', () => refreshAfterWake('screen unlock'))
  screen.on('display-added', () => refreshAfterWake('display added'))
  screen.on('display-removed', () => refreshAfterWake('display removed'))

  setInterval(checkHealth, HEALTH_CHECK_INTERVAL_MS)
}
