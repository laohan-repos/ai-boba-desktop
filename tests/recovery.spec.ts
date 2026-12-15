/// <reference lib="dom" />
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopAPI } from '../shared/types'

test('preview binding survives redirects and a control reload seals only complete segments', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'vomate-recovery-'))
  const server = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/final' })
      res.end()
      return
    }
    res.setHeader('Content-Type', 'text/html')
    res.end('<!doctype html><title>Recording recovery</title>')
  })
  let app: ElectronApplication | undefined
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Unknown test port')
    const origin = 'http://127.0.0.1:' + address.port
    const env = Object.fromEntries(
      Object.entries(process.env).filter((pair): pair is [string, string] => pair[1] !== undefined),
    )
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    app = await electron.launch({ args: ['.', '--user-data-dir=' + profile], env })
    const page = await app.firstWindow()
    const api = await page.evaluateHandle(
      () => (window as unknown as { desktop: DesktopAPI }).desktop,
    )
    const preview = await api.evaluate(
      (desktop, url) => desktop.loadPreview({ url, layout: 'portrait' }),
      origin + '/redirect',
    )
    expect(preview).toMatchObject({ requestedUrl: origin + '/redirect', url: origin + '/final' })
    await expect(
      api.evaluate(
        (desktop, source) => desktop.beginRecording('mp4', { ...source, layout: 'landscape' }),
        preview,
      ),
    ).rejects.toThrow('重新加载')
    await expect(
      api.evaluate(
        (desktop, source) => desktop.startVirtualCamera({ ...source, requestedUrl: source.url }),
        preview,
      ),
    ).rejects.toThrow('重新加载')
    const next = await api.evaluate(
      (desktop, url) => desktop.loadPreview({ url, layout: 'portrait' }),
      origin + '/redirect',
    )
    await expect(
      api.evaluate((desktop, source) => desktop.beginRecording('mp4', source), preview),
    ).rejects.toThrow('重新加载')
    const id = await api.evaluate(async (desktop, source) => {
      const id = await desktop.beginRecording('mp4', source)
      await desktop.appendRecording(id, new Uint8Array([1, 2, 3]).buffer)
      await desktop.appendRecording(id, new Uint8Array([4, 5]).buffer, false)
      return id
    }, next)
    expect(await api.evaluate((desktop) => desktop.listRecoverableRecordings())).toEqual([])
    await expect(api.evaluate((desktop, id) => desktop.exportRecovery(id), id)).rejects.toThrow(
      '当前录制',
    )
    await page.reload()
    const recovered = await page.evaluateHandle(
      () => (window as unknown as { desktop: DesktopAPI }).desktop,
    )
    expect(
      await recovered.evaluate((desktop) => desktop.listRecoverableRecordings()),
    ).toMatchObject([{ id, size: 3, incomplete: true }])
    await recovered.evaluate((desktop, id) => desktop.sealRecording(id), id)
    const path = join(profile, 'fragment.mp4')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, path)
    const saved = await recovered.evaluate((desktop, id) => desktop.exportRecovery(id), id)
    expect(await readFile(path)).toEqual(Buffer.from([1, 2, 3]))
    expect(await recovered.evaluate((desktop) => desktop.listRecordings())).toEqual([saved])
    await recovered.evaluate((desktop, id) => desktop.discardRecording(id), id)
    expect(await recovered.evaluate((desktop) => desktop.listRecoverableRecordings())).toEqual([])
    expect(await readFile(path)).toEqual(Buffer.from([1, 2, 3]))
  } finally {
    if (app) {
      await app.evaluate(({ app }) => app.exit()).catch(() => undefined)
      await app.close().catch(() => undefined)
    }
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  }
})
