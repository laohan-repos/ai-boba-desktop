import { useState } from 'react'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { useRemote } from '@/hooks/use-remote'
import type { useWebRecorder } from '@/hooks/use-web-recorder'

const phases = {
  off: '未配对',
  connecting: '连接中',
  verify: '请核对',
  approved: '等待确认',
  online: '已连接',
  offline: '正在重连',
}
const permissions = {
  record: '控制录制',
  camera: '控制摄像头',
  layout: '跟随横竖屏',
  settings: '管理画质与声音',
}

export function RemotePanel({ recorder }: { recorder: ReturnType<typeof useWebRecorder> }) {
  const { status, notice, control } = useRemote(recorder)
  const [host, setHost] = useState<string>()
  const [port, setPort] = useState('')
  const [grants, setGrants] = useState({
    record: false,
    camera: false,
    layout: false,
    settings: false,
  })
  const address = host ?? recorder.workbench?.workbench?.address ?? ''
  const { phase, code } = status
  const connected = phase === 'online' || phase === 'offline'
  if (!recorder.desktop) return null
  return (
    <details className="rounded-lg border bg-card p-3 text-xs">
      <summary className="cursor-pointer font-medium">
        工作台联动 <span className="float-right text-muted-foreground">{phases[phase]}</span>
      </summary>
      <div className="mt-2 grid gap-2 leading-relaxed">
        {phase === 'off' ? (
          <>
            <p className="text-muted-foreground">
              先在播吧工作台的「设置 → 播吧伴侣」中点击「开始配对」。
            </p>
            <div className="grid grid-cols-[1fr_74px] gap-1.5">
              <Input
                className="h-8 px-2"
                aria-label="工作台 IP"
                placeholder="工作台 IP"
                value={address}
                onChange={(e) => setHost(e.target.value)}
              />
              <Input
                className="h-8 px-2"
                aria-label="配对端口"
                placeholder="端口"
                inputMode="numeric"
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={!address || !port}
              onClick={() => {
                setGrants({ record: false, camera: false, layout: false, settings: false })
                void control({ type: 'connect', host: address.trim(), port: Number(port) })
              }}
            >
              连接工作台
            </Button>
          </>
        ) : (
          <>
            <div className="font-mono">
              {status.host} / {status.port}
            </div>
            {code && (
              <div className="rounded-md bg-muted p-2 text-center">
                核对两端验证码
                <strong className="block text-lg tracking-widest">{code}</strong>
              </div>
            )}
            {phase === 'verify' && code && (
              <>
                <p>配对将允许对方查看本次运行状态。可额外授权以下操作。</p>
                {(Object.keys(permissions) as (keyof typeof permissions)[]).map((key) => (
                  <label key={key} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={grants[key]}
                      onChange={(e) => setGrants({ ...grants, [key]: e.target.checked })}
                    />
                    {permissions[key]}
                  </label>
                ))}
                {grants.settings && (
                  <p className="text-muted-foreground">
                    允许工作台和已接入的助手查看及调整两路画质、选择音源。开始录制或输出仍需单独授权。
                  </p>
                )}
                <Button size="sm" onClick={() => void control({ type: 'approve', code, grants })}>
                  验证码相同，确认授权
                </Button>
              </>
            )}
            {connected && (
              <p>
                已授权查看状态
                {(Object.keys(permissions) as (keyof typeof permissions)[]).map((key) =>
                  status.grants?.[key] ? '、' + permissions[key] : '',
                )}
              </p>
            )}
            <Button variant="outline" size="sm" onClick={() => void control({ type: 'revoke' })}>
              {connected ? '撤销配对' : '取消配对'}
            </Button>
          </>
        )}
        {(notice || status.message) && <p role="status">{notice || status.message}</p>}
      </div>
    </details>
  )
}
