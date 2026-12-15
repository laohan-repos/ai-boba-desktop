import type { RecordingLayout, SavedRecording, VideoFormat } from './types'

export interface RecordingSpace {
  availableBytes: number | null
  reserveBytes: number
  writtenBytes: number
}

export interface RecoverableRecording {
  id: string
  createdAt: number
  format: VideoFormat
  layout: RecordingLayout
  size: number
  reason: string
  incomplete: boolean
}

export interface StorageAPI {
  getRecordingSpace: () => Promise<RecordingSpace>
  sealRecording: (id: string) => Promise<void>
  listRecoverableRecordings: () => Promise<RecoverableRecording[]>
  exportRecovery: (id: string) => Promise<SavedRecording | null>
  listRecordings: () => Promise<SavedRecording[]>
  openRecording: (id: string) => Promise<void>
  removeRecording: (id: string) => Promise<void>
  relocateRecording: (id: string) => Promise<SavedRecording | null>
}
