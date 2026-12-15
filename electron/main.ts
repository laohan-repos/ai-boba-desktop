import { createTray } from './tray'
import { registerRemote } from './remote-ipc'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  powerMonitor,
  shell,
  systemPreferences,
} from 'electron'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { IPC_CHANNELS, type AppInfo } from '../shared/types'
import { WebRecorder } from './recorder'
import { WorkbenchDiscovery } from './workbench-discovery'

// Keep the package name and existing user data directory across the display rename.
app.setName('播吧伴侣')

const directory = fileURLToPath(new URL('.', import.meta.url))
const devServerUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const iconPath = devServerUrl
  ? join(app.getAppPath(), 'public', 'vomate-logo.png')
  : join(directory, '../renderer/vomate-logo.png')
let mainWindow: BrowserWindow | null = null
if (!app.requestSingleInstanceLock()) app.exit(0)
let tray: ReturnType<typeof createTray> | null = null
app.on('second-instance', () => tray?.restore())
let recorder: WebRecorder | null = null
let workbenchDiscovery: WorkbenchDiscovery | null = null
const externalHosts = new Set([
  'www.electronjs.org',
  'electron-vite.org',
  'react.dev',
  'ui.shadcn.com',
  'tailwindcss.com',
  'www.radix-ui.com',
  'lucide.dev',
])

function isTrustedSender(url: string): boolean {
  try {
    if (devServerUrl) return new URL(url).origin === new URL(devServerUrl).origin
    return url === new URL('../renderer/index.html', import.meta.url).href
  } catch {
    return false
  }
}

function supportsSystemAudio(): boolean {
  if (process.platform !== 'darwin') return process.platform === 'win32'
  const [major, minor] = process.getSystemVersion().split('.').map(Number)
  return major > 14 || (major === 14 && minor >= 2)
}

function registerIPC(): void {
  const authorize = (event: Electron.IpcMainInvokeEvent) => {
    if (
      !mainWindow ||
      event.sender.id !== mainWindow.webContents.id ||
      event.senderFrame !== event.sender.mainFrame ||
      !isTrustedSender(event.senderFrame?.url ?? '')
    ) {
      throw new Error('Untrusted sender')
    }
    if (!recorder) throw new Error('Recorder unavailable')
    return recorder
  }
  registerRemote(authorize, () => mainWindow)
  ipcMain.handle(IPC_CHANNELS.trayState, (event, state) => {
    authorize(event)
    tray?.update(state)
  })
  ipcMain.handle(IPC_CHANNELS.metrics, (event) => {
    const camera = authorize(event).cameraStats()
    const processes = app.getAppMetrics().map(({ pid, type, cpu, memory }) => ({
      pid,
      type,
      cpu: cpu.percentCPUUsage,
      memoryKiB: memory.workingSetSize,
    }))
    return { camera, processes }
  })
  ipcMain.handle(IPC_CHANNELS.getRecordingSpace, (event) => authorize(event).getRecordingSpace())
  ipcMain.handle(IPC_CHANNELS.listRecoverableRecordings, (event) =>
    authorize(event).listRecoverableRecordings(),
  )
  ipcMain.handle(IPC_CHANNELS.listRecordings, (event) => authorize(event).listRecordings())
  ipcMain.handle(IPC_CHANNELS.sealRecording, (event, id) => authorize(event).sealRecording(id))
  ipcMain.handle(IPC_CHANNELS.exportRecovery, (event, id) => authorize(event).exportRecovery(id))
  ipcMain.handle(IPC_CHANNELS.openRecording, (event, id) => authorize(event).openRecording(id))
  ipcMain.handle(IPC_CHANNELS.removeRecording, (event, id) => authorize(event).removeRecording(id))
  ipcMain.handle(IPC_CHANNELS.relocateRecording, (event, id) =>
    authorize(event).relocateRecording(id),
  )
  ipcMain.handle(IPC_CHANNELS.appInfo, (event): AppInfo => {
    authorize(event)
    return {
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      systemAudioSupported: supportsSystemAudio(),
      versions: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
      },
    }
  })

  ipcMain.handle(IPC_CHANNELS.selectDirectory, async (event): Promise<string | null> => {
    authorize(event)
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) throw new Error('Window unavailable')
    const result = await dialog.showOpenDialog(window, {
      title: '选择项目目录',
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  ipcMain.handle(IPC_CHANNELS.getRecordingDirectory, (event) =>
    authorize(event).getRecordingDirectory(),
  )
  ipcMain.handle(IPC_CHANNELS.selectRecordingDirectory, (event) =>
    authorize(event).selectRecordingDirectory(),
  )
  ipcMain.handle(IPC_CHANNELS.loadPreview, (event, options) => authorize(event).load(options))
  ipcMain.handle(IPC_CHANNELS.beginRecording, (event, format, binding) =>
    authorize(event).begin(format, binding),
  )
  ipcMain.handle(IPC_CHANNELS.appendRecording, (event, id, data, end) =>
    authorize(event).append(id, data, end),
  )
  ipcMain.handle(IPC_CHANNELS.saveRecording, (event, id, duration) =>
    authorize(event).save(id, duration),
  )
  ipcMain.handle(IPC_CHANNELS.discardRecording, (event, id) => authorize(event).discard(id))
  ipcMain.handle(IPC_CHANNELS.revealRecording, (event, id) => authorize(event).reveal(id))
  ipcMain.handle(IPC_CHANNELS.virtualCameraStatus, (event) => authorize(event).cameraStatus())
  ipcMain.handle(IPC_CHANNELS.virtualCameraInstall, (event) => authorize(event).installCamera())
  ipcMain.handle(IPC_CHANNELS.virtualCameraStart, (event, binding, output) =>
    authorize(event).startCamera(binding, output),
  )
  ipcMain.handle(IPC_CHANNELS.virtualCameraStop, (event) => authorize(event).stopCamera())
  ipcMain.handle(IPC_CHANNELS.workbenchDiscoveryStatus, (event) => {
    authorize(event)
    return workbenchDiscovery!.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.workbenchRediscover, (event) => {
    authorize(event)
    return workbenchDiscovery!.rediscover()
  })
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 880,
    minWidth: 1000,
    minHeight: 720,
    title: app.getName(),
    icon: iconPath,
    backgroundColor: '#f4f7f6',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(directory, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
  mainWindow = window
  recorder = new WebRecorder(window)
  tray = createTray(window, iconPath)
  workbenchDiscovery?.start()

  window.once('ready-to-show', () => window.show())
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url)
      if (target.protocol === 'https:' && externalHosts.has(target.hostname)) {
        void shell.openExternal(target.href).catch(console.error)
      }
    } catch {
      // Invalid URLs are denied as well.
    }
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedSender(url)) event.preventDefault()
  })
  window.webContents.session.setPermissionRequestHandler(
    (contents, permission, callback, details) => {
      if (window.isDestroyed() || contents.id !== window.webContents.id) {
        callback(false)
        return
      }
      if (permission !== 'media') {
        callback(permission === 'display-capture' || permission === 'fullscreen')
        return
      }
      const trustedMediaRequest =
        details.isMainFrame && isTrustedSender(details.requestingUrl) && 'mediaTypes' in details
      if (!trustedMediaRequest) {
        callback(false)
        return
      }
      // Electron 44 also routes display requests here, with no device media types.
      if (details.mediaTypes?.length === 0) {
        callback(true)
        return
      }
      const microphone = details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'
      if (!microphone || process.platform !== 'darwin') {
        callback(microphone)
        return
      }
      void systemPreferences.askForMediaAccess('microphone').then(callback, () => callback(false))
    },
  )
  window.webContents.session.setPermissionCheckHandler(
    (contents, permission, _requestingOrigin, details) =>
      !window.isDestroyed() &&
      contents?.id === window.webContents.id &&
      (permission === 'media'
        ? details.isMainFrame &&
          details.mediaType === 'audio' &&
          isTrustedSender(details.requestingUrl ?? '')
        : permission === 'display-capture' || permission === 'fullscreen'),
  )
  window.webContents.session.setDisplayMediaRequestHandler(async (request, callback) => {
    if (
      request.frame !== window.webContents.mainFrame ||
      (request.audioRequested && (!request.userGesture || !supportsSystemAudio())) ||
      !request.videoRequested ||
      !isTrustedSender(request.frame?.url ?? '') ||
      !recorder
    ) {
      callback(null)
      return
    }
    const frame = await recorder.captureFrame()
    if (!frame || window.isDestroyed()) {
      callback(null)
      return
    }
    try {
      callback(request.audioRequested ? { video: frame, audio: 'loopback' } : { video: frame })
    } catch {
      callback(null)
    }
  })
  window.on('close', (event) => {
    if (recorder?.hasRecording) {
      event.preventDefault()
      tray?.restore()
      void dialog.showMessageBox(window, {
        type: 'info',
        title: '录制尚未保存',
        message: '请先停止并保存录制，或丢弃未保存的视频，再关闭窗口。',
      })
    }
  })
  window.on('closed', () => {
    workbenchDiscovery?.stop()
    recorder?.dispose()
    recorder = null
    mainWindow = null
    tray = null
  })

  const loaded = devServerUrl
    ? window.loadURL(devServerUrl)
    : window.loadFile(join(directory, '../renderer/index.html'))
  void loaded.catch((error: unknown) => {
    console.error('Failed to load the application:', error)
  })
}

app.whenReady().then(() => {
  app.setAppUserModelId('com.vomate.desktop')
  if (!app.isPackaged) app.dock?.setIcon(iconPath)
  workbenchDiscovery = new WorkbenchDiscovery({
    cacheFile: join(app.getPath('userData'), 'workbench.json'),
    onStatus: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.workbenchDiscoveryChanged, status)
      }
    },
  })
  powerMonitor.on('suspend', () => workbenchDiscovery?.stop())
  powerMonitor.on('resume', () => {
    if (mainWindow && !mainWindow.isDestroyed()) workbenchDiscovery?.rediscover()
  })
  registerIPC()
  createWindow()
  app.on('activate', () => {
    if (!mainWindow) createWindow()
    else tray?.restore()
  })
})

app.on('will-quit', () => workbenchDiscovery?.stop())

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
