import { TextureQueue, Telemetry } from './frames'
import {
  app,
  powerSaveBlocker,
  type BrowserWindow,
  type OffscreenSharedTexture,
  type WebContents,
} from 'electron'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { IPC_CHANNELS, type VirtualCameraStatus } from '../shared/types'

export class VirtualCameraOutput {
  private child: ChildProcessWithoutNullStreams | null = null
  private starting = false
  private installed = false
  private running = false
  private size: { width: number; height: number } | null = null
  private message = ''
  private blocker: number | null = null
  private telemetry = new Telemetry()
  private watchdog?: ReturnType<typeof setInterval>
  private generation = 0
  private frames = new TextureQueue<OffscreenSharedTexture>((frame, seq) => {
    const descriptor = Buffer.alloc(16)
    frame.textureInfo.handle.ntHandle!.copy(descriptor, 0)
    descriptor.writeUInt32LE(seq, 8)
    this.child!.stdin.write(descriptor)
  })
  stats() {
    return this.running ? this.telemetry.snapshot() : null
  }
  private adapter: string | undefined

  constructor(private readonly owner: BrowserWindow) {}

  get active(): boolean {
    return this.child !== null || this.starting
  }

  private get executable(): string {
    return app.isPackaged
      ? join(process.resourcesPath, 'virtual-camera', 'vomate-camera.exe')
      : join(app.getAppPath(), 'native', 'bin', 'vomate-camera.exe')
  }

  private snapshot(): VirtualCameraStatus {
    return {
      supported: process.platform === 'win32',
      installed: this.installed,
      running: this.running,
      device: 'OBS Virtual Camera',
      acceleration: this.running ? 'gpu' : undefined,
      adapter: this.adapter,
      ...this.size,
      message: this.message || undefined,
    }
  }

  submitTexture(texture: OffscreenSharedTexture): void {
    const child = this.child
    if (!child || child.stdin.destroyed || child.stdin.writableEnded) {
      texture.release()
      return
    }
    const info = texture.textureInfo
    const handle = info.handle.ntHandle
    if (
      String(info.pixelFormat) !== 'nv12' ||
      !handle ||
      handle.length !== 8 ||
      info.widgetType !== 'frame' ||
      info.visibleRect.x !== 0 ||
      info.visibleRect.y !== 0 ||
      info.visibleRect.width !== this.size?.width ||
      info.visibleRect.height !== this.size?.height
    ) {
      texture.release()
      return
    }
    this.telemetry.input++
    if (this.frames.submit(texture)) this.telemetry.replaced++
  }

  private notify(): void {
    if (!this.owner.isDestroyed())
      this.owner.webContents.send(IPC_CHANNELS.virtualCameraChanged, this.snapshot())
  }

  async status(): Promise<VirtualCameraStatus> {
    if (process.platform !== 'win32') {
      this.message = '虚拟摄像头目前支持 Windows。'
      return this.snapshot()
    }
    try {
      await access(this.executable)
      const output = await new Promise<string>((resolve, reject) => {
        execFile(
          this.executable,
          ['--check'],
          { windowsHide: true, timeout: 5000, maxBuffer: 4096 },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        )
      })
      this.installed = JSON.parse(output).installed === true
      if (!this.installed) this.message = '请安装 OBS Studio 的虚拟摄像头驱动，再点击重新检测。'
      else if (!this.active) this.message = ''
    } catch {
      this.installed = false
      this.message = '虚拟摄像头组件不可用，请先运行 npm run build:camera。'
    }
    return this.snapshot()
  }

  async start(
    source: WebContents,
    size: { width: number; height: number },
    previousPid?: number,
  ): Promise<VirtualCameraStatus> {
    if (this.active) throw new Error('虚拟摄像头已在启动或运行。')
    const generation = ++this.generation
    this.starting = true
    this.message = ''
    try {
      const status = await this.status()
      if (generation !== this.generation) throw new Error('虚拟摄像头启动已取消。')
      if (!status.supported || !status.installed) throw new Error(status.message)
      if (source.isDestroyed()) throw new Error('请先加载网页。')
      this.size = { width: size.width, height: size.height }
      const args = ['--gpu', String(size.width), String(size.height), String(process.pid)]
      // Tests use an isolated queue so they cannot interrupt an active live output.
      const testQueue = app.isPackaged ? undefined : process.env.VOMATE_CAMERA_TEST_QUEUE
      if (testQueue?.startsWith('Vomate.Camera.Test.')) args.push(testQueue)
      const child = spawn(this.executable, args, {
        windowsHide: true,
        env: { ...process.env, VOMATE_CAMERA_PREVIOUS_PID: String(previousPid ?? 0) },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      this.child = child
      this.telemetry = new Telemetry()
      this.blocker = powerSaveBlocker.start('prevent-app-suspension')
      await new Promise<void>((resolve, reject) => {
        let timedOut = false
        let stderr = ''
        let stdout = ''
        const timeout = setTimeout(() => {
          reject(new Error('虚拟摄像头启动超时，请重新加载网页后重试。'))
          if (this.child === child) this.message = '虚拟摄像头启动超时，请重试。'
        }, 8000)
        child.stderr.on('data', (data: Buffer) => {
          stderr = (stderr + data.toString('utf8')).slice(-4096)
        })
        child.stdout.on('data', (data: Buffer) => {
          if (this.child !== child || this.generation !== generation) return
          stdout += data.toString('utf8')
          const lines = stdout.split('\n')
          stdout = lines.pop()!.slice(-4096)
          for (const entry of lines) {
            const line = entry.trim()
            if (line === 'READY' && !source.isDestroyed()) {
              // invalidate() only repaints the bitmap backing on static OSR pages.
              // Restart the capturer to request a fresh shared GPU texture.
              source.stopPainting()
              source.startPainting()
            }
            if (line.startsWith('FRAME ')) {
              const [, seq, gpu] = line.split(' ')
              const ms = this.frames.ack(Number(seq))
              if (ms !== undefined) this.telemetry.ack(ms, Number(gpu))
            }
            if (line.startsWith('STATS ')) {
              const [, published, updated] = line.split(' ')
              this.telemetry.published = Number(published)
              this.telemetry.updated = Number(updated)
            }
            if (line.startsWith('GPU ')) this.adapter = line.slice(4)
            if (line === 'STREAMING') {
              clearTimeout(timeout)
              this.running = true
              this.watchdog = setInterval(() => {
                const sent = this.frames.pendingSince
                if (this.child !== child || sent === undefined || performance.now() - sent < 2000)
                  return
                clearInterval(this.watchdog)
                // Keep the pending texture until the blocked GPU process has actually exited.
                timedOut = true
                child.kill()
              }, 250)
              this.starting = false
              this.notify()
              resolve()
            }
          }
        })
        child.stdin.on('error', () => {
          /* Process exit reports the useful native error. */
        })
        child.once('error', (error) => {
          clearTimeout(timeout)
          reject(error)
        })
        child.once('exit', (code) => {
          clearTimeout(timeout)
          if (this.child !== child) return
          const wasRunning = this.running
          this.cleanup()
          if (generation === this.generation && (timedOut || code !== 0)) {
            // The native synchronization call can also time out before the JS watchdog fires.
            if (wasRunning && !previousPid && child.pid && !source.isDestroyed()) {
              void this.start(source, size, child.pid).catch(() => undefined)
              return
            }
            this.message = timedOut
              ? '摄像头连续超时，请手动重新启动。'
              : stderr.includes('already in use')
                ? 'OBS Virtual Camera 正被其他程序输出，请先停止其他虚拟摄像头输出后重试。'
                : stderr.trim() || 'GPU 虚拟摄像头进程已退出，请重新启动。'
          }
          this.notify()
          reject(new Error(this.message || '虚拟摄像头已停止。'))
        })
      })
      return this.snapshot()
    } catch (error) {
      if (generation !== this.generation) throw error
      await this.stop()
      this.message = error instanceof Error ? error.message : String(error)
      this.notify()
      throw error
    } finally {
      if (generation === this.generation) this.starting = false
    }
  }

  async stop(): Promise<VirtualCameraStatus> {
    ++this.generation
    clearInterval(this.watchdog)
    const child = this.child
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          child.kill()
        }, 2000)
        child.once('exit', () => {
          clearTimeout(timeout)
          resolve()
        })
        child.stdin.end()
      })
    }
    if (this.child === child) this.cleanup()
    this.notify()
    return this.snapshot()
  }

  private cleanup(): void {
    clearInterval(this.watchdog)
    this.frames.clear()
    this.child = null
    this.running = false
    this.starting = false
    this.size = null
    this.adapter = undefined
    if (this.blocker !== null && powerSaveBlocker.isStarted(this.blocker))
      powerSaveBlocker.stop(this.blocker)
    this.blocker = null
  }
}
