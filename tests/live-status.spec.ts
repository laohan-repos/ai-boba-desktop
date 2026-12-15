import { expect, test } from '@playwright/test'
import { parseLiveStatus, summarizeLiveStatus, workbenchUrls } from '../shared/workbench'

test('legacy endpoints stay unchanged and capabilities can only set a port on the verified host', () => {
  const origin = 'http://192.168.1.2:51730'
  const base = { name: 'workbench', address: '192.168.1.2', port: 51730, origin }
  expect(workbenchUrls(origin, base).landscape).toBe(origin + '/?mode=course')
  const current = { ...base, liveVersion: 1 as const, wsPort: 9292 }
  const url = new URL(workbenchUrls(origin, current).portrait)
  expect(url.searchParams.get('mode')).toBe('portrait')
  expect(url.searchParams.get('output')).toBe('clean')
  expect(url.searchParams.get('ws')).toBe('ws://192.168.1.2:9292')
  expect(workbenchUrls(origin, { ...current, wsPort: 70000 }).portrait).not.toContain('ws=')
  expect(workbenchUrls(origin, { ...current, origin: 'http://other.example' })).toEqual(
    workbenchUrls(origin),
  )
})

test('independent control and video states expire with the selected preview', () => {
  const now = Date.now()
  const data = {
    control: 'connected',
    wsPort: 8088,
    synced: true,
    mismatch: false,
    camera: 'waiting',
    app: 'playing',
    video: 'off',
  }
  const parse = (patch = {}) =>
    parseLiveStatus('VOMATE_LIVE/1 ' + JSON.stringify({ ...data, ...patch }), 123, now)
  expect(parse({ camera: 'oops' })).toBeNull()
  expect(parse({ wsPort: -1 })).toBeNull()
  expect(parseLiveStatus('other', 123, now)).toBeNull()
  const status = parse()
  expect(summarizeLiveStatus(status, 123, now)).toMatchObject({
    videoReady: false,
    connected: true,
    video: expect.stringContaining('摄像头'),
    detail: expect.stringContaining('8088'),
  })
  expect(summarizeLiveStatus(status, 124, now).videoReady).toBeNull()
  expect(summarizeLiveStatus(status, 123, now + 6000).videoReady).toBeNull()
  expect(summarizeLiveStatus(parse({ control: 'reconnecting' }), 123, now).connected).toBe(false)
  expect(summarizeLiveStatus(parse({ camera: 'playing' }), 123, now).videoReady).toBe(true)
  expect(summarizeLiveStatus(parse({ camera: 'off', app: 'off' }), 123, now).video).toBe('无需视频')
  expect(summarizeLiveStatus(parse({ synced: false }), 123, now).control).toContain('等待同步')
})
