import { FolderOpen, FileVideo, Play, FileSearch, Trash2, ArchiveRestore } from 'lucide-react'
import { Button } from './ui/button'
import type { useWebRecorder } from '@/hooks/use-web-recorder'
import { time, fileSize } from '@/lib/format'
type Recorder = ReturnType<typeof useWebRecorder>
export function RecordingLibrary({ r, kind }: { r: Recorder; kind: 'history' | 'recoveries' }) {
  return (
    <>
      {kind === 'recoveries' && r.recoveries.length > 0 && (
        <section className="rounded-xl border border-amber-400/60 bg-amber-500/5 p-4 text-xs">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <ArchiveRestore className="size-4" />
            待恢复录像
          </h2>
          {r.recoveries.map((item) => (
            <div key={item.id} className="border-t py-2">
              <p>
                {new Date(item.createdAt).toLocaleString()} · {fileSize(item.size)}
              </p>
              <p className="mt-1 leading-relaxed text-muted-foreground">
                {item.reason}
                {item.incomplete ? ' 片段可能无法播放，导出后请先检查。' : ''}
              </p>
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  disabled={!item.size}
                  onClick={() => void r.archive(item.id, 'export')}
                >
                  导出录像
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void r.archive(item.id, 'discard')}
                >
                  丢弃
                </Button>
              </div>
            </div>
          ))}
        </section>
      )}
      {kind === 'history' && r.saved.length > 0 && (
        <section className="rounded-xl border bg-card p-4 text-xs">
          <h2 className="mb-2 flex justify-between text-sm font-semibold">
            录像历史{' '}
            <span className="text-xs font-normal text-muted-foreground">{r.saved.length} 条</span>
          </h2>
          <div className="max-h-72 overflow-auto">
            {r.saved.map((item) => (
              <div key={item.id} className="border-t py-2">
                <p className="flex items-center gap-1.5">
                  <FileVideo className="size-3.5 shrink-0 text-primary" />
                  <span title={item.path} className="truncate">
                    {item.name}
                  </span>
                </p>
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-[11px] text-muted-foreground">
                    {time(item.duration)} · {fileSize(item.size)}
                  </span>
                  <div className="flex">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title="回放"
                      aria-label={'回放 ' + item.name}
                      onClick={() => void r.archive(item.id, 'open')}
                    >
                      <Play />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title="打开所在文件夹"
                      aria-label={'打开 ' + item.name + ' 所在文件夹'}
                      onClick={() => void r.reveal(item.id)}
                    >
                      <FolderOpen />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title="重新定位文件"
                      aria-label={'重新定位 ' + item.name}
                      onClick={() => void r.archive(item.id, 'relocate')}
                    >
                      <FileSearch />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title="从列表移除，保留文件"
                      aria-label={'移除 ' + item.name}
                      onClick={() => void r.archive(item.id, 'remove')}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  )
}
