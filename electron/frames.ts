import type { CameraStats } from '../shared/types'

// The GPU owns the in-flight handle until FRAME. Keep only the newest spare.
export class TextureQueue<T extends { release(): void }> {
  private pending?: { frame: T; seq: number; sent: number }
  private candidate?: T
  private sequence = 0
  constructor(private send: (frame: T, seq: number) => void) {}
  get pendingSince() {
    return this.pending?.sent
  }
  submit(frame: T) {
    if (this.pending) {
      const replaced = Boolean(this.candidate)
      this.candidate?.release()
      this.candidate = frame
      return replaced
    }
    const seq = (this.sequence = (this.sequence + 1) >>> 0)
    this.pending = { frame, seq, sent: performance.now() }
    this.send(frame, seq)
    return false
  }
  ack(seq: number) {
    if (!this.pending || seq !== this.pending.seq) return
    const ms = performance.now() - this.pending.sent
    this.pending.frame.release()
    this.pending = undefined
    if (this.candidate) {
      const next = this.candidate
      this.candidate = undefined
      this.submit(next)
    }
    return ms
  }
  clear() {
    this.pending?.frame.release()
    this.candidate?.release()
    this.pending = undefined
    this.candidate = undefined
  }
}

export class Telemetry {
  input = 0
  updated = 0
  published = 0
  replaced = 0
  ackMs: number[] = []
  readMs: number[] = []
  private samples: {
    at: number
    input: number
    updated: number
    published: number
    replaced: number
  }[]
  constructor(at = performance.now()) {
    this.samples = [{ at, input: 0, updated: 0, published: 0, replaced: 0 }]
  }
  ack(ms: number, gpuMs: number) {
    this.ackMs.push(ms)
    if (Number.isFinite(gpuMs)) this.readMs.push(gpuMs)
    if (this.ackMs.length > 600) this.ackMs.shift()
    if (this.readMs.length > 600) this.readMs.shift()
  }
  snapshot(at = performance.now()): CameraStats {
    const { input, updated, published, replaced } = this
    const point = { at, input, updated, published, replaced }
    this.samples.push(point)
    while (this.samples.length > 1 && this.samples[1].at <= at - 5000) this.samples.shift()
    const first = this.samples[0]
    const seconds = (at - first.at) / 1000
    const rate = (count: number) => (seconds > 0 ? count / seconds : null)
    const result = {
      input,
      updated,
      published,
      replaced,
      inputFps: rate(input - first.input),
      publishedFps: rate(published - first.published),
      updatedFps: rate(updated - first.updated),
      replacementRate:
        input === first.input ? null : (replaced - first.replaced) / (input - first.input),
      ackMs: this.ackMs,
      readMs: this.readMs,
    }
    this.ackMs = []
    this.readMs = []
    return result
  }
}
