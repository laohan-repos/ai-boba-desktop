import { useRef, useState, useEffect, useCallback } from 'react'
import type { AppMetrics, RecordingLayout, RecordingProfile } from '../../shared/types'
import type { RecordingSpace } from '../../shared/storage'

type Point = {
  at: number
  phase: string
  layout: RecordingLayout
  profile: RecordingProfile
  adapter?: string
  chunks: number[]
  writes: number[]
  metrics: AppMetrics
}
function percentile(a: number[], p: number) {
  if (!a.length) return null
  return [...a].sort((x, y) => x - y)[Math.ceil(a.length * p) - 1]
}
function timings(values: number[]) {
  return { p50: percentile(values, 0.5), p95: percentile(values, 0.95) }
}

export function usePerformance(
  phase: string,
  layout: RecordingLayout,
  profile: RecordingProfile,
  adapter: string | undefined,
  stop: () => void,
  warn: (msg: string) => void,
) {
  const [space, setSpace] = useState<RecordingSpace | null>(null)
  const [metrics, setMetrics] = useState<AppMetrics>()
  const history = useRef<Point[]>([])
  const samples = useRef({ chunks: [] as number[], writes: [] as number[], last: 0 })
  const [bytesPerSecond, setBytesPerSecond] = useState(0)
  const noteChunk = useCallback(() => {
    const t = performance.now()
    if (samples.current.last) samples.current.chunks.push(t - samples.current.last)
    samples.current.last = t
  }, [])
  const noteWrite = useCallback((ms: number) => samples.current.writes.push(ms), [])
  const timedOut = useRef(false)
  useEffect(() => {
    const api = window.desktop
    if (!api) return
    let canceled = false,
      busy = false
    let previous: { at: number; bytes: number } | undefined
    const rates: number[] = []
    samples.current.last = 0
    timedOut.current = false
    async function sample() {
      if (!api || busy) return
      busy = true
      try {
        const [disk, m] = await Promise.all([
          api.getRecordingSpace().catch(() => null),
          api.getMetrics().catch(() => null),
        ])
        if (canceled) return
        setSpace(disk)
        if (!m) setMetrics(undefined)
        if (m) {
          setMetrics(m)
          const point = {
            at: Date.now(),
            phase,
            layout,
            profile,
            adapter,
            metrics: m,
            chunks: samples.current.chunks.splice(0),
            writes: samples.current.writes.splice(0),
          }
          history.current.push(point)
          if (history.current.length > 600) history.current.shift()
        }
        if (!disk || phase !== 'recording') {
          if (phase !== 'paused') setBytesPerSecond(0)
          return
        }
        const at = performance.now()
        if (previous && at > previous.at) {
          rates.push((Math.max(0, disk.writtenBytes - previous.bytes) * 1000) / (at - previous.at))
          if (rates.length > 15) rates.shift()
          setBytesPerSecond(rates.reduce((a, b) => a + b, 0) / rates.length)
        }
        previous = { at, bytes: disk.writtenBytes }
        if (
          disk.availableBytes !== null &&
          disk.availableBytes <= disk.reserveBytes &&
          !timedOut.current
        ) {
          timedOut.current = true
          warn('恢复盘剩余空间不足，已停止录制，请另存到其他磁盘。')
          stop()
        }
      } finally {
        busy = false
      }
    }
    void sample()
    const timer = setInterval(() => void sample(), 1000)
    return () => {
      canceled = true
      clearInterval(timer)
    }
  }, [phase, adapter, layout, profile, stop, warn])
  const exportMetrics = useCallback(() => {
    const points = history.current
    const summary = {
      gpuReadMs: timings(points.flatMap((p) => p.metrics.camera?.readMs || [])),
      ackMs: timings(points.flatMap((p) => p.metrics.camera?.ackMs || [])),
      chunkIntervalMs: timings(points.flatMap((p) => p.chunks)),
      writeMs: timings(points.flatMap((p) => p.writes)),
    }
    const a = document.createElement('a')
    a.download = 'vomate-' + Date.now() + '.json'
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify({ summary, points })], { type: 'application/json' }),
    )
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }, [])
  return {
    space,
    metrics,
    stats: metrics?.camera || null,
    noteChunk,
    noteWrite,
    bytesPerSecond,
    exportMetrics,
  }
}
