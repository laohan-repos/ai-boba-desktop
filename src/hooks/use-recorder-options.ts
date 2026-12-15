import { useState, useEffect } from 'react'
import { validProfile, profiles } from '@/lib/recording-profile'
import type { RecordingProfile } from '../../shared/types'
export const actions = { start: '开始录制', pause: '暂停或继续', stop: '停止录制' }
export type Shortcut = keyof typeof actions
export type RecorderOptions = {
  auto: boolean
  minimize: boolean
  profile: RecordingProfile
  preset: string
  keys: Record<Shortcut, string>
}
const defaults: RecorderOptions = {
  auto: false,
  minimize: false,
  profile: profiles.超清,
  preset: '超清',
  keys: { start: 'F6', pause: 'F7', stop: 'F8' },
}
const key = 'vomate-options-v1'
function readSettings(): RecorderOptions {
  try {
    const p = JSON.parse(localStorage.getItem(key) || '{}')
    if (!validProfile(p.profile)) return defaults
    return {
      auto: p.auto === true,
      minimize: p.minimize === true,
      profile: p.profile,
      preset: Object.hasOwn(profiles, p.preset) ? p.preset : '自定义',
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
  const [options, setOptions] = useState(readSettings)
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(options))
    } catch {
      /* Use in-memory preferences. */
    }
  }, [options])
  function configure(change: Partial<RecorderOptions>) {
    if (change.profile && !validProfile(change.profile)) return
    setOptions((current) => ({ ...current, ...change }))
  }
  return { options, configure }
}
