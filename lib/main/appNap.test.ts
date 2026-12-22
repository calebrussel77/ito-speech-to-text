import { beforeEach, describe, expect, mock, test } from 'bun:test'

const start = mock(() => 7)
const stop = mock((_id: number) => {})
mock.module('electron', () => ({ powerSaveBlocker: { start, stop } }))

const { isWorking, keepAwake } = await import('./appNap')

describe('keepAwake', () => {
  beforeEach(() => {
    start.mockClear()
    stop.mockClear()
  })

  test('holds the machine awake until the last task is over', () => {
    keepAwake('recording', true)
    keepAwake('import', true)
    expect(start).toHaveBeenCalledTimes(1)
    keepAwake('recording', false)
    expect(isWorking()).toBe(true)
    expect(stop).not.toHaveBeenCalled()
    keepAwake('import', false)
    expect(isWorking()).toBe(false)
    if (process.platform !== 'darwin') expect(stop).toHaveBeenCalledWith(7)
  })
})
