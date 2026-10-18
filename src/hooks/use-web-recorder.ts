import { useCallback, useEffect, useRef, useState } from 'react'
import { normalizeWebUrl } from '../../shared/url'
import { DEFAULT_WORKBENCH_ORIGIN, workbenchUrls } from '../../shared/workbench'
import {
  RECORDING_LAYOUTS,
  VIDEO_FRAME_RATE,
  type PreviewInfo,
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

const DEFAULT_WEB_URLS = workbenchUrls(DEFAULT_WORKBENCH_ORIGIN)

function selectCodec() {
  const types = [
    { mime: 'video/mp4;codecs=avc1.42001E', format: 'mp4' },
    { mime: 'video/mp4', format: 'mp4' },
    { mime: 'video/webm;codecs=vp9', format: 'webm' },
    { mime: 'video/webm;codecs=vp8', format: 'webm' },
    { mime: 'video/webm', format: 'webm' },
  ] as const
  return types.find(
    ({ mime }) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime),
  )
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': Error: /, '')
}

export function useWebRecorder() {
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
  const videoRecorder = useRef<MediaRecorder | null>(null)
  const currentStream = useRef<MediaStream | null>(null)
  const recordingId = useRef<string | null>(null)
  const writes = useRef<Promise<void>>(Promise.resolve())
  const writeError = useRef<string | null>(null)
  const recordedTime = useRef(0)
  const lastTick = useRef(0)
  const working = useRef(false)
  const alive = useRef(true)
  const codec = selectCodec()
  const format: VideoFormat = codec?.format ?? 'webm'
  const locked = !['idle', 'ready'].includes(phase)
  const settingsLocked = locked || Boolean(camera?.running) || cameraBusy
  const discoveredOrigin = workbench?.state === 'found' ? workbench.workbench?.origin : undefined
  const hasAutomaticUrls = !manualUrls.landscape || !manualUrls.portrait
  const workbenchPending = Boolean(
    discoveredOrigin &&
    discoveredOrigin !== appliedWorkbenchOrigin &&
    settingsLocked &&
    hasAutomaticUrls,
  )

  // Reconcile a verified endpoint only when capture settings are unlocked.
  // Updating the input values never reloads the already captured page.
  if (discoveredOrigin && discoveredOrigin !== appliedWorkbenchOrigin && !settingsLocked) {
    const discoveredUrls = workbenchUrls(discoveredOrigin)
    setAppliedWorkbenchOrigin(discoveredOrigin)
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

  const save = useCallback(async () => {
    const id = recordingId.current
    if (!id || !window.desktop) return
    setPhase('saving')
    try {
      await writes.current
      if (writeError.current) throw new Error(writeError.current)
      const result = await window.desktop.saveRecording(id, recordedTime.current / 1000)
      if (!alive.current) return
      if (!result) {
        setPhase('unsaved')
        return
      }
      recordingId.current = null
      setSaved((current) => [result, ...current].slice(0, 10))
      setPhase(currentStream.current?.active ? 'ready' : 'idle')
      setError('')
    } catch (error) {
      if (alive.current) {
        setError(errorMessage(error))
        setPhase('unsaved')
      }
    }
  }, [])

  useEffect(() => {
    alive.current = true
    const unsubscribe = window.desktop?.onPreviewError((message) => {
      setError(message)
      stop()
      if (!recordingId.current) {
        setPreview(null)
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
    return () => {
      alive.current = false
      unsubscribe?.()
      cameraUnsubscribe?.()
      workbenchUnsubscribe?.()
      if (videoRecorder.current?.state !== 'inactive') videoRecorder.current?.stop()
      currentStream.current?.getTracks().forEach((track) => track.stop())
    }
  }, [stop])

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
    if (settingsLocked || !discoveredOrigin) return
    setManualUrls((current) => ({ ...current, [layout]: false }))
    setUrls((current) => ({ ...current, [layout]: workbenchUrls(discoveredOrigin)[layout] }))
    setAppliedWorkbenchOrigin(discoveredOrigin)
  }

  async function load(nextLayout = layout) {
    const api = window.desktop
    if (!api || working.current || settingsLocked) return
    let normalized: string
    try {
      normalized = normalizeWebUrl(urls[nextLayout])
    } catch (error) {
      setError(errorMessage(error))
      return
    }
    working.current = true
    setError('')
    setPhase('loading')
    setPreview(null)
    currentStream.current?.getTracks().forEach((track) => track.stop())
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
        capture.getTracks().forEach((track) => track.stop())
        return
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
        setError('网页预览已结束，请重新加载。')
        stop()
        if (!recordingId.current) {
          setPreview(null)
          setPhase('idle')
        }
      })
      setStream(capture)
      setPreview(info)
      setUrls((current) => ({ ...current, [nextLayout]: info.url }))
      setLayout(nextLayout)
      setPhase('ready')
    } catch (error) {
      capture?.getTracks().forEach((track) => track.stop())
      setError(errorMessage(error))
      setPhase('idle')
    } finally {
      working.current = false
    }
  }

  function changeLayout(next: RecordingLayout) {
    if (settingsLocked || next === layout) return
    setLayout(next)
    if (preview) void load(next)
  }

  async function start() {
    const api = window.desktop
    const source = currentStream.current
    if (!api || !source?.active || phase !== 'ready' || working.current) return
    if (!codec) {
      setError('当前运行环境不支持视频编码。')
      return
    }
    working.current = true
    setError('')
    setPhase('starting')
    let id: string | null = null
    try {
      const size = RECORDING_LAYOUTS[layout]
      const settings = source.getVideoTracks()[0].getSettings()
      if (settings.width !== size.width || settings.height !== size.height) {
        throw new Error(
          `网页实际输出为 ${settings.width}×${settings.height}，请重新加载网页后再录制。`,
        )
      }
      const recorder = new MediaRecorder(source, {
        mimeType: codec.mime,
        videoBitsPerSecond: 8_000_000,
      })
      id = await api.beginRecording(codec.format)
      recordingId.current = id
      videoRecorder.current = recorder
      writes.current = Promise.resolve()
      writeError.current = null
      recordedTime.current = 0
      lastTick.current = performance.now()
      setElapsed(0)
      recorder.ondataavailable = ({ data }) => {
        if (!data.size) return
        const activeId = id!
        writes.current = writes.current
          .then(async () => {
            if (writeError.current) return
            await api.appendRecording(activeId, await data.arrayBuffer())
          })
          .catch((error: unknown) => {
            writeError.current = errorMessage(error)
            setError(writeError.current)
            stop()
          })
      }
      recorder.onstop = () => {
        videoRecorder.current = null
        void save()
      }
      recorder.onerror = () => {
        setError('视频编码失败，请停止后重新录制。')
        stop()
      }
      recorder.start(1000)
      setPhase('recording')
    } catch (error) {
      if (id) await api.discardRecording(id).catch(() => undefined)
      recordingId.current = null
      setError(errorMessage(error))
      setPhase('ready')
    } finally {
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
    if (!recordingId.current || !window.desktop || working.current) return
    working.current = true
    try {
      await window.desktop.discardRecording(recordingId.current)
      recordingId.current = null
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

  async function refreshCamera() {
    try {
      if (window.desktop) setCamera(await window.desktop.getVirtualCameraStatus())
    } catch (error) {
      setError(errorMessage(error))
    }
  }

  async function toggleCamera() {
    if (!window.desktop || cameraBusy) return
    setCameraBusy(true)
    setError('')
    try {
      setCamera(
        await (camera?.running
          ? window.desktop.stopVirtualCamera()
          : window.desktop.startVirtualCamera()),
      )
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setCameraBusy(false)
    }
  }

  return {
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
    locked,
    settingsLocked,
    camera,
    cameraBusy,
    workbench,
    workbenchPending,
    manualUrl: manualUrls[layout],
    rediscoverWorkbench,
    useDiscoveredAddress,
    refreshCamera,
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
