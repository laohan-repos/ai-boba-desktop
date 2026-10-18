import type { RecordingLayout } from './types'

export const WORKBENCH_SERVICE_TYPE = 'vomate-web'
export const WORKBENCH_APP = 'vomate-workbench'
export const WORKBENCH_VERSION = '1'
export const WORKBENCH_IDENTITY_PATH = '/.well-known/vomate-workbench'
export const DEFAULT_WORKBENCH_ORIGIN = 'http://192.168.2.102:51730'

export function workbenchUrls(origin: string): Record<RecordingLayout, string> {
  return {
    landscape: origin + '/?mode=course',
    portrait: origin + '/?mode=portrait',
  }
}
