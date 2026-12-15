import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type {
  RemoteCommand,
  RemoteRequest,
  RemoteSnapshot,
  RemoteStatus,
} from '../../shared/remote'
import type { useWebRecorder } from './use-web-recorder'

type Recorder = ReturnType<typeof useWebRecorder>

async function execute(command: RemoteCommand, r: Recorder) {
  switch (command.action) {
    case 'layout.set': {
      if (r.settingsLocked || r.dirty || !command.layout) return '请在接收端解锁并核对网页'
      if (r.layout === command.layout && r.preview) return '已使用该画幅'
      return (await r.load(command.layout)) ? '已加载新画幅' : '画幅加载失败，请检查接收端'
    }
    case 'record.start':
      if (r.phase !== 'ready' || !r.preview || r.dirty) return '请先在接收端加载并核对预览'
      if (r.audioSource === 'system') return '系统声音需要在接收端点击开始录制'
      return (await r.start()) ? '录制已开始' : '未能开始，请检查接收端'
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
      return '正在停止，请在接收端保存'
    case 'camera.start':
    case 'camera.stop': {
      const start = command.action === 'camera.start'
      if (r.cameraBusy || Boolean(r.camera?.running) === start) return '摄像头状态已改变'
      if (start && (!r.preview || r.dirty)) return '请先核对接收端预览'
      if (start && !r.camera?.installed) return '请在接收端检查 OBS 虚拟摄像头驱动'
      if (!(await r.toggleCamera())) return '操作失败，请检查驱动或摄像头占用'
      return start ? '已启动摄像头' : '已停止摄像头'
    }
  }
}

export function useRemote(r: Recorder) {
  const [status, setStatus] = useState<RemoteStatus>({ phase: 'off' })
  const [notice, setNotice] = useState('')
  const revision = useRef(0)
  const publish = useEffectEvent(() => {
    const state: RemoteSnapshot = {
      phase: r.phase,
      layout: r.layout,
      elapsed: Math.floor(r.elapsed),
      revision: revision.current,
      ready: r.phase === 'ready' && Boolean(r.preview) && !r.dirty && !r.audioBlocked,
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
    let message = '操作失败，请检查接收端'
    try {
      message =
        command.revision === revision.current ? await execute(command, r) : '状态已变更，请重新确认'
    } catch {
      /* Keep details local. */
    }
    setNotice(message)
    await window.desktop?.remoteReply({ id: command.id, session: command.session, message })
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
