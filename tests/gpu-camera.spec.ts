/// <reference lib="dom" />
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DesktopAPI } from '../shared/types'

test('GPU NV12 textures update both layouts and sustain static 60 FPS output', async () => {
  test.skip(
    process.platform !== 'win32' || process.arch !== 'x64',
    'Direct3D 11 GPU camera requires Windows x64',
  )
  test.setTimeout(60_000)
  const profile = await mkdtemp(join(tmpdir(), 'vomate-gpu-test-'))
  if (
    dirname(resolve(profile)) !== resolve(tmpdir()) ||
    !basename(profile).startsWith('vomate-gpu-test-')
  )
    throw new Error('Unexpected test profile path')
  const queue = `Vomate.Camera.Test.${randomUUID()}`
  let app: ElectronApplication | undefined
  let server: Server | undefined
  const errors: string[] = []
  try {
    const probe = join(profile, 'queue-probe.exe')
    execFileSync(
      join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      [
        '/nologo',
        '/platform:x64',
        `/out:${probe}`,
        resolve('tests/fixtures/camera-queue-probe.cs'),
      ],
      { windowsHide: true },
    )
    server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html')
      response.end(
        '<!doctype html><style>body{margin:0;background:#2455aa}</style><title>GPU camera test</title>',
      )
    })
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No fixture address')
    const url = `http://127.0.0.1:${address.port}`
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    )
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    env.VOMATE_CAMERA_TEST_QUEUE = queue
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env })
    const page = await app.firstWindow()
    page.on('pageerror', (error) => errors.push(error.message))
    const status = await page.evaluate(() =>
      (window as unknown as { desktop: DesktopAPI }).desktop.getVirtualCameraStatus(),
    )
    expect(status).toMatchObject({
      device: '播吧虚拟摄像头',
      supported: true,
      installed: true,
      componentUnavailable: false,
    })
    for (const [label, width, height] of [
      ['横屏 16:9', 2560, 1440],
      ['竖屏 9:16', 1440, 2560],
    ] as const) {
      await page.getByRole('button', { name: label, exact: true }).click()
      await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(url)
      await page.getByRole('button', { name: /^(重新)?加载网页$/ }).click()
      await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
      await page.getByRole('button', { name: '启动虚拟摄像头', exact: true }).click()
      await expect(page.getByTestId('camera-status')).toHaveText('正在输出', { timeout: 10_000 })
      const gpu = await page.evaluate(() =>
        (window as unknown as { desktop: DesktopAPI }).desktop.getVirtualCameraStatus(),
      )
      expect(gpu).toMatchObject({ running: true, acceleration: 'gpu', width, height })
      expect(gpu.adapter).toBeTruthy()
      await expect(page.getByTestId('camera-gpu')).toContainText(gpu.adapter!)
      const blue = JSON.parse(execFileSync(probe, [queue], { windowsHide: true, encoding: 'utf8' }))
      expect(blue).toMatchObject({ width, height, interval: 166666 })
      expect(blue.fps).toBeGreaterThan(55)
      expect(blue.fps).toBeLessThan(65)
      expect(blue.yuv[1]).toBeGreaterThan(150)
      expect(blue.yuv[2]).toBeLessThan(125)
      await app.evaluate(async ({ webContents }) => {
        const source = webContents.getAllWebContents().find((wc) => wc.getType() === 'offscreen')!
        await source.executeJavaScript("document.body.style.background='#e03020'; undefined")
        source.invalidate()
      })
      await page.waitForTimeout(200)
      const red = JSON.parse(execFileSync(probe, [queue], { windowsHide: true, encoding: 'utf8' }))
      expect(red.yuv[1]).toBeLessThan(135)
      expect(red.yuv[2]).toBeGreaterThan(170)
      await page.getByRole('button', { name: '停止虚拟摄像头', exact: true }).click()
      await expect(page.getByRole('button', { name: '启动虚拟摄像头', exact: true })).toBeEnabled()
    }
    // On the portrait preview, only the camera changes. Verify the native queue,
    // including its cadence, rather than relying on the labels alone.
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('tab', { name: '画质与快捷键' }).click()
    await page.getByLabel('虚拟摄像头分辨率', { exact: true }).selectOption('720')
    await page.getByLabel('虚拟摄像头帧率', { exact: true }).selectOption('30')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('record-format')).toHaveText('1440p · 60 FPS')
    await page.getByRole('button', { name: '启动虚拟摄像头', exact: true }).click()
    await expect(page.getByTestId('camera-status')).toHaveText('正在输出', { timeout: 10000 })
    const low = JSON.parse(execFileSync(probe, [queue], { windowsHide: true, encoding: 'utf8' }))
    expect(low).toMatchObject({ width: 720, height: 1280, interval: 333333 })
    expect(low.fps).toBeGreaterThan(25)
    expect(low.fps).toBeLessThan(34)
    await page.getByRole('button', { name: '停止虚拟摄像头', exact: true }).click()
    expect(errors).toEqual([])
  } finally {
    if (app) {
      await app.evaluate(({ app }) => app.exit()).catch(() => undefined)
      await app.close().catch(() => undefined)
    }
    if (server) await new Promise<void>((done) => server!.close(() => done()))
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
