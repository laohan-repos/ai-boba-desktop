import { ipcRenderer } from 'electron'
import type { RemoteAPI } from '../shared/remote'

function subscribe<T>(channel: string, callback: (value: T) => void) {
  const listener = (_: Electron.IpcRendererEvent, value: T) => callback(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

export const remoteAPI: RemoteAPI = {
  remoteControl: (request) => ipcRenderer.invoke('remote:control', request),
  remoteSnapshot: (snapshot) => ipcRenderer.invoke('remote:snapshot', snapshot),
  remoteReply: (result) => ipcRenderer.invoke('remote:reply', result),
  onRemoteStatus: (listener) => subscribe('remote:status', listener),
  onRemoteCommand: (listener) => subscribe('remote:command', listener),
}
