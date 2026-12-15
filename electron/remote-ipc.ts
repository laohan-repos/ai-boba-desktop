import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { RemoteClient } from './remote-client'
import type {
  RemoteCommand,
  RemoteRequest,
  RemoteResult,
  RemoteSnapshot,
  RemoteStatus,
} from '../shared/remote'

export function registerRemote(
  authorize: (event: IpcMainInvokeEvent) => unknown,
  window: () => BrowserWindow | null,
) {
  let owner: BrowserWindow | null = null
  const send = (channel: string, data: RemoteCommand | RemoteStatus) => {
    if (owner && owner === window() && !owner.isDestroyed()) owner.webContents.send(channel, data)
  }
  const client = new RemoteClient(
    (value) => send('remote:status', value),
    (command) => send('remote:command', command),
  )
  ipcMain.handle('remote:control', (event, request: RemoteRequest) => {
    authorize(event)
    const active = window()
    if (active && active !== owner) {
      owner = active
      const release = () => {
        if (owner === active) client.revoke()
      }
      active.webContents.on('did-start-navigation', (_event, _url, inPlace, main) => {
        if (main && !inPlace) release()
      })
      active.webContents.on('render-process-gone', release)
      active.once('closed', () => {
        release()
        if (owner === active) owner = null
      })
    }
    return client.control(request)
  })
  ipcMain.handle('remote:snapshot', (event, state: RemoteSnapshot) => {
    authorize(event)
    client.snapshot(state)
  })
  ipcMain.handle('remote:reply', (event, result: RemoteResult) => {
    authorize(event)
    client.reply(result)
  })
}
