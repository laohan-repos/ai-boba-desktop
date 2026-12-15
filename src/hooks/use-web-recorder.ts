import { useEffectEvent } from 'react'
import { usePerformance } from './use-performance'
import { useRecorderOptions, getShortcut } from './use-recorder-options'
import { appendBlob, recordingVideo } from '@/lib/recording-profile'
import type { RecoverableRecording } from '../../shared/storage'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  needsInputAudio,
  needsSystemAudio,
  openRecordingAudio,
  stopTracks,
  type RecordingAudioCapture,
} from '@/lib/recording-audio'
import { normalizeWebUrl } from '../../shared/url'
import { useLiveStatus } from './use-live-status'
import { fallback, effective, type OutputState } from '../../shared/output'
import { workbenchUrls } from '../../shared/workbench'
import {
  RECORDING_AUDIO_CHANNELS,
  RECORDING_LAYOUTS,
  VIDEO_FRAME_RATE,
  type PreviewInfo,
  type RecordingAudioChannel,
  type RecordingAudioSource,
  type RecordingLayout,
  type SavedRecording,
  type VideoFormat,
  type VirtualCameraStatus,
  type WorkbenchDiscoveryStatus,
} from '../../shared/types'

export type RecorderPhase =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'starting'
  | 'recording'
  | 'paused'
  | 'stopping'
  | 'saving'
  | 'unsaved'

const DEFAULT_WEB_URLS = { landscape: '', portrait: '' }
const AUDIO_SETTINGS_KEY = 'vomate-recording-audio-settings'
const DEFAULT_AUDIO_SETTINGS: RecordingAudioSettings = {
  source: 'none',
  inputId: '',
  channel: 'original',
}

interface RecordingAudioSettings {
  source: RecordingAudioSource
  inputId: string
  channel: RecordingAudioChannel
}

const SILENT_CODECS = [
  { mime: 'video/mp4;codecs=avc1.42001E', format: 'mp4' },
  { mime: 'video/mp4', format: 'mp4' },
  { mime: 'video/webm;codecs=vp9', format: 'webm' },
  { mime: 'video/webm;codecs=vp8', format: 'webm' },
  { mime: 'video/webm', format: 'webm' },
] as const
const AUDIO_CODECS = [
  { mime: 'video/mp4;codecs="avc1.42001E,mp4a.40.2"', format: 'mp4' },
  { mime: 'video/mp4;codecs="avc1,mp4a.40.2"', format: 'mp4' },
  { mime: 'video/webm;codecs="vp9,opus"', format: 'webm' },
  { mime: 'video/webm;codecs="vp8,opus"', format: 'webm' },
] as const

function selectCodec(audioSource: RecordingAudioSource) {
  const types = audioSource === 'none' ? SILENT_CODECS : AUDIO_CODECS
  return types.find(
    ({ mime }) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime),
  )
}

function readAudioSettings(): RecordingAudioSettings {
  try {
    const stored: Partial<RecordingAudioSettings> | null = JSON.parse(
      localStorage.getItem(AUDIO_SETTINGS_KEY) ?? 'null',
    )
    const source = stored?.source ?? localStorage.getItem('vomate-recording-audio-source')
    return {
      source:
        source === 'system' || source === 'input' || source === 'both'
          ? source
          : DEFAULT_AUDIO_SETTINGS.source,
      inputId:
        typeof stored?.inputId === 'string' ? stored.inputId : DEFAULT_AUDIO_SETTINGS.inputId,
      channel:
        RECORDING_AUDIO_CHANNELS.find((channel) => channel === stored?.channel) ??
        DEFAULT_AUDIO_SETTINGS.channel,
    }
  } catch {
    return DEFAULT_AUDIO_SETTINGS
  }
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': Error: /, '')
}

export function useWebRecorder() {
  const { options, configure, source: linkedProfile, setSource } = useRecorderOptions()
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [audioTrack, setAudioTrack] = useState<MediaStreamTrack | null>(null)
  const [recoveries, setRecoveries] = useState<RecoverableRecording[]>([])
  const lastAuto = useRef('')
  const [urls, setUrls] = useState(DEFAULT_WEB_URLS)
  const [layout, setLayout] = useState<RecordingLayout>('landscape')
  const [manualUrls, setManualUrls] = useState<Record<RecordingLayout, boolean>>({
    landscape: false,
    portrait: false,
  })
  const [appliedWorkbenchOrigin, setAppliedWorkbenchOrigin] = useState<string | null>(null)
  const [workbench, setWorkbench] = useState<WorkbenchDiscoveryStatus | null>(null)
  const url = urls[layout]
  const [phase, setPhase] = useState<RecorderPhase>('idle')
  const [preview, setPreview] = useState<PreviewInfo | null>(null)
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [error, setError] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const [saved, setSaved] = useState<SavedRecording[]>([])
  const [camera, setCamera] = useState<VirtualCameraStatus | null>(null)
  const [cameraBusy, setCameraBusy] = useState(false)
  const [audioSettings, setAudioSettings] = useState(readAudioSettings)
  const [capability, setCapability] = useState<'checking' | 'error' | 'supported' | 'unsupported'>(
    'checking',
  )
  const systemAudioSupported = capability === 'supported'
  const checkAudio = useCallback(async () => {
    try {
      const info = await window.desktop?.getAppInfo()
      setCapability(info?.systemAudioSupported ? 'supported' : 'unsupported')
    } catch {
      setCapability('error')
    }
  }, [])
  const videoRecorder = useRef<MediaRecorder | null>(null)
  const currentStream = useRef<MediaStream | null>(null)
  const recordingAudio = useRef<RecordingAudioCapture | null>(null)
  const openingAudio = useRef<AbortController | null>(null)
  const recordingId = useRef<string | null>(null)
  const writes = useRef<Promise<void>>(Promise.resolve())
  const writeError = useRef<string | null>(null)
  const encoderError = useRef<string | null>(null)
  const stopNotice = useRef('')
  const rememberStop = useCallback((message: string) => {
    stopNotice.current = message
    setError(message)
  }, [])
  const recordedTime = useRef(0)
  const lastTick = useRef(0)
  const working = useRef(false)
  const alive = useRef(true)
  const audioSource = audioSettings.source
  const codec = selectCodec(audioSource)
  const format: VideoFormat = codec?.format ?? 'webm'
  const locked = !['idle', 'ready'].includes(phase)
  const settingsLocked = locked || Boolean(camera?.running) || cameraBusy
  const discoveredOrigin = workbench?.state === 'found' ? workbench.workbench?.origin : undefined
  const discovered = discoveredOrigin ? workbenchUrls(discoveredOrigin, workbench?.workbench) : null
  const endpoint = discovered?.landscape
  let dirty = false
  if (preview) {
    try {
      dirty = preview.requestedUrl !== normalizeWebUrl(url) || preview.layout !== layout
    } catch {
      dirty = true
    }
  }
  function audioAvailable(source: RecordingAudioSource) {
    return (
      ['none', 'input', 'system', 'both'].includes(source) &&
      (!needsSystemAudio(source) || systemAudioSupported) &&
      (!needsInputAudio(source) || Boolean(navigator.mediaDevices?.getUserMedia))
    )
  }
  const live = useLiveStatus(preview)
  const audioBlocked = !audioAvailable(audioSource)
  const outputState: OutputState = {
    profiles: { ...options.routes, workbench: linkedProfile ?? fallback },
    effective: effective(options.routes, linkedProfile ?? fallback),
    audio: audioSource,
    linked: Boolean(linkedProfile),
    locked: { recording: locked, camera: Boolean(camera?.running) || cameraBusy },
  }
  const hasAutomaticUrls = !manualUrls.landscape || !manualUrls.portrait
  const workbenchPending = Boolean(
    discoveredOrigin && endpoint !== appliedWorkbenchOrigin && settingsLocked && hasAutomaticUrls,
  )

  // Reconcile a verified endpoint only when capture settings are unlocked.
  // Auto-loading remains a separate opt-in step.
  if (discovered && endpoint && endpoint !== appliedWorkbenchOrigin && !settingsLocked) {
    const discoveredUrls = discovered
    setAppliedWorkbenchOrigin(endpoint)
    setUrls((current) => ({
      landscape: manualUrls.landscape ? current.landscape : discoveredUrls.landscape,
      portrait: manualUrls.portrait ? current.portrait : discoveredUrls.portrait,
    }))
  }

  const stop = useCallback(() => {
    const recorder = videoRecorder.current
    if (!recorder || recorder.state === 'inactive') return
    if (recorder.state === 'recording') recordedTime.current += performance.now() - lastTick.current
    setElapsed(recordedTime.current / 1000)
    setPhase('stopping')
    recorder.stop()
  }, [])

  const performanceStats = usePerformance(
    phase,
    layout,
    options.profile,
    camera?.adapter,
    stop,
    rememberStop,
  )
  const refreshLibrary = useCallback(async () => {
    const api = window.desktop
    if (!api) return
    try {
      // A corrupted history file must not suppress the independent recovery list.
      await Promise.all([
        api.listRecoverableRecordings().then((rows) => {
          if (alive.current) setRecoveries(rows)
        }),
        api.listRecordings().then((rows) => {
          if (alive.current) setSaved(rows)
        }),
      ])
    } catch (e) {
      setError(errorMessage(e))
    }
  }, [])
  const archive = useCallback(
    async (id: string, action: 'export' | 'discard' | 'remove' | 'open' | 'relocate') => {
      const api = window.desktop
      if (!api) return
      try {
        if (action === 'discard') {
          if (!window.confirm('永久丢弃此恢复文件？此操作无法撤销。')) return
          await api.discardRecording(id)
        } else if (action === 'export') {
          const result = await api.exportRecovery(id)
          if (result) setError('已导出 ' + result.name + '。请回放检查完整性。')
        } else if (action === 'remove') {
          await api.removeRecording(id)
        } else if (action === 'open') {
          await api.openRecording(id)
        } else await api.relocateRecording(id)
        await refreshLibrary()
      } catch (e) {
        setError(errorMessage(e))
      }
    },
    [refreshLibrary],
  )
  const save = useCallback(
    async (notice = '') => {
      const id = recordingId.current
      if (!id || !window.desktop || working.current) return
      working.current = true
      setPhase('saving')
      try {
        await writes.current
        const message = writeError.current || encoderError.current
        if (message) {
          await window.desktop.sealRecording(id)
          recordingId.current = null
          setSessionId(null)
          setPhase(currentStream.current?.active ? 'ready' : 'idle')
          setError(message + '。请在“待恢复录像”中检查已写入的片段。')
          await refreshLibrary()
          return
        }
        const result = await window.desktop.saveRecording(id, recordedTime.current / 1000)
        if (!alive.current) return
        if (!result) {
          setPhase('unsaved')
          return
        }
        recordingId.current = null
        setSessionId(null)
        setSaved((current) => [result, ...current.filter((item) => item.id !== result.id)])
        setPhase(currentStream.current?.active ? 'ready' : 'idle')
        setError(notice || stopNotice.current)
      } catch (error) {
        if (alive.current) {
          setError(errorMessage(error))
          setPhase('unsaved')
        }
      } finally {
        working.current = false
      }
    },
    [refreshLibrary],
  )

  useEffect(() => {
    alive.current = true
    const unsubscribe = window.desktop?.onPreviewError((message) => {
      rememberStop(message)
      stop()
      setPreview(null)
      stopTracks(currentStream.current)
      currentStream.current = null
      setStream(null)
      if (!recordingId.current) {
        setPhase('idle')
      }
    })
    const cameraUnsubscribe = window.desktop?.onVirtualCameraStatus((status) => {
      if (alive.current) {
        setCamera(status)
        if (status.installed && status.message) setError(status.message)
      }
    })
    const updateWorkbench = (status: WorkbenchDiscoveryStatus) => {
      if (alive.current)
        setWorkbench((current) =>
          !current || status.revision >= current.revision ? status : current,
        )
    }
    const workbenchUnsubscribe = window.desktop?.onWorkbenchDiscoveryStatus(updateWorkbench)
    void window.desktop
      ?.getWorkbenchDiscoveryStatus()
      .then(updateWorkbench)
      .catch(() => {
        if (alive.current)
          setWorkbench({
            revision: 0,
            state: 'error',
            message: '自动发现暂不可用，可手动输入地址。',
          })
      })
    void window.desktop
      ?.getVirtualCameraStatus()
      .then((status) => {
        if (alive.current) setCamera(status)
      })
      .catch((error: unknown) => {
        if (alive.current) setError(errorMessage(error))
      })
    const initial = window.setTimeout(() => {
      void checkAudio()
      void refreshLibrary()
    }, 0)
    return () => {
      clearTimeout(initial)
      alive.current = false
      unsubscribe?.()
      cameraUnsubscribe?.()
      workbenchUnsubscribe?.()
      if (videoRecorder.current?.state !== 'inactive') videoRecorder.current?.stop()
      openingAudio.current?.abort()
      recordingAudio.current?.stop()
      recordingAudio.current = null
      stopTracks(currentStream.current)
    }
  }, [stop, checkAudio, refreshLibrary, rememberStop])

  useEffect(() => {
    if (phase !== 'recording') return
    const timer = window.setInterval(() => {
      setElapsed((recordedTime.current + performance.now() - lastTick.current) / 1000)
    }, 250)
    return () => window.clearInterval(timer)
  }, [phase])

  function setUrl(value: string) {
    setManualUrls((current) => ({ ...current, [layout]: true }))
    setUrls((current) => ({ ...current, [layout]: value }))
  }

  function canSetAudioSource(source: RecordingAudioSource) {
    return Boolean(window.desktop) && !locked && !working.current && audioAvailable(source)
  }

  function updateAudioSettings(change: Partial<RecordingAudioSettings>) {
    if (!canSetAudioSource(change.source ?? audioSource)) return false
    const next = { ...audioSettings, ...change }
    setAudioSettings(next)
    try {
      localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(next))
    } catch {
      // These audio settings still apply to recordings in this window.
    }
    return true
  }

  async function rediscoverWorkbench() {
    try {
      const status = await window.desktop?.rediscoverWorkbench()
      if (status && alive.current)
        setWorkbench((current) =>
          !current || status.revision >= current.revision ? status : current,
        )
    } catch {
      if (alive.current)
        setWorkbench((current) => ({
          revision: current?.revision ?? 0,
          state: 'error',
          message: '重新发现失败，请稍后重试。',
        }))
    }
  }

  function useDiscoveredAddress() {
    if (settingsLocked || !discovered || !endpoint) return
    setManualUrls((current) => ({ ...current, [layout]: false }))
    setUrls((current) => ({ ...current, [layout]: discovered[layout] }))
    setAppliedWorkbenchOrigin(endpoint)
  }

  async function load(nextLayout = layout) {
    const api = window.desktop
    if (!api || working.current || settingsLocked) return false
    let normalized: string
    try {
      normalized = normalizeWebUrl(urls[nextLayout])
    } catch (error) {
      setError(errorMessage(error))
      return false
    }
    working.current = true
    setError('')
    setPhase('loading')
    setPreview(null)
    stopTracks(currentStream.current)
    currentStream.current = null
    setStream(null)
    let capture: MediaStream | null = null
    try {
      // Queue the target load first; request capture immediately while the click's user activation is live.
      const loaded = api.loadPreview({ url: normalized, layout: nextLayout })
      const requested = navigator.mediaDevices.getDisplayMedia({
        audio: false,
        video: {
          width: { ideal: RECORDING_LAYOUTS[nextLayout].width },
          height: { ideal: RECORDING_LAYOUTS[nextLayout].height },
          frameRate: { ideal: VIDEO_FRAME_RATE, max: VIDEO_FRAME_RATE },
        },
      })
      const results = await Promise.allSettled([loaded, requested])
      if (results[1].status === 'fulfilled') capture = results[1].value
      if (results[0].status === 'rejected') throw results[0].reason
      if (results[1].status === 'rejected') throw results[1].reason
      const info = results[0].value
      capture = results[1].value
      if (!alive.current) {
        stopTracks(capture)
        return false
      }
      // Some capturers adapt quality while hidden; request the exact preset and verify it before recording.
      await capture.getVideoTracks()[0].applyConstraints({
        width: { ideal: info.width },
        height: { ideal: info.height },
        frameRate: { ideal: VIDEO_FRAME_RATE, max: VIDEO_FRAME_RATE },
      })
      currentStream.current = capture
      capture.getVideoTracks()[0].addEventListener('ended', () => {
        if (currentStream.current !== capture || !alive.current) return
        rememberStop('网页预览已结束，请重新加载。')
        stop()
        if (!recordingId.current) {
          setPreview(null)
          setPhase('idle')
        }
      })
      setStream(capture)
      setPreview(info)
      setUrls((current) => ({ ...current, [nextLayout]: info.requestedUrl }))
      setLayout(nextLayout)
      setPhase('ready')
      return true
    } catch (error) {
      stopTracks(capture)
      setError(errorMessage(error))
      setPhase('idle')
      return false
    } finally {
      working.current = false
    }
  }

  async function changeLayout(next: RecordingLayout) {
    if (settingsLocked || next === layout) return false
    setLayout(next)
    if (preview) return load(next)
    return true
  }
  const autoLoad = useEffectEvent(() => {
    if (!options.auto || manualUrls[layout] || settingsLocked || !discovered || working.current)
      return
    if (url !== discovered[layout] || lastAuto.current === url) return
    lastAuto.current = url
    if (!preview || dirty) void load()
  })
  useEffect(() => {
    if (!options.auto) {
      lastAuto.current = ''
      return
    }
    const timer = setTimeout(() => autoLoad(), 300)
    return () => clearTimeout(timer)
  }, [options.auto, endpoint, layout, manualUrls, settingsLocked, url])

  async function start() {
    const api = window.desktop
    const source = currentStream.current
    if (!api || !source?.active || phase !== 'ready' || working.current || !preview) return false
    if (dirty || audioBlocked) {
      setError(
        dirty ? '地址尚未加载，请加载或还原。' : '所选音源不可用，请重新检测或选择其他音源。',
      )
      return false
    }
    if (!codec) {
      setError('当前运行环境不支持视频编码。')
      return false
    }
    working.current = true
    setError('')
    setPhase('starting')
    let id: string | null = null
    let audioCapture: RecordingAudioCapture | null = null
    let output: MediaStreamTrack | undefined
    try {
      const size = RECORDING_LAYOUTS[layout]
      const video = source.getVideoTracks()[0]
      const settings = video.getSettings()
      if (settings.width !== size.width || settings.height !== size.height) {
        throw new Error(
          `网页实际输出为 ${settings.width}×${settings.height}，请重新加载网页后再录制。`,
        )
      }
      if (audioSource !== 'none') {
        openingAudio.current = new AbortController()
        audioCapture = await openRecordingAudio(
          audioSource,
          audioSettings.inputId,
          audioSettings.channel,
          openingAudio.current.signal,
        )
        if (!alive.current || video.readyState !== 'live') {
          throw new Error('网页预览已结束，请重新加载。')
        }
        recordingAudio.current = audioCapture
      }
      const audio = audioCapture?.track
      output = await recordingVideo(video, layout, options.profile)
      const recordingStream = new MediaStream(audio ? [output, audio] : [output])
      const recorder = new MediaRecorder(recordingStream, {
        mimeType: codec.mime,
        videoBitsPerSecond: options.profile.mbps * 1_000_000,
        audioBitsPerSecond: audio ? 128_000 : undefined,
      })
      id = await api.beginRecording(codec.format, {
        previewId: preview.previewId,
        requestedUrl: normalizeWebUrl(url),
        layout,
      })
      if (!alive.current || video.readyState !== 'live') {
        throw new Error('网页预览已结束，请重新加载。')
      }
      const audioTracks = new Set(audioCapture?.sourceTracks)
      if (audio) audioTracks.add(audio)
      if ([...audioTracks].some((track) => track.readyState === 'ended')) {
        throw new Error('声音来源已断开，请检查设备后重新录制。')
      }
      recordingId.current = id
      setSessionId(id)
      setAudioTrack(audio || null)
      videoRecorder.current = recorder
      writes.current = Promise.resolve()
      writeError.current = null
      encoderError.current = null
      stopNotice.current = ''
      recordedTime.current = 0
      lastTick.current = performance.now()
      setElapsed(0)
      recorder.ondataavailable = ({ data }) => {
        if (!data.size) return
        performanceStats.noteChunk()
        const activeId = id!
        writes.current = writes.current
          .then(async () => {
            if (writeError.current) return
            const started = performance.now()
            await appendBlob(activeId, data, api.appendRecording)
            performanceStats.noteWrite(performance.now() - started)
          })
          .catch((error: unknown) => {
            writeError.current = errorMessage(error)
            setError(writeError.current)
            stop()
          })
      }
      let notice = ''
      const onAudioEnded = () => {
        if (recorder.state === 'inactive') return
        notice = '声音来源已断开，录制已停止。'
        rememberStop(notice)
        stop()
      }
      for (const track of audioTracks) {
        track.addEventListener('ended', onAudioEnded, { once: true })
      }
      recorder.onstop = () => {
        videoRecorder.current = null
        output?.stop()
        audioCapture?.stop()
        recordingAudio.current = null
        setAudioTrack(null)
        void save(notice)
      }
      recorder.onerror = () => {
        // The encoder can still deliver its final dataavailable before stop.
        // Only an actual write failure makes later blobs unsafe to append.
        encoderError.current = '视频编码失败'
        setError(encoderError.current)
        stop()
      }
      recorder.start(1000)
      setPhase('recording')
      return true
    } catch (error) {
      output?.stop()
      setAudioTrack(null)
      setSessionId(null)
      audioCapture?.stop()
      recordingAudio.current = null
      videoRecorder.current = null
      if (id) await api.discardRecording(id).catch(() => undefined)
      recordingId.current = null
      if (alive.current) {
        setError(errorMessage(error))
        setPhase(source.active ? 'ready' : 'idle')
      }
      return false
    } finally {
      openingAudio.current = null
      working.current = false
    }
  }

  function togglePause() {
    const recorder = videoRecorder.current
    if (!recorder) return
    if (recorder.state === 'recording') {
      recordedTime.current += performance.now() - lastTick.current
      recorder.pause()
      setElapsed(recordedTime.current / 1000)
      setPhase('paused')
    } else if (recorder.state === 'paused') {
      recorder.resume()
      lastTick.current = performance.now()
      setPhase('recording')
    }
  }

  async function discard() {
    if (
      !recordingId.current ||
      !window.desktop ||
      working.current ||
      !window.confirm('永久丢弃本次录制？此操作无法撤销。')
    )
      return
    working.current = true
    try {
      await window.desktop.discardRecording(recordingId.current)
      recordingId.current = null
      setSessionId(null)
      setError('')
      setPhase(currentStream.current?.active ? 'ready' : 'idle')
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      working.current = false
    }
  }

  async function reveal(id: string) {
    try {
      await window.desktop?.revealRecording(id)
    } catch (error) {
      setError(errorMessage(error))
    }
  }

  async function manageCamera(action: 'install' | 'check') {
    if (!window.desktop || cameraBusy || !camera?.supported || camera.running) return
    setCameraBusy(true)
    try {
      setCamera(
        await (action === 'install'
          ? window.desktop.installVirtualCamera()
          : window.desktop.getVirtualCameraStatus()),
      )
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setCameraBusy(false)
    }
  }

  async function toggleCamera() {
    if (!window.desktop || cameraBusy) return false
    if (!camera?.running && (!preview || dirty || !currentStream.current?.active)) return false
    setCameraBusy(true)
    setError('')
    try {
      setCamera(
        await (camera?.running
          ? window.desktop.stopVirtualCamera()
          : window.desktop.startVirtualCamera(
              {
                previewId: preview!.previewId,
                requestedUrl: normalizeWebUrl(url),
                layout,
              },
              options.camera,
            )),
      )
      return true
    } catch (error) {
      setError(errorMessage(error))
      return false
    } finally {
      setCameraBusy(false)
    }
  }

  const handleShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.repeat ||
      e.isComposing ||
      e.defaultPrevented ||
      document.querySelector('[role="dialog"]') ||
      (e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest('input,textarea,select,[role="textbox"]')))
    )
      return
    const key = getShortcut(e)
    if (!key) return
    const keys = options.keys
    if (key === keys.start && phase === 'ready' && !dirty && !audioBlocked) void start()
    else if (key === keys.pause && ['recording', 'paused'].includes(phase)) togglePause()
    else if (key === keys.stop && ['recording', 'paused'].includes(phase)) stop()
    else return
    e.preventDefault()
  })
  const stopFromTray = useEffectEvent((target: 'record' | 'camera') => {
    if (target === 'record') stop()
    else if (camera?.running) void toggleCamera()
  })
  useEffect(() => {
    const unsubscribe = window.desktop?.onTrayStop((target) => stopFromTray(target))
    const onKey = (e: KeyboardEvent) => handleShortcut(e)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      unsubscribe?.()
    }
  }, [])
  useEffect(() => {
    void window.desktop
      ?.updateTray({ phase, camera: Boolean(camera?.running), minimize: options.minimize })
      .catch(() => undefined)
  }, [phase, camera?.running, options.minimize])
  return {
    ...performanceStats,
    live,
    outputState,
    setSource,
    sessionId,
    options,
    configure,
    audioBlocked,
    capability,
    checkAudio,
    audioTrack,
    dirty,
    recoveries,
    archive,
    restoreUrl: () => {
      if (preview && !settingsLocked) setUrl(preview.requestedUrl)
    },
    url,
    setUrl,
    layout,
    changeLayout,
    phase,
    preview,
    stream,
    error,
    elapsed,
    saved,
    format,
    audioSource,
    canSetAudioSource,
    setAudioSource: (source: RecordingAudioSource) => updateAudioSettings({ source }),
    audioInputId: audioSettings.inputId,
    setAudioInputId: (inputId: string) => updateAudioSettings({ inputId }),
    audioChannel: audioSettings.channel,
    setAudioChannel: (channel: RecordingAudioChannel) => updateAudioSettings({ channel }),
    systemAudioSupported,
    locked,
    settingsLocked,
    camera,
    cameraBusy,
    workbench,
    workbenchPending,
    manualUrl: manualUrls[layout],
    rediscoverWorkbench,
    useDiscoveredAddress,
    manageCamera,
    toggleCamera,
    load,
    start,
    stop,
    togglePause,
    save,
    discard,
    reveal,
    desktop: Boolean(window.desktop),
  }
}
