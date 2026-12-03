/**
 * 商品配置：贴一条商品链接 + 填「几号链接」→ 抓取页面 + AI 提取规格 → 存进商品库。
 *
 * 定位（12-01 用户明确）：商品资料是**外接**到配置词的，不写进用户编辑的配置词文本。
 * 配置词只放回复规则；AI 回复时由主流程把商品库单独拼进 system prompt，
 * 这样公屏上观众问「2 号链接什么材质」时，模型能按编号查到对应商品再答。
 */
import { Check, ImagePlus, Link2, Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { nanoid } from 'nanoid'
import { useCallback, useEffect, useRef, useState } from 'react'
import { IPC_CHANNELS } from 'shared/ipcChannels'
import type { ProductInfo, ProductLibrary } from 'shared/productInfo'
import { EMPTY_PRODUCT_LIBRARY, toLinkNo } from 'shared/productInfo'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useAccounts } from '@/hooks/useAccounts'
import { useAIProvider } from '@/hooks/useAIProvider'
import { useChromeConfigStore } from '@/hooks/useChromeConfig'
import { cn } from '@/lib/utils'

interface ScrapeResult {
  ok: boolean
  url: string
  title?: string
  price?: string
  specs?: string[]
  note?: string
  rawText?: string
  error?: string
}

/** 长边超过这个尺寸就压一下，4K 截图直接 base64 会把多模态接口撑爆 */
const MAX_IMAGE_EDGE = 1600

/** 下一个可用编号：现有最大编号 +1，空库从 1 开始 */
function nextLinkNo(products: ProductInfo[]): number {
  const used = products
    .map(product => toLinkNo(product.linkNo))
    .filter((value): value is number => typeof value === 'number')
  return used.length ? Math.max(...used) + 1 : 1
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string') return reject(new Error('读图失败'))
      resolve(result)
    }
    reader.onerror = () => reject(new Error('读图失败'))
    reader.readAsDataURL(file)
  })
}

/**
 * 图片 → base64（不带 data: 前缀）+ 一张给界面上看的缩略图。
 * 走 canvas 缩放，顺带把 png 转成 jpeg，体积能小一大截。
 */
async function prepareImage(file: File): Promise<{ base64: string; preview: string }> {
  const dataUrl = await readAsDataUrl(file)
  const fallback = { base64: dataUrl.slice(dataUrl.indexOf(',') + 1), preview: dataUrl }
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(file)
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return fallback
    // 尺码表多为白底，先铺白再画，避免透明 png 转 jpeg 变黑
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(bitmap, 0, 0, width, height)
    const out = canvas.toDataURL('image/jpeg', 0.9)
    return { base64: out.slice(out.indexOf(',') + 1), preview: out }
  } catch {
    return fallback
  } finally {
    bitmap?.close()
  }
}

export function GoodsConfigPanel() {
  const aiStore = useAIProvider('autoReply')
  const { provider, model } = aiStore.config
  const apiKey = aiStore.apiKeys[provider] ?? ''
  const customBaseURL = aiStore.customBaseURL
  const chromeContexts = useChromeConfigStore(state => state.contexts)
  // 商品库按账号隔离：所有读写都带这个 id，切账号就换一份库
  const currentAccountId = useAccounts(state => state.currentAccountId)

  const [library, setLibrary] = useState<ProductLibrary>(EMPTY_PRODUCT_LIBRARY)
  const [url, setUrl] = useState('')
  /** 「几号链接」输入框：存字符串方便输入，保存时再收敛成正整数 */
  const [linkNo, setLinkNo] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [draft, setDraft] = useState<{
    title: string
    price: string
    specs: string
    note: string
  } | null>(null)
  const sizeChartRef = useRef<HTMLInputElement>(null)
  const [sizeChartBusy, setSizeChartBusy] = useState(false)
  const [chartPreview, setChartPreview] = useState('')
  const [dragOver, setDragOver] = useState(false)

  const loadLibrary = useCallback(async () => {
    try {
      const next = await window.ipcRenderer.invoke(
        IPC_CHANNELS.products.getLibrary,
        currentAccountId,
      )
      setLibrary(next)
      // 「几号链接」预填成这个账号的下一个可用编号。
      // 必须**无条件**覆盖：A 店有 1~5 号，切到空的 B 店时要变回 1，
      // 否则 B 店第一个商品会被存成 5 号，两个店的编号就错位了。
      setLinkNo(String(nextLinkNo(next.products)))
    } catch (error) {
      setMessage(`读取商品库失败：${(error as Error).message}`)
    }
  }, [currentAccountId])
  useEffect(() => {
    void loadLibrary()
  }, [loadLibrary])

  // 切账号时把没保存的草稿丢掉：A 店抓了一半的商品不能留到 B 店去点保存
  // biome-ignore lint/correctness/useExhaustiveDependencies: 这里的依赖是「切换」这个事件本身，不是读它的值
  useEffect(() => {
    setDraft(null)
    setUrl('')
    setChartPreview('')
    setMessage('')
  }, [currentAccountId])

  const handleScrape = async () => {
    if (!url.trim()) {
      setMessage('先粘贴商品链接')
      return
    }
    if (!apiKey) {
      setMessage('先在「AI 回复」页配好模型 API Key，抓商品信息要靠它提取规格')
      return
    }
    setBusy(true)
    setMessage('正在打开商品页并提取信息，稍等十几秒…')
    setDraft(null)
    try {
      // 有已登录的账号就带上它的 storageState，这样淘宝/抖音的详情页才看得到
      const storageState = Object.values(chromeContexts ?? {}).find(
        c => c.storageState,
      )?.storageState
      const result: ScrapeResult = await window.ipcRenderer.invoke(IPC_CHANNELS.products.scrape, {
        url,
        provider,
        model,
        apiKey,
        customBaseURL,
        storageState,
      })
      if (!result.ok) {
        setMessage(
          `${result.error ?? '抓取失败'}${result.rawText ? `\n抓到的原文：${result.rawText.slice(0, 200)}…` : ''}`,
        )
        return
      }
      setDraft({
        title: result.title ?? '',
        price: result.price ?? '',
        specs: (result.specs ?? []).join('\n'),
        note: result.note ?? '',
      })
      setMessage('抓到了，确认下面的信息没问题就点「保存到商品库」。')
    } catch (error) {
      setMessage(`抓取失败：${(error as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  /** 尺码表：选图 / 拖入 / 粘贴 三条路都走这里，AI 识别成「S：胸围88…」后追加到草稿规格里 */
  const handleSizeChart = async (file?: File) => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setMessage('尺码表得是图片（jpg / png / webp 都行），PDF 或表格文件先截图再传。')
      return
    }
    if (!draft) {
      setMessage('先抓取一个商品，再把尺码表识别结果加进去')
      return
    }
    if (!apiKey) {
      setMessage('先在 AI 回复设置里配好模型 API Key')
      return
    }
    setSizeChartBusy(true)
    setMessage('正在识别尺码表…')
    try {
      const { base64, preview } = await prepareImage(file)
      setChartPreview(preview)
      const result = await window.ipcRenderer.invoke(IPC_CHANNELS.products.recognizeSizeChart, {
        imageBase64: base64,
        provider,
        model,
        apiKey,
        customBaseURL,
      })
      if (!result.ok) {
        setMessage(result.error ?? '尺码表识别失败')
        return
      }
      const existing = draft.specs
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean)
      const merged = [...existing, ...(result.specs ?? [])].filter(
        (s, i, arr) => arr.indexOf(s) === i,
      )
      setDraft({ ...draft, specs: merged.join('\n') })
      setMessage(`尺码表识别完成，加入了 ${result.specs?.length ?? 0} 条规格，确认后保存到商品库。`)
    } catch (error) {
      setMessage(`尺码表识别失败：${(error as Error).message}`)
    } finally {
      setSizeChartBusy(false)
      if (sizeChartRef.current) sizeChartRef.current.value = ''
    }
  }

  // 粘贴：拖不进来截图时，用户习惯直接 Ctrl/⌘+V。只有剪贴板里真有图片才接管，
  // 否则照常往输入框里粘文字。监听只挂一次，靠 ref 拿最新的 draft / handler。
  const sizeChartHandlerRef = useRef(handleSizeChart)
  const draftRef = useRef(draft)
  useEffect(() => {
    sizeChartHandlerRef.current = handleSizeChart
    draftRef.current = draft
  })
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (!draftRef.current) return
      const items = event.clipboardData?.items
      if (!items) return
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
        const file = item.getAsFile()
        if (!file) continue
        event.preventDefault()
        void sizeChartHandlerRef.current(file)
        return
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  const saveDraft = async () => {
    if (!draft?.title.trim()) {
      setMessage('商品名称不能为空')
      return
    }
    const parsedLinkNo = toLinkNo(linkNo)
    // 同一个编号挂两个商品，AI 会被问懵（「3号什么材质」到底答哪个），这里直接拦住
    const conflict = parsedLinkNo
      ? library.products.find(p => toLinkNo(p.linkNo) === parsedLinkNo)
      : undefined
    if (conflict) {
      setMessage(
        `${parsedLinkNo} 号链接已经给了「${conflict.title}」，换一个编号（或者先去列表里删掉那个商品）。`,
      )
      return
    }
    const product: ProductInfo = {
      id: nanoid(),
      linkNo: parsedLinkNo,
      url: url.trim(),
      title: draft.title.trim(),
      price: draft.price.trim() || undefined,
      specs: draft.specs
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean),
      note: draft.note.trim() || undefined,
      createdAt: Date.now(),
      enabled: true,
    }
    try {
      const nextLibrary = await window.ipcRenderer.invoke(
        IPC_CHANNELS.products.add,
        currentAccountId,
        product,
      )
      setLibrary(nextLibrary)
      setDraft(null)
      setUrl('')
      // 连续录入多个商品时，编号自动 +1，省得每次手打
      setLinkNo(String(nextLinkNo(nextLibrary.products)))
      setMessage(
        parsedLinkNo
          ? `已保存为 ${parsedLinkNo} 号链接。AI 回复时会自动带上这个商品的资料，不用你写进配置词。`
          : '已保存，但没填几号链接——观众问「几号」时 AI 对不上号，建议补一个编号。',
      )
    } catch (error) {
      setMessage(`保存失败：${(error as Error).message}`)
    }
  }

  const toggleProduct = async (product: ProductInfo) => {
    const next = {
      products: library.products.map(p =>
        p.id === product.id ? { ...p, enabled: !p.enabled } : p,
      ),
    }
    setLibrary(next)
    try {
      await window.ipcRenderer.invoke(IPC_CHANNELS.products.saveLibrary, currentAccountId, next)
    } catch (error) {
      setMessage(`保存失败：${(error as Error).message}`)
      void loadLibrary()
    }
  }

  const removeProduct = async (id: string) => {
    try {
      setLibrary(
        await window.ipcRenderer.invoke(IPC_CHANNELS.products.remove, currentAccountId, id),
      )
    } catch (error) {
      setMessage(`删除失败：${(error as Error).message}`)
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Link2 className="h-5 w-5" />
            添加商品
          </CardTitle>
          <CardDescription>
            先填「几号链接」再粘商品链接，抓完存进商品库。AI 回复时会把商品库外挂在配置词旁边，
            观众问「2 号链接什么材质」就能按编号查到对应商品。淘宝、抖音这类要登录的站点，
            会带上你已连接账号的登录状态去抓。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-end gap-2">
            <div className="w-24 shrink-0 space-y-2">
              <Label htmlFor="product-link-no">几号链接</Label>
              <Input
                id="product-link-no"
                value={linkNo}
                onChange={e => setLinkNo(e.target.value)}
                placeholder="如 3"
                inputMode="numeric"
                className="text-center"
                onKeyDown={e => {
                  if (e.key === 'Enter') void handleScrape()
                }}
              />
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              <Label>商品链接</Label>
              <Input
                value={url}
                onChange={e => setUrl(e.target.value)}
                placeholder="粘贴商品链接，或带口令的分享文本"
                onKeyDown={e => {
                  if (e.key === 'Enter') void handleScrape()
                }}
              />
            </div>
            <Button onClick={() => void handleScrape()} disabled={busy}>
              {busy ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Plus className="mr-2 h-4 w-4" />
              )}
              {busy ? '抓取中…' : '抓取'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            公屏上观众问「{linkNo.trim() || '3'} 号链接是什么材质」「这个链接多少钱」时，AI
            靠这个编号认出是哪一款再去查资料；编号填错，它就会拿别的商品来答。
          </p>

          {draft && (
            <div className="space-y-3 rounded-md border border-success/40 bg-success/5 p-4">
              <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                <Check className="h-4 w-4 text-green-600" />
                抓取结果（可以直接改）
                {toLinkNo(linkNo) && (
                  <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">
                    将保存为 {toLinkNo(linkNo)} 号链接
                  </span>
                )}
              </div>
              <div className="space-y-2">
                <Label>商品名称</Label>
                <Input
                  value={draft.title}
                  onChange={e => setDraft({ ...draft, title: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label>价格</Label>
                <Input
                  value={draft.price}
                  onChange={e => setDraft({ ...draft, price: e.target.value })}
                  placeholder="选填"
                />
              </div>
              <div className="space-y-2">
                <Label>备注（售后、发货、活动等）</Label>
                <Textarea
                  value={draft.note}
                  onChange={e => setDraft({ ...draft, note: e.target.value })}
                  rows={3}
                  placeholder="选填"
                />
              </div>
              <div className="space-y-2">
                <Label>规格（一行一条，如「材质：绵羊毛100%」）</Label>
                <Textarea
                  value={draft.specs}
                  onChange={e => setDraft({ ...draft, specs: e.target.value })}
                  rows={12}
                  placeholder={'材质：绵羊毛100%\n适用季节：冬季\n长度：160cm'}
                />
                <input
                  ref={sizeChartRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={e => void handleSizeChart(e.target.files?.[0])}
                />
                {/* 尺码表投放区：点击选图 / 拖入 / 直接粘贴截图，三条路入口 */}
                <button
                  type="button"
                  aria-label="上传尺码表图片"
                  aria-busy={sizeChartBusy}
                  onClick={() => {
                    if (!sizeChartBusy) sizeChartRef.current?.click()
                  }}
                  onDragOver={e => {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'copy'
                    setDragOver(true)
                  }}
                  onDragLeave={e => {
                    e.preventDefault()
                    // 拖过内部子元素也会触发 dragleave，只有真正离开整块才取消高亮
                    const next = e.relatedTarget as Node | null
                    if (next && e.currentTarget.contains(next)) return
                    setDragOver(false)
                  }}
                  onDrop={e => {
                    e.preventDefault()
                    setDragOver(false)
                    void handleSizeChart(e.dataTransfer.files?.[0])
                  }}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-3 rounded-md border border-dashed bg-transparent p-3 text-left text-sm transition-colors',
                    dragOver
                      ? 'border-primary bg-primary/10'
                      : 'border-muted-foreground/30 hover:border-primary/60 hover:bg-muted/40',
                    sizeChartBusy && 'pointer-events-none opacity-70',
                  )}
                >
                  {sizeChartBusy ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
                  ) : (
                    <ImagePlus className="h-4 w-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">
                      {sizeChartBusy ? '正在识别尺码表…' : '拖入尺码表图片，或点击选择'}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      也可以直接 Ctrl / ⌘ + V 粘贴截图 · 识别结果会追加到上面的规格里
                    </span>
                  </span>
                  {chartPreview && (
                    <img
                      src={chartPreview}
                      alt="尺码表预览"
                      className="h-12 w-12 shrink-0 rounded border object-cover"
                    />
                  )}
                </button>
                <p className="text-xs text-muted-foreground">
                  尺码表是图片时，抓取可能读不到；传上来让 AI
                  逐行识别成「S：胸围88cm，衣长60cm」这样的规格。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void saveDraft()} disabled={busy}>
                  保存到商品库
                </Button>
                <Button variant="ghost" onClick={() => setDraft(null)}>
                  取消
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                保存后 AI 回复时会自动带上这个商品的资料（外挂在配置词旁边，不写进配置词内容）。
              </p>
            </div>
          )}

          {message && (
            <div className="whitespace-pre-wrap rounded-md bg-muted p-3 text-xs text-muted-foreground">
              {message}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <RefreshCw className="h-5 w-5" />
            已收录商品（{library.products.length}）
          </CardTitle>
          <CardDescription>
            开启的商品会在 AI 回复时作为「本店商品资料」一并提供给模型（不写进配置词文本）。
            暂时不用的商品关掉开关就行，不用删。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {library.products.length === 0 && (
            <p className="text-sm text-muted-foreground">还没有商品，先在上面贴一条链接抓取吧。</p>
          )}
          {[...library.products]
            .sort((a, b) => (toLinkNo(a.linkNo) ?? 999) - (toLinkNo(b.linkNo) ?? 999))
            .map(product => (
              <div key={product.id} className="rounded-md border p-3 space-y-2">
                <div className="flex items-start gap-3">
                  <Switch
                    checked={product.enabled}
                    onCheckedChange={() => void toggleProduct(product)}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {toLinkNo(product.linkNo) ? (
                        <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">
                          {toLinkNo(product.linkNo)} 号链接
                        </span>
                      ) : (
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                          未编号
                        </span>
                      )}
                      <p className="min-w-0 text-sm font-medium break-words">{product.title}</p>
                    </div>
                    <p className="text-xs text-muted-foreground break-all">{product.url}</p>
                    {product.price && <p className="text-xs">价格：{product.price}</p>}
                    {product.specs.length > 0 && (
                      <div className="text-xs text-muted-foreground space-y-0.5">
                        {product.specs.map(spec => (
                          <p key={spec}>· {spec}</p>
                        ))}
                      </div>
                    )}
                    {product.note && (
                      <p className="text-xs text-muted-foreground whitespace-pre-wrap">
                        备注：{product.note}
                      </p>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-destructive"
                    onClick={() => void removeProduct(product.id)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
        </CardContent>
      </Card>
    </div>
  )
}
