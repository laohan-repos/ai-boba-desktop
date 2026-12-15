import { remoteAPI } from './remote-preload'
import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS, type DesktopAPI } from '../shared/types'

const api: DesktopAPI = {
  ...remoteAPI,
  updateTray: (state) => ipcRenderer.invoke(IPC_CHANNELS.trayState, state),
  onTrayStop: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, target: 'record' | 'camera') =>
      callback(target)
    ipcRenderer.on(IPC_CHANNELS.trayStop, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.trayStop, listener)
  },
  onLiveStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) =>
      callback(status)
    ipcRenderer.on(IPC_CHANNELS.liveStatus, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.liveStatus, listener)
  },
  getMetrics: () => ipcRenderer.invoke(IPC_CHANNELS.metrics),
  getRecordingSpace: () => ipcRenderer.invoke(IPC_CHANNELS.getRecordingSpace),
  listRecoverableRecordings: () => ipcRenderer.invoke(IPC_CHANNELS.listRecoverableRecordings),
  listRecordings: () => ipcRenderer.invoke(IPC_CHANNELS.listRecordings),
  exportRecovery: (id) => ipcRenderer.invoke(IPC_CHANNELS.exportRecovery, id),
  sealRecording: (id) => ipcRenderer.invoke(IPC_CHANNELS.sealRecording, id),
  openRecording: (id) => ipcRenderer.invoke(IPC_CHANNELS.openRecording, id),
  removeRecording: (id) => ipcRenderer.invoke(IPC_CHANNELS.removeRecording, id),
  relocateRecording: (id) => ipcRenderer.invoke(IPC_CHANNELS.relocateRecording, id),
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.appInfo),
  selectDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.selectDirectory),
  getRecordingDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.getRecordingDirectory),
  selectRecordingDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.selectRecordingDirectory),
  loadPreview: (options) => ipcRenderer.invoke(IPC_CHANNELS.loadPreview, options),
  beginRecording: (format, binding) =>
    ipcRenderer.invoke(IPC_CHANNELS.beginRecording, format, binding),
  appendRecording: (id, data, end) =>
    ipcRenderer.invoke(IPC_CHANNELS.appendRecording, id, data, end),
  saveRecording: (id, duration) => ipcRenderer.invoke(IPC_CHANNELS.saveRecording, id, duration),
  discardRecording: (id) => ipcRenderer.invoke(IPC_CHANNELS.discardRecording, id),
  revealRecording: (id) => ipcRenderer.invoke(IPC_CHANNELS.revealRecording, id),
  getVirtualCameraStatus: () => ipcRenderer.invoke(IPC_CHANNELS.virtualCameraStatus),
  installVirtualCamera: () => ipcRenderer.invoke(IPC_CHANNELS.virtualCameraInstall),
  startVirtualCamera: (binding, output) =>
    ipcRenderer.invoke(IPC_CHANNELS.virtualCameraStart, binding, output),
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
