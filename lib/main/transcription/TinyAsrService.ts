import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import readline from 'node:readline'
import { getNativeBinaryPath } from '../../media/native-interface'
import type { TinyAsrResolvedPaths } from './tinyAsrModelManager'

const MSG_TYPE_JSON = 1
const MSG_TYPE_AUDIO = 2
/** Unloads the native worker after 5 min of inactivity so RAM returns to 0 MB. */
export const TINYASR_IDLE_UNLOAD_MS = 5 * 60 * 1000
/** Cap IPC updates sent to the Pill (~12 Hz) to keep rendering smooth. */
export const TINYASR_PARTIAL_THROTTLE_MS = 80
const LOAD_TIMEOUT_MS = 30_000
const FINISH_TIMEOUT_MS = 60_000

export interface StreamingTranscriptEvent {
  committed: string
  partial: string
  isStreaming: boolean
}

export interface TinyAsrFinalResult {
  text: string
  finishMs: number
  durationMs: number
}

interface WorkerOutEvent {
  type: 'ready' | 'partial' | 'commit' | 'final' | 'lang' | 'error'
  langs?: string[]
  load_ms?: number
  open?: string
  tail?: string
  text?: string
  finish_ms?: number
  duration_ms?: number
  code?: string
  prob?: number
  message?: string
}

export function encodeWorkerFrame(type: number, payload: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(5 + payload.length)
  frame.writeUInt8(type, 0)
  frame.writeUInt32LE(payload.length, 1)
  payload.copy(frame, 5)
  return frame
}

export function combinePartialText(open: string, tail: string): string {
  const a = open.trim()
  const b = tail.trim()
  if (!a) return b
  if (!b) return a
  return `${a} ${b}`
}

export class TinyAsrService extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null
  private rl: readline.Interface | null = null
  private loadedModelPath: string | null = null
  private loadingModelPath: string | null = null
  private loadPromise: Promise<void> | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private pendingReady: {
    resolve: () => void
    reject: (err: Error) => void
    timer: NodeJS.Timeout
  } | null = null
  private pendingFinal: {
    resolve: (res: TinyAsrFinalResult) => void
    reject: (err: Error) => void
    timer: NodeJS.Timeout
  } | null = null

  private active = false
  private committedText = ''
  private partialText = ''
  private lastEmitAt = 0
  private lastEmittedKey = ''
  private throttleTimer: NodeJS.Timeout | null = null

  private sendFrame(type: number, payload: Buffer): void {
    const proc = this.proc
    if (!proc || !proc.stdin.writable) {
      throw new Error('tinyasr-worker is not running')
    }
    proc.stdin.write(encodeWorkerFrame(type, payload))
  }

  private sendCommand(cmd: Record<string, unknown>): void {
    this.sendFrame(MSG_TYPE_JSON, Buffer.from(JSON.stringify(cmd), 'utf8'))
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdleUnload(): void {
    this.clearIdleTimer()
    this.idleTimer = setTimeout(() => {
      if (!this.active) {
        console.log('[TinyAsrService] Idle timeout reached, unloading worker')
        this.shutdown()
      }
    }, TINYASR_IDLE_UNLOAD_MS)
    this.idleTimer.unref?.()
  }

  private ensureSpawned(): void {
    if (this.proc) return
    const binaryPath = getNativeBinaryPath('tinyasr-worker')
    if (!binaryPath) {
      throw new Error('Could not determine tinyasr-worker binary path')
    }

    const proc = spawn(binaryPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    console.log(
      `[TinyAsrService] Spawned worker at ${binaryPath} (pid=${proc.pid})`,
    )
    this.proc = proc
    this.loadedModelPath = null

    this.rl = readline.createInterface({ input: proc.stdout })
    this.rl.on('line', line => this.handleLine(line))

    proc.stderr.on('data', chunk => {
      const text = chunk.toString().trim()
      if (text) console.warn('[tinyasr-worker]', text)
    })

    proc.on('close', code => {
      this.handleExit(new Error(`tinyasr-worker exited with code ${code}`))
    })
    proc.on('error', err => {
      this.handleExit(err)
    })
  }

  private handleExit(error: Error): void {
    console.warn('[TinyAsrService] Worker exited:', error.message)
    this.rl?.close()
    this.rl = null
    this.proc = null
    this.loadedModelPath = null
    this.loadingModelPath = null
    this.loadPromise = null
    this.active = false
    this.clearThrottle()
    this.clearIdleTimer()

    if (this.pendingReady) {
      clearTimeout(this.pendingReady.timer)
      const p = this.pendingReady
      this.pendingReady = null
      p.reject(error)
    }
    if (this.pendingFinal) {
      clearTimeout(this.pendingFinal.timer)
      const p = this.pendingFinal
      this.pendingFinal = null
      p.reject(error)
    }
  }

  private handleLine(line: string): void {
    let ev: WorkerOutEvent
    try {
      ev = JSON.parse(line) as WorkerOutEvent
    } catch {
      return
    }

    switch (ev.type) {
      case 'ready': {
        console.log(
          `[TinyAsrService] Ready (load_ms=${ev.load_ms ?? 0}, langs=${(ev.langs ?? []).join(',')})`,
        )
        if (this.pendingReady) {
          clearTimeout(this.pendingReady.timer)
          const p = this.pendingReady
          this.pendingReady = null
          p.resolve()
        }
        break
      }
      case 'commit': {
        this.committedText = ev.text ?? ''
        this.partialText = ''
        this.emitUpdate(true)
        break
      }
      case 'partial': {
        this.partialText = combinePartialText(ev.open ?? '', ev.tail ?? '')
        this.emitUpdate(false)
        break
      }
      case 'final': {
        console.log(
          `[TinyAsrService] Final (finish_ms=${ev.finish_ms ?? 0}, duration_ms=${ev.duration_ms ?? 0}, chars=${(ev.text ?? '').length})`,
        )
        this.committedText = ev.text ?? ''
        this.partialText = ''
        this.active = false
        this.clearThrottle()
        this.scheduleIdleUnload()
        this.emit('update', {
          committed: this.committedText,
          partial: '',
          isStreaming: false,
        } satisfies StreamingTranscriptEvent)
        if (this.pendingFinal) {
          clearTimeout(this.pendingFinal.timer)
          const p = this.pendingFinal
          this.pendingFinal = null
          p.resolve({
            text: this.committedText,
            finishMs: ev.finish_ms ?? 0,
            durationMs: ev.duration_ms ?? 0,
          })
        }
        break
      }
      case 'error': {
        const err = new Error(ev.message || 'tinyasr-worker error')
        if (this.pendingReady) {
          clearTimeout(this.pendingReady.timer)
          const p = this.pendingReady
          this.pendingReady = null
          p.reject(err)
        } else if (this.pendingFinal) {
          clearTimeout(this.pendingFinal.timer)
          const p = this.pendingFinal
          this.pendingFinal = null
          p.reject(err)
        } else {
          console.warn('[TinyAsrService] worker error:', err.message)
        }
        break
      }
    }
  }

  private clearThrottle(): void {
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer)
      this.throttleTimer = null
    }
  }

  private emitUpdate(immediate: boolean): void {
    const key = `${this.committedText}\0${this.partialText}`
    if (key === this.lastEmittedKey) return

    const flush = () => {
      this.clearThrottle()
      this.lastEmitAt = Date.now()
      this.lastEmittedKey = `${this.committedText}\0${this.partialText}`
      this.emit('update', {
        committed: this.committedText,
        partial: this.partialText,
        isStreaming: this.active,
      } satisfies StreamingTranscriptEvent)
    }

    const elapsed = Date.now() - this.lastEmitAt
    if (immediate || elapsed >= TINYASR_PARTIAL_THROTTLE_MS) {
      flush()
    } else if (!this.throttleTimer) {
      this.throttleTimer = setTimeout(
        flush,
        TINYASR_PARTIAL_THROTTLE_MS - elapsed,
      )
      this.throttleTimer.unref?.()
    }
  }

  public async ensureLoaded(
    paths: TinyAsrResolvedPaths,
    threads = 2,
  ): Promise<void> {
    this.clearIdleTimer()
    this.ensureSpawned()
    const loadKey = `${paths.modelPath}|${paths.secondaryModelPath ?? ''}`
    if (this.loadedModelPath === loadKey) return

    // Single-flight: reuse any in-flight load for the same model set instead of
    // overwriting `pendingReady` and sending duplicate `load` commands.
    if (this.loadPromise && this.loadingModelPath === loadKey) {
      return this.loadPromise
    }
    if (this.loadPromise) {
      await this.loadPromise.catch(() => {})
      if (this.loadedModelPath === loadKey) return
    }

    this.loadingModelPath = loadKey
    const promise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingReady = null
        reject(new Error('tinyasr-worker load timed out'))
      }, LOAD_TIMEOUT_MS)
      this.pendingReady = { resolve, reject, timer }
      try {
        console.log(
          `[TinyAsrService] Loading model ${paths.packId}${paths.secondaryModelPath ? ' + bilingual secondary' : ''} (threads=${threads})`,
        )
        this.sendCommand({
          cmd: 'load',
          model_path: paths.modelPath,
          secondary_model_path: paths.secondaryModelPath,
          vad_path: paths.vadPath,
          para_path: paths.paraPath,
          lid_path: paths.lidPath,
          threads,
        })
      } catch (err) {
        clearTimeout(timer)
        this.pendingReady = null
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
    this.loadPromise = promise
    try {
      await promise
      this.loadedModelPath = loadKey
    } finally {
      if (this.loadPromise === promise) {
        this.loadPromise = null
        this.loadingModelPath = null
      }
    }
  }

  public async startStream(options: {
    paths: TinyAsrResolvedPaths
    hotwords?: string[]
    beam?: number
    threads?: number
    lowCpu?: boolean
  }): Promise<void> {
    await this.ensureLoaded(options.paths, options.threads ?? 2)
    if (this.active) {
      this.cancel()
    }
    this.committedText = ''
    this.partialText = ''
    this.lastEmittedKey = ''
    this.active = true
    console.log(
      `[TinyAsrService] start_stream (lang=${options.paths.lang}, beam=${options.beam ?? 4}, threads=${options.threads ?? 2}, low_cpu=${options.lowCpu ?? true})`,
    )
    this.sendCommand({
      cmd: 'start_stream',
      lang: options.paths.lang,
      beam: options.beam ?? 4,
      low_cpu: options.lowCpu ?? true,
      threads: options.threads ?? 2,
      hotwords: options.hotwords ?? [],
    })
  }

  public async startBatch(options: {
    paths: TinyAsrResolvedPaths
    hotwords?: string[]
    beam?: number
    threads?: number
  }): Promise<void> {
    await this.ensureLoaded(options.paths, options.threads ?? 4)
    if (this.active) {
      this.cancel()
    }
    this.committedText = ''
    this.partialText = ''
    this.lastEmittedKey = ''
    this.active = true
    console.log(
      `[TinyAsrService] start_batch (lang=${options.paths.lang}, beam=${options.beam ?? 4}, threads=${options.threads ?? 4})`,
    )
    this.sendCommand({
      cmd: 'start_batch',
      lang: options.paths.lang,
      beam: options.beam ?? 4,
      threads: options.threads ?? 4,
      hotwords: options.hotwords ?? [],
    })
  }

  public pushPcm(chunk: Buffer): void {
    if (!this.active || !this.proc || chunk.length < 2) return
    try {
      const alignedLen = chunk.length - (chunk.length % 2)
      this.sendFrame(MSG_TYPE_AUDIO, chunk.subarray(0, alignedLen))
    } catch (error) {
      console.warn('[TinyAsrService] pushPcm failed:', error)
    }
  }

  public finish(): Promise<TinyAsrFinalResult> {
    if (!this.active || !this.proc) {
      return Promise.resolve({
        text: this.committedText,
        finishMs: 0,
        durationMs: 0,
      })
    }
    return new Promise<TinyAsrFinalResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingFinal = null
        this.active = false
        reject(new Error('tinyasr-worker finish timed out'))
      }, FINISH_TIMEOUT_MS)
      this.pendingFinal = { resolve, reject, timer }
      try {
        this.sendCommand({ cmd: 'finish' })
      } catch (err) {
        clearTimeout(timer)
        this.pendingFinal = null
        this.active = false
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  public cancel(): void {
    this.active = false
    this.committedText = ''
    this.partialText = ''
    this.lastEmittedKey = ''
    this.clearThrottle()
    if (this.pendingFinal) {
      clearTimeout(this.pendingFinal.timer)
      const p = this.pendingFinal
      this.pendingFinal = null
      p.reject(new Error('cancelled'))
    }
    if (this.proc) {
      try {
        this.sendCommand({ cmd: 'cancel' })
      } catch {
        // Worker stdin may already be closing.
      }
      this.scheduleIdleUnload()
    }
  }

  public shutdown(): void {
    this.clearIdleTimer()
    this.clearThrottle()
    const proc = this.proc
    this.proc = null
    this.rl?.close()
    this.rl = null
    this.loadedModelPath = null
    this.loadingModelPath = null
    this.loadPromise = null
    this.active = false
    if (proc) {
      try {
        proc.stdin.write(
          encodeWorkerFrame(
            MSG_TYPE_JSON,
            Buffer.from('{"cmd":"shutdown"}', 'utf8'),
          ),
        )
        proc.stdin.end()
      } catch {
        // Process already terminated.
      }
      setTimeout(() => {
        try {
          proc.kill()
        } catch {
          // Process already exited.
        }
      }, 250).unref?.()
    }
  }
}

export const tinyAsrService = new TinyAsrService()

/**
 * Transcribes an audio/video file offline via `ffmpeg` -> `tinyasr-worker`
 * streaming PCM chunks directly (bounded RAM even on multi-hour files).
 */
export async function transcribeFileWithTinyAsr(
  filePath: string,
  options: {
    paths: TinyAsrResolvedPaths
    hotwords?: string[]
    beam?: number
    threads?: number
    shutdownAfter?: boolean
  },
): Promise<TinyAsrFinalResult> {
  const service = options.shutdownAfter ? new TinyAsrService() : tinyAsrService
  await service.startBatch({
    paths: options.paths,
    hotwords: options.hotwords,
    beam: options.beam ?? 4,
    threads: options.threads ?? 4,
  })
  const ff = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      filePath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      '-',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let stderr = ''
  ff.stderr.on('data', chunk => {
    stderr += chunk.toString()
  })
  try {
    await new Promise<void>((resolve, reject) => {
      let oddByte: Buffer | null = null
      ff.stdout.on('data', (chunk: Buffer) => {
        let data = oddByte ? Buffer.concat([oddByte, chunk]) : chunk
        oddByte = null
        if (data.length % 2 === 1) {
          oddByte = data.subarray(data.length - 1)
          data = data.subarray(0, data.length - 1)
        }
        if (data.length > 0) service.pushPcm(data)
      })
      ff.on('error', err =>
        reject(new Error(`ffmpeg unavailable: ${err.message}`)),
      )
      ff.on('close', code => {
        if (code !== 0) {
          reject(
            new Error(
              `ffmpeg failed (${code}): ${stderr.trim().slice(0, 300)}`,
            ),
          )
        } else {
          resolve()
        }
      })
    })
    return await service.finish()
  } catch (err) {
    service.cancel()
    throw err
  } finally {
    if (options.shutdownAfter) service.shutdown()
  }
}
