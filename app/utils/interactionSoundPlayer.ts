import type { InteractionSoundPlayPayload } from '@/lib/types/ipc'

/**
 * Lecture du son de fin de dictée, au moment où le texte est collé.
 *
 * Tout ce qui prend du temps est fait d'avance, pendant la transcription : le
 * fichier est décodé une fois en mémoire et la sortie audio réveillée. Il ne
 * reste au moment du collage qu'un `start()` de Web Audio.
 */
type Sound = { buffer: AudioBuffer; startAt: number }

let context: AudioContext | null = null
const decoded = new Map<string, Promise<Sound>>()
let activeSource: AudioBufferSourceNode | null = null

/**
 * Un contexte qui tourne garde un flux audio ouvert en permanence, son ou pas :
 * Windows le compte comme une lecture en cours. Il s'endort donc entre deux
 * dictées. Le délai long n'est qu'un filet, si la fin du traitement se perd.
 */
const SLEEP_AFTER_USE_MS = 2_000
const SLEEP_AFTER_PREPARE_MS = 10 * 60_000
let sleepTimer: ReturnType<typeof setTimeout> | null = null

const sleepIn = (delayMs: number) => {
  if (sleepTimer) clearTimeout(sleepTimer)
  sleepTimer = setTimeout(() => {
    sleepTimer = null
    if (!activeSource) void context?.suspend()
  }, delayMs)
}

const getContext = () => {
  if (!context) context = new AudioContext()
  return context
}

const AUDIBLE_RATIO = 0.01
const LEAD_IN_SECONDS = 0.002

/**
 * L'instant où le son devient audible. Beaucoup de fichiers commencent par un
 * silence (112 ms pour certains mp3) qui ferait entendre le son après le texte.
 */
export const findAudibleStart = (buffer: AudioBuffer): number => {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) =>
    buffer.getChannelData(i),
  )
  let peak = 0
  for (const samples of channels) {
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  }
  if (peak === 0) return 0

  const isAudible = (sample: number) => Math.abs(sample) >= peak * AUDIBLE_RATIO
  const first = Math.min(
    ...channels
      .map(samples => samples.findIndex(isAudible))
      .filter(index => index >= 0),
  )
  return Math.max(0, first / buffer.sampleRate - LEAD_IN_SECONDS)
}

const keyOf = (payload: InteractionSoundPlayPayload) =>
  `${payload.theme}:${payload.fileName}:${payload.audioData.byteLength}`

const load = (payload: InteractionSoundPlayPayload) => {
  const key = keyOf(payload)
  let sound = decoded.get(key)
  if (!sound) {
    // Copie : decodeAudioData détache le tampon qu'on lui donne.
    const bytes = new Uint8Array(payload.audioData).slice().buffer
    sound = getContext()
      .decodeAudioData(bytes)
      .then(buffer => ({ buffer, startAt: findAudibleStart(buffer) }))
    sound.catch(() => decoded.delete(key))
    decoded.set(key, sound)
  }
  return sound
}

/** Décode le son et réveille la sortie audio, pour qu'il parte sans délai. */
export const prepareInteractionSound = async (
  payload: InteractionSoundPlayPayload,
) => {
  sleepIn(SLEEP_AFTER_PREPARE_MS)
  try {
    await Promise.all([load(payload), getContext().resume()])
  } catch (error) {
    console.error('[interactionSoundPlayer] Failed to prepare sound:', error)
  }
}

/** Le traitement est fini, son joué ou non : la sortie peut se rendormir. */
export const releaseInteractionSound = () => {
  if (context) sleepIn(SLEEP_AFTER_USE_MS)
}

export const playInteractionSoundPayload = async (
  payload: InteractionSoundPlayPayload,
) => {
  try {
    const ctx = getContext()
    const [sound] = await Promise.all([
      load(payload),
      ctx.state === 'suspended' ? ctx.resume() : Promise.resolve(),
    ])

    if (activeSource) {
      try {
        activeSource.stop()
      } catch {
        // déjà terminé
      }
    }
    const source = ctx.createBufferSource()
    source.buffer = sound.buffer
    source.connect(ctx.destination)
    source.onended = () => {
      if (activeSource !== source) return
      activeSource = null
      sleepIn(SLEEP_AFTER_USE_MS)
    }
    activeSource = source
    source.start(0, sound.startAt)
    if (sleepTimer) clearTimeout(sleepTimer)
  } catch (error) {
    console.error(
      '[interactionSoundPlayer] Failed to play interaction sound:',
      error,
    )
  }
}
