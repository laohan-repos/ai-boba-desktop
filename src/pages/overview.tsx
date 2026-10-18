import {
  Accessibility,
  ArrowRight,
  ArrowUpRight,
  Atom,
  Check,
  Feather,
  Layers3,
  Monitor,
  Paintbrush,
  Terminal,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const stack = [
  {
    name: 'Electron',
    detail: '跨平台桌面运行时',
    icon: Monitor,
    href: 'https://www.electronjs.org/docs/latest/',
  },
  { name: 'React', detail: '组件化界面开发', icon: Atom, href: 'https://react.dev/' },
  {
    name: 'shadcn/ui',
    detail: '可自由修改的 UI 组件',
    icon: Layers3,
    href: 'https://ui.shadcn.com/docs',
  },
  {
    name: 'Tailwind CSS',
    detail: '实用优先的样式系统',
    icon: Paintbrush,
    href: 'https://tailwindcss.com/docs',
  },
  {
    name: 'Radix UI',
    detail: '无障碍交互基础组件',
    icon: Accessibility,
    href: 'https://www.radix-ui.com/primitives',
  },
  {
    name: 'Lucide Icons',
    detail: '清晰、统一的 SVG 图标',
    icon: Feather,
    href: 'https://lucide.dev/guide/',
  },
]

export function OverviewPage({ onExplore }: { onExplore: () => void }) {
  return (
    <>
      <div>
        <p className="mb-2 text-xs font-medium tracking-[0.18em] text-primary">HELLO, BUILDER</p>
        <h1 className="text-2xl font-semibold tracking-tight">项目概览</h1>
        <p className="mt-2 text-sm text-muted-foreground">基础设施已就绪，把时间留给你的产品。</p>
      </div>
      <section className="relative overflow-hidden rounded-2xl border border-primary/15 bg-secondary/60 px-7 py-8">
        <div className="absolute right-7 top-6 flex size-28 items-center justify-center rounded-3xl border border-primary/10 bg-background/50 max-[1050px]:hidden">
          <Layers3 className="size-12 text-primary/65" strokeWidth={1.2} />
        </div>
        <Badge
          variant="outline"
          className="mb-5 gap-1.5 border-primary/20 bg-background/60 text-primary"
        >
          <Check className="size-3" /> 你的桌面开发起点
        </Badge>
        <h2 className="max-w-lg text-3xl font-semibold leading-snug tracking-tight">
          从一个想法，
          <br />
          到一个桌面应用。
        </h2>
        <p className="mt-4 max-w-lg text-sm leading-7 text-muted-foreground">
          类型安全的进程通信、现代 UI 组件和完整构建流程。
          <br />
          一套熟悉的技术栈，一个开箱即用的工作空间。
        </p>
        <div className="mt-6 flex gap-3">
          <Button onClick={onExplore}>
            探索组件
            <ArrowRight />
          </Button>
          <Button asChild variant="outline">
            <a href="https://electron-vite.org/guide/" target="_blank" rel="noreferrer">
              阅读文档
              <ArrowUpRight />
            </a>
          </Button>
        </div>
      </section>

      <section>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold">六种工具，一个框架</h2>
          <Badge variant="outline">TypeScript + Vite</Badge>
        </div>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
          {stack.map(({ name, detail, icon: Icon, href }) => (
            <a
              key={name}
              href={href}
              target="_blank"
              rel="noreferrer"
              className="group flex items-center gap-3 rounded-xl border bg-card p-4 transition-colors hover:border-primary/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
                <Icon className="size-5" strokeWidth={1.6} />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-medium">{name}</h3>
                <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
              </div>
              <ArrowUpRight className="ml-auto size-3.5 shrink-0 text-muted-foreground group-hover:text-primary" />
            </a>
          ))}
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">下一步，开始创造</CardTitle>
            <CardDescription>清晰的目录，让每一行代码都有归属。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {[
              ['01', '构建你的界面', 'src/pages/ · src/components/'],
              ['02', '接入桌面能力', 'electron/main.ts · electron/preload.ts'],
              ['03', '构建与分发', 'electron-builder.yml'],
            ].map(([number, label, path]) => (
              <div key={number} className="flex items-center gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[10px] text-muted-foreground">
                  {number}
                </span>
                <div>
                  <p className="text-xs font-medium">{label}</p>
                  <p className="mt-1 font-mono text-[10px] text-muted-foreground">{path}</p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
        <Card className="overflow-hidden border-[#292936] bg-[#20202b] text-[#f1f1f5]">
          <CardHeader className="border-b border-white/10 py-4">
            <CardTitle className="flex items-center gap-2 text-xs text-[#aaaaba]">
              <Terminal className="size-4" />
              快速启动
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5 pt-6 font-mono text-xs">
            <div>
              <p className="mb-2 text-[#9292a6]"># 启动开发环境</p>
              <p>
                <span className="text-[#a59eff]">$ </span>npm run dev
              </p>
            </div>
            <div>
              <p className="mb-2 text-[#9292a6]"># 构建桌面应用</p>
              <p>
                <span className="text-[#a59eff]">$ </span>npm run build
              </p>
            </div>
            <div>
              <p className="mb-2 text-[#9292a6]"># 生成 Windows 安装包</p>
              <p>
                <span className="text-[#a59eff]">$ </span>npm run dist:win
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </>
  )
}
