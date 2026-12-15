import type { Format, OutputRequest, OutputState, Route } from './output'
import type { RecordingLayout } from './types'

export interface RemoteGrants {
  record: boolean
  camera: boolean
  layout: boolean
  settings?: boolean
}

export type RemoteAction =
  | 'output.set'
  | 'layout.set'
  | 'record.start'
  | 'record.pause'
  | 'record.resume'
  | 'record.stop'
  | 'camera.start'
  | 'camera.stop'

export interface RemoteSnapshot {
  revision: number
  phase: string
  layout: RecordingLayout
  locked: boolean
  ready: boolean
  recordReason?: string
  cameraReady?: boolean
  cameraReason?: string
  output?: OutputState
  camera: boolean
  elapsed: number
  publishedFps: number | null
  updatedFps: number | null
  replacementRate: number | null
}

export interface RemoteCommand {
  id: string
  session: string
  revision: number
  action: RemoteAction
  settings?: OutputRequest
  layout?: RecordingLayout
}

export interface RemoteResult {
  id: string
  session: string
  message: string
  output?: OutputState
  preview?: OutputState
  blocked?: Route[]
}

export interface RemoteStatus {
  phase: 'off' | 'connecting' | 'verify' | 'approved' | 'online' | 'offline'
  host?: string
  source?: Format
  port?: number
  code?: string
  message?: string
  grants?: RemoteGrants
  session?: string
}

export type RemoteRequest =
  | { type: 'status' | 'revoke' }
  | { type: 'connect'; host: string; port: number }
  | { type: 'approve'; code: string; grants: RemoteGrants }

export interface RemoteAPI {
  remoteControl: (request: RemoteRequest) => Promise<RemoteStatus>
  remoteSnapshot: (state: RemoteSnapshot) => Promise<void>
  remoteReply: (result: RemoteResult) => Promise<void>
  onRemoteStatus: (callback: (value: RemoteStatus) => void) => () => void
  onRemoteCommand: (callback: (value: RemoteCommand) => void) => () => void
}
