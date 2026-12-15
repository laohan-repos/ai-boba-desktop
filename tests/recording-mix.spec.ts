/// <reference lib="dom" />
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { DesktopAPI } from '../shared/types'

test('mixes both sources, locks settings and releases every input on failure or disconnect', async () => {
  test.setTimeout(60_000)
  let app: ElectronApplication | undefined
  const profile = await mkdtemp(join(tmpdir(), 'boba-mix-'))
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end('<title>Mix test</title><body style="background:#338844">Preview</body>')
  })
  try {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No preview port')
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (v): v is [string, string] =>
          v[1] !== undefined && !['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL'].includes(v[0]),
      ),
    )
    app = await electron.launch({ args: ['.', '--user-data-dir=' + profile], env })
    const page = await app.firstWindow()
    const info = await page.evaluate(() =>
      (window as unknown as { desktop: DesktopAPI }).desktop.getAppInfo(),
    )
    test.skip(!info.systemAudioSupported, 'Platform does not support system audio')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const status = page.getByTestId('recording-status')
    await page
      .getByRole('textbox', { name: '网页地址', exact: true })
      .fill('http://127.0.0.1:' + address.port)
    await button('加载网页').click()
    await expect(status).toHaveText('可以开始录制')
    const fixture = await page.evaluateHandle(() => {
      const media = navigator.mediaDevices
      const state = {
        tracks: [] as MediaStreamTrack[],
        requests: [] as MediaStreamConstraints[],
        deny: true,
        delayed: false,
        allow: () => {},
      }
      const context = new AudioContext()
      const tone = async (left: number, right: number) => {
        const output = context.createMediaStreamDestination()
        const stereo = context.createChannelMerger(2)
        for (const [side, frequency] of [left, right].entries()) {
          const oscillator = context.createOscillator()
          oscillator.frequency.value = frequency
          oscillator.connect(stereo, 0, side)
          oscillator.start()
        }
        stereo.connect(output)
        await context.resume()
        const track = output.stream.getAudioTracks()[0]
        state.tracks.push(track)
        return output.stream
      }
      const device = {
        deviceId: 'mix-input',
        groupId: 'test',
        kind: 'audioinput' as const,
        label: '测试麦克风',
      }
      media.enumerateDevices = async () => [{ ...device, toJSON: () => device }]
      media.getDisplayMedia = async () => tone(220, 440)
      media.getUserMedia = async (options) => {
        state.requests.push(options ?? {})
        if (state.deny) throw new DOMException('No audio input', 'NotFoundError')
        if (state.delayed) await new Promise<void>((done) => (state.allow = done))
        return tone(330, 660)
      }
      return state
    })
    const released = async () =>
      fixture.evaluate((s) => s.tracks.every((t) => t.readyState === 'ended'))
    const settings = async () => {
      await button('设置').click()
      await page.getByRole('tab', { name: '声音', exact: true }).click()
    }
    await settings()
    const both = page.getByRole('radio', { name: '电脑声音 + 麦克风', exact: true })
    await both.check()
    await page
      .getByRole('combobox', { name: '音频输入设备', exact: true })
      .selectOption('mix-input')
    await page.getByRole('combobox', { name: '声道', exact: true }).selectOption('right')
    expect(await fixture.evaluate((s) => s.tracks.length + s.requests.length)).toBe(0)

    // Failure to acquire the second input must close the first one.
    await button('开始试音').click()
    await expect(page.getByText(/所选音频输入设备已不可用/)).toBeVisible()
    expect(await released()).toBe(true)
    await fixture.evaluate((s) => {
      s.deny = false
      s.delayed = true
    })
    await button('开始试音').click()
    await expect.poll(() => fixture.evaluate((s) => s.requests.length)).toBe(2)
    await button('取消试音').click()
    expect(await released()).toBe(true)
    await fixture.evaluate((s) => {
      s.delayed = false
      s.allow()
    })
    await expect.poll(() => fixture.evaluate((s) => s.tracks.length)).toBe(3)
    await expect.poll(released).toBe(true)
    await button('开始试音').click()
    await expect(button('结束试音')).toBeVisible()
    await fixture.evaluate((s) => s.tracks.at(-2)?.dispatchEvent(new Event('ended')))
    await expect(page.getByText('设备已断开，请检查音源。')).toBeVisible()
    expect(await released()).toBe(true)
    await page.keyboard.press('Escape')

    await app.evaluate(
      ({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      },
      join(profile, 'mixed'),
    )
    await button('开始录制').click()
    await expect(status).toHaveText('正在录制')
    expect(await fixture.evaluate((s) => s.requests.at(-1))).toMatchObject({
      audio: { deviceId: { exact: 'mix-input' } },
    })
    await settings()
    await expect(both).toBeChecked()
    await expect(page.getByRole('radio', { name: '不录声音' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(1200)
    await fixture.evaluate((s) => s.tracks.at(-1)?.dispatchEvent(new Event('ended')))
    const saved = page.getByText(/^mixed\.(mp4|webm)$/)
    await expect(saved).toBeVisible()
    await expect.poll(released).toBe(true)
    const file = await readFile(join(profile, (await saved.textContent())!))
    const result = await page.evaluate(async (base64) => {
      const context = new AudioContext()
      try {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
        const audio = await context.decodeAudioData(bytes.buffer)
        const samples = audio.getChannelData(0)
        // Compare short windows so independent clocks cannot cancel a tone across the clip.
        const length = Math.floor(audio.sampleRate / 10)
        const tones = [220, 330, 440, 660].map((hz) => {
          let peak = 0
          for (let start = 0; start + length <= samples.length; start += length) {
            let re = 0,
              im = 0
            for (let i = 0; i < length; i++) {
              const angle = (2 * Math.PI * hz * i) / audio.sampleRate
              re += samples[start + i] * Math.cos(angle)
              im += samples[start + i] * Math.sin(angle)
            }
            peak = Math.max(peak, (2 * Math.hypot(re, im)) / length)
          }
          return peak
        })
        return { channels: audio.numberOfChannels, tones }
      } finally {
        await context.close()
      }
    }, file.toString('base64'))
    expect(result.channels).toBe(1)
    for (const value of result.tones.slice(0, 2)) expect(value).toBeLessThan(0.1)
    for (const value of result.tones.slice(2)) expect(value).toBeGreaterThan(0.2)
  } finally {
    if (app) {
      await app.evaluate(({ app }) => app.exit()).catch(() => undefined)
      await app.close().catch(() => undefined)
    }
    await new Promise<void>((done) => server.close(() => done()))
    if (
      dirname(resolve(profile)) === resolve(tmpdir()) &&
      basename(profile).startsWith('boba-mix-')
    ) {
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
})
