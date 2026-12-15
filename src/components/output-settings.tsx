import type { useWebRecorder } from '@/hooks/use-web-recorder'
import {
  plan,
  presets,
  same,
  type Route,
  type Choice,
  type OutputRequest,
  type Format,
} from '../../shared/output'

type Recorder = ReturnType<typeof useWebRecorder>
const format = (p: Format) => p.resolution + 'p · ' + p.fps + ' FPS'
const selectStyle =
  'min-w-0 w-full rounded-md border bg-background px-2 py-1.5 text-xs disabled:opacity-60'
function apply(r: Recorder, request: OutputRequest) {
  const { blocked, next } = plan(r.outputState, request)
  if (blocked.length) return
  r.configure({ routes: { recording: next.profiles.recording, camera: next.profiles.camera } })
}

export function ScenePicker({ r, compact = false }: { r: Recorder; compact?: boolean }) {
  const { profiles, effective, linked } = r.outputState
  const scene =
    Object.entries(presets).find(
      ([, p]) => same(p, profiles.recording) && same(p, profiles.camera),
    )?.[0] ?? 'custom'
  return (
    <div className="space-y-2 text-xs">
      <label className="flex items-center justify-between gap-3 font-medium">
        <span className="shrink-0">输出场景</span>
        <select
          aria-label={compact ? '输出场景' : '画质预设'}
          className={selectStyle + ' max-w-52'}
          value={scene}
          disabled={r.settingsLocked}
          onChange={(e) => apply(r, { preset: e.target.value as keyof typeof presets })}
        >
          <option value="follow">跟随工作台</option>
          {Object.entries(presets)
            .filter(([k]) => k !== 'follow')
            .map(([k, p]) => (
              <option key={k} value={k}>
                {p.label} · {p.resolution}p{p.fps}
              </option>
            ))}
          <option value="custom" disabled>
            独立设置
          </option>
        </select>
      </label>
      {compact && (
        <div className="grid grid-cols-[1fr_auto] gap-y-1 text-muted-foreground">
          <span>录制</span>
          <span data-testid="record-format">{format(effective.recording)}</span>
          {r.camera?.supported && (
            <>
              <span>虚拟摄像头</span>
              <span data-testid="camera-format">{format(effective.camera)}</span>
            </>
          )}
        </div>
      )}
      {(Object.values(profiles.recording).includes('follow') ||
        Object.values(profiles.camera).includes('follow')) && (
        <p className="text-muted-foreground leading-relaxed">
          {linked
            ? '工作台 ' + format(profiles.workbench)
            : '未同步画质，跟随项暂用 1440p · 60 FPS。请在配对时授权管理画质与声音。'}
        </p>
      )}
    </div>
  )
}

function Choices({ r, route, label }: { r: Recorder; route: Route; label: string }) {
  const { locked, profiles, effective } = r.outputState
  const field = (key: keyof Choice, title: string, choices: readonly number[], unit: string) => (
    <label className="grid gap-1 text-xs text-muted-foreground">
      {title}
      <select
        className={selectStyle + ' text-foreground'}
        aria-label={label + title}
        value={profiles[route][key]}
        onChange={(e) =>
          apply(r, {
            [route]: { [key]: e.target.value === 'follow' ? 'follow' : Number(e.target.value) },
          })
        }
      >
        <option value="follow">跟随工作台</option>
        {choices.map((n) => (
          <option key={n} value={n}>
            {n}
            {unit}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <fieldset className="space-y-2 border-t pt-3" disabled={locked[route]}>
      <div className="flex items-center justify-between text-sm font-medium">
        {label}
        <span className="text-xs font-normal text-primary">{format(effective[route])}</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {field('resolution', '分辨率', [720, 1080, 1440], 'p')}
        {field('fps', '帧率', [30, 60], ' FPS')}
      </div>
    </fieldset>
  )
}
export function OutputSettings({ r }: { r: Recorder }) {
  return (
    <div className="space-y-3">
      <ScenePicker r={r} />
      <Choices r={r} route="recording" label="录制" />
      <label className="flex items-center justify-between gap-4 text-xs">
        <span className="shrink-0">{r.format.toUpperCase()} 视频码率</span>
        <select
          className={selectStyle + ' max-w-36'}
          value={r.options.mbps}
          disabled={r.locked}
          onChange={(e) => r.configure({ mbps: Number(e.target.value) })}
        >
          {Array.from({ length: 21 }, (_, i) => (
            <option key={i} value={i + 4}>
              {i + 4} Mbps
            </option>
          ))}
        </select>
      </label>
      {r.camera?.supported && <Choices r={r} route="camera" label="虚拟摄像头" />}
    </div>
  )
}
