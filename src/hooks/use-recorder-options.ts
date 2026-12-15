import { useState, useEffect, useMemo } from 'react'
import {
  validChoice,
  follow,
  fallback,
  same,
  effective,
  type Format,
  type Routes,
} from '../../shared/output'
import { validProfile } from '@/lib/recording-profile'
export const actions = { start: '开始录制', pause: '暂停或继续', stop: '停止录制' }
export type Shortcut = keyof typeof actions
export type RecorderOptions = {
  auto: boolean
  minimize: boolean
  routes: Routes
  mbps: number
  keys: Record<Shortcut, string>
}
const defaults: RecorderOptions = {
  auto: false,
  minimize: false,
  routes: { recording: follow, camera: follow },
  mbps: 8,
  keys: { start: 'F6', pause: 'F7', stop: 'F8' },
}
const key = 'vomate-options-v1'
function readSettings(): RecorderOptions {
  try {
    const p = JSON.parse(localStorage.getItem(key) || '{}')
    // Older versions always saved their 1440p60 default, even on a fresh launch.
    const legacy = validProfile(p.profile) ? p.profile : null
    const recording =
      legacy && !(p.preset === '超清' && same(legacy, fallback))
        ? { resolution: legacy.resolution, fps: legacy.fps }
        : follow
    const routes = p.routes
    const mbps = p.mbps ?? legacy?.mbps
    return {
      auto: p.auto === true,
      minimize: p.minimize === true,
      routes: {
        recording: validChoice(routes?.recording) ? routes.recording : recording,
        camera: validChoice(routes?.camera) ? routes.camera : follow,
      },
      mbps: Number.isInteger(mbps) && mbps >= 4 && mbps <= 24 ? mbps : 8,
      keys: { ...defaults.keys, ...p.keys },
    }
  } catch {
    return defaults
  }
}
export function getShortcut(e: KeyboardEvent | React.KeyboardEvent) {
  if (!/^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2]))$/.test(e.code)) return ''
  if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.code.startsWith('F')) return ''
  return [
    e.ctrlKey ? 'Ctrl' : '',
    e.metaKey ? 'Cmd' : '',
    e.altKey ? 'Alt' : '',
    e.shiftKey ? 'Shift' : '',
    e.code.replace(/^(Key|Digit)/, ''),
  ]
    .filter(Boolean)
    .join('+')
}
export function useRecorderOptions() {
  const [saved, setOptions] = useState(readSettings)
  const [source, setSource] = useState<Format | undefined>()
  const options = useMemo(() => {
    const profile = effective(saved.routes, source ?? fallback)
    return { ...saved, profile: { ...profile.recording, mbps: saved.mbps }, camera: profile.camera }
  }, [saved, source])
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(saved))
    } catch {
      /* Use in-memory preferences. */
    }
  }, [saved])
  function configure(change: Partial<RecorderOptions>) {
    if (
      change.routes &&
      (!validChoice(change.routes.recording) || !validChoice(change.routes.camera))
    )
      return
    if (
      change.mbps !== undefined &&
      (!Number.isInteger(change.mbps) || change.mbps < 4 || change.mbps > 24)
    )
      return
    setOptions((current) => ({ ...current, ...change }))
  }
  return { options, configure, source, setSource }
}
