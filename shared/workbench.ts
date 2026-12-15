import type { DiscoveredWorkbench, RecordingLayout } from './types'

export const WORKBENCH_SERVICE_TYPE = 'vomate-web'
export const WORKBENCH_APP = 'vomate-workbench'
export const WORKBENCH_VERSION = '1'
export const WORKBENCH_IDENTITY_PATH = '/.well-known/vomate-workbench'
export const DEFAULT_WORKBENCH_ORIGIN = 'http://192.168.2.102:51730'

export function workbenchUrls(
  origin: string,
  workbench?: DiscoveredWorkbench,
): Record<RecordingLayout, string> {
  const params = new URLSearchParams()
  if (workbench?.origin === origin) {
    if (workbench.liveVersion === 1) params.set('output', 'clean')
    const port = workbench.wsPort
    if (port && Number.isInteger(port) && port >= 1 && port <= 65535) {
      const page = new URL(origin)
      params.set('ws', `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.hostname}:${port}`)
    }
  }
  const suffix = params.size ? '&' + params.toString() : ''
  return {
    landscape: origin + '/?mode=course' + suffix,
    portrait: origin + '/?mode=portrait' + suffix,
  }
}

export const LIVE_PREFIX = 'VOMATE_LIVE/1 '
type SourceState = 'off' | 'waiting' | 'playing' | 'stalled'
export interface LiveStatus {
  previewId: number
  receivedAt: number
  control: 'connecting' | 'connected' | 'reconnecting'
  wsPort: number
  synced: boolean
  mismatch: boolean
  camera: SourceState
  app: SourceState
  video: SourceState
}

// Reports come from the captured page, not from a privileged preload. Accept only
// bounded telemetry and associate it with our preview, never a page-supplied ID.
export function parseLiveStatus(
  message: string,
  previewId: number,
  receivedAt = Date.now(),
): LiveStatus | null {
  if (message.length > 512 || !message.startsWith(LIVE_PREFIX)) return null
  try {
    const { control, wsPort, synced, mismatch, camera, app, video } = JSON.parse(
      message.slice(LIVE_PREFIX.length),
    )
    if (
      !['connecting', 'connected', 'reconnecting'].includes(control) ||
      !Number.isInteger(wsPort) ||
      wsPort < 1 ||
      wsPort > 65535 ||
      typeof synced !== 'boolean' ||
      typeof mismatch !== 'boolean' ||
      ![camera, app, video].every((value) =>
        ['off', 'waiting', 'playing', 'stalled'].includes(value),
      )
    )
      return null
    return { previewId, receivedAt, control, wsPort, synced, mismatch, camera, app, video }
  } catch {
    return null
  }
}

export function summarizeLiveStatus(
  status: LiveStatus | null,
  previewId?: number,
  now = Date.now(),
) {
  if (!status || status.previewId !== previewId || now - status.receivedAt > 4500) {
    return {
      control: '未知',
      video: '未知',
      detail: previewId ? '此页面暂未上报状态，可手动录制' : '加载工作台后显示连接状态',
      connected: false,
      videoReady: null,
    }
  }
  const connected = status.control === 'connected'
  const control = connected
    ? status.synced
      ? '已同步'
      : '已连接，等待同步'
    : status.control === 'reconnecting'
      ? '重连中'
      : '连接中'
  const names = { camera: '摄像头', app: '应用', video: '视频' }
  const sources = (Object.keys(names) as Array<keyof typeof names>).filter(
    (key) => status[key] !== 'off',
  )
  const missing = sources.filter((key) => status[key] !== 'playing')
  const reasons = missing.map(
    (key) => names[key] + (status[key] === 'waiting' ? '等待首帧' : '画面停滞'),
  )
  const video = reasons.length
    ? reasons.join('、')
    : sources.length
      ? '已到达'
      : status.mismatch
        ? '画幅不匹配'
        : status.synced && connected
          ? '无需视频'
          : '未知'
  const tips = [`WebSocket 端口 ${status.wsPort}`]
  if (!connected) tips.push('检查 Mac 端的服务和端口')
  if (status.mismatch) tips.push('请检查工作台的横竖屏设置')
  if (missing.length)
    tips.push('请检查 ' + missing.map((key) => names[key]).join('、') + ' 源是否正在推送')
  return {
    control,
    video,
    detail: tips.join('，'),
    connected,
    videoReady: sources.length ? missing.length === 0 : status.mismatch ? false : null,
  }
}
