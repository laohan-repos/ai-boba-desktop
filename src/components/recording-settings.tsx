import { AudioTest } from './audio-meter'
import { profiles } from '@/lib/recording-profile'
import { actions, getShortcut, type Shortcut } from '@/hooks/use-recorder-options'
import type { useWebRecorder } from '@/hooks/use-web-recorder'
type Recorder = ReturnType<typeof useWebRecorder>
import { useEffect, useRef, useState } from 'react'
import { FolderOpen, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { RecordingAudioChannel } from '../../shared/types'

const audioSources = [
  { value: 'none', label: '不录声音' },
  { value: 'system', label: '电脑声音' },
  { value: 'input', label: '输入设备' },
] as const

const audioChannels = [
  { value: 'original', label: '原声道' },
  { value: 'mono', label: '单声道' },
  { value: 'stereo', label: '立体声' },
  { value: 'left', label: '左声道' },
  { value: 'right', label: '右声道' },
] as const

const selectClassName =
  'h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50'

function GeneralSettings() {
  const desktop = window.desktop
  const [directory, setDirectory] = useState('')
  const [loading, setLoading] = useState(Boolean(desktop))
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!desktop) return
    let active = true
    void desktop
      .getRecordingDirectory()
      .then((path) => {
        if (active) setDirectory(path)
      })
      .catch(() => {
        if (active) setError('无法读取录制视频保存位置。')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [desktop])

  async function chooseDirectory() {
    if (!desktop) return
    setChoosing(true)
    setError('')
    try {
      const path = await desktop.selectRecordingDirectory()
      if (path) setDirectory(path)
    } catch {
      setError('无法更新保存位置，请重试或选择其他文件夹。')
    } finally {
      setChoosing(false)
    }
  }

  return (
    <div className="space-y-2">
      <label htmlFor="recording-directory" className="block text-sm font-medium">
        录制视频保存位置
      </label>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
        <Input
          id="recording-directory"
          value={directory}
          title={directory}
          readOnly
          disabled={!desktop}
          placeholder={loading ? '正在读取…' : undefined}
        />
        <Button
          variant="outline"
          disabled={!desktop || loading || choosing}
          onClick={() => void chooseDirectory()}
        >
          <FolderOpen />
          {choosing ? '正在选择…' : '选择文件夹'}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {desktop ? '保存视频时会默认打开此文件夹。' : '请在桌面应用中设置保存位置。'}
        </p>
      )}
    </div>
  )
}

function AudioInputSetting({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const media = navigator.mediaDevices
  const active = useRef(false)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [needsIdentification, setNeedsIdentification] = useState(true)
  const [identifying, setIdentifying] = useState(false)
  const [error, setError] = useState('')

  function updateDevices(list: MediaDeviceInfo[]) {
    const inputs = list.filter(({ kind }) => kind === 'audioinput')
    const listed = inputs.filter(({ deviceId }) => deviceId && deviceId !== 'default')
    setNeedsIdentification(!listed.length || listed.some(({ label }) => !label))
    // Chromium can redact all device IDs again after a temporary permission expires.
    if (inputs.length && inputs.every(({ deviceId }) => !deviceId)) return
    setDevices(listed)
  }

  useEffect(() => {
    if (!media) return
    active.current = true
    let subscribed = true
    async function refreshDevices() {
      try {
        const list = await media.enumerateDevices()
        if (subscribed) updateDevices(list)
      } catch {
        if (subscribed) setNeedsIdentification(true)
      }
    }
    void refreshDevices()
    media.addEventListener('devicechange', refreshDevices)
    return () => {
      active.current = false
      subscribed = false
      media.removeEventListener('devicechange', refreshDevices)
    }
  }, [media])

  async function identifyDevices() {
    if (!media) return
    setIdentifying(true)
    setError('')
    let stream: MediaStream | undefined
    try {
      stream = await media.getUserMedia({ audio: true, video: false })
      if (!active.current) return
      const list = await media.enumerateDevices()
      if (active.current) updateDevices(list)
    } catch {
      if (active.current) setError('无法识别音频输入设备，请检查系统的麦克风权限和设备连接。')
    } finally {
      stream?.getTracks().forEach((track) => track.stop())
      if (active.current) setIdentifying(false)
    }
  }

  const selectedMissing = Boolean(value && !devices.some(({ deviceId }) => deviceId === value))

  return (
    <div className="space-y-2">
      <label htmlFor="recording-audio-input" className="block text-sm font-medium">
        音频输入设备
      </label>
      <div className="flex gap-2">
        <select
          id="recording-audio-input"
          className={selectClassName}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          <option value="">系统默认设备</option>
          {selectedMissing && <option value={value}>已选设备（暂未识别）</option>}
          {devices.map(({ deviceId, label }, index) => (
            <option key={deviceId} value={deviceId}>
              {label || `音频输入 ${index + 1}`}
            </option>
          ))}
        </select>
        {(needsIdentification || identifying || selectedMissing) && (
          <Button
            variant="outline"
            disabled={!media || identifying}
            onClick={() => void identifyDevices()}
          >
            {identifying ? '正在识别…' : '识别设备'}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

function Options({ r }: { r: Recorder }) {
  const { profile, preset } = r.options
  const [issue, setIssue] = useState('')
  const custom = preset === '自定义'
  return (
    <>
      <fieldset className="space-y-3" disabled={r.locked}>
        <label className="block text-sm font-medium">
          录制画质
          <select
            className={selectClassName + ' mt-2'}
            value={preset}
            onChange={(e) =>
              r.configure({ preset: e.target.value, profile: profiles[e.target.value] || profile })
            }
          >
            {Object.entries(profiles).map(([name, p]) => (
              <option key={name} value={name}>
                {name} · {p.resolution}p / {p.fps} FPS / {p.mbps} Mbps
              </option>
            ))}
            <option>自定义</option>
          </select>
        </label>
        {custom && (
          <div className="grid grid-cols-3 gap-2 text-xs">
            <label>
              分辨率
              <select
                className={selectClassName}
                value={profile.resolution}
                onChange={(e) =>
                  r.configure({
                    profile: { ...profile, resolution: Number(e.target.value) as 1080 | 1440 },
                  })
                }
              >
                <option value={1080}>1080p</option>
                <option value={1440}>1440p</option>
              </select>
            </label>
            <label>
              目标帧率
              <select
                className={selectClassName}
                value={profile.fps}
                onChange={(e) =>
                  r.configure({ profile: { ...profile, fps: Number(e.target.value) as 30 | 60 } })
                }
              >
                <option value={30}>30 FPS</option>
                <option value={60}>60 FPS</option>
              </select>
            </label>
            <label>
              视频码率
              <select
                className={selectClassName}
                value={profile.mbps}
                onChange={(e) =>
                  r.configure({ profile: { ...profile, mbps: Number(e.target.value) } })
                }
              >
                {Array.from({ length: 21 }, (_, i) => (
                  <option key={i} value={i + 4}>
                    {i + 4} Mbps
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          录像格式 {r.format.toUpperCase()}，虚拟摄像头保持 1440p / 60 FPS。
        </p>
      </fieldset>
      <div className="mt-5 space-y-2">
        <p className="text-sm font-medium">窗口快捷键</p>
        <p className="text-xs text-muted-foreground">
          选中后按 F1–F12，或用 Ctrl、Alt、Cmd 搭配数字或字母。
        </p>
        {(Object.keys(actions) as Shortcut[]).map((key) => (
          <label key={key} className="flex items-center justify-between text-sm">
            {actions[key]}
            <Input
              className="h-8 w-36 text-center"
              readOnly
              value={r.options.keys[key]}
              onKeyDown={(e) => {
                if (e.key === 'Tab' || e.key === 'Escape' || e.nativeEvent.isComposing) return
                e.preventDefault()
                const combo = getShortcut(e)
                if (!combo) return
                if (Object.entries(r.options.keys).some(([k, v]) => v === combo && k !== key)) {
                  setIssue('此按键已分配给其他操作。')
                  return
                }
                setIssue('')
                r.configure({ keys: { ...r.options.keys, [key]: combo } })
              }}
            />
          </label>
        ))}
        {issue && (
          <p role="alert" className="text-xs text-destructive">
            {issue}
          </p>
        )}
      </div>
    </>
  )
}
export function RecordingSettings({ r }: { r: Recorder }) {
  const {
    audioSource,
    setAudioSource: onAudioSourceChange,
    audioInputId,
    setAudioInputId: onAudioInputChange,
    audioChannel,
    setAudioChannel: onAudioChannelChange,
    systemAudioSupported,
    locked: audioSettingsLocked,
  } = r
  const inputAvailable = Boolean(window.desktop && navigator.mediaDevices?.getUserMedia)

  return (
    <Dialog modal={false}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="设置" title="设置">
          <Settings className="size-5" aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[calc(100vh-200px)] overflow-y-auto shadow-xl"
      >
        <DialogTitle>设置</DialogTitle>
        <Tabs defaultValue="general" className="min-w-0 gap-4">
          <TabsList aria-label="设置选项卡">
            <TabsTrigger value="general" className="px-4">
              通用
            </TabsTrigger>
            <TabsTrigger value="sound" className="px-4">
              声音
            </TabsTrigger>
            <TabsTrigger value="quality">画质与快捷键</TabsTrigger>
          </TabsList>
          <TabsContent value="general">
            <GeneralSettings />
            <div className="mt-5 space-y-3 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={r.options.auto}
                  onChange={(e) => r.configure({ auto: e.target.checked })}
                />
                发现工作台后自动加载网页
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={r.options.minimize}
                  onChange={(e) => r.configure({ minimize: e.target.checked })}
                />
                最小化到系统托盘
              </label>
            </div>
          </TabsContent>
          <TabsContent value="quality">
            <Options r={r} />
          </TabsContent>
          <TabsContent value="sound">
            <fieldset disabled={audioSettingsLocked} className="space-y-3">
              <legend className="mb-2 text-sm font-medium">录制音频</legend>
              <div className="grid grid-cols-3 gap-2">
                {audioSources.map(({ value, label }) => (
                  <label
                    key={value}
                    className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm has-checked:border-primary/50 has-checked:bg-primary/5 has-disabled:cursor-not-allowed has-disabled:opacity-60"
                  >
                    <input
                      type="radio"
                      name="recording-audio-source"
                      value={value}
                      checked={audioSource === value}
                      disabled={
                        (value === 'system' && !systemAudioSupported) ||
                        (value === 'input' && !inputAvailable)
                      }
                      onChange={() => onAudioSourceChange(value)}
                      className="size-4 accent-primary"
                    />
                    {label}
                  </label>
                ))}
              </div>
              {!systemAudioSupported && (
                <div className="text-xs text-muted-foreground">
                  {r.capability === 'checking'
                    ? '正在检测电脑声音…'
                    : r.capability === 'error'
                      ? '电脑声音检测失败。'
                      : '当前环境不支持录制电脑声音。'}{' '}
                  <button
                    type="button"
                    className="text-primary underline"
                    onClick={() => void r.checkAudio()}
                  >
                    重新检测
                  </button>
                </div>
              )}
              {audioSource === 'input' && inputAvailable && (
                <AudioInputSetting value={audioInputId} onChange={onAudioInputChange} />
              )}
              {audioSource !== 'none' && (
                <div className="space-y-2">
                  <label htmlFor="recording-audio-channel" className="block text-sm font-medium">
                    声道
                  </label>
                  <select
                    id="recording-audio-channel"
                    className={selectClassName}
                    value={audioChannel}
                    onChange={(event) =>
                      onAudioChannelChange(event.currentTarget.value as RecordingAudioChannel)
                    }
                  >
                    {audioChannels.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {audioSource !== 'none' && !audioSettingsLocked && (
                <AudioTest
                  key={JSON.stringify([audioSource, audioInputId, audioChannel])}
                  source={audioSource}
                  inputId={audioInputId}
                  channel={audioChannel}
                  disabled={r.audioBlocked || (audioSource === 'system' && !r.preview)}
                />
              )}
              {audioSource === 'system' && !r.preview && (
                <p className="text-xs text-muted-foreground">请先加载网页，再试录电脑声音。</p>
              )}
            </fieldset>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
