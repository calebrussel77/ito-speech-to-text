import { IpcRendererEvent, ipcRenderer } from 'electron'
import { AdvancedSettings } from '../main/store'
import { DbResult } from '../main/sqlite/repo'
import {
  DictionaryItem,
  HistoryPageRequest,
  HistoryStats,
  Interaction,
  UserMetadata,
} from '../main/sqlite/models'

const api = {
  /**
   * Sends a one-way message to the main process.
   * @param channel The channel name to send the message on.
   * @param data The data to send.
   */
  send: (channel: string, ...args: any[]) => {
    ipcRenderer.send(channel, ...args)
  },
  /**
   * Subscribe to an event, and return a cleanup function.
   * @param channel The event channel to subscribe to.
   * @param callback The callback to execute when the event is triggered.
   * @returns A cleanup function to unsubscribe.
   */
  on: (channel: string, callback: (...args: any[]) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, ...args: any[]) => {
      callback(...args)
    }
    ipcRenderer.on(channel, handler)
    return () => {
      ipcRenderer.removeListener(channel, handler)
    }
  },
  receive: (channel: string, func: (...args: any[]) => void) => {
    ipcRenderer.on(channel, (_, ...args) => func(...args))
  },
  invoke: (channel: string, ...args: any[]) => {
    return ipcRenderer.invoke(channel, ...args)
  },
  removeAllListeners: (channel: string) =>
    ipcRenderer.removeAllListeners(channel),
  // Key listener methods
  startKeyListener: () => ipcRenderer.invoke('start-key-listener-service'),
  stopKeyListener: () => ipcRenderer.invoke('stop-key-listener'),
  registerHotkeys: () => ipcRenderer.invoke('register-hotkeys'),
  startNativeRecording: () => ipcRenderer.invoke('start-native-recording'),
  stopNativeRecording: () => ipcRenderer.invoke('stop-native-recording'),
  getNativeAudioDevices: () => ipcRenderer.invoke('get-native-audio-devices'),
  onVolumeUpdate: (callback: (volume: number) => void) => {
    const handler = (_: any, volume: number) => callback(volume)
    ipcRenderer.on('volume-update', handler)
    return () => ipcRenderer.removeListener('volume-update', handler)
  },
  blockKeys: (keys: string[]) => ipcRenderer.invoke('block-keys', keys),
  unblockKey: (key: string) => ipcRenderer.invoke('unblock-key', key),
  getBlockedKeys: () => ipcRenderer.invoke('get-blocked-keys'),
  onKeyEvent: (callback: (event: any) => void) => {
    const handler = (_: any, event: any) => callback(event)
    ipcRenderer.on('key-event', handler)
    return () => ipcRenderer.removeListener('key-event', handler)
  },
  // Auth methods
  generateNewAuthState: () => ipcRenderer.invoke('generate-new-auth-state'),
  exchangeAuthCode: (data: any) =>
    ipcRenderer.invoke('exchange-auth-code', data),
  logout: () => ipcRenderer.invoke('logout'),
  // Pill window mouse event control
  setPillMouseEvents: (ignore: boolean, options?: { forward?: boolean }) =>
    ipcRenderer.invoke('pill-set-mouse-events', ignore, options),
  // All other IPC calls that the UI makes
  // These now just pass through, as the main process handles the window context
  'init-window': () => ipcRenderer.invoke('init-window'),
  'is-window-minimizable': () => ipcRenderer.invoke('is-window-minimizable'),
  'is-window-maximizable': () => ipcRenderer.invoke('is-window-maximizable'),
  'window-minimize': () => ipcRenderer.invoke('window-minimize'),
  'window-maximize': () => ipcRenderer.invoke('window-maximize'),
  'window-close': () => ipcRenderer.invoke('window-close'),
  'window-maximize-toggle': () => ipcRenderer.invoke('window-maximize-toggle'),
  'web-undo': () => ipcRenderer.invoke('web-undo'),
  'web-redo': () => ipcRenderer.invoke('web-redo'),
  'web-cut': () => ipcRenderer.invoke('web-cut'),
  'web-copy': () => ipcRenderer.invoke('web-copy'),
  'web-paste': () => ipcRenderer.invoke('web-paste'),
  'web-delete': () => ipcRenderer.invoke('web-delete'),
  'web-select-all': () => ipcRenderer.invoke('web-select-all'),
  'web-reload': () => ipcRenderer.invoke('web-reload'),
  'web-force-reload': () => ipcRenderer.invoke('web-force-reload'),
  'web-toggle-devtools': () => ipcRenderer.invoke('web-toggle-devtools'),
  'web-actual-size': () => ipcRenderer.invoke('web-actual-size'),
  'web-zoom-in': () => ipcRenderer.invoke('web-zoom-in'),
  'web-zoom-out': () => ipcRenderer.invoke('web-zoom-out'),
  'web-toggle-fullscreen': () => ipcRenderer.invoke('web-toggle-fullscreen'),
  'web-open-url': (url: string) => ipcRenderer.invoke('web-open-url', url),
  'check-accessibility-permission': (prompt: boolean) =>
    ipcRenderer.invoke('check-accessibility-permission', prompt),
  'check-microphone-permission': (prompt: boolean) =>
    ipcRenderer.invoke('check-microphone-permission', prompt),
  'start-native-recording': () => ipcRenderer.send('start-native-recording'),
  'stop-native-recording': () => ipcRenderer.send('stop-native-recording'),
  'cancel-native-recording': () => ipcRenderer.send('cancel-native-recording'),
  dev: {
    revertLastMigration: () => ipcRenderer.invoke('dev:revert-last-migration'),
    wipeDatabase: () => ipcRenderer.invoke('dev:wipe-database'),
    checkSchema: () => ipcRenderer.invoke('debug:check-schema'),
  },
  notes: {
    getAll: () => ipcRenderer.invoke('notes:get-all'),
    add: (note: any) => ipcRenderer.invoke('notes:add', note),
    updateContent: (id: string, content: string) =>
      ipcRenderer.invoke('notes:update-content', { id, content }),
    delete: (id: string) => ipcRenderer.invoke('notes:delete', id),
  },
  dictionary: {
    getAll: () => ipcRenderer.invoke('dictionary:get-all'),
    add: (item: any): Promise<DbResult<DictionaryItem>> =>
      ipcRenderer.invoke('dictionary:add', item),
    update: (
      id: string,
      word: string,
      pronunciation: string | null,
    ): Promise<DbResult<void>> =>
      ipcRenderer.invoke('dictionary:update', { id, word, pronunciation }),
    delete: (id: string) => ipcRenderer.invoke('dictionary:delete', id),
  },
  userMetadata: {
    get: (): Promise<UserMetadata | null> =>
      ipcRenderer.invoke('user-metadata:get'),
    upsert: (metadata: UserMetadata): Promise<void> =>
      ipcRenderer.invoke('user-metadata:upsert', metadata),
    update: (
      updates: Partial<Omit<UserMetadata, 'id' | 'user_id' | 'created_at'>>,
    ): Promise<void> => ipcRenderer.invoke('user-metadata:update', updates),
  },
  interactions: {
    getPage: (request: HistoryPageRequest): Promise<Interaction[]> =>
      ipcRenderer.invoke('interactions:get-page', request),
    getStats: (): Promise<HistoryStats> =>
      ipcRenderer.invoke('interactions:get-stats'),
    getById: (id: string) => ipcRenderer.invoke('interactions:get-by-id', id),

    delete: (id: string) => ipcRenderer.invoke('interactions:delete', id),
    clearAll: () => ipcRenderer.invoke('interactions:clear-all'),
    renameSpeakers: (id: string, labels: Record<number, string>) =>
      ipcRenderer.invoke('interactions:rename-speakers', id, labels),
  },
  pendingDictations: {
    count: (): Promise<number> =>
      ipcRenderer.invoke('pending-dictations:count'),
    retry: (): Promise<number> =>
      ipcRenderer.invoke('pending-dictations:retry'),
  },
  transcribeFile: (): Promise<{
    ok: boolean
    interactionId?: string
    /** Locuteurs trouvés dans le fichier. 1 = monologue, 0 = rien de parlé. */
    speakerCount?: number
    error?: string
  }> => ipcRenderer.invoke('transcribe-file'),
  trial: {
    complete: () => ipcRenderer.invoke('trial:complete'),
    startAfterOnboarding: () =>
      ipcRenderer.invoke('start-trial-after-onboarding'),
  },
  billing: {
    createCheckoutSession: () =>
      ipcRenderer.invoke('billing:create-checkout-session'),
    confirmSession: (sessionId: string) =>
      ipcRenderer.invoke('billing:confirm-session', { sessionId }),
    status: () => ipcRenderer.invoke('billing:status'),
    cancelSubscription: () => ipcRenderer.invoke('billing:cancel-subscription'),
    reactivateSubscription: () =>
      ipcRenderer.invoke('billing:reactivate-subscription'),
  },
  openMailto: (email: string) => ipcRenderer.invoke('open-mailto', email),
  loginItem: {
    setSettings: (enabled: boolean) =>
      ipcRenderer.invoke('set-login-item-settings', enabled),
    getSettings: () => ipcRenderer.invoke('get-login-item-settings'),
  },
  dock: {
    setVisibility: (visible: boolean) =>
      ipcRenderer.invoke('set-dock-visibility', visible),
    getVisibility: () => ipcRenderer.invoke('get-dock-visibility'),
  },
  interactionSound: {
    pickCustomFile: (): Promise<string | null> =>
      ipcRenderer.invoke('interaction-sound:pick-custom-file'),
    installCustomFile: (
      sourcePath: string,
    ): Promise<{
      success: boolean
      message?: string
      path?: string
      fileName?: string
    }> =>
      ipcRenderer.invoke('interaction-sound:install-custom-file', sourcePath),
    getCustomInfo: (): Promise<{ exists: boolean; fileName: string | null }> =>
      ipcRenderer.invoke('interaction-sound:get-custom-info'),
    hasCustomFile: (): Promise<boolean> =>
      ipcRenderer.invoke('interaction-sound:has-custom-file'),
    playTest: (): Promise<{
      success: boolean
      message?: string
      target?: 'main' | 'pill'
      fileName?: string
      mimeType?: string
      theme?: 'pop' | 'marimba' | 'custom'
    }> => ipcRenderer.invoke('interaction-sound:play-test'),
  },
  // Send settings updates to pill window
  notifySettingsUpdate: (settings: any) =>
    ipcRenderer.send('settings-update', settings),

  // Send onboarding updates to pill window
  notifyOnboardingUpdate: (onboarding: any) =>
    ipcRenderer.send('onboarding-update', onboarding),

  // Send user auth updates to pill window
  notifyUserAuthUpdate: (authUser: any) =>
    ipcRenderer.send('user-auth-update', authUser),

  // Analytics device ID methods
  'analytics:get-device-id': () =>
    ipcRenderer.invoke('analytics:get-device-id'),
  'analytics:resolve-install-token': () =>
    ipcRenderer.invoke('analytics:resolve-install-token'),

  // Onboarding state for current user
  getOnboardingState: () => ipcRenderer.invoke('get-onboarding-state'),

  notifyLoginSuccess: (
    profile: any,
    idToken: string | null,
    accessToken: string | null,
  ) => {
    return ipcRenderer.invoke('notify-login-success', {
      profile,
      idToken,
      accessToken,
    })
  },

  // Delete user data from both local and server databases
  deleteUserData: () => {
    return ipcRenderer.invoke('delete-user-data')
  },

  updateAdvancedSettings: (advancedSettings: AdvancedSettings) => {
    return ipcRenderer.invoke('update-advanced-settings', advancedSettings)
  },
  testGroqApiKey: (apiKey: string) =>
    ipcRenderer.invoke('test-groq-api-key', apiKey),
  testOpenRouterApiKey: (apiKey: string) =>
    ipcRenderer.invoke('test-openrouter-api-key', apiKey),
  testGoogleApiKey: (apiKey: string) =>
    ipcRenderer.invoke('test-google-api-key', apiKey),
  testDeepgramApiKey: (apiKey: string) =>
    ipcRenderer.invoke('test-deepgram-api-key', apiKey),
  testOpenaiApiKey: (apiKey: string) =>
    ipcRenderer.invoke('test-openai-api-key', apiKey),
  getProviderFailure: (provider: 'openrouter' | 'deepgram') =>
    ipcRenderer.invoke('get-provider-failure', provider),

  tinyasr: {
    getStatus: () => ipcRenderer.invoke('tinyasr:status'),
    downloadPack: (packId: 'fr-de' | 'en-es-it-pt') =>
      ipcRenderer.invoke('tinyasr:download', packId),
    deletePack: (packId: 'fr-de' | 'en-es-it-pt') =>
      ipcRenderer.invoke('tinyasr:delete', packId),
  },

  modes: {
    getAll: () => ipcRenderer.invoke('modes:get-all'),
    create: (preset: string, name: string) =>
      ipcRenderer.invoke('modes:create', preset, name),
    update: (id: string, patch: Record<string, unknown>) =>
      ipcRenderer.invoke('modes:update', id, patch),
    delete: (id: string) => ipcRenderer.invoke('modes:delete', id),
    duplicate: (id: string) => ipcRenderer.invoke('modes:duplicate', id),
    setActive: (id: string) => ipcRenderer.invoke('modes:set-active', id),
    getActive: () => ipcRenderer.invoke('modes:get-active'),
    examples: {
      get: (modeId: string) => ipcRenderer.invoke('modes:examples:get', modeId),
      add: (modeId: string, spokenInput: string, aiOutput: string) =>
        ipcRenderer.invoke('modes:examples:add', modeId, spokenInput, aiOutput),
      update: (id: string, spokenInput: string, aiOutput: string) =>
        ipcRenderer.invoke('modes:examples:update', id, spokenInput, aiOutput),
      delete: (id: string) => ipcRenderer.invoke('modes:examples:delete', id),
    },
  },

  // Check if the local server is healthy and accessible
  checkServerHealth: () => {
    return ipcRenderer.invoke('check-server-health')
  },

  updater: {
    onUpdateAvailable: callback => ipcRenderer.on('update-available', callback),
    onUpdateDownloaded: callback =>
      ipcRenderer.on('update-downloaded', callback),
    installUpdate: () => ipcRenderer.send('install-update'),
    getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  },

  // Platform info
  getPlatform: () => ipcRenderer.invoke('get-platform'),

  // Selected Text Reader
  selectedText: {
    get: (options?: any) => ipcRenderer.invoke('get-selected-text', options),
    getString: (maxLength?: number) =>
      ipcRenderer.invoke('get-selected-text-string', maxLength),
    hasSelected: () => ipcRenderer.invoke('has-selected-text'),
  },
}

export default api
