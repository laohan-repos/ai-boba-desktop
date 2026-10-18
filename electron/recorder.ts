import { app, BrowserWindow, dialog, powerSaveBlocker, session, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, open, rm, stat, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { normalizeWebUrl } from '../shared/url'
import { VirtualCameraOutput } from './virtual-camera'
import {
  IPC_CHANNELS,
  RECORDING_LAYOUTS,
  VIDEO_FRAME_RATE,
  type PreviewInfo,
  type PreviewOptions,
  type SavedRecording,
  type VideoFormat,
} from '../shared/types'

interface RecordingFile {
  id: string
  directory: string
  file: string
  handle: FileHandle | null
  queue: Promise<void>
  format: VideoFormat
  preview: PreviewInfo
  blocker: number
  writingError: Error | null
}

/** Remote pages never receive a preload bridge or share the control window's session. */
export class WebRecorder {
  private target: BrowserWindow | null = null
  private preview: PreviewInfo | null = null
  private loading: Promise<PreviewInfo> | null = null
  private loadGeneration = 0
  private recording: RecordingFile | null = null
  private saved = new Map<string, SavedRecording>()
  private saving = false
  private beginning = false
  private readonly camera: VirtualCameraOutput

  constructor(private readonly owner: BrowserWindow) {
    this.camera = new VirtualCameraOutput(owner)
  }

  cameraStatus() {
    return this.camera.status()
  }

  startCamera() {
    if (!this.preview || !this.target || this.loading || this.target.isDestroyed())
      throw new Error('请先加载网页。')
    return this.camera.start(this.target.webContents, this.preview)
  }

  stopCamera() {
    return this.camera.stop()
  }

  get hasRecording(): boolean {
    return this.recording !== null || this.beginning
  }

  async captureFrame(): Promise<Electron.WebFrameMain | null> {
    try {
      if (this.loading) await this.loading
    } catch {
      return null
    }
    if (!this.preview || !this.target || this.target.isDestroyed()) return null
    return this.target.webContents.mainFrame
  }

  load(options: PreviewOptions): Promise<PreviewInfo> {
    if (this.hasRecording || this.saving) throw new Error('请先停止并保存当前录制。')
    if (this.camera.active) throw new Error('请先停止虚拟摄像头，再切换网页或画幅。')
    if (
      !options ||
      typeof options.url !== 'string' ||
      !Object.hasOwn(RECORDING_LAYOUTS, options.layout)
    ) {
      throw new Error('录制参数无效。')
    }
    const url = normalizeWebUrl(options.url)
    const layout = RECORDING_LAYOUTS[options.layout]
    const generation = ++this.loadGeneration
    this.preview = null
    if (this.target && !this.target.isDestroyed()) this.target.destroy()

    const isolated = session.fromPartition('persist:recording-websites')
    isolated.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.setDisplayMediaRequestHandler((_request, callback) => callback(null))
    // A website cannot initiate an unattended download into the user's filesystem.
    if (isolated.listenerCount('will-download') === 0)
      isolated.on('will-download', (event) => event.preventDefault())

    const target = new BrowserWindow({
      // A small native window avoids Windows' screen-size clamp. The inverse
      // zoom and offscreen pixel scale retain the full CSS viewport and video size.
      width: layout.width / 4,
      height: layout.height / 4,
      useContentSize: true,
      show: false,
      frame: false,
      webPreferences: {
        session: isolated,
        offscreen: {
          deviceScaleFactor: 4,
          ...(process.platform === 'win32'
            ? { useSharedTexture: true, sharedTexturePixelFormat: 'nv12' as const }
            : {}),
        },
        zoomFactor: 0.25,
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        autoplayPolicy: 'no-user-gesture-required',
        spellcheck: false,
      },
    })
    this.target = target
    // Every shared texture must be released, including when the camera is stopped.
    target.webContents.on('paint', (event) => {
      if (event.texture) this.camera.submitTexture(event.texture)
    })
    target.webContents.setAudioMuted(true)
    target.webContents.setFrameRate(VIDEO_FRAME_RATE)
    target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const checkNavigation = (event: Electron.Event, nextUrl: string) => {
      try {
        normalizeWebUrl(nextUrl)
      } catch {
        event.preventDefault()
      }
    }
    target.webContents.on('will-navigate', checkNavigation)
    target.webContents.on('will-redirect', checkNavigation)
    target.webContents.on('render-process-gone', () => {
      void this.camera.stop()
      this.preview = null
      if (!this.owner.isDestroyed())
        this.owner.webContents.send(IPC_CHANNELS.previewError, '网页进程已退出，请重新加载。')
    })

    this.loading = (async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          target.loadURL(url),
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(() => {
              reject(new Error('加载超过 30 秒，请检查地址或网络后重试。'))
              if (!target.isDestroyed()) target.webContents.stop()
            }, 30_000)
          }),
        ])
        if (generation !== this.loadGeneration || target.isDestroyed())
          throw new Error('网页加载已取消。')
        this.preview = {
          url: target.webContents.getURL(),
          layout: options.layout,
          width: layout.width,
          height: layout.height,
          title: target.webContents.getTitle() || new URL(url).hostname,
        }
        return this.preview
      } catch (error) {
        if (generation === this.loadGeneration) this.preview = null
        throw new Error(`网页加载失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        clearTimeout(timeout)
        if (generation === this.loadGeneration) this.loading = null
      }
    })()
    return this.loading
  }

  async begin(format: VideoFormat): Promise<string> {
    if (format !== 'mp4' && format !== 'webm') throw new Error('不支持的视频格式。')
    if (!this.preview || !this.target || this.target.isDestroyed())
      throw new Error('请先加载网页。')
    if (this.hasRecording) throw new Error('还有未保存的录制。')
    // Reserve immediately, so concurrent IPC calls cannot create multiple recordings.
    this.beginning = true
    let directory: string | null = null
    try {
      directory = await mkdtemp(join(app.getPath('temp'), 'vomate-recording-'))
      const file = join(directory, `video.${format}`)
      const handle = await open(file, 'wx')
      const id = randomUUID()
      this.recording = {
        id,
        directory,
        file,
        handle,
        format,
        preview: { ...this.preview },
        queue: Promise.resolve(),
        blocker: powerSaveBlocker.start('prevent-app-suspension'),
        writingError: null,
      }
      return id
    } catch (error) {
      if (directory) await this.removeTemporaryDirectory(directory)
      throw error
    } finally {
      this.beginning = false
    }
  }

  append(id: string, data: ArrayBuffer): Promise<void> {
    const recording = this.requireRecording(id)
    if (!recording.handle || this.saving) throw new Error('录制已经停止。')
    if (!(data instanceof ArrayBuffer) || data.byteLength > 32 * 1024 * 1024)
      throw new Error('视频分段数据无效。')
    if (recording.writingError) throw recording.writingError
    const buffer = Buffer.from(data)
    const written = recording.queue.then(async () => {
      if (!recording.handle) throw new Error('录制文件已关闭。')
      await recording.handle.writeFile(buffer)
    })
    // Keep the rejection handled while retaining the actual error for save/retry.
    recording.queue = written.catch((error: unknown) => {
      recording.writingError = error instanceof Error ? error : new Error(String(error))
    })
    return written
  }

  async save(id: string, duration: number): Promise<SavedRecording | null> {
    const recording = this.requireRecording(id)
    if (this.saving) throw new Error('正在保存录制。')
    if (!Number.isFinite(duration) || duration < 0) throw new Error('录制时长无效。')
    this.saving = true
    try {
      await recording.queue
      if (recording.writingError) throw recording.writingError
      if (recording.handle) {
        await recording.handle.sync()
        await recording.handle.close()
        recording.handle = null
      }
      if (powerSaveBlocker.isStarted(recording.blocker)) powerSaveBlocker.stop(recording.blocker)
      if ((await stat(recording.file)).size === 0) throw new Error('录制没有生成视频，请重新录制。')
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const site = new URL(recording.preview.url).hostname.replace(/[^\w.-]/g, '_')
      const defaultName = `${site}-${RECORDING_LAYOUTS[recording.preview.layout].ratio.replace(':', 'x')}-${timestamp}.${recording.format}`
      const result = await dialog.showSaveDialog(this.owner, {
        title: '保存网页录制',
        defaultPath: join(app.getPath('videos'), defaultName),
        filters: [
          { name: recording.format.toUpperCase() + ' 视频', extensions: [recording.format] },
        ],
      })
      if (result.canceled || !result.filePath) return null
      // Only the main-process native save dialog can choose a destination path.
      const destination = result.filePath.toLowerCase().endsWith(`.${recording.format}`)
        ? result.filePath
        : `${result.filePath}.${recording.format}`
      await copyFile(recording.file, destination)
      const saved: SavedRecording = {
        id,
        name: basename(destination),
        path: destination,
        size: (await stat(destination)).size,
        duration,
        layout: recording.preview.layout,
        format: recording.format,
      }
      this.saved.set(id, saved)
      await this.releaseRecording(recording)
      return saved
    } finally {
      this.saving = false
    }
  }

  async discard(id: string): Promise<void> {
    if (this.saving) throw new Error('正在保存录制。')
    await this.releaseRecording(this.requireRecording(id))
  }

  reveal(id: string): void {
    const recording = this.saved.get(id)
    if (!recording) throw new Error('找不到这个录制文件。')
    shell.showItemInFolder(recording.path)
  }

  dispose(): void {
    void this.camera.stop()
    if (this.target && !this.target.isDestroyed()) this.target.destroy()
    if (this.recording) void this.releaseRecording(this.recording).catch(console.error)
  }

  private requireRecording(id: string): RecordingFile {
    if (!this.recording || this.recording.id !== id) throw new Error('录制会话已失效。')
    return this.recording
  }

  private async releaseRecording(recording: RecordingFile): Promise<void> {
    await recording.queue
    if (recording.handle) {
      await recording.handle.close()
      recording.handle = null
    }
    if (powerSaveBlocker.isStarted(recording.blocker)) powerSaveBlocker.stop(recording.blocker)
    await this.removeTemporaryDirectory(recording.directory)
    if (this.recording === recording) this.recording = null
  }

  private async removeTemporaryDirectory(directory: string): Promise<void> {
    const safe = resolve(directory)
    if (
      dirname(safe) !== resolve(app.getPath('temp')) ||
      !basename(safe).startsWith('vomate-recording-')
    ) {
      throw new Error('Unexpected temporary directory')
    }
    await rm(safe, { recursive: true, force: true })
  }
}
