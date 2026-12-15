import { RecordingLibrary } from '@/components/recording-library'
import { RemotePanel } from '@/components/remote-panel'
import { AudioMeter } from '@/components/audio-meter'
import { ScenePicker } from '@/components/output-settings'
import { time, fileSize } from '@/lib/format'
import { Activity, Download, Volume2, VolumeX, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  Circle,
  Camera,
  Globe2,
  HardDrive,
  Loader2,
  Maximize,
  Minimize,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  RadioTower,
  Smartphone,
  Square,
  Video,
} from 'lucide-react'
import { RecordingSettings } from '@/components/recording-settings'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { useWebRecorder, type RecorderPhase } from '@/hooks/use-web-recorder'
import { cn } from '@/lib/utils'
import { RECORDING_LAYOUTS, VIDEO_FRAME_RATE } from '../shared/types'

const phaseLabels: Record<RecorderPhase, string> = {
  idle: '等待加载网页',
  loading: '正在加载网页',
  ready: '可以开始录制',
  starting: '正在准备录制',
  recording: '正在录制',
  paused: '录制已暂停',
  stopping: '正在结束录制',
  saving: '正在保存视频',
  unsaved: '视频尚未保存',
}
const recordingAudioLabels = {
  none: '无音轨',
  system: '电脑声音',
  input: '输入设备',
  both: '电脑声音 + 麦克风',
} as const

function CameraControls({ r }: { r: ReturnType<typeof useWebRecorder> }) {
  const { camera, cameraBusy } = r
  if (!camera?.supported) return null
  const needsSetup = !camera.running && !camera.installed
  const canStart = r.preview && !r.dirty && r.stream?.active
  const label = camera.running
    ? '停止虚拟摄像头'
    : camera.componentUnavailable
      ? '重新检测'
      : needsSetup
        ? '安装虚拟摄像头'
        : '启动虚拟摄像头'

  return (
    <div className="flex min-w-0 items-center gap-3 border-l pl-5">
      <div
        className="min-w-0 text-right text-xs leading-5 text-muted-foreground"
        aria-live="polite"
      >
        {camera.running ? (
          <>
            <span
              className="inline-flex items-center gap-1.5 text-primary"
              data-testid="camera-status"
            >
              <span className="size-1.5 rounded-full bg-emerald-500" />
              正在输出
            </span>
            <p>在直播软件中选择「{camera.device}」</p>
          </>
        ) : needsSetup ? (
          <p>{camera.message || '仅直播输出需要，录制可直接使用'}</p>
        ) : (
          <p>{canStart ? camera.device : '请先加载网页'}</p>
        )}
      </div>
      <Button
        variant={camera.running ? 'secondary' : 'outline'}
        disabled={cameraBusy || (!camera.running && !needsSetup && !canStart)}
        onClick={() => {
          if (needsSetup) void r.manageCamera(camera.componentUnavailable ? 'check' : 'install')
          else void r.toggleCamera()
        }}
      >
        {cameraBusy ? (
          <Loader2 className="animate-spin" />
        ) : camera.running ? (
          <Square />
        ) : (
          <Camera />
        )}
        {cameraBusy ? '正在处理…' : label}
      </Button>
    </div>
  )
}

export default function App() {
  const r = useWebRecorder()
  const live = r.live
  const fullscreenButton = useRef<HTMLButtonElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const previewStage = useRef<HTMLDivElement>(null)
  const [previewFullscreen, setPreviewFullscreen] = useState(false)
  const [fullscreenError, setFullscreenError] = useState('')
  const size = RECORDING_LAYOUTS[r.layout]
  const active = r.phase === 'recording' || r.phase === 'paused'
  const busy = ['loading', 'starting', 'stopping', 'saving'].includes(r.phase)

  useEffect(() => {
    const element = video.current
    if (!element) return
    element.srcObject = r.stream
    if (r.stream) void element.play().catch(() => undefined)
    return () => {
      element.srcObject = null
    }
  }, [r.stream])

  useEffect(() => {
    const updateFullscreen = () => {
      setPreviewFullscreen(document.fullscreenElement === previewStage.current)
      if (!document.fullscreenElement) fullscreenButton.current?.focus()
    }
    const exitOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.fullscreenElement !== previewStage.current) return
      event.preventDefault()
      void document.exitFullscreen().catch(() => {
        setFullscreenError('无法退出全屏预览，请点击退出按钮重试。')
      })
    }
    document.addEventListener('fullscreenchange', updateFullscreen)
    document.addEventListener('keydown', exitOnEscape)
    return () => {
      document.removeEventListener('fullscreenchange', updateFullscreen)
      document.removeEventListener('keydown', exitOnEscape)
    }
  }, [])

  useEffect(() => {
    if (!r.stream && document.fullscreenElement === previewStage.current) {
      void document.exitFullscreen().catch(() => undefined)
    }
  }, [r.stream])

  async function togglePreviewFullscreen() {
    const stage = previewStage.current
    if (!stage) return
    setFullscreenError('')
    try {
      if (document.fullscreenElement === stage) await document.exitFullscreen()
      else await stage.requestFullscreen()
    } catch {
      setFullscreenError('无法切换全屏预览，请重试。')
    }
  }

  const profile = r.options.profile
  const space = r.space
  const free = space?.availableBytes
  const remaining =
    free == null || !space
      ? null
      : Math.max(0, free - space.reserveBytes) /
        (r.bytesPerSecond || (profile.mbps * 1e6 + (r.audioSource === 'none' ? 0 : 128000)) / 8)
  const cpu = r.metrics?.processes.reduce((sum, p) => sum + p.cpu, 0)
  const mem = r.metrics?.processes.reduce((sum, p) => sum + p.memoryKiB, 0)
  const fps = (n?: number | null) => (n == null ? '—' : n.toFixed(1))
  const status = r.dirty
    ? '新地址尚未加载'
    : r.phase === 'ready' && live.videoReady === false
      ? '请先确认画面 · ' + live.video
      : r.audioBlocked && r.phase === 'ready'
        ? '请确认录制音源'
        : phaseLabels[r.phase]
  return (
    <div className="flex h-dvh min-h-[600px] flex-col">
      <header className="flex h-16 shrink-0 items-center justify-between border-b bg-card px-6">
        <div className="flex items-center gap-2.5">
          <img
            src={import.meta.env.BASE_URL + 'vomate-logo.png'}
            alt=""
            width={40}
            height={40}
            className="size-10 object-contain"
          />
          <h1 className="text-lg font-bold tracking-widest">播吧伴侣</h1>
          <span className="ml-2 border-l pl-4 text-sm text-muted-foreground">录制与直播</span>
        </div>
        <div className="flex items-center gap-5 text-xs">
          <span title={r.workbench?.message} className="flex items-center gap-1.5">
            <RadioTower
              className={cn(
                'size-4',
                r.workbench?.state === 'found' ? 'text-primary' : 'text-muted-foreground',
              )}
            />
            工作台{' '}
            {r.workbench?.state === 'found'
              ? '已发现'
              : r.workbench?.state === 'checking'
                ? '确认中'
                : '未连接'}
          </span>
          <span
            title={live.detail}
            className={live.connected ? 'text-primary' : 'text-muted-foreground'}
          >
            控制 {live.control}
          </span>
          <span
            title={live.detail}
            className={cn(
              'max-w-[220px] truncate',
              live.videoReady === false ? 'text-amber-600' : 'text-muted-foreground',
            )}
          >
            视频 {live.video}
          </span>
          <RecordingSettings r={r} />
        </div>
      </header>
      <main className="mx-auto grid w-full max-w-[2048px] min-h-0 flex-1 grid-cols-[298px_minmax(0,1fr)] gap-5 p-5">
        <aside className="min-h-0 space-y-3 overflow-y-auto pr-1">
          {!r.desktop && (
            <p role="alert" className="rounded-lg border p-3 text-xs">
              当前为浏览器预览，请在桌面端使用录制功能。
            </p>
          )}
          {!!r.recoveries.length && <RecordingLibrary r={r} kind="recoveries" />}
          <section className="rounded-xl border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Globe2 className="size-4 text-primary" />
                网页地址
              </h2>
              <Button
                size="xs"
                variant="ghost"
                className="text-muted-foreground"
                disabled={!r.desktop}
                onClick={() => void r.rediscoverWorkbench()}
              >
                <RefreshCw />
                重新发现
              </Button>
            </div>
            <p
              role="status"
              data-testid="workbench-discovery-status"
              className="mb-3 break-words text-xs leading-5 text-muted-foreground"
            >
              {r.workbench?.message || '正在发现播吧工作台…'}
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void r.load()
              }}
              className="space-y-2"
            >
              <label className="sr-only" htmlFor="website-url">
                网页地址
              </label>
              <Input
                id="website-url"
                value={r.url}
                onChange={(e) => r.setUrl(e.target.value)}
                disabled={r.settingsLocked || !r.desktop}
                placeholder="自动发现工作台或输入网页地址"
                spellCheck={false}
                autoComplete="off"
                className="text-xs"
              />
              <Button
                type="submit"
                variant="secondary"
                disabled={r.settingsLocked || !r.desktop || !r.url.trim()}
                className="w-full"
              >
                {r.phase === 'loading' ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                {r.preview ? '重新加载网页' : '加载网页'}
              </Button>
            </form>
            {r.workbenchPending && (
              <p className="mt-2 text-xs text-amber-600" data-testid="workbench-pending">
                发现新地址，结束输出并保存后更新。
              </p>
            )}
            {r.dirty && (
              <div className="mt-2 flex items-center justify-between text-xs text-amber-700 dark:text-amber-300">
                新地址尚未加载
                <Button variant="outline" size="xs" onClick={r.restoreUrl}>
                  <RotateCcw />
                  还原地址
                </Button>
              </div>
            )}
            {r.manualUrl && r.workbench?.state === 'found' && (
              <Button
                className="mt-2"
                size="xs"
                variant="link"
                disabled={r.settingsLocked}
                onClick={r.useDiscoveredAddress}
              >
                使用发现地址
              </Button>
            )}
            <h2 className="mt-4 mb-2 border-t pt-4 text-sm font-semibold">录制画幅</h2>
            <div className="grid grid-cols-2 gap-2">
              {(['landscape', 'portrait'] as const).map((key) => {
                const option = RECORDING_LAYOUTS[key]
                const Icon = key === 'landscape' ? Monitor : Smartphone
                return (
                  <button
                    type="button"
                    key={key}
                    disabled={r.settingsLocked}
                    aria-pressed={r.layout === key}
                    aria-label={option.label + ' ' + option.ratio}
                    onClick={() => void r.changeLayout(key)}
                    className="flex flex-col items-center gap-1.5 rounded-lg border py-3 text-xs font-medium hover:bg-muted aria-pressed:border-primary aria-pressed:bg-secondary aria-pressed:text-secondary-foreground disabled:opacity-60"
                  >
                    <Icon className="size-5" />
                    {option.label} {option.ratio}
                  </button>
                )
              })}
            </div>
          </section>
          <section className="rounded-xl border bg-card p-4">
            <ScenePicker r={r} compact />
          </section>
          <RemotePanel recorder={r} />
          <section className="rounded-xl border bg-card p-4 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <HardDrive className="size-4 text-primary" />
                录制空间
              </h2>
              <span>{free == null ? '未知' : fileSize(free) + ' 可用'}</span>
            </div>
            <p
              className={cn(
                'mt-2',
                remaining !== null && remaining < 300 ? 'text-amber-600' : 'text-muted-foreground',
              )}
            >
              {remaining === null
                ? '暂时无法获取恢复盘可用空间'
                : '恢复盘预计还可录 ' + time(remaining)}
            </p>
          </section>
          <RecordingLibrary r={r} kind="history" />
        </aside>
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          {(r.error || fullscreenError || r.audioBlocked) && (
            <div
              role="alert"
              className="max-h-20 overflow-auto rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm"
            >
              {r.error || fullscreenError || '所选音源不可用。请在设置中重试或选择其他音源。'}
            </div>
          )}
          <section
            className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card"
            aria-label="网页预览"
          >
            <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b px-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    r.dirty
                      ? 'bg-amber-500'
                      : r.preview
                        ? 'bg-emerald-500'
                        : 'bg-muted-foreground/40',
                  )}
                />
                <div className="min-w-0">
                  <h2 className="truncate text-sm font-semibold">
                    {r.preview?.title || '实时预览'}
                  </h2>
                  {r.preview && (
                    <p className="truncate text-[11px] text-muted-foreground" title={r.preview.url}>
                      {r.preview.url}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge variant="outline">{size.ratio}</Badge>
                <Button
                  ref={fullscreenButton}
                  size="sm"
                  variant="ghost"
                  disabled={!r.stream?.active}
                  aria-pressed={previewFullscreen}
                  onClick={() => void togglePreviewFullscreen()}
                >
                  <Maximize />
                  全屏预览
                </Button>
              </div>
            </div>
            <div ref={previewStage} className="preview-stage">
              <div className="preview-fullscreen-controls absolute right-4 top-4 z-10 items-center gap-3 rounded-lg bg-black/60 px-3 py-2 text-white">
                <span className="text-xs">按 Esc 退出全屏</span>
                <Button variant="ghost" size="sm" onClick={() => void togglePreviewFullscreen()}>
                  <Minimize />
                  退出全屏
                </Button>
              </div>
              <div className={cn('preview-frame', r.layout)}>
                <video
                  ref={video}
                  data-testid="web-preview"
                  autoPlay
                  muted
                  playsInline
                  className={cn(
                    'pointer-events-none h-full w-full object-contain',
                    !r.stream && 'invisible',
                  )}
                />
                {!r.stream && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
                    <div className="mb-2 grid size-14 place-items-center rounded-2xl bg-secondary text-secondary-foreground">
                      {r.phase === 'loading' ? (
                        <Loader2 className="size-6 animate-spin" />
                      ) : (
                        <Video className="size-7" />
                      )}
                    </div>
                    <p className="text-sm font-semibold">
                      {r.phase === 'loading' ? '正在打开网页…' : '等待加载网页'}
                    </p>
                    <p className="text-xs text-muted-foreground">使用工作台地址或输入网页链接</p>
                  </div>
                )}
                {active && (
                  <div className="absolute top-3 left-3 flex items-center gap-2 rounded-md bg-black/70 px-2 py-1 font-mono text-xs text-white">
                    <span className="size-2 rounded-full bg-red-500" />
                    {r.phase === 'paused' ? '已暂停' : 'REC'}
                  </div>
                )}
              </div>
            </div>
            <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-t px-4 text-xs text-muted-foreground">
              <span className="shrink-0">
                预览 {size.width} × {size.height} · 目标 {VIDEO_FRAME_RATE} FPS
              </span>
              <span className="truncate" title={live.detail}>
                {live.detail}
              </span>
            </div>
          </section>
          <div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-4 py-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-2">
              <Activity className="size-4 text-primary" />
              CPU {cpu == null ? '—' : cpu.toFixed(1) + '%'} · 内存{' '}
              {mem == null ? '—' : fileSize(mem * 1024)}
            </span>
            {r.camera?.running && (
              <>
                <span className="truncate" data-testid="camera-gpu" title={r.camera.adapter}>
                  GPU 加速 {r.camera.adapter}
                </span>
                <span className="shrink-0" title="每秒接收 / 有效更新 / 发布，5 秒滑动平均">
                  输入 {fps(r.stats?.inputFps)} · 更新 {fps(r.stats?.updatedFps)} · 发布{' '}
                  {fps(r.stats?.publishedFps)} FPS · 替换{' '}
                  {r.stats?.replacementRate == null
                    ? '—'
                    : (r.stats.replacementRate * 100).toFixed(1) + '%'}
                </span>
              </>
            )}
            <Button variant="ghost" size="xs" onClick={r.exportMetrics} disabled={!r.metrics}>
              <Download />
              导出诊断
            </Button>
          </div>
        </div>
      </main>
      <footer className="border-t bg-card">
        <div className="mx-auto flex min-h-[88px] w-full max-w-[2048px] items-center gap-5 px-6 py-3">
          <div className="min-w-[155px]">
            <p
              data-testid="recording-timer"
              className="font-mono text-2xl font-medium tabular-nums"
            >
              {time(r.elapsed)}
            </p>
            <p
              role="status"
              data-testid="recording-status"
              className={cn('mt-1 text-xs', active ? 'text-red-500' : 'text-muted-foreground')}
            >
              {status}
            </p>
          </div>
          <div className="shrink-0">
            <p className="text-xs font-medium">
              {r.format.toUpperCase()} · {profile.resolution}p / {profile.fps} FPS · {profile.mbps}{' '}
              Mbps
            </p>
            <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
              {r.audioSource === 'none' ? (
                <VolumeX className="size-4" />
              ) : (
                <Volume2 className="size-4" />
              )}
              <span className="max-w-28 truncate" title={r.audioTrack?.label}>
                {recordingAudioLabels[r.audioSource]}
              </span>
              {r.audioTrack && r.phase === 'recording' && <AudioMeter track={r.audioTrack} />}
            </div>
          </div>
          <div className="flex flex-1 justify-start gap-2">
            {active ? (
              <>
                <Button variant="outline" title={r.options.keys.pause} onClick={r.togglePause}>
                  {r.phase === 'recording' ? <Pause /> : <Play />}
                  {r.phase === 'paused' ? '继续录制' : '暂停'}
                </Button>
                <Button variant="destructive" onClick={r.stop} title={r.options.keys.stop}>
                  <Square className="fill-current" />
                  停止
                </Button>
              </>
            ) : r.phase === 'unsaved' ? (
              <>
                <Button onClick={() => void r.save()}>再次保存</Button>
                <Button variant="ghost" onClick={() => void r.discard()}>
                  丢弃本次录制
                </Button>
              </>
            ) : (
              <Button
                className="min-w-36"
                size="lg"
                disabled={r.phase !== 'ready' || r.dirty || r.audioBlocked}
                onClick={() => void r.start()}
                title={r.options.keys.start}
              >
                {busy ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Circle className="size-3 fill-current" />
                )}
                {busy ? phaseLabels[r.phase] : '开始录制'}
              </Button>
            )}
          </div>
          <CameraControls r={r} />
        </div>
      </footer>
    </div>
  )
}
