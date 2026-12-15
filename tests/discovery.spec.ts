/// <reference lib="dom" />
import Bonjour from 'bonjour-service'
import { randomUUID } from 'node:crypto'
import { createServer, type RequestListener, type Server } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { networkInterfaces, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { WorkbenchDiscovery } from '../electron/workbench-discovery'
import { IPC_CHANNELS, type WorkbenchDiscoveryStatus } from '../shared/types'
import { WORKBENCH_APP, WORKBENCH_VERSION, WORKBENCH_IDENTITY_PATH } from '../shared/workbench'

const address = Object.values(networkInterfaces())
  .flatMap((entries) => entries ?? [])
  .find(
    (entry) =>
      entry.family === 'IPv4' &&
      !entry.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address),
  )?.address

async function listen(server: Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, '0.0.0.0', done))
  const endpoint = server.address()
  if (!endpoint || typeof endpoint === 'string') throw new Error('No fixture port')
  return endpoint.port
}

async function closeServer(server: Server) {
  server.closeAllConnections()
  await new Promise<void>((done) => server.close(() => done()))
}

async function removeProfile(profile: string) {
  if (
    dirname(resolve(profile)) !== resolve(tmpdir()) ||
    !basename(profile).startsWith('vomate-discovery-')
  )
    throw new Error('Unexpected discovery test directory')
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

test('validates a known address without an mDNS announcement, retries, and rejects a wrong identity', async () => {
  test.skip(!address, 'Needs a private LAN interface')
  let valid = false
  const requests: string[] = []
  const server = createServer((request, response) => {
    requests.push(request.url ?? '')
    response.setHeader('Content-Type', 'application/json')
    response.end(
      JSON.stringify({ app: valid ? WORKBENCH_APP : 'another-app', version: WORKBENCH_VERSION }),
    )
  })
  const port = await listen(server)
  const origin = 'http://' + address + ':' + port
  const history: WorkbenchDiscoveryStatus[] = []
  const discovery = new WorkbenchDiscovery({
    serviceType: 'vt-' + randomUUID().slice(0, 8),
    knownOrigins: ['http://127.0.0.1:' + port, origin, 'https://' + address + ':' + port],
    retryMs: 300,
    requestTimeoutMs: 250,
    onStatus: (status) => history.push(status),
  })
  try {
    discovery.start()
    await expect.poll(() => discovery.snapshot().state).toBe('unavailable')
    expect(history.some((status) => status.state === 'found')).toBe(false)
    expect(requests.length).toBeGreaterThan(0)
    valid = true
    await expect.poll(() => discovery.snapshot().workbench?.origin).toBe(origin)
    expect(discovery.snapshot().message).toContain(address + ':' + port)
    discovery.rediscover()
    await expect.poll(() => discovery.snapshot().state).toBe('found')
    valid = false
    await expect.poll(() => discovery.snapshot().state).toBe('unavailable')
    valid = true
    await expect.poll(() => discovery.snapshot().state).toBe('found')
    expect(requests.every((path) => path === WORKBENCH_IDENTITY_PATH)).toBe(true)
  } finally {
    discovery.stop()
    await closeServer(server)
  }
})

test('validates real mDNS announcements, rejects an invalid identity, and recovers a changed endpoint', async () => {
  test.skip(!address, 'Needs a private LAN interface')
  test.setTimeout(45_000)
  const profile = await mkdtemp(join(tmpdir(), 'vomate-discovery-'))
  let valid = false
  let identityRequests = 0
  const server = createServer((_request, response) => {
    identityRequests++
    response.setHeader('Content-Type', 'application/json')
    response.end(
      JSON.stringify({ app: valid ? WORKBENCH_APP : 'another-app', version: WORKBENCH_VERSION }),
    )
  })
  const replacement = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ app: WORKBENCH_APP, version: WORKBENCH_VERSION }))
  })
  const port = await listen(server)
  const nextPort = await listen(replacement)
  const suffix = randomUUID().slice(0, 8)
  const serviceType = 'vt-' + suffix
  const publisher = new Bonjour({}, (error: Error) => {
    throw error
  })
  const history: WorkbenchDiscoveryStatus[] = []
  const cacheFile = join(profile, 'workbench.json')
  const discovery = new WorkbenchDiscovery({
    serviceType,
    retryMs: 400,
    requestTimeoutMs: 300,
    cacheFile,
    onStatus: (status) => history.push(status),
  })
  const advertisement = publisher.publish({
    name: 'Mock Mac ' + suffix,
    host: 'mock-' + suffix + '.local',
    type: serviceType,
    protocol: 'tcp',
    port,
    txt: { app: WORKBENCH_APP, version: WORKBENCH_VERSION },
  })
  try {
    discovery.start()
    await expect
      .poll(() => history.some((status) => status.state === 'checking'), { timeout: 10_000 })
      .toBe(true)
    await expect
      .poll(() => history.some((status) => status.state === 'unavailable'), { timeout: 10_000 })
      .toBe(true)
    expect(history.some((status) => status.state === 'found')).toBe(false)
    const requestsBefore = identityRequests
    await new Promise((done) => setTimeout(done, 450))
    expect(identityRequests - requestsBefore).toBeLessThan(32)
    valid = true
    await expect.poll(() => discovery.snapshot().workbench?.port, { timeout: 10_000 }).toBe(port)
    await expect
      .poll(async () =>
        readFile(cacheFile, 'utf8')
          .then((text) => JSON.parse(text).port)
          .catch(() => null),
      )
      .toBe(port)

    const disconnectedFrom = history.length
    valid = false
    await expect
      .poll(() => history.slice(disconnectedFrom).some((status) => status.state === 'unavailable'))
      .toBe(true)
    await new Promise<void>((done) => advertisement.stop(() => done()))
    publisher.publish({
      name: 'Mock Mac ' + suffix,
      host: 'mock-' + suffix + '.local',
      type: serviceType,
      protocol: 'tcp',
      port: nextPort,
      txt: { app: WORKBENCH_APP, version: WORKBENCH_VERSION },
    })
    discovery.rediscover()
    await expect
      .poll(() => discovery.snapshot().workbench?.port, { timeout: 10_000 })
      .toBe(nextPort)
    expect(discovery.snapshot().state).toBe('found')
    await expect
      .poll(async () =>
        readFile(cacheFile, 'utf8')
          .then((text) => JSON.parse(text).port)
          .catch(() => null),
      )
      .toBe(nextPort)
  } finally {
    discovery.stop()
    await new Promise<void>((done) => publisher.unpublishAll(() => done()))
    publisher.destroy()
    await closeServer(server)
    await closeServer(replacement)
    await removeProfile(profile)
  }
})

test('fills discovered URLs without loading, preserves manual edits, and defers changes during capture', async () => {
  test.skip(!address, 'Needs a private LAN interface')
  test.setTimeout(60_000)
  const profile = await mkdtemp(join(tmpdir(), 'vomate-discovery-'))
  let pageRequests = 0
  const handler: RequestListener = (_request, response) => {
    if (_request.url === WORKBENCH_IDENTITY_PATH) {
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ app: WORKBENCH_APP, version: WORKBENCH_VERSION }))
      return
    }
    pageRequests++
    response.setHeader('Content-Type', 'text/html')
    response.end(
      '<!doctype html><title>Discovery capture fixture</title><style>body{margin:0;background:#2455aa;color:white;font:48px sans-serif}</style><p>Workstation</p>',
    )
  }
  const first = createServer(handler)
  const second = createServer(handler)
  const port = await listen(first)
  const nextPort = await listen(second)
  const origin = 'http://' + address + ':' + port
  const nextOrigin = 'http://' + address + ':' + nextPort
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  )
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  let app: ElectronApplication | undefined
  let revision = 10000
  try {
    app = await electron.launch({ args: ['.', '--user-data-dir=' + profile], env })
    const page = await app.firstWindow()
    const input = page.getByRole('textbox', { name: '网页地址', exact: true })
    await expect(input).toBeVisible()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    async function announce(base: string, servicePort: number) {
      await app!.evaluate(
        ({ BrowserWindow }, { channel, status }) => {
          BrowserWindow.getAllWindows()
            .find((window) => window.webContents.getType() === 'window')!
            .webContents.send(channel, status)
        },
        {
          channel: IPC_CHANNELS.workbenchDiscoveryChanged,
          status: {
            revision: revision++,
            state: 'found',
            message: '已找到 Mac 工作台',
            workbench: { name: 'Mock Mac', address: address!, port: servicePort, origin: base },
          },
        },
      )
    }
    await announce(origin, port)
    await expect(input).toHaveValue(origin + '/?mode=course')
    await expect(page.getByTestId('recording-status')).toHaveText('等待加载网页')
    expect(pageRequests).toBe(0)
    await page.getByRole('button', { name: '竖屏 9:16', exact: true }).click()
    await expect(input).toHaveValue(origin + '/?mode=portrait')
    const manual = origin + '/custom?mode=portrait'
    await input.fill(manual)
    await announce(nextOrigin, nextPort)
    await expect(input).toHaveValue(manual)
    await page.getByRole('button', { name: '横屏 16:9', exact: true }).click()
    await expect(input).toHaveValue(nextOrigin + '/?mode=course')
    await page.getByRole('button', { name: '加载网页', exact: true }).click()
    await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')

    const destination = join(profile, 'discovery-recording.mp4')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, destination)
    await page.getByRole('button', { name: '开始录制', exact: true }).click()
    await expect(page.getByTestId('recording-status')).toHaveText('正在录制')
    await announce(origin, port)
    await expect(page.getByTestId('workbench-pending')).toBeVisible()
    await expect(input).toHaveValue(nextOrigin + '/?mode=course')
    await page.waitForTimeout(1200)
    await page.getByRole('button', { name: '停止', exact: true }).click()
    await expect(page.getByText('discovery-recording.mp4', { exact: true })).toBeVisible()
    await expect(input).toHaveValue(origin + '/?mode=course')
    const capturedUrl = await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((contents) => contents.getType() === 'offscreen')!
        .getURL(),
    )
    expect(capturedUrl).toBe(nextOrigin + '/?mode=course')
    expect((await readFile(destination)).subarray(4, 8).toString()).toBe('ftyp')

    await expect(page.getByRole('button', { name: '开始录制', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: '重新加载网页' }).click()
    await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
    const cameraButton = page.getByRole('button', { name: '启动虚拟摄像头', exact: true })
    const cameraAvailable = (await cameraButton.isVisible()) && (await cameraButton.isEnabled())
    if (cameraAvailable) {
      await cameraButton.click()
      await expect(page.getByTestId('camera-status')).toHaveText('正在输出')
      await announce(nextOrigin, nextPort)
      await expect(page.getByTestId('workbench-pending')).toBeVisible()
      await expect(input).toHaveValue(origin + '/?mode=course')
      await page.getByRole('button', { name: '停止虚拟摄像头', exact: true }).click()
      await expect(input).toHaveValue(nextOrigin + '/?mode=course')
    }
    await page.getByRole('button', { name: '竖屏 9:16', exact: true }).click()
    await expect(input).toHaveValue(manual)
    await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
    await page.getByRole('button', { name: '使用发现地址', exact: true }).click()
    await expect(input).toHaveValue((cameraAvailable ? nextOrigin : origin) + '/?mode=portrait')
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('checkbox', { name: '发现工作台后自动加载网页' }).check()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('recording-status')).toHaveText('可以开始录制')
    await page.screenshot({ path: 'test-results/workbench-discovery.png' })
    expect(errors).toEqual([])
  } finally {
    if (app) {
      await app.evaluate(({ app }) => app.exit()).catch(() => undefined)
      await app.close().catch(() => undefined)
    }
    await closeServer(first)
    await closeServer(second)
    await removeProfile(profile)
  }
})
