import type { RecordingProfile, RecordingAudioSource } from './types'

export type Format = Pick<RecordingProfile, 'resolution' | 'fps'>
export type Choice = { [Key in keyof Format]: Format[Key] | 'follow' }
export type Route = 'recording' | 'camera'
export type Routes = Record<Route, Choice>
export const presets = {
  course: { label: '日常录课', resolution: 1080, fps: 30 },
  motion: { label: '高帧率', resolution: 1080, fps: 60 },
  light: { label: '流畅优先', resolution: 720, fps: 30 },
  follow: { label: '恢复跟随', resolution: 'follow', fps: 'follow' },
} as const
export interface OutputRequest {
  preset?: keyof typeof presets
  recording?: Partial<Choice>
  camera?: Partial<Choice>
  audio?: RecordingAudioSource
  dryRun?: boolean
}
export interface OutputState {
  profiles: Routes & { workbench: Format }
  effective: Record<Route, Format>
  locked: Record<Route, boolean>
  audio: RecordingAudioSource
  linked: boolean
}
export const fallback: Format = { resolution: 1440, fps: 60 }
export const follow: Choice = { resolution: 'follow', fps: 'follow' }

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
export function validFormat(value: unknown): value is Format {
  return (
    record(value) &&
    [720, 1080, 1440].some((v) => value.resolution === v) &&
    (value.fps === 30 || value.fps === 60)
  )
}
function validFields(value: unknown): value is Partial<Choice> {
  return (
    record(value) &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(([name, v]) =>
      name === 'resolution'
        ? v === 'follow' || v === 720 || v === 1080 || v === 1440
        : name === 'fps' && (v === 'follow' || v === 30 || v === 60),
    )
  )
}
export function validChoice(value: unknown): value is Choice {
  return validFields(value) && Object.hasOwn(value, 'resolution') && Object.hasOwn(value, 'fps')
}
export function validRequest(value: unknown): value is OutputRequest {
  if (!record(value) || !Object.keys(value).some((k) => k !== 'dryRun')) return false
  return Object.entries(value).every(([name, v]) => {
    switch (name) {
      case 'dryRun':
        return typeof v === 'boolean'
      case 'preset':
        return typeof v === 'string' && Object.hasOwn(presets, v)
      case 'audio':
        return v === 'none' || v === 'system' || v === 'input' || v === 'both'
      case 'recording':
      case 'camera':
        return validFields(v)
      default:
        return false
    }
  })
}
export function effective(routes: Routes, source: Format) {
  const resolve = (choice: Choice): Format => ({
    resolution: choice.resolution === 'follow' ? source.resolution : choice.resolution,
    fps: choice.fps === 'follow' ? source.fps : choice.fps,
  })
  return { recording: resolve(routes.recording), camera: resolve(routes.camera) }
}
export function same(a: Choice, b: Choice) {
  return a.resolution === b.resolution && a.fps === b.fps
}
export function plan(current: OutputState, request: OutputRequest) {
  if (!validRequest(request)) throw new Error('无效的播吧伴侣设置')
  const { workbench, recording, camera } = current.profiles
  const choice = request.preset && presets[request.preset]
  const base = choice && { resolution: choice.resolution, fps: choice.fps }
  const profiles = {
    workbench,
    recording: { ...(base || recording), ...request.recording },
    camera: { ...(base || camera), ...request.camera },
  }
  const audio = request.audio ?? current.audio
  const next: OutputState = {
    ...current,
    profiles,
    effective: effective(profiles, workbench),
    audio,
  }
  const changed: Route[] = []
  if (!same(profiles.recording, recording) || audio !== current.audio) changed.push('recording')
  if (!same(profiles.camera, camera)) changed.push('camera')
  return { next, changed, blocked: changed.filter((route) => current.locked[route]) }
}
