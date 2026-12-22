import { app } from 'electron'
import log from 'electron-log'
import { autoUpdater } from 'electron-updater'
import { mainWindow } from './app'
import { hardKillAll, teardown } from './teardown'

export interface UpdateStatus {
  updateAvailable: boolean
  updateDownloaded: boolean
}

// Une version sort au mieux toutes les quelques semaines : interroger GitHub
// toutes les dix minutes réveillait le réseau 144 fois par jour pour rien.
const UPDATE_CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000

function checkForUpdates() {
  // Hors ligne, la promesse est rejetée en plus de l'événement `error`, qui la
  // journalise déjà.
  autoUpdater.checkForUpdates().catch(() => {})
}

let updateStatus: UpdateStatus = {
  updateAvailable: false,
  updateDownloaded: false,
}

export function getUpdateStatus(): UpdateStatus {
  return { ...updateStatus }
}

export function initializeAutoUpdater() {
  // Initialize update status tracking
  updateStatus = {
    updateAvailable: false,
    updateDownloaded: false,
  }

  // Allow auto-updater in development mode if VITE_DEV_AUTO_UPDATE is set
  const enableDevUpdater = import.meta.env.VITE_DEV_AUTO_UPDATE === 'true'

  if (app.isPackaged || enableDevUpdater) {
    try {
      console.log(
        app.isPackaged
          ? 'App is packaged, initializing auto updater...'
          : 'Development auto-updater enabled, initializing...',
      )

      // Force dev updates if in development mode
      if (!app.isPackaged) {
        autoUpdater.forceDevUpdateConfig = true
      }

      // Feed URL comes from the app-update.yml embedded by electron-builder
      // (publish: github in electron-builder.config.js) — the app checks the
      // fork's GitHub Releases, no S3 bucket involved.

      log.transports.file.level = 'debug'
      autoUpdater.logger = log

      autoUpdater.autoRunAppAfterInstall = true
      autoUpdater.autoDownload = true
      autoUpdater.autoInstallOnAppQuit = false

      setupAutoUpdaterEvents()
      checkForUpdates()
      setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL_MS)
    } catch (e) {
      console.error('Failed to check for auto updates:', e)
    }
  }
}

function setupAutoUpdaterEvents() {
  autoUpdater.on('update-available', () => {
    updateStatus.updateAvailable = true
    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      !mainWindow.webContents.isDestroyed()
    ) {
      mainWindow.webContents.send('update-available')
    }
  })

  autoUpdater.on('update-downloaded', () => {
    console.log('update downloaded successfully')
    updateStatus.updateDownloaded = true
    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      !mainWindow.webContents.isDestroyed()
    ) {
      mainWindow.webContents.send('update-downloaded')
    }
  })

  autoUpdater.on('error', error => {
    console.error('Auto updater error:', error)
  })

  autoUpdater.on('download-progress', progressObj => {
    const log_message = `Download speed: ${progressObj.bytesPerSecond} - Downloaded ${progressObj.percent.toFixed(2)}% (${progressObj.transferred}/${progressObj.total})`
    console.log(log_message)
  })
}

let installing = false

export async function installUpdateNow() {
  if (installing) return
  installing = true
  console.log('[Updater] Preparing to install…')

  try {
    // Try to gracefully shut down processes
    teardown()
    await new Promise(resolve => setTimeout(resolve, 1_500))

    console.log('[Updater] Forcibly kill all straggler processes')
    // Force-kill stragglers + crashpad/helpers
    await hardKillAll()

    console.log('[Updater] calling autoUpdater quit and install')
    // Fire the installer (UI visible for debugging recommended)
    autoUpdater.quitAndInstall(false /* isSilent */, true /* forceRunAfter */)
  } catch (e) {
    log.error('[Updater] installUpdateNow error', e)
    // Try again, but don’t loop forever
    try {
      await hardKillAll()
      autoUpdater.quitAndInstall(false, true)
    } catch {
      /* empty */
    }
  }
}
