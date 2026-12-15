import { TextureQueue, Telemetry } from './frames'
import {
  app,
  powerSaveBlocker,
  type BrowserWindow,
  type OffscreenSharedTexture,
  type WebContents,
} from 'electron'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { IPC_CHANNELS, type VirtualCameraStatus } from '../shared/types'

const runHelper = promisify(execFile)
const cameraSupported = process.platform === 'win32' && process.arch === 'x64'

export interface CameraProfile {
  resolution: 720 | 1080 | 1440
  fps: 30 | 60
}

export class VirtualCameraOutput {
  private child: ChildProcessWithoutNullStreams | null = null
  private starting = false
  private installed = false
  private componentUnavailable = false
  private installing = false
  private running = false
  private size: { width: number; height: number } | null = null
  private output: { width: number; height: number; frameRate: number } | null = null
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

  // Only an unpackaged build can use a test queue. An invalid name must never
  // silently redirect a test publisher to the user's live camera.
  private get testQueue(): string | undefined {
    const queue = app.isPackaged ? undefined : process.env.VOMATE_CAMERA_TEST_QUEUE
    if (queue && !/^Vomate\.Camera\.Test\.[a-zA-Z0-9-]{1,64}$/.test(queue))
      throw new Error('虚拟摄像头测试队列名称无效。')
    return queue
  }

  private snapshot(): VirtualCameraStatus {
    return {
      supported: cameraSupported,
      installed: this.installed,
      componentUnavailable: this.componentUnavailable,
      running: this.running,
      device: '播吧虚拟摄像头',
      acceleration: this.running ? 'gpu' : undefined,
      adapter: this.adapter,
      ...(this.output ?? this.size),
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
    if (!cameraSupported) {
      this.message = '播吧虚拟摄像头仅支持 Windows x64。'
      return this.snapshot()
    }
    if (this.running) return this.snapshot()
    try {
      const { stdout } = await runHelper(
        this.executable,
        [this.testQueue ? '--check-test' : '--check'],
        {
          windowsHide: true,
          timeout: 5000,
          maxBuffer: 4096,
        },
      )
      const { installed } = JSON.parse(stdout)
      if (typeof installed !== 'boolean') throw new Error('Invalid camera status')
      this.installed = installed
      this.componentUnavailable = false
      this.message = ''
    } catch {
      this.installed = false
      this.componentUnavailable = true
      this.message = '摄像头组件异常，请重新安装当前应用。'
    }
    return this.snapshot()
  }

  async install(): Promise<VirtualCameraStatus> {
    if (!cameraSupported || this.testQueue)
      throw new Error('当前环境不支持安装虚拟摄像头。')
    if (this.active || this.installing) throw new Error('虚拟摄像头正在使用中。')
    this.installing = true
    try {
      // Register only the bundled camera for this user, with no renderer-supplied arguments.
      let failed = false
      try {
        await runHelper(this.executable, ['--install'], {
          windowsHide: true,
          timeout: 15000,
          maxBuffer: 4096,
        })
      } catch {
        failed = true
      }
      const status = await this.status()
      if (!status.componentUnavailable && (failed || !status.installed)) {
        this.message = status.installed
          ? '修复失败，请关闭直播软件后重试。'
          : '安装失败，请关闭直播软件后重试。'
      }
      return this.snapshot()
    } finally {
      this.installing = false
    }
  }

  async start(
    source: WebContents,
    size: { width: number; height: number },
    profile?: CameraProfile,
    retry = false,
  ): Promise<VirtualCameraStatus> {
    if (this.installing) throw new Error('请等待虚拟摄像头安装完成。')
    if (this.active) throw new Error('虚拟摄像头已在启动或运行。')
    const generation = ++this.generation
    this.starting = true
    this.message = ''
    try {
      const status = await this.status()
      if (generation !== this.generation) throw new Error('虚拟摄像头启动已取消。')
      if (!status.supported || !status.installed)
        throw new Error(status.message || '请先安装播吧虚拟摄像头。')
      if (source.isDestroyed()) throw new Error('请先加载网页。')
      this.size = { width: size.width, height: size.height }
      const args = ['--gpu', String(size.width), String(size.height), String(process.pid)]
      const testQueue = this.testQueue
      if (testQueue) args.push(testQueue)
      // Texture dimensions stay native, even if the camera is scaled down.
      if (profile) {
        const { resolution, fps } = profile
        if (![720, 1080, 1440].includes(resolution) || ![30, 60].includes(fps))
          throw new Error('无效的摄像头输出规格。')
        const long = (resolution * 16) / 9
        this.output = size.width > size.height
          ? { width: long, height: resolution, frameRate: fps }
          : { width: resolution, height: long, frameRate: fps }
        args.push('--output', String(resolution), String(fps))
      }
      const child = spawn(this.executable, args, {
        windowsHide: true,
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
            if (wasRunning && !retry && !source.isDestroyed()) {
              void this.start(source, size, profile, true).catch(() => undefined)
              return
            }
            this.message = timedOut
              ? '摄像头连续超时，请手动重新启动。'
              : stderr.includes('already in use')
                ? '已有应用正在使用播吧虚拟摄像头，请先停止该输出。'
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
    this.output = null
    this.adapter = undefined
    if (this.blocker !== null && powerSaveBlocker.isStarted(this.blocker))
      powerSaveBlocker.stop(this.blocker)
    this.blocker = null
  }
}
