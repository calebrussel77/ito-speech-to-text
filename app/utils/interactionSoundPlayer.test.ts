import { beforeEach, describe, expect, mock, test } from 'bun:test'
import type { InteractionSoundPlayPayload } from '@/lib/types/ipc'

const SAMPLE_RATE = 1000
/** 112 ms de silence, puis le son : la forme d'un mp3 courant. */
const samples = new Float32Array(300).fill(0.5, 112)
const buffer = (...channels: Float32Array[]) =>
  ({
    numberOfChannels: channels.length,
    sampleRate: SAMPLE_RATE,
    getChannelData: (i: number) => channels[i],
  }) as unknown as AudioBuffer

const start = mock()
const decodeAudioData = mock(async () => buffer(samples))
const resume = mock()
class FakeAudioContext {
  state = 'suspended'
  destination = {}
  decodeAudioData = decodeAudioData
  resume = async () => {
    resume()
    this.state = 'running'
  }
  suspend = async () => {
    this.state = 'suspended'
  }
  createBufferSource = () => ({ connect: () => {}, stop: () => {}, start })
}
Object.assign(globalThis, { AudioContext: FakeAudioContext })
const {
  findAudibleStart,
  playInteractionSoundPayload,
  prepareInteractionSound,
} = await import('./interactionSoundPlayer')

const payload: InteractionSoundPlayPayload = {
  audioData: new Uint8Array([1, 2, 3]),
  mimeType: 'audio/mpeg',
  fileName: 'custom.mp3',
  theme: 'custom',
}

describe('interaction sound', () => {
  beforeEach(() => {
    start.mockClear()
    resume.mockClear()
  })

  test('a prepared sound has nothing left to decode or wake when it plays', async () => {
    await prepareInteractionSound(payload)
    expect(decodeAudioData).toHaveBeenCalledTimes(1)
    expect(resume).toHaveBeenCalledTimes(1)

    await playInteractionSoundPayload(payload)
    expect(decodeAudioData).toHaveBeenCalledTimes(1)
    expect(resume).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledTimes(1)
  })

  test('playback skips the silence at the head of the file', async () => {
    await playInteractionSoundPayload(payload)
    const [when, offset] = start.mock.calls[0]
    expect(when).toBe(0)
    expect(offset).toBeCloseTo(0.11, 5)
  })
})

describe('findAudibleStart', () => {
  test('keeps the earliest channel, and the whole of a sound without silence', () => {
    const late = new Float32Array(300).fill(0.5, 200)
    expect(findAudibleStart(buffer(late, samples))).toBeCloseTo(0.11, 5)
    expect(findAudibleStart(buffer(new Float32Array(10).fill(0.5)))).toBe(0)
  })

  test('leaves a silent file alone', () => {
    expect(findAudibleStart(buffer(new Float32Array(10)))).toBe(0)
  })
})
