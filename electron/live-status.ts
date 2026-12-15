import type { WebContents } from 'electron'
import { IPC_CHANNELS, type PreviewInfo } from '../shared/types'
import { LIVE_PREFIX, parseLiveStatus } from '../shared/workbench'

// A one-way signal survives WebSocket failures and needs neither a network
// endpoint nor a privileged preload on arbitrary capture pages.
export function observeLiveStatus(
  source: WebContents,
  owner: WebContents,
  current: () => PreviewInfo | null | undefined,
) {
  let lastReport = 0
  source.on('console-message', ({ message, frame }) => {
    if (!message.startsWith(LIVE_PREFIX) || owner.isDestroyed() || source.isDestroyed()) return
    const now = Date.now()
    if (now - lastReport < 250 || frame !== source.mainFrame) return
    const preview = current()
    if (!preview || source.getURL() !== preview.url) return
    const url = new URL(preview.url)
    if (
      url.searchParams.get('output') !== 'clean' ||
      url.origin !== new URL(preview.requestedUrl).origin
    )
      return
    const report = parseLiveStatus(message, preview.previewId, now)
    if (!report) return
    lastReport = now
    owner.send(IPC_CHANNELS.liveStatus, report)
  })
}
