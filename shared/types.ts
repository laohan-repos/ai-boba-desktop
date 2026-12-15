import type { StorageAPI } from './storage'
import type { RemoteAPI } from './remote'
import type { LiveStatus } from './workbench'

export interface CameraStats {
  inputFps: number | null
  updatedFps: number | null
  publishedFps: number | null
  replacementRate: number | null
  ackMs: number[]
  readMs: number[]
  input: number
  updated: number
  published: number
  replaced: number
}
export interface AppMetrics {
  camera: CameraStats | null
  processes: Array<{ pid: number; type: string; cpu: number; memoryKiB: number }>
}
export interface RecordingProfile {
  resolution: 720 | 1080 | 1440
  fps: 30 | 60
  mbps: number
}
export interface PreviewBinding {
  previewId: number
  requestedUrl: string
  layout: RecordingLayout
}
export interface TrayState {
  phase: string
  camera: boolean
  minimize: boolean
}

export interface AppInfo {
  name: string
  version: string
  platform: string
  systemAudioSupported: boolean
  versions: {
    electron: string
    chrome: string
    node: string
  }
}

/** Only explicitly exposed methods are available in the renderer. */
export interface DesktopAPI extends StorageAPI, RemoteAPI {
  onLiveStatus: (listener: (s: LiveStatus) => void) => () => void
  onTrayStop: (listener: (target: 'camera' | 'record') => void) => () => void
  updateTray: (state: TrayState) => Promise<void>
  getMetrics: () => Promise<AppMetrics>
  getAppInfo: () => Promise<AppInfo>
  selectDirectory: () => Promise<string | null>
  getRecordingDirectory: () => Promise<string>
  selectRecordingDirectory: () => Promise<string | null>
  loadPreview: (options: PreviewOptions) => Promise<PreviewInfo>
  beginRecording: (format: VideoFormat, binding: PreviewBinding) => Promise<string>
  appendRecording: (id: string, data: ArrayBuffer, endOfChunk?: boolean) => Promise<void>
  saveRecording: (id: string, duration: number) => Promise<SavedRecording | null>
  discardRecording: (id: string) => Promise<void>
  revealRecording: (id: string) => Promise<void>
  getVirtualCameraStatus: () => Promise<VirtualCameraStatus>
  installVirtualCamera: () => Promise<VirtualCameraStatus>
  startVirtualCamera: (
    binding: PreviewBinding,
    output?: Pick<RecordingProfile, 'resolution' | 'fps'>,
  ) => Promise<VirtualCameraStatus>
  stopVirtualCamera: () => Promise<VirtualCameraStatus>
  onVirtualCameraStatus: (callback: (status: VirtualCameraStatus) => void) => () => void
  onPreviewError: (callback: (message: string) => void) => () => void
  getWorkbenchDiscoveryStatus: () => Promise<WorkbenchDiscoveryStatus>
  rediscoverWorkbench: () => Promise<WorkbenchDiscoveryStatus>
  onWorkbenchDiscoveryStatus: (callback: (status: WorkbenchDiscoveryStatus) => void) => () => void
}

export interface DiscoveredWorkbench {
  wsPort?: number
  liveVersion?: 1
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
export type RecordingAudioSource = 'none' | 'system' | 'input' | 'both'
export const RECORDING_AUDIO_CHANNELS = ['original', 'mono', 'stereo', 'left', 'right'] as const
export type RecordingAudioChannel = (typeof RECORDING_AUDIO_CHANNELS)[number]
export type VideoFormat = 'mp4' | 'webm'
export const VIDEO_FRAME_RATE = 60

export interface VirtualCameraStatus {
  supported: boolean
  installed: boolean
  componentUnavailable?: boolean
  running: boolean
  device: string
  acceleration?: 'gpu'
  adapter?: string
  frameRate?: number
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

export interface PreviewInfo extends PreviewOptions, PreviewBinding {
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
  liveStatus: 'live:status',
  trayState: 'tray:state',
  trayStop: 'tray:stop',
  metrics: 'app:metrics',
  getRecordingSpace: 'recording:space',
  sealRecording: 'recording:seal',
  listRecoverableRecordings: 'recording:recoveries',
  exportRecovery: 'recording:export-recovery',
  listRecordings: 'recording:history',
  openRecording: 'recording:open',
  removeRecording: 'recording:remove',
  relocateRecording: 'recording:relocate',
  appInfo: 'app:info',
  selectDirectory: 'dialog:select-directory',
  getRecordingDirectory: 'recording:get-directory',
  selectRecordingDirectory: 'recording:select-directory',
  loadPreview: 'preview:load',
  previewError: 'preview:error',
  beginRecording: 'recording:begin',
  appendRecording: 'recording:append',
  saveRecording: 'recording:save',
  discardRecording: 'recording:discard',
  revealRecording: 'recording:reveal',
  virtualCameraStatus: 'virtual-camera:status',
  virtualCameraInstall: 'virtual-camera:install',
  virtualCameraStart: 'virtual-camera:start',
  virtualCameraStop: 'virtual-camera:stop',
  virtualCameraChanged: 'virtual-camera:changed',
  workbenchDiscoveryStatus: 'workbench-discovery:status',
  workbenchRediscover: 'workbench-discovery:rediscover',
  workbenchDiscoveryChanged: 'workbench-discovery:changed',
} as const
