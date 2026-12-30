// IPC Event Constants
export const IPC_EVENTS = {
  RECORDING_STATE_UPDATE: 'recording-state-update',
  PROCESSING_STATE_UPDATE: 'processing-state-update',
  VOLUME_UPDATE: 'volume-update',
  SETTINGS_UPDATE: 'settings-update',
  INTERACTION_SOUND_PLAY: 'interaction-sound-play',
  /** Le texte arrive bientôt : décoder le son et réveiller la sortie audio. */
  INTERACTION_SOUND_PREPARE: 'interaction-sound-prepare',
  ONBOARDING_UPDATE: 'onboarding-update',
  USER_AUTH_UPDATE: 'user-auth-update',
  PENDING_DICTATIONS_UPDATE: 'pending-dictations-update',
  ACTIVE_MODE_UPDATE: 'active-mode-update',
  KEYBOARD_SHORTCUTS_UPDATE: 'keyboard-shortcuts-update',
  /** Live streaming transcript preview emitted by TinyASR. */
  STREAMING_TRANSCRIPT_UPDATE: 'streaming-transcript-update',
  /** Download progress of a local TinyASR model pack. */
  TINYASR_DOWNLOAD_PROGRESS: 'tinyasr-download-progress',
  /** Demande à la fenêtre principale de s'ouvrir sur une page donnée. */
  OPEN_PAGE: 'open-page',
} as const

// IPC Payload Types
export interface RecordingStatePayload {
  isRecording: boolean
  modeId?: string
  modeName?: string
  modeIcon?: string
  /** Teinte choisie, ou `null` : la pill dérive alors la sienne de `modeId`. */
  modeColor?: string | null
}

export interface ActiveModePayload {
  modeId: string
  modeName: string
  modeIcon: string
  modeColor?: string | null
  /**
   * Le changement vient d'un raccourci, sans aucune fenêtre sous les yeux :
   * la pill doit se montrer un instant pour dire où le cycle est arrivé.
   * Absent quand le changement vient d'un clic dans la page Modes — l'action
   * et son résultat y sont déjà visibles.
   */
  reveal?: boolean
}

export interface ProcessingStatePayload {
  isProcessing: boolean
  modeId?: string
}

export interface VolumeUpdatePayload {
  volume: number
}

export interface PendingDictationsPayload {
  count: number
}

export interface StreamingTranscriptPayload {
  committed: string
  partial: string
  isStreaming: boolean
}

export interface TinyAsrDownloadProgressPayload {
  packId: string
  stage: string
  percent: number
}

export interface InteractionSoundPlayPayload {
  audioData: Uint8Array
  mimeType: string
  fileName: string
  theme: 'pop' | 'marimba' | 'custom'
}

// Generic IPC Response Types
export type IpcResult<T> =
  | { success: true; data: T }
  | { success: false; error: string; errorType?: string }

export type IpcResponse<T> = Promise<IpcResult<T>>
