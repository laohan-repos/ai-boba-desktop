/// <reference lib="dom" />
import type { DesktopAPI } from '../shared/types'
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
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
  const input = page.getByRole('textbox', { name: '网页地址', exact: true })
  await expect(input).toBeVisible()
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
  await input.fill('file:///C:/Windows/win.ini')
  await page.getByRole('button', { name: '加载网页', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('只支持 http:// 或 https://')
})

test('shows camera setup only on Windows x64 and can recheck without registering anything', async () => {
  const status = await page.evaluate(() =>
    (window as unknown as { desktop: DesktopAPI }).desktop.getVirtualCameraStatus(),
  )
  expect(status.supported).toBe(process.platform === 'win32' && process.arch === 'x64')
  const setup = page.getByRole('button', { name: '安装虚拟摄像头', exact: true })
  const start = page.getByRole('button', { name: '启动虚拟摄像头', exact: true })
  if (!status.supported) {
    await expect(setup).toHaveCount(0)
    await expect(start).toHaveCount(0)
    return
  }
  expect(status.componentUnavailable).toBe(false)
  expect(status.device).toBe('播吧虚拟摄像头')
  if (status.installed) {
    await expect(start).toBeVisible()
    await expect(setup).toHaveCount(0)
  } else {
    await expect(setup).toBeEnabled()
    await expect(start).toHaveCount(0)
  }
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const general = page.getByRole('tabpanel', { name: '通用' })
  const recheck = general.getByRole('button', { name: '重新检测' })
  await recheck.click()
  await expect(recheck).toBeEnabled()
  await expect(
    general.getByRole('button', { name: status.installed ? '修复组件' : '安装组件' }),
  ).toBeEnabled()
  await page.keyboard.press('Escape')
})

test('edited address cannot start an old capture, restore returns to the original page', async () => {
  const input = page.getByRole('textbox', { name: '网页地址', exact: true })
  await input.fill(fixtureUrl)
  await page.getByRole('button', { name: '加载网页', exact: true }).click()
  const start = page.getByRole('button', { name: '开始录制', exact: true })
  await expect(start).toBeEnabled()
  await input.fill(fixtureUrl + '?second')
  await expect(start).toBeDisabled()
  const camera = page.getByRole('button', { name: '启动虚拟摄像头', exact: true })
  if (await camera.isVisible()) await expect(camera).toBeDisabled()
  await page.getByRole('button', { name: '还原地址' }).click()
  await expect(start).toBeEnabled()
  await input.fill(fixtureUrl + '?second')
  await page.getByRole('button', { name: '重新加载网页', exact: true }).click()
  await expect(start).toBeEnabled()
  expect(
    await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((wc) => wc.getType() === 'offscreen')
        ?.getURL(),
    ),
  ).toContain('?second')
  await page.reload()
  await expect(page.getByTestId('recording-status')).toHaveText('等待加载网页')
  await page.getByRole('button', { name: '竖屏 9:16', exact: true }).click()
  await input.fill(fixtureUrl)
  await page.getByRole('button', { name: '横屏 16:9', exact: true }).click()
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
  page.once('dialog', (dialog) => void dialog.accept())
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
    'Requires a registered Windows Boba virtual camera',
  )
  expect(status.device).toBe('播吧虚拟摄像头')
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
    await expect(page.getByText('在直播软件中选择「播吧虚拟摄像头」')).toBeVisible()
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
            (entry) => entry.kind === 'videoinput' && entry.label.includes('播吧虚拟摄像头'),
          )
          if (!device) throw new Error('播吧虚拟摄像头 was not enumerated')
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

test('remembers the recording folder and opens it when saving a video', async () => {
  const folder = join(profile, '录制视频')
  await mkdir(folder)
  const systemVideos = await app.evaluate(({ app }) => app.getPath('videos'))

  await page.getByRole('button', { name: '设置', exact: true }).click()
  const general = page.getByRole('tab', { name: '通用', exact: true })
  await expect(general).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('tab', { name: '声音', exact: true }).click()
  await expect(page.getByRole('radio', { name: '不录声音', exact: true })).toBeChecked()
  await general.click()
  const location = page.getByRole('textbox', { name: '录制视频保存位置', exact: true })
  const choose = page.getByRole('button', { name: '选择文件夹', exact: true })
  await expect(location).toHaveValue(systemVideos)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, folder)
  await choose.click()
  await expect(location).toHaveValue(folder)
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
  })
  await choose.click()
  await expect(choose).toBeEnabled()
  await expect(location).toHaveValue(folder)

  await app.close()
  app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: environment })
  page = await app.firstWindow()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '录制视频保存位置', exact: true })).toHaveValue(
    folder,
  )
  await page.keyboard.press('Escape')

  await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(fixtureUrl)
  await page.getByRole('button', { name: '加载网页', exact: true }).click()
  await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
  await app.evaluate(({ dialog }, folderPrefix) => {
    dialog.showSaveDialog = async (
      windowOrOptions: Electron.BrowserWindow | Electron.SaveDialogOptions,
      options?: Electron.SaveDialogOptions,
    ) => {
      const { defaultPath } = options ?? (windowOrOptions as Electron.SaveDialogOptions)
      if (
        !defaultPath?.startsWith(folderPrefix) ||
        !/^[^\\/]+\.(mp4|webm)$/.test(defaultPath.slice(folderPrefix.length))
      ) {
        throw new Error(`Unexpected default recording path: ${defaultPath}`)
      }
      return { canceled: false, filePath: defaultPath }
    }
  }, folder + sep)
  await page.getByRole('button', { name: '开始录制', exact: true }).click()
  await expect(page.getByTestId('recording-status')).toHaveText('正在录制')
  await page.waitForTimeout(1100)
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect(page.getByRole('heading', { name: /录像历史/ })).toBeVisible()
  await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
  const files = await readdir(folder)
  expect(files).toHaveLength(1)
  expect((await stat(join(folder, files[0]))).size).toBeGreaterThan(1000)
})

test('requires the selected computer audio and includes it in the saved video', async () => {
  const info = await page.evaluate(() =>
    (window as unknown as { desktop: DesktopAPI }).desktop.getAppInfo(),
  )
  test.skip(!info.systemAudioSupported, 'Computer audio is unavailable on this platform')
  await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(fixtureUrl)
  await page.getByRole('button', { name: /^(重新)?加载网页$/ }).click()
  const status = page.getByTestId('recording-status')
  await expect(status).toHaveText('可以开始录制')
  const previewSize = await page.getByTestId('web-preview').evaluate((element) => {
    const stream = (element as HTMLVideoElement).srcObject as MediaStream
    const { width, height } = stream.getVideoTracks()[0].getSettings()
    return { width, height }
  })

  const audioFixture = await page.evaluateHandle(() => {
    const media = navigator.mediaDevices
    const capture = media.getDisplayMedia
    const state = {
      capture,
      available: false,
      audioRequests: 0,
      context: null as AudioContext | null,
      track: null as MediaStreamTrack | null,
    }
    media.getDisplayMedia = async (options) => {
      if (!options?.audio) return capture.call(media, options)
      state.audioRequests++
      if (!state.available) return new MediaStream()
      const context = new AudioContext()
      state.context = context
      const destination = context.createMediaStreamDestination()
      const oscillator = context.createOscillator()
      oscillator.frequency.value = 440
      oscillator.connect(destination)
      oscillator.start()
      await context.resume()
      state.track = destination.stream.getAudioTracks()[0]
      return destination.stream
    }
    return state
  })

  try {
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('tab', { name: '声音', exact: true }).click()
    const sound = page.getByRole('tabpanel', { name: '声音' })
    await sound.getByText('电脑声音', { exact: true }).click()
    await expect(sound.getByRole('radio', { name: '电脑声音', exact: true })).toBeChecked()
    await page.keyboard.press('Escape')
    expect(await audioFixture.evaluate((state) => state.audioRequests)).toBe(0)

    const start = page.getByRole('button', { name: '开始录制', exact: true })
    await start.click()
    await expect(page.getByRole('alert').filter({ hasText: '无法采集电脑声音' })).toBeVisible()
    await expect(status).toHaveText('可以开始录制')

    await audioFixture.evaluate((state) => {
      state.available = true
    })
    await app.evaluate(
      ({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      },
      join(profile, 'computer-audio'),
    )
    await start.click()
    await expect(status).toHaveText('正在录制')
    await page.waitForTimeout(1100)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    const saved = page.getByText(/^computer-audio\.(mp4|webm)$/)
    await expect(saved).toBeVisible()
    await expect(status).toHaveText('可以开始录制')
    await expect.poll(() => audioFixture.evaluate((state) => state.track?.readyState)).toBe('ended')
    expect(await audioFixture.evaluate((state) => state.audioRequests)).toBe(2)

    const filename = (await saved.textContent())!
    const bytes = await readFile(join(profile, filename))
    const decoded = await page.evaluate(
      async ({ base64, type }) => {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
        const context = new AudioContext()
        const video = document.createElement('video')
        const url = URL.createObjectURL(new Blob([bytes], { type }))
        try {
          await new Promise<void>((resolve, reject) => {
            video.onloadedmetadata = () => resolve()
            video.onerror = () => reject(new Error('Saved video cannot be decoded'))
            video.src = url
          })
          const audio = await context.decodeAudioData(bytes.buffer)
          return {
            width: video.videoWidth,
            height: video.videoHeight,
            peak: audio
              .getChannelData(0)
              .reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0),
          }
        } finally {
          video.removeAttribute('src')
          video.load()
          URL.revokeObjectURL(url)
          await context.close()
        }
      },
      {
        base64: bytes.toString('base64'),
        type: filename.endsWith('.mp4') ? 'video/mp4' : 'video/webm',
      },
    )
    expect(decoded).toMatchObject(previewSize)
    expect(decoded.peak).toBeGreaterThan(0.1)
  } finally {
    await audioFixture.evaluate(async (state) => {
      navigator.mediaDevices.getDisplayMedia = state.capture
      state.track?.stop()
      await state.context?.close()
    })
    await audioFixture.dispose()
  }
})

test('records the selected input device and right channel', async () => {
  await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(fixtureUrl)
  await page.getByRole('button', { name: /^(重新)?加载网页$/ }).click()
  const status = page.getByTestId('recording-status')
  await expect(status).toHaveText('可以开始录制')

  const deviceId = 'fixture-stereo-input'
  const inputFixture = await page.evaluateHandle((deviceId) => {
    const media = navigator.mediaDevices
    const state = {
      enumerate: media.enumerateDevices,
      capture: media.getUserMedia,
      requests: [] as MediaStreamConstraints[],
      context: null as AudioContext | null,
      track: null as MediaStreamTrack | null,
    }
    const device = { deviceId, groupId: 'fixture', kind: 'audioinput' as const, label: '测试声卡' }
    media.enumerateDevices = async () => [{ ...device, toJSON: () => device }]
    media.getUserMedia = async (constraints) => {
      state.requests.push(constraints ?? {})
      const context = new AudioContext()
      state.context = context
      const destination = context.createMediaStreamDestination()
      const stereo = context.createChannelMerger(2)
      for (const [channel, frequency] of [330, 660].entries()) {
        const tone = context.createOscillator()
        tone.frequency.value = frequency
        tone.connect(stereo, 0, channel)
        tone.start()
      }
      stereo.connect(destination)
      await context.resume()
      state.track = destination.stream.getAudioTracks()[0]
      return destination.stream
    }
    return state
  }, deviceId)

  try {
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('tab', { name: '声音', exact: true }).click()
    const sound = page.getByRole('tabpanel', { name: '声音' })
    await sound.getByRole('radio', { name: '输入设备', exact: true }).check()
    await sound.getByRole('combobox', { name: '音频输入设备', exact: true }).selectOption(deviceId)
    await sound.getByRole('combobox', { name: '声道', exact: true }).selectOption('right')
    expect(await inputFixture.evaluate((state) => state.requests)).toHaveLength(0)
    await sound.getByRole('button', { name: '开始试音' }).click()
    await expect
      .poll(async () =>
        Number(await sound.getByRole('meter', { name: '右声道' }).getAttribute('aria-valuenow')),
      )
      .toBeGreaterThan(20)
    await sound.getByRole('button', { name: '结束试音' }).click()
    await expect.poll(() => inputFixture.evaluate((state) => state.track?.readyState)).toBe('ended')
    await inputFixture.evaluate(async (state) => {
      state.requests.length = 0
      await state.context?.close()
    })
    await page.keyboard.press('Escape')

    await app.evaluate(
      ({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      },
      join(profile, 'right-channel'),
    )
    await page.getByRole('button', { name: '开始录制', exact: true }).click()
    await expect(status).toHaveText('正在录制')
    expect(await inputFixture.evaluate((state) => state.requests)).toEqual([
      expect.objectContaining({
        audio: expect.objectContaining({ deviceId: { exact: deviceId } }),
      }),
    ])
    await page.waitForTimeout(1100)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    const saved = page.getByText(/^right-channel\.(mp4|webm)$/)
    await expect(saved).toBeVisible()
    await expect(status).toHaveText('可以开始录制')
    await expect.poll(() => inputFixture.evaluate((state) => state.track?.readyState)).toBe('ended')

    const filename = (await saved.textContent())!
    const bytes = await readFile(join(profile, filename))
    const decoded = await page.evaluate(async (base64) => {
      const context = new AudioContext()
      try {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
        const audio = await context.decodeAudioData(bytes.buffer)
        const samples = audio.getChannelData(0)
        const tones = [330, 660].map((frequency) => {
          let cosine = 0
          let sine = 0
          for (let i = 0; i < samples.length; i++) {
            const angle = (2 * Math.PI * frequency * i) / audio.sampleRate
            cosine += samples[i] * Math.cos(angle)
            sine += samples[i] * Math.sin(angle)
          }
          return (2 * Math.hypot(cosine, sine)) / samples.length
        })
        return { channels: audio.numberOfChannels, leftTone: tones[0], rightTone: tones[1] }
      } finally {
        await context.close()
      }
    }, bytes.toString('base64'))
    expect(decoded.channels).toBe(1)
    expect(decoded.leftTone).toBeLessThan(0.05)
    expect(decoded.rightTone).toBeGreaterThan(0.3)
  } finally {
    await inputFixture.evaluate(async (state) => {
      navigator.mediaDevices.enumerateDevices = state.enumerate
      navigator.mediaDevices.getUserMedia = state.capture
      state.track?.stop()
      await state.context?.close()
    })
    await inputFixture.dispose()
  }
})

test('window shortcuts, independent 1080p track and persistent playback history', async () => {
  const input = page.getByRole('textbox', { name: '网页地址', exact: true })
  await input.fill(fixtureUrl)
  await page.getByRole('button', { name: /^(重新)?加载网页$/ }).click()
  const status = page.getByTestId('recording-status')
  await expect(status).toHaveText('可以开始录制')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('tab', { name: '声音', exact: true }).click()
  await page.getByRole('radio', { name: '不录声音' }).check()
  await page.getByRole('tab', { name: '画质与快捷键' }).click()
  await page.getByRole('combobox', { name: '录制分辨率' }).selectOption('1080')
  await page.getByRole('combobox', { name: '录制帧率' }).selectOption('30')
  await page.screenshot({ path: 'test-results/profile-settings.png', scale: 'css' })
  await page.keyboard.press('F6')
  await expect(status).toHaveText('可以开始录制')
  await page.keyboard.press('Escape')
  const file = join(profile, 'quality-1080.mp4')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, file)
  await input.focus()
  await page.keyboard.press('F6')
  await expect(status).toHaveText('可以开始录制')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await input.blur()
  await page.keyboard.press('F6')
  await expect(status).toHaveText('正在录制')
  await page.waitForTimeout(1200)
  await page.screenshot({ path: 'test-results/recording-1080.png', scale: 'css' })
  await page.keyboard.press('F7')
  await expect(status).toHaveText('录制已暂停')
  await page.keyboard.press('F7')
  await expect(status).toHaveText('正在录制')
  await page.waitForTimeout(600)
  await page.keyboard.press('F8')
  await expect(page.getByText('quality-1080.mp4', { exact: true })).toBeVisible()
  const settings = await page
    .getByTestId('web-preview')
    .evaluate((element) =>
      ((element as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0].getSettings(),
    )
  expect(Math.min(settings.width!, settings.height!)).toBe(1440)
  const dimensions = await page.evaluate(
    async (bytes) => {
      const v = document.createElement('video')
      const url = URL.createObjectURL(
        new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], { type: 'video/mp4' }),
      )
      try {
        await new Promise<void>((resolve, reject) => {
          v.onloadeddata = () => resolve()
          v.onerror = () => reject(new Error('decode failed'))
          v.src = url
        })
        return [v.videoWidth, v.videoHeight].sort((a, b) => a - b)
      } finally {
        URL.revokeObjectURL(url)
      }
    },
    (await readFile(file)).toString('base64'),
  )
  expect(dimensions).toEqual([1080, 1920])
  await page.reload()
  await expect(page.getByText('quality-1080.mp4', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '移除 quality-1080.mp4' }).click()
  await expect(page.getByText('quality-1080.mp4', { exact: true })).toHaveCount(0)
  expect((await stat(file)).size).toBeGreaterThan(1000)
})

test('encoder error preserves queued blobs and the final dataavailable before stop', async () => {
  await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(fixtureUrl)
  await page.getByRole('button', { name: /^(重新)?加载网页$/ }).click()
  await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
  await page.evaluate(() => {
    const Recorder = window.MediaRecorder
    window.MediaRecorder = class extends Recorder {
      override start() {
        super.start()
        this.dispatchEvent(new BlobEvent('dataavailable', { data: new Blob(['queued']) }))
        this.dispatchEvent(new Event('error'))
        this.dispatchEvent(new BlobEvent('dataavailable', { data: new Blob(['final']) }))
      }
    }
  })
  await page.getByRole('button', { name: '开始录制', exact: true }).click()
  await expect(page.getByRole('heading', { name: '待恢复录像' })).toBeVisible()
  const archive = await page.evaluate(() =>
    (window as unknown as { desktop: DesktopAPI }).desktop.listRecoverableRecordings(),
  )
  expect(archive[0].size).toBeGreaterThanOrEqual(11)
  const path = join(profile, 'encoder-failed.mp4')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, path)
  await page.getByRole('button', { name: '导出录像' }).click()
  await expect(page.getByText('encoder-failed.mp4', { exact: true })).toBeVisible()
  expect((await readFile(path)).subarray(0, 11).toString()).toBe('queuedfinal')
  await expect(page.getByRole('heading', { name: '待恢复录像' })).toBeVisible()
})
