import { ExternalLink, Loader2, Timer, Zap } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { IPC_CHANNELS } from 'shared/ipcChannels'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import { Title } from '@/components/common/Title'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAccounts } from '@/hooks/useAccounts'
import { useChromeConfigStore } from '@/hooks/useChromeConfig'
import { useToast } from '@/hooks/useToast'

interface SeckillStore {
  durationDays: number
  setDurationDays: (days: number) => void
}

const useSeckillStore = create<SeckillStore>()(
  persist(
    immer(set => ({
      durationDays: 200,
      setDurationDays: (days: number) =>
        set(state => {
          state.durationDays = days
        }),
    })),
    { name: 'xhs-seckill-storage', version: 1 },
  ),
)

/** 常用天数，点一下直接填 */
const PRESETS = [200, 180, 90, 48] as const

export default function XhsSeckill() {
  const { toast } = useToast()
  const accountId = useAccounts(store => store.currentAccountId)
  // 小红书登录态跟着账号走：切账号自动换
  const storageState = useChromeConfigStore(store => store.contexts[accountId]?.storageState ?? '')

  const durationDays = useSeckillStore(s => s.durationDays)
  const setDurationDays = useSeckillStore(s => s.setDurationDays)

  const [inputValue, setInputValue] = useState(String(durationDays))
  const [opening, setOpening] = useState(false)
  const [windowOpen, setWindowOpen] = useState(false)
  const [lastResult, setLastResult] = useState('')

  // 天数变化时同步输入框
  useEffect(() => {
    setInputValue(String(durationDays))
  }, [durationDays])

  // 轮询窗口状态和改写结果
  useEffect(() => {
    let alive = true
    const poll = async () => {
      try {
        const state = await window.ipcRenderer.invoke(IPC_CHANNELS.seckill.getState)
        if (!alive) return
        setWindowOpen(state.open)
        setLastResult(state.lastResult)
      } catch {
        // 主进程还没准备好时忽略
      }
    }
    void poll()
    const timer = setInterval(poll, 2000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  const commitDays = useCallback(
    (value: string) => {
      const num = Math.floor(Number(value))
      if (Number.isFinite(num) && num > 0) {
        setDurationDays(Math.min(num, 3650))
      }
    },
    [setDurationDays],
  )

  const handleOpen = useCallback(async () => {
    if (opening) return
    if (!storageState) {
      toast.error('当前账号还没有小红书登录态，请先到「中控台管理」连接一次小红书千帆')
      return
    }
    setOpening(true)
    try {
      const result = await window.ipcRenderer.invoke(IPC_CHANNELS.seckill.openCreate, {
        accountId,
        storageState,
        durationDays,
      })
      if (result.ok) {
        toast.success(result.message ?? '已打开创建页')
      } else {
        toast.error(result.error ?? '打开失败')
      }
    } catch (error) {
      toast.error(`打开失败：${(error as Error).message}`)
    } finally {
      setOpening(false)
    }
  }, [opening, storageState, accountId, durationDays, toast])

  const handleClose = useCallback(async () => {
    try {
      await window.ipcRenderer.invoke(IPC_CHANNELS.seckill.close)
      toast.success('已关闭秒杀窗口')
    } catch {
      toast.error('关闭失败')
    }
  }, [toast])

  const hasLogin = Boolean(storageState)

  return (
    <div className="container space-y-4 py-8">
      <Title
        title="小红书秒杀"
        description="打开千帆秒杀创建页，提交时自动把持续时长改成你设置的天数"
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Timer className="h-4 w-4" />
            持续时长
          </CardTitle>
          <CardDescription>
            千帆原生页面最多只能选 48 小时。这里设置的天数会在你点「提交」的那一刻写进请求。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="seckill-days">持续天数</Label>
            <div className="flex items-center gap-2">
              <Input
                id="seckill-days"
                type="number"
                min={1}
                max={3650}
                value={inputValue}
                onChange={e => setInputValue(e.target.value)}
                onBlur={() => commitDays(inputValue)}
                className="w-32"
              />
              <span className="text-sm text-muted-foreground">天</span>
              <div className="ml-2 flex flex-wrap gap-1.5">
                {PRESETS.map(days => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => setDurationDays(days)}
                    className={`rounded-md border px-2 py-1 text-xs transition-colors ${
                      durationDays === days
                        ? 'border-primary/50 bg-secondary text-foreground'
                        : 'border-border text-muted-foreground hover:border-primary/30 hover:text-foreground'
                    }`}
                  >
                    {days} 天
                  </button>
                ))}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              实测 200 天可正常创建。更长（如 365
              天）理论上也支持，但平台是否有隐性上限需要你自行验证。
            </p>
          </div>

          <div className="flex items-center gap-3">
            <Button onClick={handleOpen} disabled={opening || !hasLogin} size="lg">
              {opening ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  正在打开…
                </>
              ) : (
                <>
                  <ExternalLink className="mr-2 h-4 w-4" />
                  打开千帆秒杀创建页
                </>
              )}
            </Button>
            {windowOpen && (
              <Button variant="outline" onClick={handleClose}>
                关闭窗口
              </Button>
            )}
          </div>

          {!hasLogin && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-400">
              当前账号还没有小红书登录态。请先到「中控台管理」用小红书千帆连接一次，登录态会自动保存。
            </div>
          )}

          {lastResult && (
            <div className="rounded-lg border border-border bg-muted/40 p-3 text-sm">
              <span className="text-muted-foreground">最近一次提交：</span>
              <span className="ml-1 font-medium">{lastResult}</span>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Zap className="h-4 w-4" />
            使用步骤
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>1. 点上面的按钮，会弹出一个已登录千帆的浏览器窗口。</p>
          <p>2. 在窗口里自己选商品、填秒杀价和库存（跟平时操作一样）。</p>
          <p>
            3. 点「提交」——这一刻插件会把持续时长改成{' '}
            <span className="font-medium text-foreground">{durationDays} 天</span>。
          </p>
          <p>
            4. 提交后如果提示超时/失败，别急着重试，先去「营销工具 →
            直播间秒杀」列表看有没有创建成功： 这条请求是异步长任务，响应报错也可能已经建好了。
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
