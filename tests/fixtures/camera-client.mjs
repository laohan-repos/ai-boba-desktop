import { app, BrowserWindow } from 'electron'
import { fileURLToPath } from 'node:url'

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback) =>
    callback(contents.id === window.webContents.id && permission === 'media'),
  )
  window.webContents.session.setPermissionCheckHandler(
    (contents, permission) => contents?.id === window.webContents.id && permission === 'media',
  )
  await window.loadFile(fileURLToPath(new URL('./camera-client.html', import.meta.url)))
})
app.on('window-all-closed', () => app.quit())
