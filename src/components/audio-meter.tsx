import { useEffect, useRef, useState } from 'react'
import { Button } from './ui/button'
import {
  monitorAudio,
  openRecordingAudio,
  type AudioLevels,
  type RecordingAudioCapture,
} from '@/lib/recording-audio'
import type { RecordingAudioChannel, RecordingAudioSource } from '../../shared/types'

export function AudioMeter({ track }: { track: MediaStreamTrack }) {
  const [levels, setLevels] = useState<AudioLevels>()
  useEffect(() => monitorAudio(track, setLevels), [track])
  return (
    <div className="flex items-center gap-2 text-[11px]">
      <div className="grid w-24 gap-0.5" aria-label="左右声道电平">
        {(['left', 'right'] as const).map((side) => (
          <div
            key={side}
            className="flex items-center gap-1 text-[10px] leading-3 text-muted-foreground"
          >
            {side === 'left' ? 'L' : 'R'}
            <div
              role="meter"
              aria-label={side === 'left' ? '左声道' : '右声道'}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round((levels?.[side] || 0) * 100)}
              className="h-1.5 flex-1 rounded-sm bg-muted overflow-hidden"
            >
              <div
                className="h-full origin-left bg-emerald-500"
                style={{ transform: 'scaleX(' + (levels?.[side] || 0) + ')' }}
              />
            </div>
          </div>
        ))}
      </div>
      {levels?.quiet && (
        <span role="status" className="text-amber-700 dark:text-amber-300">
          未检测到声音
        </span>
      )}
    </div>
  )
}

export function AudioTest({
  source,
  inputId,
  channel,
  disabled,
}: {
  source: Exclude<RecordingAudioSource, 'none'>
  inputId: string
  channel: RecordingAudioChannel
  disabled: boolean
}) {
  const [test, setTest] = useState<RecordingAudioCapture | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  function stop() {
    active.current?.abort()
    active.current = null
    setBusy(false)
    setTest(null)
  }
  async function start() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setBusy(true)
    setError('')
    try {
      const capture = await openRecordingAudio(source, inputId, channel, signal)
      if (signal.aborted) return
      function onEnded() {
        stop()
        setError('设备已断开，请检查音源。')
      }
      for (const track of new Set([...capture.sourceTracks, capture.track])) {
        track.addEventListener('ended', onEnded, { once: true, signal })
        if (track.readyState === 'ended') return onEnded()
      }
      setTest(capture)
    } catch (e) {
      if (!signal.aborted) {
        active.current = null
        setError((e as Error).message)
      }
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-4">
        <Button
          variant="outline"
          disabled={disabled && !test && !busy}
          onClick={() => (test || busy ? stop() : void start())}
        >
          {test ? '结束试音' : busy ? '取消试音' : '开始试音'}
        </Button>
        {test && <AudioMeter track={test.track} />}
      </div>
      <p className="text-xs text-muted-foreground">
        {test
          ? '正在检测 ' + test.sourceTracks.map((t) => t.label || '已选设备').join(' + ')
          : '试音只检测电平，不保存声音。'}
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
