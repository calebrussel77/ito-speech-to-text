import { BrowserWindow, shell, screen, app, protocol, net } from 'electron'
import { join } from 'path'
import appIcon from '@/resources/build/icon.png?asset'
import { pathToFileURL } from 'url'
import store, { SettingsStore } from './store'
import { STORE_KEYS } from '../constants/store-keys'

let isQuitting = false

export function setIsQuitting(val: boolean) {
  isQuitting = val
}

// Keep a reference to the pill window to prevent it from being garbage collected.
let pillWindow: BrowserWindow | null = null
// Keep a reference to the main window
export let mainWindow: BrowserWindow | null = null

export function getPillWindow(): BrowserWindow | null {
  return pillWindow
}

type CreateAppWindowOptions = {
  showOnReady?: boolean
}

export function createAppWindow(
  options: CreateAppWindowOptions = {},
): BrowserWindow {
  const { showOnReady = true } = options
  // Create the main window.
  mainWindow = new BrowserWindow({
    // Taille fixe et volontairement basse. Avec l'échelle typographique
    // resserrée, 900×620 laisse ~640px de large au panneau de contenu, ce qui
    // suffit aux lignes de réglages (libellé + contrôle) et aux transcriptions
    // sans les étirer. C'est le plancher : en dessous, les lignes de Settings
    // se cassent en deux.
    width: 900,
    height: 620,
    show: false,
    // Doit correspondre à --background (#0A0A0A) : c'est la couleur peinte
    // pendant le premier frame, avant que le CSS ne soit appliqué.
    backgroundColor: '#0a0a0a',
    icon: appIcon,
    frame: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 11 },
    title: 'Ito',
    maximizable: false,
    resizable: false,
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      sandbox: false,
      webSecurity: true,
    },
  })

  mainWindow.on('ready-to-show', () => {
    if (
      showOnReady &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      !mainWindow.isVisible()
    ) {
      mainWindow.show()
    }
  })

  mainWindow.webContents.setWindowOpenHandler(details => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  mainWindow.webContents.session.webRequest.onHeadersReceived(
    (details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self' 'unsafe-inline' 'unsafe-eval'; " +
              "connect-src 'self'; " +
              "script-src 'self' 'unsafe-inline' 'unsafe-eval'; " +
              "style-src 'self' 'unsafe-inline'; " +
              "img-src 'self' data: res:; " +
              "media-src 'self' blob:;",
          ],
        },
      })
    },
  )

  // Handle window close behavior
  mainWindow.on('close', event => {
    if (process.platform === 'win32' && !isQuitting) {
      const settings = store.get(STORE_KEYS.SETTINGS) as
        | SettingsStore
        | undefined
      const runInBackground = settings?.runInBackground ?? true
      if (runInBackground) {
        event.preventDefault()
        mainWindow?.hide()
      }
    }
  })

  // Clean up the reference when the window is closed.
  mainWindow.on('closed', () => {
    mainWindow = null
    // On Windows, only quit when "Run in background" is disabled.
    // If the window was destroyed for any reason while background mode is on,
    // keep the app alive (tray + pill + services).
    if (process.platform === 'win32') {
      const settings = store.get(STORE_KEYS.SETTINGS) as
        | SettingsStore
        | undefined
      const runInBackground = settings?.runInBackground ?? true
      if (!runInBackground) {
        app.quit()
      }
    }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return mainWindow
}

const PILL_MAX_WIDTH = 220
const PILL_MAX_HEIGHT = 88
export function createPillWindow(): void {
  const win = new BrowserWindow({
    width: PILL_MAX_WIDTH,
    height: PILL_MAX_HEIGHT,
    show: true,
    frame: false,
    transparent: true,
    alwaysOnTop: true, // Keep on top
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    focusable: false, // Prevents window from stealing focus
    hasShadow: false,
    type: 'panel',
    acceptFirstMouse: true,
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      sandbox: false,
      // La pill joue le son de fin de dictée : un rendu ralenti le
      // retarderait de plusieurs secondes.
      backgroundThrottling: false,
    },
    hiddenInMissionControl: true,
  })

  win.setIgnoreMouseEvents(true, { forward: true })

  // Au-dessus des fenêtres « toujours devant » des autres apps, y compris
  // celles en plein écran.
  win.setAlwaysOnTop(true, 'screen-saver', 1)
  if (process.platform === 'darwin') {
    win.setFullScreenable(false)

    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    })
  }

  // Use a URL hash to tell our React app to load the pill component.
  const pillUrl =
    !app.isPackaged && process.env['ELECTRON_RENDERER_URL']
      ? `${process.env['ELECTRON_RENDERER_URL']}/#/pill`
      : `${pathToFileURL(join(__dirname, '../renderer/index.html'))}#/pill`

  win.loadURL(pillUrl)

  // Uncomment the next line to open the DevTools for debugging the pill window.
  // This is useful during development to inspect the pill's UI and behavior.
  // win.webContents.openDevTools({ mode: 'detach' })

  // Une pill remplacée se ferme après que la nouvelle a pris sa place : elle
  // ne doit pas effacer la référence de celle qui lui succède.
  win.on('closed', () => {
    if (pillWindow === win) pillWindow = null
  })

  pillWindow = win
}

/**
 * Remplace la pill par une fenêtre neuve. Les fenêtres principales lisent la
 * pill via `getPillWindow()` à chaque envoi : elles suivent d'elles-mêmes.
 */
export function recreatePillWindow(): void {
  const previous = pillWindow
  createPillWindow()
  if (previous && !previous.isDestroyed()) previous.destroy()
  updatePillPosition()
}

export function startPillPositioner() {
  // Listen for display changes to handle dock visibility changes
  screen.on('display-metrics-changed', () => {
    updatePillPosition()
  })

  // Initial position on start
  updatePillPosition()

  // Throttle updates (Windows needs less frequent updates to avoid jitter)
  const intervalMs = process.platform === 'win32' ? 750 : 250
  setInterval(updatePillPosition, intervalMs)
}

let pillBusy = false
let pillTicks = 0
// Quand le pill n'affiche rien (pas d'enregistrement, barre masquée), il n'a
// pas à suivre le curseur à 750 ms : une fois sur huit suffit à le garder
// sur le bon écran sans réveiller le processus principal pour rien.
const IDLE_TICK_DIVISOR = 8

/** Le pill affiche un état (enregistrement, traitement) : suivi rapproché. */
export function setPillBusy(busy: boolean) {
  pillBusy = busy
  if (!busy) return
  updatePillPosition()
  // Une autre app « toujours devant » a pu passer au-dessus depuis la
  // dernière dictée : la pill reprend le dessus au moment où elle compte.
  if (pillWindow && !pillWindow.isDestroyed()) pillWindow.moveTop()
}

export function isPillBusy(): boolean {
  return pillBusy
}

function updatePillPosition() {
  if (!pillWindow || pillWindow.isDestroyed()) return
  const settings = store.get(STORE_KEYS.SETTINGS) as SettingsStore | undefined
  const alwaysShown = settings?.showItoBarAlways !== false
  if (!pillBusy && !alwaysShown && pillTicks++ % IDLE_TICK_DIVISOR !== 0) {
    return
  }

  try {
    // Get the display that the mouse cursor is currently on.
    const point = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(point)
    const { width: pillWidth, height: pillHeight } = pillWindow.getBounds()

    // Use workArea instead of bounds to account for dock/menu bar
    const { x, y, width, height } = display.workArea
    const screenBounds = display.bounds

    const scale = display.scaleFactor || 1
    const roundToDeviceDip = (v: number) =>
      Math.round(Math.round(v * scale) / scale)

    // Calculate position: Horizontally centered, positioned above taskbar
    const newX = roundToDeviceDip(x + width / 2 - pillWidth / 2)

    // Position just above the work area bottom
    const newY = roundToDeviceDip(y + height - pillHeight - 10)

    // Ensure we don't go below the screen bounds
    const maxY = screenBounds.y + screenBounds.height - pillHeight - 10
    const finalY = Math.min(newY, maxY)

    // Only move if position actually changed (>= 1 DIP)
    const [currX, currY] = pillWindow.getPosition()
    if (Math.abs(currX - newX) < 1 && Math.abs(currY - finalY) < 1) {
      return
    }

    // Set the position of the pill window.
    pillWindow.setPosition(newX, finalY, false) // `false` = not animated
  } catch (error) {
    // This can fail if the app is starting up or shutting down.
    console.warn('Could not update pill position:', error)
  }
}

// --- No changes to other functions ---
export function registerResourcesProtocol() {
  protocol.handle('res', async request => {
    try {
      const url = new URL(request.url)
      // Combine hostname and pathname to get the full path
      const fullPath = join(url.hostname, url.pathname.slice(1))
      const filePath = join(__dirname, '../../resources', fullPath)
      return net.fetch(pathToFileURL(filePath).toString())
    } catch (error) {
      console.error('Protocol error:', error)
      return new Response('Resource not found', { status: 404 })
    }
  })
}
