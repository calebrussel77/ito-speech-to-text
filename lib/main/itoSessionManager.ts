import { clipboard } from 'electron'
import { voiceInputService } from './voiceInputService'
import { recordingStateNotifier } from './recordingStateNotifier'
import {
  itoStreamController,
  LocalTranscriptionResult,
} from './itoStreamController'
import { TextInserter } from './text/TextInserter'
import { interactionManager } from './interactions/InteractionManager'
import { contextGrabber } from './context/ContextGrabber'
import { rememberInsertedText } from './context/ClipboardContext'
import { GrammarRulesService } from './grammar/GrammarRulesService'
import store, { getAdvancedSettings } from './store'
import log from 'electron-log'
import { timingCollector, TimingEventName } from './timing/TimingCollector'
import { LocalTranscriptionError } from './transcription/LocalTranscriptionService'
import { UNRECOVERABLE_CODES } from '../constants/transcription'
import { STORE_KEYS } from '../constants/store-keys'
import {
  playInteractionCompletionSound,
  prepareInteractionCompletionSound,
} from './soundFeedback'
import { showNotification } from './notifications'
import { resolveMode, resolveActiveMode } from './modes/activeMode'
import type { Mode } from './sqlite/models'

export type SessionState = 'idle' | 'starting' | 'recording' | 'processing'

export class ItoSessionManager {
  private readonly MINIMUM_AUDIO_DURATION_MS = 100
  private textInserter = new TextInserter()
  private grammarRulesService = new GrammarRulesService('')

  // Explicit session state machine. All entry points (keyboard handler, pill
  // IPC) funnel through this class, so guarding transitions here makes
  // interleaved start/complete/cancel calls safe without callers awaiting.
  private state: SessionState = 'idle'
  private startPromise: Promise<string | null> | null = null
  private currentMode: Mode | null = null
  /** Instant du relâchement du raccourci, base de la latence totale. */
  private stoppedAt = 0
  private drainTruncated = false

  public getState(): SessionState {
    return this.state
  }

  /** `modeId` absent = le mode actif. */
  public async startSession(modeId?: string): Promise<string | null> {
    if (this.state !== 'idle') {
      console.log(
        `[itoSessionManager] Ignoring startSession while ${this.state}`,
      )
      return null
    }

    this.state = 'starting'
    this.startPromise = this.doStartSession(modeId)
    try {
      return await this.startPromise
    } finally {
      this.startPromise = null
    }
  }

  private async doStartSession(modeId?: string): Promise<string | null> {
    // Tracks whether the microphone was actually started, so the catch
    // below knows whether there is anything to stop.
    let audioRecordingStarted = false
    try {
      const mode = modeId
        ? await resolveMode(modeId)
        : await resolveActiveMode()
      console.log(`[itoSessionManager] Starting session in mode "${mode.name}"`)
      this.currentMode = mode

      let interactionId = interactionManager.getCurrentInteractionId()
      if (interactionId) {
        console.log(
          '[itoSessionManager] Reusing existing interaction ID:',
          interactionId,
        )
        interactionManager.adoptInteractionId(interactionId)
      } else {
        interactionId = interactionManager.initialize()
      }

      const started = await itoStreamController.initialize(mode)
      if (!started) {
        log.error(
          '[itoSessionManager] Failed to initialize itoStreamController',
        )
        this.state = 'idle'
        // Keep the UI in sync: nothing is recording.
        recordingStateNotifier.notifyRecordingStopped()
        return null
      }

      voiceInputService.startAudioRecording(mode)
      audioRecordingStarted = true
      itoStreamController.setMode(mode)
      recordingStateNotifier.notifyRecordingStarted(mode)

      // Grammar context is NOT gathered here: it simulates keystrokes, and the
      // push-to-talk keys are still physically held at this point (held Alt +
      // simulated Ctrl+C = "©" typed into the focused app). It runs during
      // completeSession instead, in parallel with the transcription call.

      timingCollector.startInteraction()
      timingCollector.startTiming(TimingEventName.INTERACTION_ACTIVE)

      this.state = 'recording'
      return interactionId
    } catch (error) {
      // resolveMode/resolveActiveMode throw when no mode can be resolved at
      // all (e.g. the seeder never ran for this user). Left uncaught, this
      // leaves `state` stuck at 'starting' forever — every later shortcut
      // press would be silently ignored until the app restarts. Fail the
      // same way the `!started` branch above already does.
      console.error('[itoSessionManager] Failed to start session:', error)
      this.state = 'idle'
      if (audioRecordingStarted) {
        // The throw landed after the mic was already capturing (e.g.
        // itoStreamController.setMode or the notifier threw) — resetting
        // `state` alone would leave the recorder running while the state
        // machine reports idle. Mirror cancelSession's cleanup.
        itoStreamController.cancelTranscription()
        await voiceInputService.stopAudioRecording()
      }
      recordingStateNotifier.notifyRecordingStopped()
      return null
    }
  }

  private async prepareGrammarContext() {
    this.grammarRulesService = new GrammarRulesService('')
    const { grammarServiceEnabled } = getAdvancedSettings()
    if (grammarServiceEnabled) {
      const cursorContext = await timingCollector.timeAsync(
        TimingEventName.GRAMMAR_SERVICE,
        async () => await contextGrabber.getCursorContextForGrammar(),
      )
      this.grammarRulesService = new GrammarRulesService(cursorContext)
    }
  }

  /** `modeId` absent = le mode actif, comme pour `startSession`. */
  public async setMode(modeId?: string) {
    if (this.state !== 'starting' && this.state !== 'recording') {
      console.log(`[itoSessionManager] Ignoring setMode while ${this.state}`)
      return
    }
    try {
      // Pas `resolveMode(modeId)` seul : sans id, il replie sur le PREMIER
      // mode, pas sur le mode actif. Basculer sur le raccourci par défaut en
      // cours de dictée aurait donc changé de mode sans prévenir.
      const mode = modeId
        ? await resolveMode(modeId)
        : await resolveActiveMode()
      this.currentMode = mode
      itoStreamController.setMode(mode)
      recordingStateNotifier.notifyRecordingStarted(mode)
    } catch (error) {
      // lib/media/keyboard.ts fires this as `void itoSessionManager.setMode(...)`:
      // an uncaught throw here would be an unhandled rejection, not just a
      // failure to switch modes mid-recording.
      console.error('[itoSessionManager] Failed to switch mode:', error)
    }
  }

  public async cancelSession() {
    // Valid from any state: cancel is a force-reset to idle and doubles as a
    // recovery escape hatch when something upstream got out of sync.
    if (this.startPromise) {
      await this.startPromise.catch(() => {})
    }
    this.state = 'idle'

    timingCollector.clearInteraction()
    itoStreamController.cancelTranscription()
    interactionManager.clearCurrentInteraction()

    await voiceInputService.stopAudioRecording()
    recordingStateNotifier.notifyRecordingStopped()
    this.grammarRulesService = new GrammarRulesService('')
  }

  public async completeSession() {
    // A fast press/release can fire completion while the session is still
    // starting: wait for the start to settle, then decide.
    if (this.startPromise) {
      await this.startPromise.catch(() => {})
    }

    if (this.state !== 'recording') {
      console.log(
        `[itoSessionManager] Ignoring completeSession while ${this.state}`,
      )
      return
    }
    this.state = 'processing'
    this.stoppedAt = performance.now()

    try {
      timingCollector.endTiming(TimingEventName.INTERACTION_ACTIVE)
      const stop = await voiceInputService.stopAudioRecording()
      this.drainTruncated = stop?.drainTruncated === true

      const audioDurationMs = itoStreamController.getAudioDurationMs()
      if (audioDurationMs < this.MINIMUM_AUDIO_DURATION_MS) {
        console.log(
          `[itoSessionManager] Audio too short (${audioDurationMs}ms < ${this.MINIMUM_AUDIO_DURATION_MS}ms), cancelling`,
        )
        itoStreamController.cancelTranscription()
        recordingStateNotifier.notifyRecordingStopped()
        return
      }

      itoStreamController.endInteraction()
      recordingStateNotifier.notifyRecordingStopped()
      recordingStateNotifier.notifyProcessingStarted()
      if (this.soundsEnabled()) prepareInteractionCompletionSound()

      // Runs in parallel with the transcription network call; it waits for
      // the keyboard to be fully released before simulating anything.
      const grammarContextReady = this.prepareGrammarContext().catch(error => {
        log.error('[itoSessionManager] Failed to fetch grammar context:', error)
      })

      try {
        const result = await itoStreamController.processLocalTranscription()
        await grammarContextReady
        await this.handleTranscriptionResponse(result)
      } catch (error) {
        await this.handleTranscriptionError(error)
      } finally {
        recordingStateNotifier.notifyProcessingStopped()
      }
    } finally {
      // cancelSession may already have reset the state while we were
      // processing; only leave 'processing' if we still own it.
      if (this.state === 'processing') {
        this.state = 'idle'
      }
    }
  }

  private async handleTranscriptionResponse(result: LocalTranscriptionResult) {
    const { transcript, sampleRate, durationMs } = result

    if (this.state !== 'processing') {
      console.log(
        '[itoSessionManager] Session cancelled during processing, discarding transcript',
      )
      return
    }

    if (transcript) {
      const mode = this.currentMode
      let textToInsert = transcript
      const { grammarServiceEnabled } = getAdvancedSettings()
      if (grammarServiceEnabled) {
        if (mode?.autocapitalize !== false) {
          textToInsert = this.grammarRulesService.setCaseFirstWord(textToInsert)
        }
        textToInsert =
          this.grammarRulesService.addLeadingSpaceIfNeeded(textToInsert)
      }

      // Le son accompagne le texte : il part à l'instant du collage, signalé
      // par le programme qui colle. Avant, il partait quand le texte était
      // prêt, et le collage tombait de 60 ms à plus d'une seconde plus tard.
      const playSound = () => {
        if (this.soundsEnabled()) playInteractionCompletionSound()
      }

      // Auto-paste off : le presse-papier plutôt que le curseur, avec une
      // notification — aucune fenêtre supplémentaire (décision D13).
      const pasteStartedAt = performance.now()
      if (mode?.autoPaste !== false) {
        await this.textInserter.insertText(textToInsert, playSound)
      } else {
        clipboard.writeText(textToInsert)
        playSound()
        showNotification(
          'Ito — copié',
          'Le résultat est dans le presse-papier.',
        )
      }
      rememberInsertedText(textToInsert)
      const pasteMs = Math.round(performance.now() - pasteStartedAt)
      const totalMs = Math.round(performance.now() - this.stoppedAt)

      await interactionManager.createInteraction(
        transcript,
        Buffer.alloc(0),
        sampleRate,
        undefined,
        undefined,
        durationMs,
        {
          engine: result.asrEngine,
          fallback: result.asrFallback,
          modeId: result.modeId,
          modeName: result.modeName,
          rawTranscript: result.rawTranscript,
          speakers: result.speakerSegments,
          latency: { ...result.latency, pasteMs, totalMs },
          drainTruncated: this.drainTruncated,
        },
      )
      console.log(
        '[itoSessionManager] Interaction stored (audio omitted) duration:',
        durationMs,
      )
    } else {
      log.warn('[itoSessionManager] No transcript returned from Groq')
    }

    timingCollector.finalizeInteraction()
    interactionManager.clearCurrentInteraction()
    itoStreamController.clearInteractionAudio()
  }

  private async handleTranscriptionError(error: any) {
    const message =
      error instanceof LocalTranscriptionError
        ? error.message
        : error?.message || 'Unknown transcription error'

    log.error('[itoSessionManager] Transcription failed:', message)

    // Silence and sub-100ms clips are not worth a history row — the user
    // simply tapped the shortcut. Everything else is a real failure the user
    // must be able to see, with the audio still queued for a retry.
    // Never let bookkeeping throw here: this is the last chance to leave a
    // trace of the dictation.
    if (!UNRECOVERABLE_CODES.has(error?.code)) {
      try {
        await interactionManager.createFailedInteraction({
          errorMessage: message,
          errorCode: error?.code,
          sampleRate: itoStreamController.getCurrentSampleRate(),
          audioDurationMs: error?.audioDurationMs,
          pendingPath: error?.pendingDictationPath,
        })
      } catch (bookkeepingError) {
        log.error(
          '[itoSessionManager] Could not record the failed dictation:',
          bookkeepingError,
        )
      }
    }

    timingCollector.clearInteraction()
    interactionManager.clearCurrentInteraction()
  }

  private soundsEnabled(): boolean {
    return store.get(STORE_KEYS.SETTINGS)?.interactionSounds === true
  }
}

export const itoSessionManager = new ItoSessionManager()
