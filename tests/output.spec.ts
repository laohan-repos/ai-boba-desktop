import { test, expect } from '@playwright/test'
import { validRequest, plan, follow, effective, type OutputState } from '../shared/output'

const routes = { recording: follow, camera: follow }
const source = { resolution: 1080, fps: 60 } as const
const current: OutputState = {
  profiles: { ...routes, workbench: source },
  effective: effective(routes, source),
  linked: true,
  audio: 'none',
  locked: { recording: false, camera: false },
}

test('receiver changes only requested fields, applies presets before overrides and restores follow', () => {
  const pending = plan(current, {
    preset: 'course',
    camera: { resolution: 720, fps: 'follow' },
    audio: 'both',
    dryRun: true,
  })
  expect(pending.next.effective).toEqual({
    recording: { resolution: 1080, fps: 30 },
    camera: { resolution: 720, fps: 60 },
  })
  expect(pending.next.audio).toBe('both')
  expect(current.audio).toBe('none')
  expect(plan(pending.next, { preset: 'follow' }).next.effective).toEqual(current.effective)
  expect(plan(pending.next, { recording: { fps: 'follow' } }).next.effective.camera).toEqual(
    pending.next.effective.camera,
  )
})
test('locked changes are detected even when a change to follow has the same effective values', () => {
  const state = { ...current, locked: { recording: true, camera: false } }
  expect(plan(state, { preset: 'motion' }).blocked).toEqual(['recording'])
  expect(plan(state, { audio: 'both', camera: { fps: 30 } }).blocked).toEqual(['recording'])
  expect(plan(state, { camera: { fps: 30 } }).blocked).toEqual([])
  expect(state.profiles.camera.fps).toBe('follow')
})
test('receiver validates commands before dispatch', () => {
  for (const request of [
    {},
    { dryRun: true },
    { target: 'local', preset: 'follow' },
    { workbench: { fps: 30 } },
    { recording: {} },
    { preset: 'constructor' },
    { camera: { fps: '30' } },
    { audio: 'test' },
    { recording: { resolution: 360 } },
    { camera: { fps: 30, hidden: 1 } },
  ])
    expect(validRequest(request)).toBe(false)
})
