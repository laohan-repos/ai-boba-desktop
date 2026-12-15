import { Menu, Tray, nativeImage, type BrowserWindow } from 'electron'
import { IPC_CHANNELS, type TrayState } from '../shared/types'

const labels: Record<string, string> = {
  starting: '准备录制',
  recording: '录制中',
  paused: '录制暂停',
  saving: '保存中',
  stopping: '停止中',
  unsaved: '录像待保存',
}
export function createTray(window: BrowserWindow, iconPath: string) {
  let tray: Tray | undefined
  let minimize = false
  function restore() {
    if (window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  try {
    const icon = nativeImage.createFromPath(iconPath)
    if (!icon.isEmpty()) tray = new Tray(icon.resize({ width: 18, height: 18 }))
  } catch (error) {
    console.warn('系统托盘不可用', error)
  }
  tray?.on('click', restore)
  window.on('minimize', () => {
    if (minimize && tray) window.hide()
  })
  window.once('closed', () => {
    tray?.destroy()
    tray = undefined
  })
  function update(state: TrayState) {
    if (!tray) return
    minimize = state.minimize === true
    const active = ['recording', 'paused'].includes(state.phase)
    const title = [labels[state.phase] || '待机', state.camera ? '摄像头输出中' : '']
      .filter(Boolean)
      .join(' / ')
    const stop = (target: 'camera' | 'record') => {
      restore()
      window.webContents.send(IPC_CHANNELS.trayStop, target)
    }
    tray.setToolTip('播吧伴侣  ' + title)
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: title, enabled: false },
        { label: '显示播吧伴侣', click: restore },
        { label: '停止录制', enabled: active, click: () => stop('record') },
        { label: '停止虚拟摄像头', enabled: state.camera, click: () => stop('camera') },
        { type: 'separator' },
        {
          label: '关闭窗口',
          click: () => {
            restore()
            window.close()
          },
        },
      ]),
    )
  }
  update({ phase: 'idle', camera: false, minimize: false })
  return { update, restore }
}
