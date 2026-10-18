import { app, BrowserWindow, dialog, ipcMain, powerMonitor, shell } from 'electron'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { IPC_CHANNELS, type AppInfo } from '../shared/types'
import { WebRecorder } from './recorder'
import { WorkbenchDiscovery } from './workbench-discovery'
import { DEFAULT_WORKBENCH_ORIGIN } from '../shared/workbench'

const directory = fileURLToPath(new URL('.', import.meta.url))
const devServerUrl = process.env.ELECTRON_RENDERER_URL
let mainWindow: BrowserWindow | null = null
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
  'obsproject.com',
])

function isTrustedSender(url: string): boolean {
  try {
    if (devServerUrl) return new URL(url).origin === new URL(devServerUrl).origin
    return url === new URL('../renderer/index.html', import.meta.url).href
  } catch {
    return false
  }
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
  ipcMain.handle(IPC_CHANNELS.appInfo, (event): AppInfo => {
    authorize(event)
    return {
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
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
  ipcMain.handle(IPC_CHANNELS.loadPreview, (event, options) => authorize(event).load(options))
  ipcMain.handle(IPC_CHANNELS.beginRecording, (event, format) => authorize(event).begin(format))
  ipcMain.handle(IPC_CHANNELS.appendRecording, (event, id, data) =>
    authorize(event).append(id, data),
  )
  ipcMain.handle(IPC_CHANNELS.saveRecording, (event, id, duration) =>
    authorize(event).save(id, duration),
  )
  ipcMain.handle(IPC_CHANNELS.discardRecording, (event, id) => authorize(event).discard(id))
  ipcMain.handle(IPC_CHANNELS.revealRecording, (event, id) => authorize(event).reveal(id))
  ipcMain.handle(IPC_CHANNELS.virtualCameraStatus, (event) => authorize(event).cameraStatus())
  ipcMain.handle(IPC_CHANNELS.virtualCameraStart, (event) => authorize(event).startCamera())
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
    title: 'Vomate · 网页录屏',
    backgroundColor: '#fafafa',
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
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback) => {
    callback(
      contents.id === window.webContents.id &&
        (permission === 'display-capture' || permission === 'media' || permission === 'fullscreen'),
    )
  })
  window.webContents.session.setPermissionCheckHandler(
    (contents, permission) =>
      contents?.id === window.webContents.id &&
      (permission === 'display-capture' || permission === 'media' || permission === 'fullscreen'),
  )
  window.webContents.session.setDisplayMediaRequestHandler(async (request, callback) => {
    if (
      request.frame !== window.webContents.mainFrame ||
      request.audioRequested ||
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
      callback({ video: frame })
    } catch {
      callback(null)
    }
  })
  window.on('close', (event) => {
    if (recorder?.hasRecording) {
      event.preventDefault()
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
  workbenchDiscovery = new WorkbenchDiscovery({
    cacheFile: join(app.getPath('userData'), 'workbench.json'),
    knownOrigins: [DEFAULT_WORKBENCH_ORIGIN],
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
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('will-quit', () => workbenchDiscovery?.stop())

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
