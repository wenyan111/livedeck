/**
 * 商品链接抓取：贴一个商品 URL → Playwright 打开 → 抓页面可见文字 + og/meta →
 * 交给 AI 提取商品名 / 价格 / 规格。
 *
 * 为什么不写平台专用爬虫：抖音/淘宝/小红书的签名（a_bogus、x-s）隔三差五就变，
 * GitHub 上那些项目都是 Python + cookie 池 + 非商用许可，塞不进桌面软件。
 * 这里走「浏览器渲染 + 大模型理解」的通用路子，5 个平台同一套逻辑，
 * 抓不到时把原始页面文字留给用户手动补充，不至于完全没用。
 */
import { createLogger } from '#/logger'
import { type BrowserSession, browserManager } from '#/managers/BrowserSessionManager'
import { AIChatService } from '#/services/AIChatServices'

const logger = createLogger('商品抓取')

export interface ScrapeResult {
  ok: boolean
  url: string
  /** 页面标题（og:title 优先） */
  title?: string
  /** 价格（AI 提取） */
  price?: string
  /** 规格列表（AI 提取） */
  specs?: string[]
  /** 备注 / 其它要点 */
  note?: string
  /** 抓到的页面原文前若干字，抓取失败时给用户参考 */
  rawText?: string
  error?: string
}

export interface ScrapeOptions {
  url: string
  /** AI 提取用的配置（和 AI 回复同一套 provider/model/key） */
  provider: string
  model: string
  apiKey: string
  customBaseURL?: string
  /** 该平台已登录的 storageState（JSON 字符串），用于抓需要登录的商品页 */
  storageState?: string
}

/** 上传尺码表识别的入参（图片是纯 base64，不含 data: 前缀） */
export interface SizeChartOptions {
  imageBase64: string
  provider: string
  model: string
  apiKey: string
  customBaseURL?: string
}

export interface SizeChartResult {
  ok: boolean
  /** 识别出的规格条目，可直接追加到商品规格里 */
  specs?: string[]
  error?: string
}

/** 最多交给 AI 的页面文字长度（滚动+展开后详情页会很长，给足但别爆 token） */
const MAX_TEXT = 30000

/**
 * 在页面里抓可见文字、og/meta、JSON-LD 和页面内嵌的商品数据。
 * 详情页很多规格藏在 script 里的 JSON（__NEXT_DATA__ / RENDER_DATA 等）和折叠面板，
 * 只靠首屏 innerText 会漏掉一大半，所以这里多管齐下。
 */
const EXTRACT_SCRIPT = () => {
  const meta = (name: string, attribute = 'property') =>
    document.querySelector(`meta[${attribute}="${name}"]`)?.getAttribute('content') || ''
  const body = document.body
  const clone = body.cloneNode(true) as HTMLElement
  clone.querySelectorAll('script, style, noscript, svg, iframe').forEach(el => {
    el.remove()
  })
  let text = (clone.innerText || clone.textContent || '').replace(/\n{3,}/g, '\n\n').trim()
  if (text.length > 60000) text = text.slice(0, 60000)

  // JSON-LD（schema.org/Product）里有最干净的价格和规格
  const jsonLd: string[] = []
  document.querySelectorAll('script[type="application/ld+json"]').forEach(el => {
    const raw = el.textContent?.trim()
    if (raw) jsonLd.push(raw.slice(0, 4000))
  })
  // 常见 SPA 内嵌数据：只挑含商品关键词的，避免把整页状态都塞给模型
  const embedded: string[] = []
  document.querySelectorAll('script:not([src])').forEach(el => {
    const raw = el.textContent?.trim() ?? ''
    if (
      raw.length > 100 &&
      raw.length < 80000 &&
      /"(price|title|sku|spec|properties|attributes|goods_name|product_name)"/i.test(raw)
    ) {
      embedded.push(raw.slice(0, 8000))
    }
  })

  // 尺码表图：alt / 父级文案 / src 里带「尺码 / size / 规格表」关键词的图片，
  // 抓出来单独交给视觉模型识别（详情图里的文字纯文本抓不到）
  const sizeChartImages: string[] = []
  document.querySelectorAll('img').forEach(img => {
    const label = [
      img.getAttribute('alt') || '',
      img.getAttribute('title') || '',
      (img.parentElement?.textContent || '').slice(0, 40),
      img.getAttribute('src') || '',
      img.getAttribute('data-src') || '',
    ]
      .join(' ')
      .toLowerCase()
    if (/尺码|尺寸|规格表|size\s*(chart|table)|sizechart/.test(label)) {
      const src =
        img.getAttribute('data-src') ||
        img.getAttribute('data-original') ||
        img.getAttribute('src') ||
        ''
      if (src && sizeChartImages.length < 6) sizeChartImages.push(src)
    }
  })

  return {
    title: meta('og:title') || meta('twitter:title', 'name') || document.title || '',
    description: meta('og:description') || meta('description', 'name') || '',
    price:
      meta('product:price:amount') ||
      meta('og:price:amount') ||
      meta('itemprop=price', 'itemprop') ||
      '',
    text,
    jsonLd: jsonLd.join('\n').slice(0, 8000),
    embedded: embedded.join('\n').slice(0, 12000),
    sizeChartImages,
  }
}

/**
 * 详情页滚动 + 点展开：很多规格是滚动时才加载、或藏在「展开更多」里。
 * 用 DOM 操作而不是 Playwright API，省一次 IPC 往返。
 */
const EXPAND_SCRIPT = () => {
  // 点掉「展开 / 查看更多 / 全部规格」这类折叠按钮
  const clicked: string[] = []
  document.querySelectorAll('button, a, [role="button"], span, div').forEach(el => {
    const label = (el.textContent || '').trim()
    if (
      label.length <= 12 &&
      /^(展开|展开全部|查看更多|查看全部|全部规格|更多|查看详情|查看更多参数|show more)$/i.test(
        label,
      )
    ) {
      ;(el as HTMLElement).click()
      clicked.push(label)
    }
  })
  // 滚到底触发懒加载
  window.scrollTo(0, document.body.scrollHeight)
  return clicked
}

function safeUrl(raw: string): string {
  const value = raw.trim()
  if (!value) throw new Error('请粘贴商品链接')
  // 用户常直接复制「$xxx 复制打开抖音…」这种分享口令，里面混着一段 URL
  const match = value.match(/https?:\/\/[^\s，,。"'）)]+/)
  const url = match?.[0] ?? value
  if (!/^https?:\/\//i.test(url)) throw new Error('链接要以 http:// 或 https:// 开头')
  try {
    const parsed = new URL(url)
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('只支持 http/https 链接')
    return parsed.toString()
  } catch {
    throw new Error('链接格式不对，检查一下有没有复制完整')
  }
}

/** 从 AI 返回里抠出 JSON（模型爱套 ```json 代码块） */
function parseExtracted(raw: string): {
  title?: string
  price?: string
  specs?: string[]
  note?: string
} {
  let text = raw.trim()
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) text = fence[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start !== -1 && end > start) text = text.slice(start, end + 1)
  const parsed = JSON.parse(text) as Record<string, unknown>
  const specs = Array.isArray(parsed.specs)
    ? parsed.specs.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : []
  return {
    title: typeof parsed.title === 'string' ? parsed.title.trim() : undefined,
    price: typeof parsed.price === 'string' ? parsed.price.trim() : undefined,
    specs,
    note: typeof parsed.note === 'string' ? parsed.note.trim() : undefined,
  }
}

/**
 * 解析 AI 识别尺码表的返回。模型可能给数组、给对象、或套 ```json，
 * 这里统一收敛成「一行一条」的规格字符串，方便直接塞进商品规格框。
 */
function parseSizeChartSpecs(raw: string): string[] {
  let text = raw.trim()
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) text = fence[1].trim()
  const start = text.indexOf('[')
  const startObj = text.indexOf('{')
  let parsed: unknown
  try {
    if (start !== -1 && (startObj === -1 || start < startObj)) {
      const end = text.lastIndexOf(']')
      parsed = JSON.parse(text.slice(start, end + 1))
    } else if (startObj !== -1) {
      const end = text.lastIndexOf('}')
      const obj = JSON.parse(text.slice(startObj, end + 1)) as Record<string, unknown>
      // 常见形状：{specs:[...]} 或 {rows:[{size:"S", bust:"88"}]} 或 {S:"88/70/90", M:"..."}
      if (Array.isArray(obj.specs)) parsed = obj.specs
      else if (Array.isArray(obj.sizes)) parsed = obj.sizes
      else if (Array.isArray(obj.rows)) parsed = obj.rows
      else parsed = obj
    }
  } catch {
    // 不是 JSON：按行当规格用
    return text
      .split('\n')
      .map(s => s.trim().replace(/^[-•\d.、]+\s*/, ''))
      .filter(s => s && s.length < 120)
  }
  // 模型没按 JSON 输出，而是直接给了多行文字 → 同样按行收
  if (parsed === undefined) {
    return text
      .split('\n')
      .map(s => s.trim().replace(/^[-•\d.、]+\s*/, ''))
      .filter(s => s && s.length < 120)
  }

  const lines: string[] = []
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (typeof item === 'string') {
        lines.push(item.trim())
      } else if (item && typeof item === 'object') {
        // {size:"S", bust:"88", length:"60"} → 「尺码 S：胸围 88，衣长 60」
        const row = item as Record<string, unknown>
        const label = String(row.size ?? row.尺码 ?? row.code ?? '').trim()
        const rest = Object.entries(row)
          .filter(([k]) => !['size', '尺码', 'code', 'name'].includes(k))
          .map(([k, v]) => `${k}：${v}`)
        lines.push(rest.length ? `${label ? `${label}：` : ''}${rest.join('，')}` : label)
      }
    }
  } else if (parsed && typeof parsed === 'object') {
    // {S:"88/70/90", M:"92/74/94"} → 「S：88/70/90」
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' || typeof v === 'number') lines.push(`${k}：${v}`)
    }
  }
  return lines.map(s => s.trim()).filter(s => s && s.length < 120)
}

const SIZE_CHART_SYSTEM = `你是电商商品尺码表识别助手。读这张尺码表图片，把表格里的内容**逐行**整理出来，只输出一个 JSON 对象，不要任何解释或代码块。
输出格式：{"specs":["S：胸围88cm，衣长60cm","M：胸围92cm，衣长62cm"]}
要求：
- 表头（如「尺码 / 胸围 / 衣长」）和每一行数据都要对应清楚，一行一个尺码；
- 单位是图片里写的原文，没有就别自己加；
- 看不清的字不要用猜的，跳过那一项；
- 如果这不是尺码表，输出 {"specs":[]}。`

export class ProductScrapeService {
  /** 上传的尺码表图片 → 视觉模型识别 → 规格条目（可直接追加到商品规格） */
  async recognizeSizeChart(options: SizeChartOptions): Promise<SizeChartResult> {
    if (!options.apiKey?.trim()) return { ok: false, error: '先在 AI 回复设置里配好模型 API Key' }
    if (!options.imageBase64) return { ok: false, error: '没有收到图片' }
    try {
      const ai = AIChatService.createService(
        options.apiKey,
        options.provider,
        options.customBaseURL,
      )
      const response = await ai.chatWithImage(
        SIZE_CHART_SYSTEM,
        '请逐行识别这张尺码表',
        options.imageBase64,
        options.model,
      )
      const specs = parseSizeChartSpecs(response)
      if (!specs.length) return { ok: false, error: '没从图里读出尺码信息，换张清晰的试试' }
      logger.info(`尺码表识别：${specs.length} 条`)
      return { ok: true, specs }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      logger.warn(`尺码表识别失败：${reason}`)
      return { ok: false, error: `识别失败：${reason}` }
    }
  }

  async scrape(options: ScrapeOptions): Promise<ScrapeResult> {
    const { provider, model, apiKey, customBaseURL } = options
    if (!apiKey?.trim())
      return { ok: false, url: options.url, error: '先在 AI 回复设置里配好模型 API Key' }

    let url: string
    try {
      url = safeUrl(options.url)
    } catch (error) {
      return { ok: false, url: options.url, error: (error as Error).message }
    }

    let session: BrowserSession | undefined
    try {
      session = await browserManager.createSession(
        true,
        options.storageState ? JSON.parse(options.storageState) : undefined,
        { focusEmulation: false }, // 抓商品页不需要焦点模拟，百应那种 hover 场景才需要
      )
      const page = session.page
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
      // 商品页多为 SPA，等一会让规格渲染出来
      await page.waitForTimeout(2000)

      // 多轮滚动 + 点展开：详情区的规格常常是滚动到才加载、或藏在折叠面板里
      for (let round = 0; round < 4; round++) {
        await page.evaluate(EXPAND_SCRIPT).catch(() => undefined)
        await page.waitForTimeout(700)
      }
      // 回到顶部再抓一次，保证标题/价格在视口内（有些站点用 IntersectionObserver 加载）
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined)
      await page.waitForTimeout(500)

      const pageInfo = (await page.evaluate(EXTRACT_SCRIPT)) as {
        title: string
        description: string
        price: string
        text: string
        jsonLd: string
        embedded: string
        sizeChartImages: string[]
      }
      const pageText = [
        `标题：${pageInfo.title}`,
        `描述：${pageInfo.description}`,
        `meta价格：${pageInfo.price}`,
        `结构化数据：${pageInfo.jsonLd}`,
        `页面数据：${pageInfo.embedded}`,
        `页面正文：\n${pageInfo.text}`,
      ]
        .join('\n\n')
        .slice(0, MAX_TEXT)
      if (!pageInfo.text.trim() && !pageInfo.jsonLd) {
        return { ok: false, url, error: '页面没抓到文字，可能是需要登录或反爬拦截', rawText: '' }
      }

      const ai = AIChatService.createService(apiKey, provider, customBaseURL)
      const system = `你是商品信息提取助手。从给定的网页资料里提取这个商品的**全部**信息，只输出一个 JSON 对象，不要任何解释或代码块。字段：
- title: 商品完整名称（字符串）
- price: 商品价格原文（字符串，没找到填空字符串）
- specs: 规格数组，**尽可能多列**，每行一条「键：值」，如 ["材质：绵羊毛100%", "适用季节：冬季"]；颜色/尺码/厚度/版型/功能/适用人群等都要列出来
- note: 其它对客服回答有用的要点（字符串，如售后、发货、包邮、活动，尽量完整，不要编造）
资料里可能有导航、推荐、广告等噪音，只提取当前这个商品的真实信息，不要编造。`
      const textExtracted = parseExtracted(
        await ai.chat(
          [
            { role: 'system', content: system },
            { role: 'user', content: pageText },
          ],
          model,
        ),
      )

      // 第二路：整页截图交给视觉模型，把「规格图」里写死的文字也读出来
      let imageExtracted: ReturnType<typeof parseExtracted> = {}
      try {
        const screenshot = await page.screenshot({ type: 'jpeg', quality: 70, fullPage: true })
        const imageSystem = `你是商品信息提取助手。读这张商品详情页截图，**尽量完整**地列出你能看到的所有商品信息，只输出一个 JSON 对象：
{"title":"商品名","price":"价格原文","specs":["键：值",...],"note":"其它要点"}
规格表、参数图、卖点图上的文字都要读出来；读不清的不要编。看不到就填空字符串或空数组。`
        imageExtracted = parseExtracted(
          await ai.chatWithImage(
            imageSystem,
            '请提取截图里的商品全部信息',
            screenshot.toString('base64'),
            model,
          ),
        )
        logger.info(`图片提取：${imageExtracted.specs?.length ?? 0} 条规格`)
      } catch (error) {
        // 视觉模型可能不支持（某些 provider/模型），失败不影响文本提取结果
        logger.warn(`图片识别跳过：${error instanceof Error ? error.message : String(error)}`)
      }

      // 第三路：页面里疑似尺码表的图片，逐张交给视觉模型识别
      let sizeChartSpecs: string[] = []
      for (const src of pageInfo.sizeChartImages ?? []) {
        try {
          // 在页面上下文里 fetch，沿用登录态和同源策略，再转 base64
          const base64 = (await page.evaluate(
            async url =>
              await new Promise<string | null>(resolve => {
                const img = new Image()
                img.crossOrigin = 'anonymous'
                img.onload = () => {
                  try {
                    const canvas = document.createElement('canvas')
                    canvas.width = img.naturalWidth
                    canvas.height = img.naturalHeight
                    canvas.getContext('2d')?.drawImage(img, 0, 0)
                    resolve(canvas.toDataURL('image/jpeg', 0.75).split(',')[1] ?? null)
                  } catch {
                    resolve(null)
                  }
                }
                img.onerror = () => resolve(null)
                img.src = url
              }),
            src,
          )) as string | null
          if (!base64) continue
          const result = await this.recognizeSizeChart({
            imageBase64: base64,
            provider,
            model,
            apiKey,
            customBaseURL,
          })
          if (result.ok && result.specs?.length) {
            sizeChartSpecs = [...sizeChartSpecs, ...result.specs]
            logger.info(`尺码表图识别成功：${result.specs.length} 条（${src.slice(0, 60)}）`)
            if (sizeChartSpecs.length >= 20) break // 别识别太多张，费 token
          }
        } catch (error) {
          logger.warn(`尺码表图识别跳过：${error instanceof Error ? error.message : String(error)}`)
        }
      }

      // 合并三路结果：规格去重，文本优先（更结构化），截图和尺码表图补充
      const mergedSpecs = [
        ...(textExtracted.specs ?? []),
        ...sizeChartSpecs,
        ...(imageExtracted.specs ?? []),
      ].filter((s, i, arr) => s && arr.indexOf(s) === i)
      const extracted = {
        title: textExtracted.title || imageExtracted.title,
        price: textExtracted.price || imageExtracted.price,
        specs: mergedSpecs,
        note: [textExtracted.note, imageExtracted.note].filter(Boolean).join('；') || undefined,
      }
      if (!extracted.title && !extracted.specs?.length) {
        return {
          ok: false,
          url,
          error: 'AI 没能从页面里提取出商品信息',
          rawText: pageText.slice(0, 3000),
        }
      }
      return {
        ok: true,
        url,
        title: extracted.title || pageInfo.title || '未命名商品',
        price: extracted.price || pageInfo.price || undefined,
        specs: extracted.specs ?? [],
        note: extracted.note || undefined,
        rawText: pageText.slice(0, 3000),
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      logger.warn(`抓取失败 ${options.url}：${reason}`)
      return { ok: false, url, error: `抓取失败：${reason}` }
    } finally {
      await session?.browser.close().catch(() => undefined)
    }
  }
}

export const productScrapeService = new ProductScrapeService()
