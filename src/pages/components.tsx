import { useState, type FormEvent } from 'react'
import { Check, Folder, Plus, Sparkles } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

export function ComponentsPage() {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [projects, setProjects] = useState<string[]>([])
  const [showHint, setShowHint] = useState(true)
  const [message, setMessage] = useState('')

  function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = name.trim()
    if (!value) return
    setProjects((current) => [...current, value])
    setMessage(`示例项目「${value}」已创建，仅保留在当前会话。`)
    setName('')
    setOpen(false)
  }

  return (
    <>
      <div>
        <p className="mb-2 text-xs font-medium tracking-[0.18em] text-primary">
          COMPONENT PLAYGROUND
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">组件示例</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          试试这些真实可交互的组件，然后把它们用到你的产品里。
        </p>
      </div>
      <Tabs defaultValue="basic">
        <TabsList aria-label="组件分类">
          <TabsTrigger value="basic">基础组件</TabsTrigger>
          <TabsTrigger value="interaction">交互示例</TabsTrigger>
        </TabsList>
        <TabsContent value="basic" className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>按钮与状态</CardTitle>
              <CardDescription>统一的尺寸、颜色、焦点状态和 Lucide 图标。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex flex-wrap gap-3">
                <Button onClick={() => setMessage('主按钮已点击')}>
                  <Sparkles />
                  主按钮
                </Button>
                <Button variant="secondary" onClick={() => setMessage('次要按钮已点击')}>
                  次要按钮
                </Button>
                <Button variant="outline" onClick={() => setMessage('描边按钮已点击')}>
                  描边按钮
                </Button>
                <Button variant="ghost" onClick={() => setMessage('轻量按钮已点击')}>
                  轻量按钮
                </Button>
                <Button disabled>禁用状态</Button>
              </div>
              <div className="flex gap-3">
                <Badge>
                  <Check className="size-3" />
                  已就绪
                </Badge>
                <Badge variant="secondary">开发中</Badge>
                <Badge variant="outline">v0.1.0</Badge>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>输入与开关</CardTitle>
              <CardDescription>键盘操作、标签关联与清晰的输入反馈。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="max-w-md space-y-2">
                <label htmlFor="demo-name" className="text-sm font-medium">
                  项目名称
                </label>
                <Input
                  id="demo-name"
                  placeholder="给你的下一个想法起个名字"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={80}
                />
              </div>
              <div className="flex items-center justify-between rounded-lg border p-4">
                <div>
                  <label htmlFor="show-hint" className="text-sm font-medium">
                    显示开发提示
                  </label>
                  <p className="mt-1 text-xs text-muted-foreground">切换下面的提示文字</p>
                </div>
                <Switch id="show-hint" checked={showHint} onCheckedChange={setShowHint} />
              </div>
              {showHint && (
                <p className="rounded-lg bg-secondary px-4 py-3 text-xs leading-relaxed text-secondary-foreground">
                  组件源码位于 src/components/ui/，你可以直接修改样式和行为。
                </p>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="interaction">
          <Card>
            <CardHeader>
              <CardTitle>创建示例项目</CardTitle>
              <CardDescription>
                Radix Dialog 提供焦点管理、Escape 关闭和键盘导航。此示例使用当前会话内的 React
                状态。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <Dialog open={open} onOpenChange={setOpen}>
                <DialogTrigger asChild>
                  <Button>
                    <Plus />
                    新建项目
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>新建项目</DialogTitle>
                    <DialogDescription>输入项目名称，体验一个完整的弹窗表单。</DialogDescription>
                  </DialogHeader>
                  <form id="create-project" onSubmit={createProject} className="space-y-2">
                    <label htmlFor="project-name" className="text-sm font-medium">
                      项目名称
                    </label>
                    <Input
                      id="project-name"
                      placeholder="例如：我的桌面应用"
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      maxLength={80}
                      required
                    />
                  </form>
                  <DialogFooter>
                    <DialogClose asChild>
                      <Button variant="outline">取消</Button>
                    </DialogClose>
                    <Button type="submit" form="create-project" disabled={!name.trim()}>
                      创建项目
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
              <div className="rounded-lg border border-dashed px-5 py-6">
                {projects.length === 0 ? (
                  <p className="text-center text-sm text-muted-foreground">
                    还没有示例项目，创建第一个试试。
                  </p>
                ) : (
                  <ul className="space-y-3">
                    {projects.map((project, index) => (
                      <li key={`${index}-${project}`} className="flex items-center gap-3 text-sm">
                        <Folder className="size-4 text-primary" />
                        {project}
                        <Badge variant="secondary" className="ml-auto">
                          示例
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      <div role="status" aria-live="polite" className="min-h-5 text-sm text-primary">
        {message}
      </div>
    </>
  )
}
