import { describe, test, expect } from 'bun:test'
import {
  chooseTranscriptionPath,
  FILE_PATH_THRESHOLD_MS,
} from './transcriptionRouter'

const input = (overrides: Record<string, unknown> = {}) => ({
  voiceModelProvider: 'groq' as const,
  durationMs: 30_000,
  wavBytes: 1_000_000,
  identifySpeakers: false,
  hasOpenRouterKey: true,
  hasDeepgramKey: true,
  hasOpenAIKey: true,
  hasGoogleKey: true,
  ...overrides,
})

describe('chooseTranscriptionPath', () => {
  test('a short dictation on a Groq model goes to Groq', () => {
    expect(chooseTranscriptionPath(input())).toEqual({ path: 'groq' })
  })

  test('a short dictation on an OpenRouter model goes to OpenRouter', () => {
    expect(
      chooseTranscriptionPath(input({ voiceModelProvider: 'openrouter' })),
    ).toEqual({ path: 'openrouter' })
  })

  test('a local TinyASR model routes locally when downloaded, regardless of length', () => {
    expect(
      chooseTranscriptionPath(
        input({
          voiceModelProvider: 'local',
          hasLocalModel: true,
          durationMs: 3_600_000,
          wavBytes: 115_000_000,
        }),
      ),
    ).toEqual({ path: 'local' })
  })

  test('a local TinyASR model falls back to Groq when its pack is missing', () => {
    expect(
      chooseTranscriptionPath(
        input({ voiceModelProvider: 'local', hasLocalModel: false }),
      ),
    ).toEqual({ path: 'groq' })
  })

  test('a short dictation follows its model provider — one path each', () => {
    for (const provider of ['openai', 'google'] as const) {
      expect(
        chooseTranscriptionPath(input({ voiceModelProvider: provider })),
      ).toEqual({ path: provider })
    }
  })

  test('a deprecated deepgram model redirects to Gemini first', () => {
    expect(
      chooseTranscriptionPath(input({ voiceModelProvider: 'deepgram' })),
    ).toEqual({ path: 'google' })
    expect(
      chooseTranscriptionPath(
        input({ voiceModelProvider: 'deepgram', hasGoogleKey: false }),
      ),
    ).toEqual({ path: 'openrouter' })
  })

  test('a new-provider model without its key falls back to Groq', () => {
    expect(
      chooseTranscriptionPath(
        input({ voiceModelProvider: 'openai', hasOpenAIKey: false }),
      ),
    ).toEqual({ path: 'groq' })
    expect(
      chooseTranscriptionPath(
        input({ voiceModelProvider: 'google', hasGoogleKey: false }),
      ),
    ).toEqual({ path: 'groq' })
  })

  test('past the threshold, Gemini (Google) wins whatever the model provider', () => {
    for (const provider of [
      'groq',
      'openrouter',
      'openai',
      'google',
    ] as const) {
      expect(
        chooseTranscriptionPath(
          input({
            voiceModelProvider: provider,
            durationMs: FILE_PATH_THRESHOLD_MS,
          }),
        ),
      ).toEqual({ path: 'google' })
    }
  })

  test('the threshold is well under the Groq byte ceiling — no recording should ever hit it', () => {
    // 8 min at 16 kHz mono 16-bit ≈ 15 MB, against a 25 MB ceiling.
    expect(FILE_PATH_THRESHOLD_MS).toBeLessThan(13 * 60 * 1000)
  })

  test('a long recording without Gemini keys still tries Groq as long as it fits', () => {
    expect(
      chooseTranscriptionPath(
        input({
          durationMs: 600_000,
          wavBytes: 19_000_000,
          hasGoogleKey: false,
          hasOpenRouterKey: false,
        }),
      ),
    ).toEqual({ path: 'groq' })
  })

  test('a long recording with neither a Gemini key nor room in Groq is refused by name', () => {
    const result = chooseTranscriptionPath(
      input({
        durationMs: 3_600_000,
        wavBytes: 115_000_000,
        hasGoogleKey: false,
        hasOpenRouterKey: false,
      }),
    )

    expect(result.path).toBeNull()
    expect((result as any).reason).toContain('Gemini')
  })

  test('an OpenRouter model without its key falls back to Groq', () => {
    expect(
      chooseTranscriptionPath(
        input({ voiceModelProvider: 'openrouter', hasOpenRouterKey: false }),
      ),
    ).toEqual({ path: 'groq' })
  })

  test('an OpenRouter recording too big for base64 goes to Google Gemini', () => {
    expect(
      chooseTranscriptionPath(
        input({
          voiceModelProvider: 'openrouter',
          durationMs: 300_000,
          wavBytes: 10_000_000,
        }),
      ),
    ).toEqual({ path: 'google' })
  })

  test('the byte ceiling follows the provider, not the strictest of them', () => {
    expect(
      chooseTranscriptionPath(
        input({
          voiceModelProvider: 'groq',
          durationMs: 300_000,
          wavBytes: 10_000_000,
        }),
      ),
    ).toEqual({ path: 'groq' })
  })

  test('a mode that identifies speakers always prioritizes Gemini (Google then OpenRouter)', () => {
    expect(
      chooseTranscriptionPath(
        input({
          durationMs: 120_000,
          wavBytes: 3_800_000,
          identifySpeakers: true,
        }),
      ),
    ).toEqual({ path: 'google' })
    expect(
      chooseTranscriptionPath(
        input({
          durationMs: 120_000,
          wavBytes: 3_800_000,
          identifySpeakers: true,
          hasGoogleKey: false,
        }),
      ),
    ).toEqual({ path: 'openrouter' })
  })

  test('speaker identification without Gemini keys degrades to Groq instead of failing', () => {
    expect(
      chooseTranscriptionPath(
        input({
          durationMs: 120_000,
          wavBytes: 3_800_000,
          identifySpeakers: true,
          hasGoogleKey: false,
          hasOpenRouterKey: false,
        }),
      ),
    ).toEqual({ path: 'groq' })
  })
})
