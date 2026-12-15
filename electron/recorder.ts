import { app, BrowserWindow, dialog, powerSaveBlocker, session, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { access, constants, lstat, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { RecordingStorage, type PendingRecording } from './recording-storage'
import { observeLiveStatus } from './live-status'
import { normalizeWebUrl } from '../shared/url'
import { VirtualCameraOutput, type CameraProfile } from './virtual-camera'
import {
  IPC_CHANNELS,
  RECORDING_LAYOUTS,
  VIDEO_FRAME_RATE,
  type PreviewBinding,
  type PreviewInfo,
  type PreviewOptions,
  type SavedRecording,
  type VideoFormat,
} from '../shared/types'

async function isWritableDirectory(directory: string): Promise<boolean> {
  if (!isAbsolute(directory)) return false
  try {
    if (!(await stat(directory)).isDirectory()) return false
    await access(directory, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** Remote pages never receive a preload bridge or share the control window's session. */
export class WebRecorder {
  private target: BrowserWindow | null = null
  private preview: PreviewInfo | null = null
  private loading: Promise<PreviewInfo> | null = null
  private loadGeneration = 0
  private readonly storage = new RecordingStorage(app.getPath('userData'))
  private recording: PendingRecording | null = null
  private blocker: number | null = null
  private controlGeneration = 0
  private sealing: Promise<void> = Promise.resolve()
  private saving = false
  private beginning = false
  private selectingDirectory = false
  private readonly recordingDirectoryFile = join(
    app.getPath('userData'),
    'recording-directory.json',
  )
  private readonly camera: VirtualCameraOutput

  constructor(
    private readonly owner: BrowserWindow,
    private readonly workbench = false,
  ) {
    this.camera = new VirtualCameraOutput(owner)
    // The renderer loses MediaRecorder on reload/crash. Keep its durable prefix.
    const detached = () => {
      this.controlGeneration++
      if (this.recording && !this.saving)
        void this.sealRecording(this.recording.id).catch(console.error)
    }
    owner.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) detached()
    })
    owner.webContents.on('render-process-gone', detached)
  }

  cameraStatus() {
    return this.camera.status()
  }

  installCamera() {
    return this.camera.install()
  }

  cameraStats() {
    return this.camera.stats()
  }

  private requirePreview(binding: PreviewBinding) {
    const preview = this.preview
    const target = this.target
    if (!preview || !target || this.loading || target.isDestroyed())
      throw new Error('请先加载网页。')
    if (
      !binding ||
      binding.previewId !== preview.previewId ||
      binding.layout !== preview.layout ||
      typeof binding.requestedUrl !== 'string' ||
      normalizeWebUrl(binding.requestedUrl) !== preview.requestedUrl ||
      target.webContents.getURL() !== preview.url
    )
      throw new Error('网页地址或画幅已变化，请重新加载。')
    return { preview, target }
  }

  startCamera(binding: PreviewBinding, output?: CameraProfile) {
    const { preview, target } = this.requirePreview(binding)
    return this.camera.start(target.webContents, preview, output)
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
    observeLiveStatus(target.webContents, this.owner.webContents, () =>
      this.target === target ? this.preview : null,
    )
    // Every shared texture must be released, including when the camera is stopped.
    target.webContents.on('paint', (event) => {
      if (!event.texture) return
      if (this.target === target) this.camera.submitTexture(event.texture)
      else event.texture.release()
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
    const invalidate = (message: string) => {
      if (this.target !== target || this.loadGeneration !== generation) return
      this.preview = null
      void this.camera.stop()
      if (!this.owner.isDestroyed()) this.owner.webContents.send(IPC_CHANNELS.previewError, message)
    }
    target.webContents.on('did-start-navigation', ({ isMainFrame, url, isSameDocument }) => {
      if (
        !isMainFrame ||
        this.loading ||
        !this.preview ||
        (isSameDocument && url === this.preview.url)
      )
        return
      invalidate('页面已跳转，请重新加载后确认录制画面。')
    })
    target.webContents.on('render-process-gone', () => invalidate('网页进程已退出，请重新加载。'))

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
          previewId: generation,
          requestedUrl: url,
          url: normalizeWebUrl(target.webContents.getURL()),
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

  async begin(format: VideoFormat, binding: PreviewBinding): Promise<string> {
    if (format !== 'mp4' && format !== 'webm') throw new Error('不支持的视频格式。')
    if (this.hasRecording || this.saving) throw new Error('还有未保存的录制。')
    const { preview } = this.requirePreview(binding)
    const generation = this.controlGeneration
    this.beginning = true
    try {
      const pending = await this.storage.create(format, preview.layout)
      try {
        if (generation !== this.controlGeneration) throw new Error('录制窗口已重载。')
        this.requirePreview(binding)
        this.blocker = powerSaveBlocker.start('prevent-app-suspension')
        this.recording = pending
        return pending.id
      } catch (error) {
        await pending.finish().catch(console.error)
        await this.storage.remove(pending.id).catch(console.error)
        throw error
      }
    } finally {
      this.beginning = false
    }
  }

  private requireRecording(id: string) {
    if (!this.recording || this.recording.id !== id) throw new Error('录制会话已失效。')
    return this.recording
  }

  async append(id: string, data: ArrayBuffer, endOfChunk = true) {
    const session = this.requireRecording(id)
    if (this.saving) throw new Error('录制已经停止。')
    try {
      await session.append(data, endOfChunk)
    } catch (error) {
      if (!this.saving) await this.sealRecording(id)
      throw error
    }
  }

  private releaseBlocker() {
    if (this.blocker !== null && powerSaveBlocker.isStarted(this.blocker))
      powerSaveBlocker.stop(this.blocker)
    this.blocker = null
  }

  async sealRecording(id: string): Promise<void> {
    if (this.recording?.id !== id) {
      await this.sealing
      await this.storage.entry(id)
      return
    }
    if (this.saving) throw new Error('正在保存录制。')
    const pending = this.recording
    this.recording = null
    this.releaseBlocker()
    // A full disk can prevent the final update. The previous checkpoint remains usable.
    this.sealing = pending.finish().catch(console.error)
    await this.sealing
  }

  getRecordingSpace() {
    return this.storage.space(this.recording?.writtenBytes)
  }

  async listRecoverableRecordings() {
    await this.sealing
    const entries = await this.storage.list()
    return entries.filter((row) => row.id !== this.recording?.id)
  }

  async getRecordingDirectory(): Promise<string> {
    try {
      const directory: unknown = JSON.parse(await readFile(this.recordingDirectoryFile, 'utf8'))
      if (typeof directory === 'string' && (await isWritableDirectory(directory))) return directory
    } catch {
      // A missing or invalid preference uses the system default.
    }
    return app.getPath('videos')
  }

  async selectRecordingDirectory(): Promise<string | null> {
    if (this.selectingDirectory) throw new Error('录制视频位置选择窗口已打开。')
    this.selectingDirectory = true
    try {
      const result = await dialog.showOpenDialog(this.owner, {
        title: '选择录制视频位置',
        defaultPath: await this.getRecordingDirectory(),
        properties: ['openDirectory', 'createDirectory'],
      })
      const selected = result.filePaths[0]
      if (result.canceled || !selected) return null
      if (!(await isWritableDirectory(selected))) throw new Error('请选择可写入的文件夹。')

      const temporaryFile = `${this.recordingDirectoryFile}.${randomUUID()}.tmp`
      try {
        await writeFile(temporaryFile, JSON.stringify(selected), { flag: 'wx', mode: 0o600 })
        await rename(temporaryFile, this.recordingDirectoryFile)
      } catch (error) {
        await rm(temporaryFile, { force: true }).catch(() => undefined)
        throw new Error('无法保存录制视频位置，请重试。', { cause: error })
      }
      return selected
    } finally {
      this.selectingDirectory = false
    }
  }

  private async exclusive<T>(operation: () => Promise<T>) {
    if (this.saving || this.beginning) throw new Error('正在处理录像，请稍候。')
    this.saving = true
    const generation = this.controlGeneration
    try {
      return await operation()
    } finally {
      this.saving = false
      if (generation !== this.controlGeneration && this.recording)
        await this.sealRecording(this.recording.id)
    }
  }

  private async chooseDestination(id: string, site: string): Promise<SavedRecording | null> {
    const { format, layout, createdAt, size, incomplete } = await this.storage.entry(id)
    if (!size) throw new Error('没有可导出的完整分段。')
    const timestamp = new Date(createdAt).toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const name =
      [site, RECORDING_LAYOUTS[layout].ratio.replace(':', 'x'), timestamp].join('-') + '.' + format
    const result = await dialog.showSaveDialog(this.owner, {
      title: incomplete
        ? '导出已恢复的片段（可能无法播放）'
        : this.workbench
          ? '保存播吧录像'
          : '保存网页录制',
      defaultPath: join(await this.getRecordingDirectory(), name),
      filters: [{ name: format.toUpperCase() + ' 视频', extensions: [format] }],
    })
    if (result.canceled || !result.filePath) return null
    let destination = result.filePath
    if (!destination.toLowerCase().endsWith('.' + format)) {
      destination += '.' + format
      // The native dialog did not confirm overwriting a different, suffixed path.
      const collision = await lstat(destination).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (collision) throw new Error('补全扩展名后已有同名文件，请改名后再试。')
    }
    return this.storage.export(id, destination)
  }

  async save(id: string, duration: number) {
    const session = this.requireRecording(id)
    if (!Number.isFinite(duration) || duration < 0) throw new Error('录制时长无效。')
    return this.exclusive(async () => {
      this.releaseBlocker()
      await session.finish(duration)
      const site = this.preview
        ? new URL(this.preview.url).hostname.replace(/[^\w.-]/g, '_')
        : '录制'
      const saved = await this.chooseDestination(id, this.workbench ? '播吧' : site)
      if (saved) this.recording = null
      return saved
    })
  }

  async exportRecovery(id: string) {
    if (this.recording) throw new Error('请先结束当前录制。')
    return this.exclusive(async () => {
      await this.sealing
      return this.chooseDestination(id, '恢复录像')
    })
  }

  async discard(id: string) {
    if (this.recording) this.requireRecording(id)
    return this.exclusive(async () => {
      await this.sealing
      const current = this.recording
      if (current) {
        this.releaseBlocker()
        await current.finish().catch(console.error)
      }
      await this.storage.remove(id)
      if (current) this.recording = null
    })
  }

  listRecordings() {
    return this.storage.history()
  }

  async reveal(id: string) {
    shell.showItemInFolder((await this.storage.savedFile(id)).path)
  }

  async openRecording(id: string) {
    const message = await shell.openPath((await this.storage.savedFile(id)).path)
    if (message) throw new Error('无法播放录像，请检查默认播放器。')
  }

  removeRecording(id: string) {
    if (this.recording) throw new Error('请先结束当前录制。')
    return this.exclusive(() => this.storage.forget(id))
  }

  relocateRecording(id: string) {
    if (this.recording) throw new Error('请先结束当前录制。')
    return this.exclusive(async () => {
      const saved = await this.storage.find(id)
      const selected = await dialog.showOpenDialog(this.owner, {
        title: '重新定位录像',
        defaultPath: saved.path,
        properties: ['openFile'],
        filters: [{ name: '录像', extensions: [saved.format] }],
      })
      if (selected.canceled || !selected.filePaths[0]) return null
      return this.storage.relocate(id, selected.filePaths[0])
    })
  }

  // The integrated workbench keeps one recorder per owner, including between
  // sessions. Release only its offscreen surface, keeping recovery state intact.
  get outputActive(): boolean {
    return this.hasRecording || this.camera.active || this.saving
  }

  releasePreview(): void {
    if (this.outputActive) return
    this.loadGeneration++
    this.preview = null
    this.loading = null
    const target = this.target
    this.target = null
    if (target && !target.isDestroyed()) target.destroy()
  }

  dispose(): void {
    this.controlGeneration++
    void this.camera.stop()
    if (this.target && !this.target.isDestroyed()) this.target.destroy()
    if (this.recording && !this.saving)
      void this.sealRecording(this.recording.id).catch(console.error)
  }
}
