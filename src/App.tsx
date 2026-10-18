import { useEffect, useRef, useState } from 'react'
import {
  Circle,
  CircleDot,
  Camera,
  FolderOpen,
  Globe2,
  HardDrive,
  Loader2,
  Maximize,
  Minimize,
  Monitor,
  Moon,
  Pause,
  Play,
  RefreshCw,
  RadioTower,
  Smartphone,
  Square,
  Sun,
  Video,
  VolumeX,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useTheme } from '@/components/theme-provider'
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
function time(seconds: number) {
  const value = Math.floor(seconds)
  return [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60]
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
}
function fileSize(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export default function App() {
  const r = useWebRecorder()
  const { theme, setTheme } = useTheme()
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

  return (
    <div className="min-h-screen">
      <header className="flex h-[72px] items-center justify-between border-b bg-card px-7">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <CircleDot className="size-6" />
          </div>
          <div>
            <p className="text-sm font-bold tracking-[0.18em]">VOMATE</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">网页录屏工作台</p>
          </div>
          <Badge variant="secondary" className="ml-4 gap-1.5">
            <VolumeX className="size-3" />
            无声录制
          </Badge>
        </div>
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <HardDrive className="size-3.5" />
            视频保存到本地
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label="切换明暗主题"
            onClick={() =>
              setTheme(
                theme === 'dark' ||
                  (theme === 'system' && document.documentElement.classList.contains('dark'))
                  ? 'light'
                  : 'dark',
              )
            }
          >
            <Sun className="hidden dark:block" />
            <Moon className="dark:hidden" />
          </Button>
        </div>
      </header>
      <main className="mx-auto max-w-[1600px] px-7 py-7">
        <div className="mb-6 flex items-end justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">把网页，录成视频。</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              输入地址，选择画幅，手动录制或输出至直播伴侣。
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            {size.width} × {size.height} <span className="mx-2 text-border">/</span>{' '}
            {VIDEO_FRAME_RATE} FPS
          </p>
        </div>
        {!r.desktop && (
          <div
            role="alert"
            className="mb-5 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            当前是浏览器预览。请运行 npm run dev，在 Electron 桌面窗口中使用录制功能。
          </div>
        )}
        <div className="grid grid-cols-[300px_minmax(0,1fr)] items-start gap-6 max-[900px]:grid-cols-1">
          <div className="space-y-4">
            <Card className="gap-4 py-5">
              <CardHeader className="flex items-center justify-between px-5">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Globe2 className="size-4 text-primary" />
                  网页地址
                </CardTitle>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={!r.desktop}
                  onClick={() => void r.rediscoverWorkbench()}
                >
                  <RefreshCw />
                  重新发现
                </Button>
              </CardHeader>
              <CardContent className="px-5">
                <div className="mb-3">
                  <p
                    role="status"
                    data-testid="workbench-discovery-status"
                    title={r.workbench?.workbench?.origin}
                    className={cn(
                      'flex items-center gap-1.5 text-[11px] leading-relaxed',
                      r.workbench?.state === 'found'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-muted-foreground',
                    )}
                  >
                    <RadioTower className="size-3.5 shrink-0" />
                    {r.desktop
                      ? r.workbench?.message || '正在发现 Mac 工作台…'
                      : '在桌面应用中自动发现工作台'}
                  </p>
                  {r.workbenchPending && (
                    <p
                      data-testid="workbench-pending"
                      className="mt-2 text-[11px] leading-relaxed text-amber-600 dark:text-amber-400"
                    >
                      停止录制或摄像头输出后，填入新地址；当前网页继续使用。
                    </p>
                  )}
                  {r.manualUrl && (
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-muted-foreground">
                        当前画幅使用手动地址
                      </span>
                      {r.workbench?.state === 'found' && (
                        <Button
                          variant="link"
                          size="xs"
                          className="h-auto p-0 text-[11px]"
                          disabled={r.settingsLocked}
                          onClick={r.useDiscoveredAddress}
                        >
                          使用发现地址
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    void r.load()
                  }}
                  className="space-y-3"
                >
                  <label className="sr-only" htmlFor="website-url">
                    网页地址
                  </label>
                  <Input
                    id="website-url"
                    placeholder="https://example.com"
                    value={r.url}
                    onChange={(event) => r.setUrl(event.target.value)}
                    disabled={r.settingsLocked || !r.desktop}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <Button
                    className="w-full"
                    variant="secondary"
                    type="submit"
                    disabled={r.settingsLocked || !r.desktop || !r.url.trim()}
                  >
                    {r.phase === 'loading' ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                    {r.preview ? '重新加载网页' : '加载网页'}
                  </Button>
                </form>
                <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                  网页自动播放，预览仅用于查看。录制过程无需点击或滚动网页。
                </p>
              </CardContent>
            </Card>
            <Card className="gap-4 py-5">
              <CardHeader className="px-5">
                <CardTitle className="text-sm">录制画幅</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-2.5 px-5">
                {(['landscape', 'portrait'] as const).map((key) => {
                  const option = RECORDING_LAYOUTS[key]
                  const Icon = key === 'landscape' ? Monitor : Smartphone
                  return (
                    <button
                      key={key}
                      aria-label={`${option.label} ${option.ratio}`}
                      aria-pressed={r.layout === key}
                      disabled={r.settingsLocked}
                      onClick={() => r.changeLayout(key)}
                      className={cn(
                        'flex flex-col items-center gap-2 rounded-lg border py-4 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
                        r.layout === key
                          ? 'border-primary bg-primary/5 text-primary'
                          : 'hover:bg-muted',
                      )}
                    >
                      <Icon className="size-6" />
                      <span className="font-medium">
                        {option.label} {option.ratio}
                      </span>
                      <span className="text-[10px] text-muted-foreground">
                        {option.width} × {option.height}
                      </span>
                    </button>
                  )
                })}
              </CardContent>
            </Card>
            <Card className="gap-4 py-5">
              <CardContent className="px-5">
                <div className="mb-5 text-center">
                  <p
                    data-testid="recording-timer"
                    className="font-mono text-3xl font-medium tracking-wider tabular-nums"
                  >
                    {time(r.elapsed)}
                  </p>
                  <p
                    role="status"
                    data-testid="recording-status"
                    className={cn(
                      'mt-2 flex items-center justify-center gap-1.5 text-xs',
                      active ? 'text-red-500' : 'text-muted-foreground',
                    )}
                  >
                    <span
                      className={cn(
                        'size-1.5 rounded-full',
                        r.phase === 'recording'
                          ? 'animate-pulse bg-red-500'
                          : r.phase === 'ready'
                            ? 'bg-emerald-500'
                            : 'bg-muted-foreground/50',
                      )}
                    />
                    {phaseLabels[r.phase]}
                  </p>
                </div>
                {active ? (
                  <div className="flex gap-2">
                    <Button className="flex-1" variant="outline" onClick={r.togglePause}>
                      {r.phase === 'paused' ? <Play /> : <Pause />}
                      {r.phase === 'paused' ? '继续录制' : '暂停'}
                    </Button>
                    <Button
                      className="flex-1 bg-red-500 text-white hover:bg-red-600"
                      onClick={r.stop}
                    >
                      <Square className="fill-current" />
                      停止
                    </Button>
                  </div>
                ) : r.phase === 'unsaved' ? (
                  <div className="space-y-2">
                    <Button className="w-full" onClick={() => void r.save()}>
                      <HardDrive />
                      再次保存
                    </Button>
                    <Button variant="ghost" className="w-full" onClick={() => void r.discard()}>
                      丢弃本次录制
                    </Button>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      视频已暂存。取消保存不会删除，可以再次选择保存位置。
                    </p>
                  </div>
                ) : (
                  <Button
                    className="w-full"
                    disabled={r.phase !== 'ready'}
                    onClick={() => void r.start()}
                  >
                    {busy ? (
                      <Loader2 className="animate-spin" />
                    ) : (
                      <Circle className="fill-current" />
                    )}
                    {busy ? phaseLabels[r.phase] : '开始录制'}
                  </Button>
                )}
                <div className="mt-4 flex justify-between border-t pt-3 text-[11px] text-muted-foreground">
                  <span>{r.format.toUpperCase()} 格式</span>
                  <span>无音轨 · {VIDEO_FRAME_RATE} FPS</span>
                </div>
              </CardContent>
            </Card>
          </div>
          <div className="min-w-0 space-y-4">
            <Card className="gap-0 py-4">
              <CardContent className="flex items-center justify-between gap-4 px-5">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <Camera className="size-4 text-primary" />
                    虚拟摄像头
                    {r.camera?.running && (
                      <Badge variant="secondary" data-testid="camera-status">
                        正在输出
                      </Badge>
                    )}
                  </p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {r.camera?.running
                      ? `${r.camera.width} × ${r.camera.height} · ${VIDEO_FRAME_RATE} FPS · `
                      : ''}
                    直播伴侣添加摄像头，选择{' '}
                    <span className="font-medium text-foreground">OBS Virtual Camera</span>
                  </p>
                  {r.camera?.acceleration === 'gpu' && (
                    <p className="mt-1 text-xs text-muted-foreground" data-testid="camera-gpu">
                      GPU 加速 · {r.camera.adapter}
                    </p>
                  )}
                  {!r.camera?.installed && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {r.camera?.message || '正在检测摄像头驱动…'}
                      {r.desktop && r.camera?.supported && (
                        <>
                          <a
                            href="https://obsproject.com/download"
                            target="_blank"
                            rel="noreferrer"
                            className="ml-2 text-primary underline underline-offset-2"
                          >
                            下载 OBS
                          </a>
                          <button
                            className="ml-2 text-primary underline underline-offset-2"
                            onClick={() => void r.refreshCamera()}
                          >
                            重新检测
                          </button>
                        </>
                      )}
                    </p>
                  )}
                  {r.camera?.installed && (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      先启动输出，再添加摄像头来源；切换画幅后重新选择摄像头。
                    </p>
                  )}
                </div>
                <Button
                  variant={r.camera?.running ? 'outline' : 'secondary'}
                  className="shrink-0"
                  disabled={
                    !r.desktop ||
                    r.cameraBusy ||
                    !r.camera?.installed ||
                    (!r.camera.running && !r.preview)
                  }
                  onClick={() => void r.toggleCamera()}
                >
                  {r.cameraBusy ? (
                    <Loader2 className="animate-spin" />
                  ) : r.camera?.running ? (
                    <Square />
                  ) : (
                    <Camera />
                  )}
                  {r.cameraBusy
                    ? '正在处理…'
                    : r.camera?.running
                      ? '停止虚拟摄像头'
                      : '启动虚拟摄像头'}
                </Button>
              </CardContent>
            </Card>
            <section className="overflow-hidden rounded-xl border bg-card" aria-label="网页预览">
              <div className="flex h-[52px] items-center justify-between gap-3 border-b px-5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={cn(
                      'size-2 shrink-0 rounded-full',
                      r.preview ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                    )}
                  />
                  <span className="truncate text-xs">{r.preview?.title || '网页实时预览'}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Badge variant="outline" className="text-[10px]">
                    {size.ratio}
                  </Badge>
                  <Button
                    variant="ghost"
                    size="sm"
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
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-white hover:bg-white/20 hover:text-white"
                    onClick={() => void togglePreviewFullscreen()}
                  >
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
                      'h-full w-full pointer-events-none object-contain',
                      !r.stream && 'invisible',
                    )}
                  />
                  {!r.stream && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
                      {r.phase === 'loading' ? (
                        <Loader2 className="mb-4 size-8 animate-spin text-primary" />
                      ) : (
                        <Video className="mb-4 size-8 text-muted-foreground/40" />
                      )}
                      <p className="text-sm font-medium">
                        {r.phase === 'loading' ? '正在打开网页…' : '等待你的第一个网页'}
                      </p>
                      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                        加载后将在这里显示 {size.ratio} 画面
                      </p>
                    </div>
                  )}
                  {active && (
                    <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded bg-black/70 px-2 py-1 font-mono text-[10px] text-white">
                      <span
                        className={cn(
                          'size-1.5 rounded-full bg-red-500',
                          r.phase === 'recording' && 'animate-pulse',
                        )}
                      />
                      {r.phase === 'paused' ? 'PAUSED' : 'REC'}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center justify-between border-t px-5 py-3 text-[11px] text-muted-foreground">
                <span>
                  {size.width} × {size.height} <span className="mx-2">·</span> {VIDEO_FRAME_RATE}{' '}
                  FPS
                </span>
                <span>缩放预览 · 网页不可操作</span>
              </div>
            </section>
            {(r.error || fullscreenError) && (
              <div
                role="alert"
                className="rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm leading-relaxed text-destructive"
              >
                {r.error || fullscreenError}
              </div>
            )}
            {r.saved.length > 0 && (
              <Card className="gap-4 py-5">
                <CardHeader className="px-5">
                  <CardTitle className="flex items-center justify-between text-sm">
                    本次保存的录制<Badge variant="secondary">{r.saved.length}</Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 px-5">
                  {r.saved.map((recording) => (
                    <div
                      key={recording.id}
                      className="flex items-center gap-3 rounded-lg border px-3 py-3"
                    >
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary">
                        <Video className="size-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium" title={recording.path}>
                          {recording.name}
                        </p>
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          {RECORDING_LAYOUTS[recording.layout].ratio} · {time(recording.duration)} ·{' '}
                          {fileSize(recording.size)}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`打开 ${recording.name} 所在文件夹`}
                        onClick={() => void r.reveal(recording.id)}
                      >
                        <FolderOpen className="size-4" />
                      </Button>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}
          </div>
        </div>
        <footer className="mt-7 flex justify-between border-t pt-4 text-[11px] text-muted-foreground">
          <span>只录制网页画面，控制面板不会出现在视频中。</span>
          <span>Vomate Desktop</span>
        </footer>
      </main>
    </div>
  )
}
