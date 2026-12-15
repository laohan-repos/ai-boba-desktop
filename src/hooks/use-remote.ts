import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type {
  RemoteCommand,
  RemoteRequest,
  RemoteSnapshot,
  RemoteStatus,
} from '../../shared/remote'
import { plan, same } from '../../shared/output'
import type { RemoteResult } from '../../shared/remote'
import type { useWebRecorder } from './use-web-recorder'

type Recorder = ReturnType<typeof useWebRecorder>

function videoReason(r: Recorder) {
  if (!r.preview || r.dirty) return '请先在播吧伴侣加载并核对预览'
  if (r.live.videoReady === false) return '播吧伴侣画面未就绪，' + r.live.video
  return ''
}
function recordReason(r: Recorder) {
  if (r.audioBlocked) return '请在播吧伴侣确认录制音源'
  if (r.audioSource === 'system' || r.audioSource === 'both')
    return '含电脑声音，请在播吧伴侣点击开始录制'
  return videoReason(r)
}
function cameraReason(r: Recorder) {
  if (r.cameraBusy) return '摄像头正在切换'
  if (!r.camera?.supported) return '请使用 Windows 版播吧伴侣输出虚拟摄像头'
  if (!r.camera.installed) return '请在播吧伴侣安装播吧虚拟摄像头'
  return videoReason(r)
}
function outputReply(command: RemoteCommand, r: Recorder): RemoteResult {
  const { id, session, settings } = command
  const fail = (message: string) => ({ id, session, message })
  if (!settings) return fail('请指定要调整的输出')
  const output = r.outputState
  const { next, blocked, changed } = plan(output, settings)
  if (
    next.audio !== output.audio &&
    !blocked.includes('recording') &&
    !r.canSetAudioSource(next.audio)
  )
    return fail('播吧伴侣暂时无法使用所选音源，请先检查声音设置')
  if (settings.dryRun)
    return { id, session, output, preview: next, blocked, message: '已预览，未改变设置' }
  if (blocked.length) return fail('相关输出正在使用，未更改任何设置')
  if (next.audio !== output.audio && !r.setAudioSource(next.audio))
    return fail('未能选择该音源，未更改任何设置')
  if (changed.length)
    r.configure({ routes: { recording: next.profiles.recording, camera: next.profiles.camera } })
  return { id, session, output: next, message: '已应用播吧伴侣设置' }
}

async function execute(command: RemoteCommand, r: Recorder) {
  switch (command.action) {
    case 'output.set':
      return '请通过输出设置入口操作'
    case 'layout.set': {
      if (r.settingsLocked || r.dirty || !command.layout) return '请在播吧伴侣解锁并核对网页'
      if (r.layout === command.layout && r.preview) return '已使用该画幅'
      return (await r.load(command.layout)) ? '已加载新画幅' : '画幅加载失败，请检查播吧伴侣'
    }
    case 'record.start':
      if (r.phase !== 'ready' || !r.preview || r.dirty) return '请先在播吧伴侣加载并核对预览'
      if (recordReason(r)) return recordReason(r)
      return (await r.start()) ? '录制已开始' : '未能开始，请检查播吧伴侣'
    case 'record.pause':
    case 'record.resume': {
      const pause = command.action === 'record.pause'
      if (r.phase !== (pause ? 'recording' : 'paused') || !r.sessionId) return '录制状态已改变'
      r.togglePause()
      return pause ? '已暂停录制' : '已继续录制'
    }
    case 'record.stop':
      if (!r.sessionId || (r.phase !== 'recording' && r.phase !== 'paused'))
        return '没有正在进行的录制'
      r.stop()
      return '正在停止，请在播吧伴侣保存'
    case 'camera.start':
    case 'camera.stop': {
      const start = command.action === 'camera.start'
      if (r.cameraBusy || Boolean(r.camera?.running) === start) return '摄像头状态已改变'
      if (start && cameraReason(r)) return cameraReason(r)
      if (!(await r.toggleCamera())) return '操作失败，请在播吧伴侣检查虚拟摄像头'
      return start ? '已启动摄像头' : '已停止摄像头'
    }
  }
}

export function useRemote(r: Recorder) {
  const [status, setStatus] = useState<RemoteStatus>({ phase: 'off' })
  const [notice, setNotice] = useState('')
  const revision = useRef(0)
  const { setSource } = r
  // Keep active tracks stable. Reconcile the latest source once both routes are idle.
  const linked = status.phase === 'online' && status.grants?.settings ? status.source : undefined
  useLayoutEffect(() => {
    if (!r.settingsLocked)
      setSource((prev) => (prev && linked && same(prev, linked) ? prev : linked))
  }, [linked, r.settingsLocked, setSource])
  const publish = useEffectEvent(() => {
    const state: RemoteSnapshot = {
      phase: r.phase,
      layout: r.layout,
      elapsed: Math.floor(r.elapsed),
      revision: revision.current,
      ready: r.phase === 'ready' && !recordReason(r),
      recordReason: recordReason(r),
      cameraReady: !cameraReason(r),
      cameraReason: cameraReason(r),
      output: status.grants?.settings ? r.outputState : undefined,
      locked: r.settingsLocked || r.dirty,
      camera: Boolean(r.camera?.running),
      publishedFps: r.stats?.publishedFps ?? null,
      updatedFps: r.stats?.updatedFps ?? null,
      replacementRate: r.stats?.replacementRate ?? null,
    }
    void window.desktop?.remoteSnapshot(state).catch(() => setNotice('状态同步失败'))
  })
  useLayoutEffect(() => {
    revision.current++
    if (status.phase === 'online') publish()
  }, [
    status.phase,
    status.session,
    r.phase,
    r.sessionId,
    r.layout,
    r.camera?.running,
    r.cameraBusy,
    r.settingsLocked,
    r.dirty,
    r.preview?.previewId,
    r.audioSource,
    r.audioBlocked,
    r.options.profile,
    r.camera?.supported,
    r.camera?.installed,
    r.live.videoReady,
    r.audioChannel,
    r.audioInputId,
  ])
  useEffect(() => {
    if (status.phase !== 'online') return
    const timer = window.setInterval(() => publish(), 1000)
    return () => window.clearInterval(timer)
  }, [status.phase])

  const accept = useEffectEvent(async (command: RemoteCommand) => {
    if (status.phase !== 'online' || command.session !== status.session) return
    const { id, session } = command
    let result: RemoteResult = { id, session, message: '操作失败，请检查播吧伴侣' }
    try {
      if (command.revision !== revision.current) result.message = '状态已变更，请重新确认'
      else if (command.action === 'output.set') {
        if (status.grants?.settings) result = outputReply(command, r)
        else result.message = '播吧伴侣未授权管理画质与声音'
      } else result.message = await execute(command, r)
    } catch {
      /* Keep details local. */
    }
    setNotice(result.message)
    await window.desktop?.remoteReply(result)
  })
  useEffect(() => {
    const api = window.desktop
    if (!api?.remoteControl) return
    let disposed = false
    const offStatus = api.onRemoteStatus((value) => {
      setStatus(value)
      setNotice('')
    })
    const offCommand = api.onRemoteCommand((command) => {
      void accept(command).catch(() => setNotice('指令回执未送达'))
    })
    void api
      .remoteControl({ type: 'status' })
      .then((value) => {
        if (!disposed) setStatus(value)
      })
      .catch(() => setNotice('无法读取配对状态'))
    return () => {
      disposed = true
      offCommand()
      offStatus()
    }
  }, [])
  async function control(request: RemoteRequest) {
    try {
      setNotice('')
      await window.desktop?.remoteControl(request)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '连接失败')
    }
  }
  return { status, notice, control }
}
