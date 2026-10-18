export interface AppInfo {
  name: string
  version: string
  platform: string
  versions: {
    electron: string
    chrome: string
    node: string
  }
}

/** Only explicitly exposed methods are available in the renderer. */
export interface DesktopAPI {
  getAppInfo: () => Promise<AppInfo>
  selectDirectory: () => Promise<string | null>
  loadPreview: (options: PreviewOptions) => Promise<PreviewInfo>
  beginRecording: (format: VideoFormat) => Promise<string>
  appendRecording: (id: string, data: ArrayBuffer) => Promise<void>
  saveRecording: (id: string, duration: number) => Promise<SavedRecording | null>
  discardRecording: (id: string) => Promise<void>
  revealRecording: (id: string) => Promise<void>
  getVirtualCameraStatus: () => Promise<VirtualCameraStatus>
  startVirtualCamera: () => Promise<VirtualCameraStatus>
  stopVirtualCamera: () => Promise<VirtualCameraStatus>
  onVirtualCameraStatus: (callback: (status: VirtualCameraStatus) => void) => () => void
  onPreviewError: (callback: (message: string) => void) => () => void
  getWorkbenchDiscoveryStatus: () => Promise<WorkbenchDiscoveryStatus>
  rediscoverWorkbench: () => Promise<WorkbenchDiscoveryStatus>
  onWorkbenchDiscoveryStatus: (callback: (status: WorkbenchDiscoveryStatus) => void) => () => void
}

export interface DiscoveredWorkbench {
  name: string
  address: string
  port: number
  origin: string
}

export interface WorkbenchDiscoveryStatus {
  revision: number
  state: 'searching' | 'checking' | 'found' | 'unavailable' | 'error'
  message: string
  workbench?: DiscoveredWorkbench
}

export type RecordingLayout = 'landscape' | 'portrait'
export type VideoFormat = 'mp4' | 'webm'
export const VIDEO_FRAME_RATE = 60

export interface VirtualCameraStatus {
  supported: boolean
  installed: boolean
  running: boolean
  device: string
  acceleration?: 'gpu'
  adapter?: string
  width?: number
  height?: number
  message?: string
}

export const RECORDING_LAYOUTS = {
  landscape: { width: 2560, height: 1440, label: '横屏', ratio: '16:9' },
  portrait: { width: 1440, height: 2560, label: '竖屏', ratio: '9:16' },
} as const

export interface PreviewOptions {
  url: string
  layout: RecordingLayout
}

export interface PreviewInfo extends PreviewOptions {
  title: string
  width: number
  height: number
}

export interface SavedRecording {
  id: string
  name: string
  path: string
  size: number
  duration: number
  layout: RecordingLayout
  format: VideoFormat
}

export const IPC_CHANNELS = {
  appInfo: 'app:info',
  selectDirectory: 'dialog:select-directory',
  loadPreview: 'preview:load',
  previewError: 'preview:error',
  beginRecording: 'recording:begin',
  appendRecording: 'recording:append',
  saveRecording: 'recording:save',
  discardRecording: 'recording:discard',
  revealRecording: 'recording:reveal',
  virtualCameraStatus: 'virtual-camera:status',
  virtualCameraStart: 'virtual-camera:start',
  virtualCameraStop: 'virtual-camera:stop',
  virtualCameraChanged: 'virtual-camera:changed',
  workbenchDiscoveryStatus: 'workbench-discovery:status',
  workbenchRediscover: 'workbench-discovery:rediscover',
  workbenchDiscoveryChanged: 'workbench-discovery:changed',
} as const
