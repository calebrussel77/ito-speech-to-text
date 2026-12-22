import { describe, expect, mock, test } from 'bun:test'

let created = 0
const suspend = mock(async () => {})
class FakeAudioContext {
  state = 'suspended'
  constructor() {
    created++
  }
  resume = async () => {
    this.state = 'running'
  }
  suspend = suspend
}
Object.assign(globalThis, { AudioContext: FakeAudioContext })
const { prepareInteractionSound } = await import('./interactionSoundPlayer')

describe('prepareInteractionSound', () => {
  test('opens no audio output while sounds are off, and one when they are on', () => {
    prepareInteractionSound(false)
    expect(created).toBe(0)
    prepareInteractionSound(true)
    prepareInteractionSound(true)
    expect(created).toBe(1)
  })
})
