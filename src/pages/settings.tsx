import { useState } from 'react'
import { FolderOpen, Laptop, Moon, Sun } from 'lucide-react'
import { useTheme } from '@/components/theme-provider'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import type { AppInfo } from '../../shared/types'

const themes = [
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
  { id: 'system', label: '跟随系统', icon: Laptop },
] as const

export function SettingsPage({
  appInfo,
  runtimeError,
}: {
  appInfo: AppInfo | null
  runtimeError: string | null
}) {
  const { theme, setTheme } = useTheme()
  const [directory, setDirectory] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [selecting, setSelecting] = useState(false)

  async function selectDirectory() {
    if (!window.desktop) return
    setSelecting(true)
    setError('')
    try {
      const selected = await window.desktop.selectDirectory()
      if (selected) setDirectory(selected)
    } catch (error) {
      setError(error instanceof Error ? error.message : '选择目录失败，请重试。')
    } finally {
      setSelecting(false)
    }
  }

  const unavailable = window.desktop ? '读取中…' : '仅桌面环境可用'
  const runtime = [
    ['Electron', appInfo?.versions.electron],
    ['Chromium', appInfo?.versions.chrome],
    ['Node.js', appInfo?.versions.node],
    ['Platform', appInfo?.platform],
  ]

  return (
    <>
      <div>
        <p className="mb-2 text-xs font-medium tracking-[0.18em] text-primary">MAKE IT YOURS</p>
        <h1 className="text-2xl font-semibold tracking-tight">应用设置</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          调整外观，查看运行环境，体验原生桌面能力。
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>外观主题</CardTitle>
          <CardDescription>主题偏好自动保存，跟随系统模式会响应系统外观变化。</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-3 gap-4">
            {themes.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => setTheme(id)}
                aria-pressed={theme === id}
                className={cn(
                  'flex flex-col items-center gap-3 rounded-lg border p-6 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                  theme === id ? 'border-primary bg-secondary text-primary' : 'hover:bg-muted',
                )}
              >
                <Icon className="size-6" strokeWidth={1.5} />
                {label}
              </button>
            ))}
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>原生目录选择</CardTitle>
          <CardDescription>通过类型安全的 preload API 调用 Electron 文件对话框。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button
            variant="outline"
            onClick={() => void selectDirectory()}
            disabled={!window.desktop || selecting}
          >
            <FolderOpen />
            {selecting ? '正在选择…' : '选择目录'}
          </Button>
          <p className="break-all rounded-lg bg-muted p-4 font-mono text-xs text-muted-foreground">
            {directory ??
              (window.desktop
                ? '尚未选择目录'
                : '浏览器预览中不可用，请使用 npm run dev 启动 Electron。')}
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>运行环境</CardTitle>
          <CardDescription>
            {appInfo
              ? `${appInfo.name} v${appInfo.version} · 通过主进程 IPC 获取`
              : '桌面运行时版本信息'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {runtime.map(([label, value]) => (
              <div key={label} className="rounded-lg border p-4">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-2 break-all font-mono text-sm">{value ?? unavailable}</dd>
              </div>
            ))}
          </dl>
          {runtimeError && (
            <p role="alert" className="mt-4 text-sm text-destructive">
              运行信息读取失败：{runtimeError}
            </p>
          )}
        </CardContent>
      </Card>
    </>
  )
}
