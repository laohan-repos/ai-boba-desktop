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
  private pending: { sequence: number; texture: OffscreenSharedTexture } | null = null
  private sequence = 0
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
    if (!child || this.pending || child.stdin.destroyed || child.stdin.writableEnded) {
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
    const sequence = (this.sequence = (this.sequence + 1) >>> 0)
    const descriptor = Buffer.alloc(16)
    handle.copy(descriptor, 0)
    descriptor.writeUInt32LE(sequence, 8)
    // Keep the handle and capture buffer alive until the GPU readback is acknowledged.
    this.pending = { sequence, texture }
    child.stdin.write(descriptor)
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
  ): Promise<VirtualCameraStatus> {
    if (this.active) throw new Error('虚拟摄像头已在启动或运行。')
    this.starting = true
    this.message = ''
    try {
      const status = await this.status()
      if (!status.supported || !status.installed) throw new Error(status.message)
      if (source.isDestroyed()) throw new Error('请先加载网页。')
      this.size = { width: size.width, height: size.height }
      const args = ['--gpu', String(size.width), String(size.height), String(process.pid)]
      // Tests use an isolated queue so they cannot interrupt an active live output.
      const testQueue = app.isPackaged ? undefined : process.env.VOMATE_CAMERA_TEST_QUEUE
      if (testQueue?.startsWith('Vomate.Camera.Test.')) args.push(testQueue)
      const child = spawn(this.executable, args, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      this.child = child
      this.blocker = powerSaveBlocker.start('prevent-app-suspension')
      await new Promise<void>((resolve, reject) => {
        let stderr = ''
        let stdout = ''
        const timeout = setTimeout(() => {
          reject(new Error('虚拟摄像头启动超时，请重新加载网页后重试。'))
          void this.stop()
        }, 8000)
        child.stderr.on('data', (data: Buffer) => {
          stderr = (stderr + data.toString('utf8')).slice(-4096)
        })
        child.stdout.on('data', (data: Buffer) => {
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
            if (line.startsWith('FRAME ') && Number(line.slice(6)) === this.pending?.sequence) {
              this.pending!.texture.release()
              this.pending = null
            }
            if (line.startsWith('GPU ')) this.adapter = line.slice(4)
            if (line === 'STREAMING') {
              clearTimeout(timeout)
              this.running = true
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
          this.cleanup()
          if (code !== 0)
            this.message = stderr.includes('already in use')
              ? 'OBS Virtual Camera 正被其他程序输出，请先停止其他虚拟摄像头输出后重试。'
              : stderr.trim() || 'GPU 虚拟摄像头进程已退出，请重新启动。'
          this.notify()
          reject(new Error(stderr.trim() || '虚拟摄像头已停止。'))
        })
      })
      return this.snapshot()
    } catch (error) {
      await this.stop()
      this.message = error instanceof Error ? error.message : String(error)
      this.notify()
      throw error
    } finally {
      this.starting = false
    }
  }

  async stop(): Promise<VirtualCameraStatus> {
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
    this.pending?.texture.release()
    this.pending = null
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
