import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS, type DesktopAPI } from '../shared/types'

const api: DesktopAPI = {
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.appInfo),
  selectDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.selectDirectory),
  loadPreview: (options) => ipcRenderer.invoke(IPC_CHANNELS.loadPreview, options),
  beginRecording: (format) => ipcRenderer.invoke(IPC_CHANNELS.beginRecording, format),
  appendRecording: (id, data) => ipcRenderer.invoke(IPC_CHANNELS.appendRecording, id, data),
  saveRecording: (id, duration) => ipcRenderer.invoke(IPC_CHANNELS.saveRecording, id, duration),
  discardRecording: (id) => ipcRenderer.invoke(IPC_CHANNELS.discardRecording, id),
  revealRecording: (id) => ipcRenderer.invoke(IPC_CHANNELS.revealRecording, id),
  getVirtualCameraStatus: () => ipcRenderer.invoke(IPC_CHANNELS.virtualCameraStatus),
  startVirtualCamera: () => ipcRenderer.invoke(IPC_CHANNELS.virtualCameraStart),
  stopVirtualCamera: () => ipcRenderer.invoke(IPC_CHANNELS.virtualCameraStop),
  getWorkbenchDiscoveryStatus: () => ipcRenderer.invoke(IPC_CHANNELS.workbenchDiscoveryStatus),
  rediscoverWorkbench: () => ipcRenderer.invoke(IPC_CHANNELS.workbenchRediscover),
  onWorkbenchDiscoveryStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) =>
      callback(status)
    ipcRenderer.on(IPC_CHANNELS.workbenchDiscoveryChanged, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.workbenchDiscoveryChanged, listener)
  },
  onVirtualCameraStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) =>
      callback(status)
    ipcRenderer.on(IPC_CHANNELS.virtualCameraChanged, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.virtualCameraChanged, listener)
  },
  onPreviewError: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, message: string) => callback(message)
    ipcRenderer.on(IPC_CHANNELS.previewError, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.previewError, listener)
  },
}

contextBridge.exposeInMainWorld('desktop', api)
