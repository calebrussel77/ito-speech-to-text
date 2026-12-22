import { app } from 'electron'
import path from 'path'
import { openMainWindow, sendWhenLoaded } from '../main/app'
import { ITO_ENV } from '../main/env'

// Protocol handling for deep links
const PROTOCOL = ITO_ENV === 'prod' ? 'ito' : `ito-dev`

/** Opens the main window, hands it a deep link and forces it to the front. */
function deliverToMainWindow(channel: string, ...args: unknown[]) {
  const window = openMainWindow()
  sendWhenLoaded(window, channel, ...args)

  window.setAlwaysOnTop(true)
  window.setAlwaysOnTop(false)

  // On macOS, use additional methods to force focus
  if (process.platform === 'darwin') {
    window.moveTop()
    app.focus({ steal: true })
    app.dock?.show()
  }
}

// Handle protocol URL
function handleProtocolUrl(url: string) {
  try {
    const urlObj = new URL(url)

    if (
      urlObj.protocol === `${PROTOCOL}:` &&
      urlObj.hostname === 'auth' &&
      urlObj.pathname === '/callback'
    ) {
      const authCode = urlObj.searchParams.get('code')
      const state = urlObj.searchParams.get('state')

      if (authCode && state) {
        deliverToMainWindow('auth-code-received', authCode, state)
      } else {
        console.warn('No auth code found in protocol URL')
      }
    } else if (
      urlObj.protocol === `${PROTOCOL}:` &&
      urlObj.hostname === 'billing'
    ) {
      if (urlObj.pathname === '/success') {
        const sessionId = urlObj.searchParams.get('session_id') || ''
        deliverToMainWindow('billing-session-completed', sessionId)
      } else if (urlObj.pathname === '/cancel') {
        deliverToMainWindow('billing-session-cancelled')
      }
    } else {
      console.warn('Protocol URL does not match expected format')
      console.warn(
        `Expected: ${PROTOCOL}: with hostname 'auth' and pathname '/callback'`,
      )
      console.warn(
        `Received: ${urlObj.protocol} with hostname '${urlObj.hostname}' and pathname '${urlObj.pathname}'`,
      )
    }
  } catch (error) {
    console.error('Error parsing protocol URL:', error)
  }
}

// Setup protocol handling
export function setupProtocolHandling(): void {
  // Register protocol handler
  if (process.defaultApp || !app.isPackaged) {
    const appPath = app.getAppPath()
    const registered = app.setAsDefaultProtocolClient(
      PROTOCOL,
      process.execPath,
      [appPath],
    )
    if (!registered) {
      // Fallback to using argv[1] when available
      const target = process.argv[1] ? path.resolve(process.argv[1]) : undefined
      if (target) {
        app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [target])
      }
    }
  } else {
    if (!app.isDefaultProtocolClient(PROTOCOL)) {
      app.setAsDefaultProtocolClient(PROTOCOL)
    }
  }

  // Handle protocol on macOS
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleProtocolUrl(url)
  })
}

/** Someone launched Ito again: show the window, and open the link if any. */
export function handleSecondInstance(commandLine: string[]): void {
  openMainWindow()

  // Handle protocol URL on Windows
  const url = commandLine.find(arg => arg.startsWith(`${PROTOCOL}://`))
  if (url) {
    handleProtocolUrl(url)
  }
}

// Export the protocol name for use in other modules if needed
export { PROTOCOL }

// Process deep link if the app was started via protocol (first instance)
export function processStartupProtocolUrl(): void {
  const urlArg = process.argv.find(arg => arg.startsWith(`${PROTOCOL}://`))
  if (urlArg) {
    handleProtocolUrl(urlArg)
  }
}
