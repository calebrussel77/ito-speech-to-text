import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'events'

type Done = (error: Error | null, stdout: string, stderr: string) => void
let stdout = new EventEmitter()
let finish: Done = () => {}

mock.module('child_process', () => ({
  execFile: (_path: string, _args: string[], _options: object, done: Done) => {
    finish = done
    return { stdout }
  },
}))
mock.module('./native-interface', () => ({
  getNativeBinaryPath: () => 'text-writer.exe',
}))
mock.module('../main/store', () => ({ default: { get: () => ({}) } }))

const { setFocusedText } = await import('./text-writer')

describe('setFocusedText', () => {
  beforeEach(() => {
    stdout = new EventEmitter()
  })

  test('reports the paste when the writer announces it, once', async () => {
    const onPaste = mock()
    const done = setFocusedText('bonjour', onPaste)
    expect(onPaste).not.toHaveBeenCalled()

    stdout.emit('data', 'pasting\n')
    expect(onPaste).toHaveBeenCalledTimes(1)

    finish(null, 'pasting\n', '')
    expect(await done).toBe(true)
    expect(onPaste).toHaveBeenCalledTimes(1)
  })

  test('falls back to the end of a writer that announces nothing', async () => {
    const onPaste = mock()
    const done = setFocusedText('bonjour', onPaste)
    finish(null, '', '')
    expect(await done).toBe(true)
    expect(onPaste).toHaveBeenCalledTimes(1)
  })
})
