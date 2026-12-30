import { describe, test, expect, mock, beforeEach } from 'bun:test'

type Segment = {
  speaker: number
  label: string
  startMs: number
  endMs: number
  text: string
}

const mockGoogle = mock(async () => ({
  text: 'gemini transcript',
  segments: [] as Segment[],
}))
mock.module('./GoogleTranscriptionService', () => ({
  googleTranscriptionService: { transcribeAudio: mockGoogle },
}))

const mockOpenAI = mock(async () => ({
  text: 'openai transcript',
  segments: [] as Segment[],
}))
mock.module('./OpenAITranscriptionService', () => ({
  openaiTranscriptionService: { transcribeAudio: mockOpenAI },
}))

const mockOpenRouterAudio = mock(async () => ({
  text: 'openrouter transcript',
  segments: [] as Segment[],
}))
mock.module('./OpenRouterAudioService', () => ({
  openRouterAudioService: { transcribeAudio: mockOpenRouterAudio },
}))

let localPackAvailable = false
const mockTranscribeLocal = mock(async () => ({
  text: 'tinyasr transcript',
  durationMs: 1200,
  finishMs: 100,
}))
mock.module('./TinyAsrService', () => ({
  transcribeFileWithTinyAsr: mockTranscribeLocal,
}))
mock.module('./tinyAsrModelManager', () => ({
  hasAnyTinyAsrPack: () => localPackAvailable,
  resolveTinyAsrPaths: () =>
    localPackAvailable
      ? {
          packId: 'fr-de',
          lang: 'fr',
          modelPath: 'fr-de.tzf',
          vadPath: 'silero_vad.onnx',
          paraPath: 'tinypar.tpar',
        }
      : null,
}))

const mockCreateRecovered = mock(async () => 'interaction-1')
mock.module('../interactions/InteractionManager', () => ({
  interactionManager: { createRecoveredInteraction: mockCreateRecovered },
}))

const mockResolveActiveMode = mock(async () => ({
  id: 'meeting',
  name: 'Meeting',
  language: 'fr',
  identifySpeakers: false,
  useLlm: true,
  instructions: '## Role\nSummarise the meeting',
}))
mock.module('../modes/activeMode', () => ({
  resolveMode: mock(async (modeId: string) => ({ id: modeId })),
  resolveActiveMode: mockResolveActiveMode,
}))

const mockGetVocabulary = mock(async () => ({
  vocabularyWords: ['Nfluenzo'],
  dictionaryEntries: ['Nfluenzo'],
}))
mock.module('../context/ContextGrabber', () => ({
  contextGrabber: { getVocabulary: mockGetVocabulary },
}))

const mockPolishDialogue = mock(async (segments: Segment[]) =>
  segments.map(s => ({ ...s, text: `polished ${s.text}` })),
)
const mockPolishPlainText = mock(async (text: string) => `polished ${text}`)
const mockInferSpeakers = mock(async (text: string) => ({
  isConversation: false,
  segments: [] as Segment[],
  text,
}))
mock.module('./dialoguePolish', () => ({
  polishDialogue: mockPolishDialogue,
  polishPlainText: mockPolishPlainText,
  inferSpeakersFromText: mockInferSpeakers,
}))

mock.module('../audio/transcodeForUpload', () => ({
  prepareUploadAudio: mock(async (filePath: string, original: Buffer) => ({
    bytes: original,
    contentType: filePath.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg',
    fileName: filePath.split('/').pop()!,
    transcoded: false,
  })),
}))

const mockAdjust = mock(async (text: string) => `rewritten: ${text}`)
mock.module('./TranscriptAdjuster', () => ({
  transcriptAdjuster: { adjust: mockAdjust },
}))

const fileBytes = Buffer.from('RIFF....WAVEfmt ')
mock.module('fs', () => ({
  default: {
    readFileSync: () => fileBytes,
    existsSync: () => true,
    statSync: () => ({ size: fileBytes.length }),
  },
  readFileSync: () => fileBytes,
  existsSync: () => true,
  statSync: () => ({ size: fileBytes.length }),
}))

let deepgramApiKey = 'dg-test'
let googleApiKey = ''
let openaiApiKey = ''
let openRouterApiKey = ''
let fileTranscriptionModelKey = ''
mock.module('../store', () => ({
  getAdvancedSettings: () => ({
    deepgramApiKey,
    googleApiKey,
    openaiApiKey,
    openRouterApiKey,
    fileTranscriptionModelKey,
  }),
  getCurrentUserId: () => 'self-hosted',
  default: { get: () => undefined, set: () => {} },
  store: { get: () => undefined, set: () => {} },
}))

const { transcribeExistingFile } = await import('./fileTranscription')

describe('transcribeExistingFile (Gemini-first, TinyASR local, no Deepgram)', () => {
  beforeEach(() => {
    deepgramApiKey = 'dg-test'
    openRouterApiKey = 'or-test'
    googleApiKey = ''
    openaiApiKey = ''
    fileTranscriptionModelKey = ''
    localPackAvailable = false
    mockOpenRouterAudio.mockClear()
    mockGoogle.mockClear()
    mockOpenAI.mockClear()
    mockTranscribeLocal.mockClear()
    mockCreateRecovered.mockClear()
    mockAdjust.mockClear()
    mockPolishPlainText.mockClear()
    mockPolishDialogue.mockClear()
    mockInferSpeakers.mockClear()
  })

  test('defaults to Gemini via OpenRouter even when a Deepgram key exists', async () => {
    const result = await transcribeExistingFile('C:/meeting.wav')

    expect(result.ok).toBe(true)
    expect(mockOpenRouterAudio).toHaveBeenCalledTimes(1)
    expect((mockOpenRouterAudio.mock.calls[0] as any[])[1].model).toBe(
      'google/gemini-3.7-flash',
    )
    expect(result.engine).toBe('openrouter/google/gemini-3.7-flash')
    expect(mockAdjust).not.toHaveBeenCalled()
  })

  test('falls back to Google Gemini when OpenRouter key is absent', async () => {
    openRouterApiKey = ''
    googleApiKey = 'AIza-test'

    const result = await transcribeExistingFile('C:/meeting.wav')

    expect(result.ok).toBe(true)
    expect(mockGoogle).toHaveBeenCalledTimes(1)
    expect((mockGoogle.mock.calls[0] as any[])[1].diarize).toBe(true)
    expect(result.engine).toBe('google/gemini-3.7-flash')
  })

  test('uses local TinyASR when no Gemini keys exist and a pack is installed', async () => {
    openRouterApiKey = ''
    googleApiKey = ''
    localPackAvailable = true

    const result = await transcribeExistingFile('C:/memo.wav', {
      history: false,
    })

    expect(result.ok).toBe(true)
    expect(mockTranscribeLocal).toHaveBeenCalledTimes(1)
    expect(result.engine).toBe('tinyasr/batch')
    expect(result.text).toBe('polished tinyasr transcript')
  })

  test('falls back to OpenAI gpt-transcribe when neither Gemini nor TinyASR is ready', async () => {
    openRouterApiKey = ''
    googleApiKey = ''
    openaiApiKey = 'sk-test'
    localPackAvailable = false

    const result = await transcribeExistingFile('C:/memo.wav')

    expect(result.ok).toBe(true)
    expect(mockOpenAI).toHaveBeenCalledTimes(1)
    expect((mockOpenAI.mock.calls[0] as any[])[1].model).toBe('gpt-transcribe')
    expect((mockOpenAI.mock.calls[0] as any[])[1].diarize).toBe(false)
    expect(result.engine).toBe('gpt-transcribe')
  })

  test('redirects deprecated Deepgram selection to Gemini priority', async () => {
    fileTranscriptionModelKey = 'nova-3'
    const result = await transcribeExistingFile('C:/meeting.wav')

    expect(result.ok).toBe(true)
    expect(mockOpenRouterAudio).toHaveBeenCalledTimes(1)
  })

  test('refuses an explicit Gemini model without a Google key', async () => {
    fileTranscriptionModelKey = 'gemini-3-7-flash-audio'
    googleApiKey = ''

    const result = await transcribeExistingFile('C:/meeting.m4a')

    expect(result.ok).toBe(false)
    expect(result.error).toContain('Google API key')
    expect(mockGoogle).not.toHaveBeenCalled()
  })

  test('refuses explicitly when no Gemini, OpenAI, or TinyASR pack is available', async () => {
    openRouterApiKey = ''
    googleApiKey = ''
    openaiApiKey = ''
    localPackAvailable = false

    const result = await transcribeExistingFile('C:/meeting.wav')
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Gemini')
  })

  test('reports failure when the history write silently fails', async () => {
    mockCreateRecovered.mockResolvedValueOnce(undefined as any)

    const result = await transcribeExistingFile('C:/meeting.wav')

    expect(result.ok).toBe(false)
    expect(result.interactionId).toBeUndefined()
    expect(result.error).toBeTruthy()
  })
})
