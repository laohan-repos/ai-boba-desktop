import { useEffect, useState } from 'react'
import { summarizeLiveStatus, type LiveStatus } from '../../shared/workbench'
import type { PreviewInfo } from '../../shared/types'

export function useLiveStatus(preview: PreviewInfo | null) {
  const [status, setStatus] = useState<LiveStatus | null>(null)
  const id = preview?.previewId
  useEffect(() => {
    if (!id) return
    let timer: ReturnType<typeof setTimeout>
    const unsubscribe = window.desktop?.onLiveStatus?.((report) => {
      if (report.previewId !== id) return
      setStatus(report)
      clearTimeout(timer)
      timer = setTimeout(() => setStatus(null), 4500)
    })
    return () => {
      clearTimeout(timer)
      unsubscribe?.()
    }
  }, [id])
  return summarizeLiveStatus(status, id)
}
