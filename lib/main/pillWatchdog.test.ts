import { beforeEach, describe, expect, mock, test } from 'bun:test'

const appHandlers: Record<string, (...args: any[]) => void> = {}
const recreatePillWindow = mock(() => {})
const pillWebContents = { isCrashed: () => false }
const pill = { webContents: pillWebContents, isDestroyed: () => false }

mock.module('electron', () => ({
  app: {
    on: (event: string, handler: (...args: any[]) => void) => {
      appHandlers[event] = handler
    },
  },
  powerMonitor: { on: () => {} },
  screen: { on: () => {} },
}))

mock.module('./app', () => ({
  getPillWindow: () => pill,
  isPillBusy: () => false,
  recreatePillWindow,
}))

const { createRecoveryGate, startPillWatchdog } = await import('./pillWatchdog')

describe('createRecoveryGate', () => {
  test('lets the first recovery through, then holds the next ones', () => {
    let now = 0
    const gate = createRecoveryGate(10_000, () => now)

    expect(gate()).toBe(true)
    now = 9_999
    expect(gate()).toBe(false)
    now = 10_000
    expect(gate()).toBe(true)
  })
})

describe('startPillWatchdog', () => {
  beforeEach(() => recreatePillWindow.mockClear())

  test('rebuilds the pill when its renderer dies, not for other windows', () => {
    startPillWatchdog()
    const gone = { reason: 'crashed', exitCode: 1 }

    appHandlers['render-process-gone']({}, { other: true }, gone)
    expect(recreatePillWindow).not.toHaveBeenCalled()

    appHandlers['render-process-gone']({}, pillWebContents, gone)
    expect(recreatePillWindow).toHaveBeenCalledTimes(1)
  })

  test('ignores non-GPU child processes', () => {
    appHandlers['child-process-gone']({}, { type: 'Utility', reason: 'x' })
    expect(recreatePillWindow).not.toHaveBeenCalled()
  })
})
