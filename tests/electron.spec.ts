/// <reference lib="dom" />
import type { DesktopAPI } from '../shared/types'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test'

let app: ElectronApplication
let page: Page
let profile: string
let server: Server
let fixtureUrl: string
let environment: Record<string, string>
const errors: string[] = []

test.beforeAll(async () => {
  profile = await mkdtemp(join(tmpdir(), 'vomate-test-'))
  server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(`<!doctype html><title>录制测试网页</title><style>body{margin:0;overflow:hidden}canvas{display:block}</style><canvas></canvas><script>
      const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d');
      function frame(t){canvas.width=innerWidth;canvas.height=innerHeight;ctx.fillStyle='#2455aa';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#ffcc33';ctx.fillRect((t/4)%(canvas.width-100),150,100,100);ctx.fillStyle='#ffffff';ctx.font='48px sans-serif';ctx.fillText(innerWidth+' × '+innerHeight,50,100);requestAnimationFrame(frame)}requestAnimationFrame(frame);
    </script>`)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No test server port')
  fixtureUrl = `http://127.0.0.1:${address.port}`
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  )
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  environment = env
  app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env })
  page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  // Use a local fixture for the independently editable portrait address.
  await page.getByRole('button', { name: '竖屏 9:16', exact: true }).click()
  await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(fixtureUrl)
  await page.getByRole('button', { name: '横屏 16:9', exact: true }).click()
})

test.afterAll(async () => {
  // Force exit also handles a failed test that left an unfinished recording.
  if (app) {
    await app.evaluate(({ app }) => app.exit()).catch(() => undefined)
    await app.close().catch(() => undefined)
  }
  if (server) await new Promise<void>((done) => server.close(() => done()))
  if (profile) {
    if (
      dirname(resolve(profile)) !== resolve(tmpdir()) ||
      !basename(profile).startsWith('vomate-test-')
    )
      throw new Error('Unexpected test profile path')
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('loads the recorder with an isolated, restricted bridge and rejects invalid URLs', async () => {
  await expect(page.getByRole('heading', { name: '把网页，录成视频。' })).toBeVisible()
  const result = await page.evaluate(async () => ({
    electron: (await (window as unknown as { desktop: DesktopAPI }).desktop.getAppInfo()).versions
      .electron,
    hasRequire: 'require' in window,
    hasProcess: 'process' in window,
    bridgeFrozen: Object.isFrozen((window as unknown as { desktop: DesktopAPI }).desktop),
  }))
  expect(result.electron).toMatch(/^\d+\./)
  expect(result.hasRequire).toBe(false)
  expect(result.hasProcess).toBe(false)
  expect(result.bridgeFrozen).toBe(true)
  await expect(page.getByRole('button', { name: '开始录制', exact: true })).toBeDisabled()
  await page
    .getByRole('textbox', { name: '网页地址', exact: true })
    .fill('file:///C:/Windows/win.ini')
  await page.getByRole('button', { name: '加载网页', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('只支持 http:// 或 https://')
})

for (const [label, width, height] of [
  ['横屏 16:9', 2560, 1440],
  ['竖屏 9:16', 1440, 2560],
] as const) {
  test(`records real ${label} webpage frames to a playable, silent MP4`, async () => {
    await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(fixtureUrl)
    const hadPreview = await page
      .getByTestId('web-preview')
      .evaluate((element) => Boolean((element as HTMLVideoElement).srcObject))
    await page.getByRole('button', { name: label, exact: true }).click()
    if (!hadPreview) {
      await page.getByRole('button', { name: '加载网页', exact: true }).click()
    }
    await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制', {
      timeout: 15_000,
    })
    const settings = await page.getByTestId('web-preview').evaluate((element) => {
      const stream = (element as HTMLVideoElement).srcObject as MediaStream
      return { ...stream.getVideoTracks()[0].getSettings(), audio: stream.getAudioTracks().length }
    })
    expect(settings).toMatchObject({
      width,
      height,
      frameRate: 60,
      audio: 0,
      displaySurface: 'browser',
    })
    const target = await app.evaluate(async ({ webContents }) => {
      const source = webContents.getAllWebContents().find((wc) => wc.getType() === 'offscreen')!
      return {
        muted: source.isAudioMuted(),
        ...(await source.executeJavaScript(
          '({width:innerWidth,height:innerHeight,desktop:typeof window.desktop,node:typeof require})',
        )),
      }
    })
    expect(target).toEqual({ muted: true, width, height, desktop: 'undefined', node: 'undefined' })
    await page.screenshot({ path: `test-results/preview-${width}x${height}.png` })
    const destination = join(profile, `recording-${width}x${height}.mp4`)
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, destination)
    await page.getByRole('button', { name: '开始录制', exact: true }).click()
    await expect(page.getByTestId('recording-status')).toHaveText('正在录制')
    await expect(page.getByRole('button', { name: label, exact: true })).toBeDisabled()
    await page.waitForTimeout(1200)
    await page.getByRole('button', { name: '暂停', exact: true }).click()
    await expect(page.getByTestId('recording-status')).toHaveText('录制已暂停')
    const pausedTime = await page.getByTestId('recording-timer').textContent()
    await page.waitForTimeout(1100)
    expect(await page.getByTestId('recording-timer').textContent()).toBe(pausedTime)
    await page.getByRole('button', { name: '继续录制', exact: true }).click()
    await page.waitForTimeout(1200)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await expect(page.getByText(basename(destination), { exact: true })).toBeVisible({
      timeout: 15_000,
    })
    expect((await stat(destination)).size).toBeGreaterThan(1000)
    const bytes = await readFile(destination)
    expect(bytes.subarray(4, 8).toString()).toBe('ftyp')
    const decoded = await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
      const video = document.createElement('video')
      video.muted = true
      video.src = url
      try {
        await new Promise<void>((done, reject) => {
          video.onloadeddata = () => done()
          video.onerror = () => reject(new Error('Saved video cannot be decoded'))
        })
        await video.play()
        await new Promise<void>((done) => {
          video.onseeked = () => done()
          video.currentTime = Math.min(0.5, video.duration / 2)
        })
        await new Promise<void>((done) => video.requestVideoFrameCallback(() => done()))
        const capture = (
          video as HTMLVideoElement & { captureStream(): MediaStream }
        ).captureStream()
        const canvas = document.createElement('canvas')
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
        canvas.getContext('2d')!.drawImage(video, 0, 0)
        const pixel = Array.from(canvas.getContext('2d')!.getImageData(10, 10, 1, 1).data)
        capture.getTracks().forEach((track) => track.stop())
        return {
          width: video.videoWidth,
          height: video.videoHeight,
          duration: video.duration,
          audio: capture.getAudioTracks().length,
          pixel,
        }
      } finally {
        video.pause()
        video.removeAttribute('src')
        video.load()
        URL.revokeObjectURL(url)
      }
    }, bytes.toString('base64'))
    expect(decoded).toMatchObject({ width, height, audio: 0 })
    expect(decoded.duration).toBeGreaterThan(1)
    // A real frame of the blue website, not a black screen or the control panel.
    expect(decoded.pixel[0]).toBeCloseTo(36, -1)
    expect(decoded.pixel[1]).toBeCloseTo(85, -1)
    expect(decoded.pixel[2]).toBeCloseTo(170, -1)
    await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
  })
}

test('retains the video after canceled saving, then supports retry and discard', async () => {
  if (!(await page.getByTestId('recording-status').textContent())?.includes('可以开始录制')) {
    await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(fixtureUrl)
    await page.getByRole('button', { name: '加载网页', exact: true }).click()
    await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
  }
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' })
  })
  await page.getByRole('button', { name: '开始录制', exact: true }).click()
  await expect(page.getByTestId('recording-status')).toHaveText('正在录制')
  await page.waitForTimeout(1100)
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect(page.getByTestId('recording-status')).toHaveText('视频尚未保存')
  const destination = join(profile, 'retried.mp4')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, destination)
  await page.getByRole('button', { name: '再次保存', exact: true }).click()
  await expect(page.getByText('retried.mp4', { exact: true })).toBeVisible()
  expect((await stat(destination)).size).toBeGreaterThan(1000)
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' })
  })
  await page.getByRole('button', { name: '开始录制', exact: true }).click()
  await expect(page.getByTestId('recording-status')).toHaveText('正在录制')
  await page.waitForTimeout(1100)
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect(page.getByTestId('recording-status')).toHaveText('视频尚未保存')
  await page.getByRole('button', { name: '丢弃本次录制', exact: true }).click()
  await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
  expect(errors).toEqual([])
})

test('sends both webpage layouts through the real Windows virtual camera', async () => {
  const status = await page.evaluate(() =>
    (window as unknown as { desktop: DesktopAPI }).desktop.getVirtualCameraStatus(),
  )
  test.skip(
    !status.supported || !status.installed,
    'Requires the installed Windows OBS virtual-camera driver',
  )
  for (const [label, width, height] of [
    ['竖屏 9:16', 1440, 2560],
    ['横屏 16:9', 2560, 1440],
  ] as const) {
    await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(fixtureUrl)
    const hadPreview = await page
      .getByTestId('web-preview')
      .evaluate((element) => Boolean((element as HTMLVideoElement).srcObject))
    await page.getByRole('button', { name: label, exact: true }).click()
    if (!hadPreview) await page.getByRole('button', { name: '加载网页', exact: true }).click()
    await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
    await page.getByRole('button', { name: '启动虚拟摄像头', exact: true }).click()
    await expect(page.getByTestId('camera-status')).toHaveText('正在输出', { timeout: 10_000 })
    await expect(page.getByRole('button', { name: label, exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '开始录制', exact: true })).toBeEnabled()
    // A static page must still supply fresh camera frames.
    await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((wc) => wc.getType() === 'offscreen')!
        .executeJavaScript('window.requestAnimationFrame = () => 0; undefined'),
    )
    await page.waitForTimeout(500)
    // Camera capability lists are cached per receiving process. Open a fresh
    // client after choosing the output layout, as instructed in the product UI.
    const client = await electron.launch({
      args: [
        join(process.cwd(), 'tests/fixtures/camera-client.mjs'),
        `--user-data-dir=${join(profile, `receiver-${width}`)}`,
      ],
      env: environment,
    })
    const receiver = await client.firstWindow()
    const received = await receiver
      .evaluate(
        async ({ width, height }) => {
          const devices = await navigator.mediaDevices.enumerateDevices()
          const device = devices.find(
            (entry) => entry.kind === 'videoinput' && entry.label.includes('OBS Virtual Camera'),
          )
          if (!device) throw new Error('OBS Virtual Camera was not enumerated')
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              deviceId: { exact: device.deviceId },
              width: { exact: width },
              height: { exact: height },
              frameRate: { ideal: 60 },
            },
          })
          const video = document.createElement('video')
          video.muted = true
          video.srcObject = stream
          try {
            await video.play()
            await new Promise<void>((done) => video.requestVideoFrameCallback(() => done()))
            const canvas = document.createElement('canvas')
            canvas.width = width
            canvas.height = height
            canvas.getContext('2d')!.drawImage(video, 0, 0)
            const pixel = Array.from(canvas.getContext('2d')!.getImageData(10, 10, 1, 1).data)
            return {
              ...stream.getVideoTracks()[0].getSettings(),
              audio: stream.getAudioTracks().length,
              pixel,
            }
          } finally {
            stream.getTracks().forEach((track) => track.stop())
            video.srcObject = null
          }
        },
        { width, height },
      )
      .finally(() => client.close())
    expect(received).toMatchObject({ width, height, audio: 0 })
    expect(received.frameRate).toBeCloseTo(60, 1)
    expect(received.pixel[2]).toBeGreaterThan(130)
    expect(received.pixel[0]).toBeLessThan(80)
    expect(received.pixel[1]).toBeGreaterThan(50)
    if (width === 2560) {
      const destination = join(profile, 'camera-and-recording.mp4')
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      }, destination)
      await page.getByRole('button', { name: '开始录制', exact: true }).click()
      await expect(page.getByTestId('recording-status')).toHaveText('正在录制')
      await page.waitForTimeout(1200)
      await page.getByRole('button', { name: '停止', exact: true }).click()
      await expect(page.getByText('camera-and-recording.mp4', { exact: true })).toBeVisible()
      expect((await stat(destination)).size).toBeGreaterThan(1000)
    }
    await expect(page.getByTestId('camera-status')).toHaveText('正在输出')
    await page.screenshot({ path: `test-results/camera-${width}x${height}.png` })
    await page.getByRole('button', { name: '停止虚拟摄像头', exact: true }).click()
    await expect(page.getByRole('button', { name: '启动虚拟摄像头', exact: true })).toBeEnabled()
    await expect(page.getByRole('button', { name: label, exact: true })).toBeEnabled()
  }
  expect(errors).toEqual([])
})
